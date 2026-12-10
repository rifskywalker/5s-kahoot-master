import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import handler, { validate, makeQuestions } from '../api/game.js';

let db;
const rpc=async(action,code,token,data={})=>(await db.query('select public.quiz_engine($1,$2,$3,$4::jsonb) result',[action,code,token,JSON.stringify(data)])).rows[0].result;
const source=JSON.parse(await readFile(new URL('../data/questions.json',import.meta.url),'utf8'));
before(async()=>{
  db=new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create schema realtime;
    create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language plpgsql as $$ begin return;end $$;`);
  await db.exec(await readFile(new URL('../supabase/schema.sql',import.meta.url),'utf8'));
});
after(async()=>{await db?.close();});

test('source contains 40 intact questions and answers',()=>{
  assert.equal(source.length,40);assert.equal(new Set(source.map(q=>q.id)).size,40);
  for(const q of source){assert.equal(q.options.length,4);assert.ok(Number.isInteger(q.answer)&&q.answer>=0&&q.answer<4);assert.ok(q.question.length>0);}
  assert.deepEqual(makeQuestions(40,false),source);
  const shuffled=makeQuestions(40,true);assert.deepEqual(shuffled.map(q=>q.id).sort((a,b)=>a-b),source.map(q=>q.id));
  for(const q of shuffled)assert.deepEqual(q,source.find(s=>s.id===q.id));
});
test('API rejects malformed input and forged tokens',()=>{
  assert.throws(()=>validate({action:'state',code:'123456',token:'bad'}),/UNAUTHORIZED/);
  assert.throws(()=>validate({action:'answer',code:'123456',token:'a'.repeat(64),index:0,choice:4}),/INVALID_INPUT/);
  assert.throws(()=>validate({action:'join',code:'123456',name:' ',employee:'A'}),/INVALID_INPUT/);
  assert.throws(()=>validate({action:'create',duration:1,count:40,title:'x'}),/INVALID_INPUT/);
  assert.equal(validate({action:'join',code:'123456',name:'สมชาย',employee:'FFT001'}).name,'สมชาย');
});
test('game lifecycle, permissions, no early answer disclosure, duplicate answer, CSV roster',async()=>{
  const host='host-secret',player='player-secret',code='123456';
  let s=await rpc('create',code,host,{questions:source.slice(0,2),duration:20,title:'Test'});
  assert.equal(s.status,'waiting');assert.equal(s.playerCount,0);
  await assert.rejects(rpc('start',code,host),/NO_PLAYERS/);
  s=await rpc('join',code,player,{employee:'FFT001',name:'พนักงาน 1'});assert.equal(s.playerCount,1);assert.equal(s.isHost,false);
  await assert.rejects(rpc('join',code,'another',{employee:'FFT001',name:'duplicate'}),/EMPLOYEE_EXISTS/);
  await assert.rejects(rpc('state',code,'forged'),/UNAUTHORIZED/);
  await assert.rejects(rpc('start',code,player),/UNAUTHORIZED/);
  s=await rpc('start',code,host);assert.equal(s.status,'active');assert.equal(s.correctAnswer,null);assert.equal(s.question.answer,undefined);
  await assert.rejects(rpc('next',code,host),/INVALID_TRANSITION/);
  await assert.rejects(rpc('join',code,'late',{employee:'LATE',name:'late'}),/GAME_ALREADY_STARTED/);
  const ans=await rpc('answer',code,player,{index:0,choice:source[0].answer});assert.equal(ans.accepted,true);assert.equal(ans.score,undefined);
  const duplicate=await rpc('answer',code,player,{index:0,choice:0});assert.equal(duplicate.selected,source[0].answer);
  s=await rpc('state',code,player);assert.equal(s.correctAnswer,null);assert.equal(s.myAnswer,null);assert.equal(s.me.score,undefined);assert.deepEqual(s.leaderboard,[]);
  s=await rpc('reveal',code,host);assert.equal(s.status,'reveal');assert.equal(s.correctAnswer,source[0].answer);assert.equal(s.answerCount,1);
  s=await rpc('state',code,player);assert.equal(s.myAnswer.correct,true);assert.ok(s.me.score>=500&&s.me.score<=1000);assert.equal(s.me.correct,1);assert.equal(s.players.length,0);
  await assert.rejects(rpc('answer',code,player,{index:0,choice:0}),/QUESTION_CLOSED/);
  s=await rpc('next',code,host);assert.equal(s.index,1);
  await assert.rejects(rpc('answer',code,player,{index:0,choice:0}),/QUESTION_CLOSED/);
  await rpc('answer',code,player,{index:1,choice:0});await rpc('reveal',code,host);
  s=await rpc('next',code,host);assert.equal(s.status,'finished');assert.equal(s.players[0].employee,'FFT001');assert.equal(s.players[0].correct,1);
  assert.equal((await db.query('select count(*)::int n from quiz_answers')).rows[0].n,2);
});
test('deadline closes answers; reconnect preserves answer and score',async()=>{
  const code='234567';await rpc('create',code,'h',{title:'Timeout',questions:source.slice(0,1),duration:10});
  await rpc('join',code,'p',{employee:'T1',name:'test'});await rpc('start',code,'h');
  await db.query("update quiz_rooms set started_at=clock_timestamp()-interval '11 seconds' where code=$1",[code]);
  await assert.rejects(rpc('answer',code,'p',{index:0,choice:1}),/QUESTION_CLOSED/);
  let s=await rpc('state',code,'p');assert.equal(s.status,'reveal');assert.equal(s.selected,null);assert.equal(s.myAnswer,null);
  s=await rpc('next',code,'h');assert.equal(s.status,'finished');assert.equal(s.players[0].score,0);
});
test('150 player burst, room capacity and durable totals',async()=>{
  const code='345678';await rpc('create',code,'h',{title:'Load',questions:source.slice(0,1),duration:60});
  const started=performance.now();
  await Promise.all(Array.from({length:150},(_,i)=>rpc('join',code,`p${i}`,{employee:`E${i}`,name:`Player ${i}`})));
  await assert.rejects(rpc('join',code,'overflow',{employee:'OVER',name:'Over capacity'}),/ROOM_FULL/);
  let s=await rpc('start',code,'h');assert.equal(s.playerCount,150);
  await Promise.all(Array.from({length:150},(_,i)=>rpc('answer',code,`p${i}`,{index:0,choice:i%4})));
  s=await rpc('reveal',code,'h');assert.equal(s.answerCount,150);assert.equal(s.distribution.reduce((a,b)=>a+b,0),150);
  s=await rpc('next',code,'h');assert.equal(s.players.length,150);assert.equal(s.leaderboard.length,10);
  const ranks=new Set(s.players.map(p=>p.rank));assert.equal(ranks.size,150);
  const snapshot=await rpc('state',code,'p1');assert.equal(snapshot.me.correct,1);assert.equal(snapshot.selected,1);
  console.log(`Local PostgreSQL simulation: 150 joins + 150 answers in ${Math.round(performance.now()-started)}ms (not a hosted network benchmark)`);
});
test('public database roles cannot read private tables or execute RPC',async()=>{
  for(const role of ['anon','authenticated']){
    const r=await db.query(`select has_table_privilege($1,'public.quiz_rooms','select') as read,
      has_function_privilege($1,'public.quiz_engine(text,text,text,jsonb)','execute') as execute`,[role]);
    assert.equal(r.rows[0].read,false);assert.equal(r.rows[0].execute,false);
  }
});
test('Vercel API authenticates host, hashes tokens, and persists through actual SQL',async()=>{
  const previous={url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY,password:process.env.HOST_PASSWORD,fetch:globalThis.fetch};
  process.env.SUPABASE_URL='https://test.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-key';process.env.HOST_PASSWORD='test-host-password';
  let lastRpc;
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://test.invalid/rest/v1/rpc/quiz_engine');
    assert.equal(options.headers.Authorization,'Bearer test-only-key');
    lastRpc=JSON.parse(options.body);
    const p=lastRpc;
    try{return new Response(JSON.stringify(await rpc(p.p_action,p.p_code,p.p_hash,p.p_data)),{status:200});}
    catch(e){return new Response(JSON.stringify({message:e.message}),{status:400});}
  };
  const request=async(body,method='POST')=>{
    const result={headers:{}};
    const response={setHeader(k,v){result.headers[k]=v;},status(code){result.status=code;return this;},json(data){result.data=data;return this;}};
    await handler({method,headers:{},body},response);return result;
  };
  try{
    assert.equal((await request({},'DELETE')).status,405);
    const input={action:'create',password:'wrong',title:'API integration',duration:20,count:1};
    assert.equal((await request(input)).status,401);
    const created=await request({...input,password:'test-host-password'});
    assert.equal(created.status,200);assert.match(created.data.token,/^[a-f0-9]{64}$/);assert.notEqual(lastRpc.p_hash,created.data.token);
    const host=created.data;
    const joined=await request({action:'join',code:host.code,employee:'api1',name:'API Player'});
    assert.equal(joined.status,200);assert.equal(lastRpc.p_data.employee,'API1');
    const start=await request({action:'start',code:host.code,token:host.token});assert.equal(start.data.status,'active');
    const answer=await request({action:'answer',code:host.code,token:joined.data.token,index:0,choice:1});assert.equal(answer.data.accepted,true);
    const forged=await request({action:'end',code:host.code,token:joined.data.token});assert.equal(forged.status,401);
    const end=await request({action:'end',code:host.code,token:host.token});assert.equal(end.data.status,'finished');assert.equal(end.data.players[0].correct,1);
    assert.equal(end.headers['Cache-Control'],'no-store');
    const health=await request({},'GET');assert.equal(health.status,200);assert.equal(health.data.ready,true);assert.equal(health.data.checks.database,true);
    assert.equal(JSON.stringify(health.data).includes('test-only-key'),false);
    assert.equal(JSON.stringify(health.data).includes('test-host-password'),false);
    delete process.env.HOST_PASSWORD;
    const missing=await request({},'GET');assert.equal(missing.data.ready,false);assert.deepEqual(missing.data.missing,['HOST_PASSWORD']);
    assert.equal(missing.data.checks.database,true);
    const rejected=await request({action:'state',code:host.code,token:host.token});assert.equal(rejected.status,503);assert.match(rejected.data.error,/HOST_PASSWORD/);
  }finally{
    globalThis.fetch=previous.fetch;
    for(const [key,value] of Object.entries({SUPABASE_URL:previous.url,SUPABASE_SERVICE_ROLE_KEY:previous.key,HOST_PASSWORD:previous.password})){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }
});
