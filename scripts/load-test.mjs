// Run only against your local dev server or an environment explicitly approved
// for load testing. Vercel Fair Use requires authorization for load tests.
import { loadEnv } from 'vite';
Object.assign(process.env,loadEnv('development',process.cwd(),''));
const base=process.env.LOAD_TEST_URL||'http://localhost:5173';
const target=new URL(base);
if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname))throw Error('This script is restricted to localhost. Do not load-test hosted services without provider authorization.');
const password=process.env.HOST_PASSWORD;if(!password)throw Error('Set HOST_PASSWORD in .env.local first.');
async function call(body){const start=performance.now();const r=await fetch(`${base}/api/game`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await r.json();if(!r.ok)throw Error(result.error);return{data:result,ms:performance.now()-start};}
let room;
try{
  room=(await call({action:'create',password,title:'Load test — 150 players',duration:60,count:1,randomize:false})).data;
  const players=[];
  // Small batches for joining; all 150 answers are then sent at once.
  for(let n=0;n<150;n+=10){players.push(...(await Promise.all(Array.from({length:10},(_,j)=>call({action:'join',code:room.code,employee:`LOAD${n+j}`,name:`Test ${n+j}`})))).map(x=>x.data));}
  await call({action:'start',code:room.code,token:room.token});
  const results=await Promise.all(players.map((p,i)=>call({action:'answer',code:room.code,token:p.token,index:0,choice:i%4})));
  const times=results.map(r=>r.ms).sort((a,b)=>a-b);
  const state=(await call({action:'reveal',code:room.code,token:room.token})).data;
  if(state.answerCount!==150)throw Error(`Expected 150 persisted answers, got ${state.answerCount}`);
  console.log(JSON.stringify({players:150,persistedAnswers:state.answerCount,p50ms:Math.round(times[75]),p95ms:Math.round(times[142]),maxMs:Math.round(times[149])},null,2));
}finally{if(room)await call({action:'end',code:room.code,token:room.token}).catch(()=>{});}
