import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import handler,{validateScoreRequest,version} from '../api/scores.js';

const questions=JSON.parse(await readFile(new URL('../data/v21-questions.json',import.meta.url),'utf8'));
const original=await readFile(new URL('../originals/FFT_5S_Play_V21_Result_Only.html',import.meta.url),'utf8');
const generated=await readFile(new URL('../index.html',import.meta.url),'utf8');
let db;
const rpc=async(action,hash='',data={})=>(await db.query('select public.solo_engine($1,$2,$3::jsonb) result',[action,hash,JSON.stringify(data)])).rows[0].result;
const logs=(remaining=10000)=>questions.map(q=>({id:q.id,choice:q.answer,remainingMs:remaining}));
async function start(token,employee='S001'){
  await rpc('start',token,{employee,version,questions});
  await db.query("update solo_attempts set started_at=clock_timestamp()-interval '1000 seconds' where token_hash=$1",[token]);
}
before(async()=>{
  db=new PGlite();await db.exec('create role anon;create role authenticated;create role service_role;');
  await db.exec(await readFile(new URL('../supabase/solo-scores.sql',import.meta.url),'utf8'));
});
after(async()=>{await db?.close();});

test('original V21 content, all images, music, speech and gameplay remain intact',()=>{
  assert.deepEqual(questions,JSON.parse(original.match(/const Q=(\[[\s\S]*?\]);const ART_OK=/)[1]));
  const images=s=>[...s.matchAll(/data:image\/[^"'\s<>]+/g)].map(m=>m[0]);assert.equal(images(original).length,81);assert.deepEqual(images(generated),images(original));
  for(const name of ['setupAudio','tone','playCue','playFireworkBurst','musicTick','startMusic','stopMusic','playEndingMusic','speechDone','speak','stopVoice','paint','clock','show','popup','nextQuestion','advanceQuestion','startEnding','stopFireworks','fireworks']){
    const pattern=new RegExp('function '+name+'\\([^]*?(?=\\n(?:function |let |const |\\$\\())');
    const before=original.match(pattern)?.[0];if(before)assert.ok(generated.includes(before),'Changed original function '+name);
  }
  assert.ok(generated.includes('const LIMIT=15000;'));
  assert.ok(generated.includes('points[idx]=100*mult+Math.floor(remaining/10)'));
  assert.ok(generated.includes('points[idx]=-100'));
  assert.ok(generated.includes('window.FFTScores.finish({answers:answerLog})'));
  assert.equal(questions.find(q=>q.id===38).answer,1);
});
test('server calculates original V21 score including combo x2 and x3, ignores forged totals',async()=>{
  const token='a'.repeat(64);await start(token);
  const result=await rpc('finish',token,{answers:logs(),score:999999999});
  // 24*(100+1000) + 10*(200+1000) + 6*(300+1000)
  assert.equal(result.score,46200);assert.equal(result.correct,40);assert.equal(result.saved,true);
  const duplicate=await rpc('finish',token,{answers:logs(15000)});assert.deepEqual(duplicate,result);
  assert.equal((await db.query('select count(*)::int n from solo_attempts where token_hash=$1',[token])).rows[0].n,1);
});
test('wrong answers and timeout subtract 100 and reset combo; shuffled IDs use canonical answers',async()=>{
  const token='b'.repeat(64);await start(token,'S002');
  const answers=logs().reverse();answers[25].choice=null;answers[25].remainingMs=0;
  answers[26].choice=(answers[26].choice+1)%4;
  const result=await rpc('finish',token,{answers});
  // first 24 correct 1100 each, 25th 1200; 2 wrong -100; final13 1100
  assert.equal(result.score,41700);assert.equal(result.correct,38);
  const board=await rpc('leaderboard','',{version,employee:'S002'});assert.equal(board.me.score,41700);
});
test('incomplete, repeated, unknown IDs, invalid timing and forged sessions are rejected',async()=>{
  const token='c'.repeat(64);await start(token,'S003');
  await assert.rejects(rpc('finish',token,{answers:logs().slice(0,39)}),/INCOMPLETE_GAME/);
  const repeated=logs();repeated[39]=repeated[0];await assert.rejects(rpc('finish',token,{answers:repeated}),/INVALID_INPUT/);
  const bad=logs();bad[0].id=999;await assert.rejects(rpc('finish',token,{answers:bad}),/INVALID_INPUT/);
  await assert.rejects(rpc('finish','forged',{answers:logs()}),/ATTEMPT_NOT_FOUND/);
  const recent='d'.repeat(64);await rpc('start',recent,{employee:'RECENT',version,questions});
  await assert.rejects(rpc('finish',recent,{answers:logs(0).map(a=>({...a,choice:null}))}),/INVALID_TIMING/);
  assert.throws(()=>validateScoreRequest({action:'finish',token,answers:repeated}),/INVALID_INPUT/);
  assert.throws(()=>validateScoreRequest({action:'start',token,employee:'<script>'}),/INVALID_INPUT/);
  const badTime=logs();badTime[0].remainingMs=15001;assert.throws(()=>validateScoreRequest({action:'finish',token,answers:badTime}),/INVALID_INPUT/);
});
test('best attempt per employee only; negative scores count; abandoned attempts do not rank',async()=>{
  const second='e'.repeat(64);await start(second,'S001');
  await rpc('finish',second,{answers:logs(9000)});
  const wrong='f'.repeat(64);await start(wrong,'NEGATIVE');
  const answers=logs(5000).map(a=>({...a,choice:null,remainingMs:0}));
  const negative=await rpc('finish',wrong,{answers});assert.equal(negative.score,-4000);
  const board=await rpc('leaderboard','',{version,employee:'S001'});
  assert.equal(board.players,3);assert.equal(board.me.score,46200);assert.equal(board.me.rank,1);
  assert.equal(board.entries.filter(p=>p.employee==='S001').length,1);assert.ok(!board.entries.some(p=>p.employee==='RECENT'));
  assert.ok(board.entries.some(p=>p.employee==='NEGATIVE'&&p.score===-4000));
});
test('public roles cannot read or write score tables, or call score RPC',async()=>{
  for(const role of ['anon','authenticated']){
    const row=(await db.query("select has_table_privilege($1,'solo_attempts','select') r,has_table_privilege($1,'solo_attempts','insert') w,has_function_privilege($1,'solo_engine(text,text,jsonb)','execute') e",[role])).rows[0];
    assert.deepEqual(row,{r:false,w:false,e:false});
  }
});
test('150 independent completed games save and rank without a room or realtime connections',async()=>{
  const tokens=Array.from({length:150},(_,i)=>i.toString(16).padStart(64,'0'));
  await Promise.all(tokens.map((t,i)=>start(t,`LOAD${i}`)));
  await Promise.all(tokens.map(t=>rpc('finish',t,{answers:logs()})));
  const board=await rpc('leaderboard','',{version});assert.equal(board.players,153);assert.equal(board.entries.length,50);
});
test('HTTP API works without HOST_PASSWORD or browser keys, hashes attempt tokens, and provides setup errors',async()=>{
  const backup={url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY,password:process.env.HOST_PASSWORD,fetch:globalThis.fetch};
  process.env.SUPABASE_URL='https://solo-test.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='test-key';delete process.env.HOST_PASSWORD;
  let last;
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://solo-test.invalid/rest/v1/rpc/solo_engine');last=JSON.parse(options.body);
    try{return new Response(JSON.stringify(await rpc(last.p_action,last.p_hash,last.p_data)),{status:200});}
    catch(error){return new Response(JSON.stringify({message:error.message}),{status:400});}
  };
  async function call(method,body,url='/api/scores'){
    const result={};const res={setHeader(){},status(code){result.status=code;return this;},json(data){result.body=data;return this;}};
    await handler({method,body,url,headers:{}},res);return result;
  }
  try{
    const token='9'.repeat(64);const response=await call('POST',{action:'start',token,employee:'sapi'});
    assert.equal(response.status,200);assert.equal(response.body.employee,'SAPI');assert.notEqual(last.p_hash,token);
    const hash=last.p_hash;await db.query("update solo_attempts set started_at=clock_timestamp()-interval '1000 seconds' where token_hash=$1",[hash]);
    const finish=await call('POST',{action:'finish',token,answers:logs(),score:99999999});assert.equal(finish.body.score,46200);
    const board=await call('GET',null,'/api/scores?employee=sapi');assert.equal(board.body.me.employee,'SAPI');
    assert.equal((await call('GET',null,'/api/scores?check=1')).body.ready,true);
    globalThis.fetch=async()=>new Response(JSON.stringify({code:'PGRST202',message:'missing function'}),{status:404});
    const missing=await call('GET',null,'/api/scores?check=1');assert.equal(missing.status,503);assert.ok(missing.body.error.includes('supabase/solo-scores.sql'));
  }finally{
    globalThis.fetch=backup.fetch;
    for(const [key,value] of Object.entries({SUPABASE_URL:backup.url,SUPABASE_SERVICE_ROLE_KEY:backup.key,HOST_PASSWORD:backup.password})){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
});
