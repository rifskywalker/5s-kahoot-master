import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';

// Lightweight DOM unit test, not a real-browser or visual-layout test.
const script=await readFile(new URL('../src/v21-scores.js',import.meta.url),'utf8');
function element(){const classes=new Set();return {textContent:'',hidden:false,disabled:false,children:[],classList:{add(c){classes.add(c);},remove(c){classes.delete(c);},contains(c){return classes.has(c);},toggle(c,on){if(on)classes.add(c);else classes.delete(c);}},append(child){this.children.push(child);},replaceChildren(){this.children=[];}};}
function createClient(fetch,initial={}){
  const nodes=new Map(),store=new Map(Object.entries(initial));
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const window={events:{},addEventListener(type,fn){this.events[type]=fn;}};
  const context=vm.createContext({window,document:{getElementById:get,createElement:element,hidden:false,body:element(),addEventListener(){}},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},location:{search:''},crypto:webcrypto,URLSearchParams,AbortSignal,Date,Uint8Array,fetch,setInterval(){}});
  new vm.Script(script).runInContext(context);
  return {api:window.FFTScores,nodes,get,store,window};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const reply=body=>({ok:true,json:async()=>body});
const board=()=>reply({players:1,entries:[{rank:1,employee:'S001',score:1234,correct:25,elapsedMs:90000}],me:{rank:1,score:1234}});

test('V21 bridge starts online, queues a failed save, blocks new round, then retries same token',async()=>{
  let failSave=true;const saves=[],starts=[];
  const client=createClient(async(url,options)=>{
    if(!options?.body)return board();
    const body=JSON.parse(options.body);
    if(body.action==='start'){starts.push(body);return reply({employee:'S001',attemptId:'test',completed:false});}
    saves.push(body);if(failSave)throw Error('Network unavailable');
    return reply({employee:'S001',score:1234,correct:25,elapsedMs:90000});
  });
  await tick();await client.api.begin('s001');
  assert.equal(starts.length,1);assert.match(starts[0].token,/^[a-f0-9]{64}$/);assert.equal(starts[0].employee,'S001');
  assert.equal(client.get('cloud-board').classList.contains('hidden'),true);
  const answers=Array.from({length:40},(_,i)=>({id:i+1,choice:0,remainingMs:10000}));
  await client.api.finish({answers});
  const pending=client.store.get('fft-v21-pending-v1');assert.ok(pending);assert.equal(client.get('retry-score').hidden,false);
  await assert.rejects(client.api.begin('S002'));
  failSave=false;await client.get('retry-score').onclick();
  assert.equal(saves.length,2);assert.equal(saves[0].token,saves[1].token);assert.deepEqual(saves[0].answers,saves[1].answers);
  assert.equal(client.store.has('fft-v21-pending-v1'),false);assert.equal(client.get('retry-score').hidden,true);
  assert.ok(client.get('cloud-status').textContent.startsWith('✓'));
  assert.ok(client.get('summary').textContent.includes('01:30'));assert.equal(client.get('leaderboard-rows').children.length,1);
});
test('a completed result left pending survives reloading the page and submits automatically',async()=>{
  const token='a'.repeat(64);let submitted;
  const initial={'fft-v21-pending-v1':JSON.stringify({token,employee:'S001',answers:Array.from({length:40},(_,i)=>({id:i+1,choice:0,remainingMs:10000}))})};
  const client=createClient(async(url,options)=>{
    if(!options?.body)return board();submitted=JSON.parse(options.body);return reply({employee:'S001',score:1234,correct:25,elapsedMs:90000});
  },initial);
  await tick();await tick();
  assert.equal(submitted.action,'finish');assert.equal(submitted.token,token);assert.equal(client.store.has('fft-v21-pending-v1'),false);
  assert.ok(client.get('cloud-notice').textContent.startsWith('✓'));
});
test('a lost start response reuses its token instead of creating a second attempt',async()=>{
  const starts=[];let fail=true;
  const client=createClient(async(url,options)=>{
    if(!options?.body)return reply({entries:[],players:0});
    const body=JSON.parse(options.body);starts.push(body);if(fail)throw Error('Lost response');return reply({employee:'S001',completed:false});
  });
  await tick();await assert.rejects(client.api.begin('S001'));fail=false;await client.api.begin('S001');
  assert.equal(starts.length,2);assert.equal(starts[0].token,starts[1].token);
});
