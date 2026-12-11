// Score persistence for the attached V21 app. The original gameplay stays in
// index.html; only start/completion events call this bridge.
const $=id=>document.getElementById(id);
const pendingKey='fft-v21-pending-v1';
let pending=null,current=null,candidate=null,saving=false,loadingBoard=false;
try{pending=JSON.parse(localStorage.getItem(pendingKey)||'null');}catch{}
const fullBoard=new URLSearchParams(location.search).get('leaderboard')==='1';
const fmt=ms=>{const seconds=Math.floor(ms/1000);return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');};
function text(id,message){const node=$(id);if(node)node.textContent=message;}
async function request(body){
  const response=await fetch('/api/scores',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
  let result;try{result=await response.json();}catch{throw Error('ระบบคะแนนไม่พร้อม กรุณาเปิดผ่าน URL ของเว็บ ไม่เปิดไฟล์ HTML ตรง ๆ');}
  if(!response.ok)throw Error(result.error||'บันทึกคะแนนไม่สำเร็จ');return result;
}
function status(message,failed=false){
  for(const id of ['cloud-status','cloud-notice']){const el=$(id);if(el){el.textContent=message;el.classList.toggle('save-error',failed);}}
  $('retry-score').hidden=!failed||!pending;
  $('retry-pending').hidden=!failed||!pending;
}
function persist(){
  try{localStorage.setItem(pendingKey,JSON.stringify(pending));return true;}
  catch{return false;}
}
async function begin(employee){
  if(pending){status('ยังมีคะแนนรอบก่อนรอส่ง กรุณากดส่งคะแนนอีกครั้งก่อนเริ่มรอบใหม่',true);throw Error('กรุณาส่งคะแนนรอบก่อนให้สำเร็จก่อนเริ่มรอบใหม่');}
  const normalized=employee.trim().toUpperCase();
  if(!candidate||candidate.employee!==normalized){const bytes=crypto.getRandomValues(new Uint8Array(32));candidate={employee:normalized,token:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')};}
  text('notice','กำลังเตรียมบันทึกคะแนนออนไลน์…');
  const result=await request({action:'start',...candidate});
  if(result.completed){candidate=null;throw Error('รอบเดิมบันทึกแล้ว กรุณากดเริ่มเล่นอีกครั้งเพื่อเปิดรอบใหม่');}
  current=candidate;candidate=null;text('notice','');status('');
  $('cloud-board').classList.add('hidden');
  return result;
}
async function finish(result){
  if(!current){status('ไม่พบข้อมูลเริ่มรอบ จึงยังไม่ได้บันทึกคะแนนออนไลน์',true);return;}
  pending={...current,answers:result.answers};
  const stored=persist();
  status(stored?'กำลังบันทึกคะแนนออนไลน์…':'กำลังส่งคะแนน กรุณาอย่าปิดหน้านี้ เพราะเบราว์เซอร์เก็บคะแนนรอส่งไม่ได้');
  $('cloud-board').classList.remove('hidden');
  await submit();
}
async function submit(){
  if(!pending||saving)return;saving=true;
  $('retry-score').disabled=true;$('retry-pending').disabled=true;
  try{
    const result=await request({action:'finish',token:pending.token,answers:pending.answers});
    current={employee:result.employee};pending=null;
    try{localStorage.removeItem(pendingKey);}catch{}
    text('score',result.score.toLocaleString('th-TH')+' คะแนน');
    text('summary','ใช้เวลา '+fmt(result.elapsedMs)+' • ตอบถูก '+result.correct+' ข้อ');
    status('✓ บันทึกคะแนนออนไลน์แล้ว • '+result.employee);
    await refreshBoard();
  }catch(error){status('ยังไม่ได้บันทึกออนไลน์: '+error.message+' คะแนนรอบนี้ยังรอส่ง กดส่งอีกครั้งได้',true);}
  finally{saving=false;$('retry-score').disabled=false;$('retry-pending').disabled=false;}
}
async function refreshBoard(){
  if(loadingBoard)return;loadingBoard=true;$('refresh-board').disabled=true;
  try{
    const employee=current?.employee||pending?.employee||'';
    const response=await fetch('/api/scores'+(employee?'?employee='+encodeURIComponent(employee):''),{cache:'no-store',signal:AbortSignal.timeout(25000)});
    const result=await response.json();if(!response.ok)throw Error(result.error||'โหลดอันดับไม่สำเร็จ');
    const rows=$('leaderboard-rows');rows.replaceChildren();
    for(const entry of result.entries){
      const row=document.createElement('tr');if(entry.employee===employee)row.className='my-rank';
      for(const value of [entry.rank,entry.employee,Number(entry.score).toLocaleString('th-TH'),entry.correct+'/40',fmt(entry.elapsedMs)]){
        const cell=document.createElement('td');cell.textContent=String(value);row.append(cell);
      }
      rows.append(row);
    }
    $('leaderboard-table').hidden=!result.entries.length;
    text('board-message',result.entries.length?`ผู้เล่นที่จบเกม ${result.players} คน • แสดง 50 อันดับแรก • อัปเดต ${new Date().toLocaleTimeString('th-TH')}`:'ยังไม่มีผู้เล่นจบเกม มาเป็นคนแรกบนกระดานกัน!');
    text('my-best',result.me?`คะแนนดีที่สุดของคุณ: ${Number(result.me.score).toLocaleString('th-TH')} คะแนน • อันดับ ${result.me.rank} จาก ${result.players} คน`:'');
  }catch(error){text('board-message',error.message||'โหลดอันดับไม่สำเร็จ ลองกดรีเฟรชอีกครั้ง');}
  finally{loadingBoard=false;$('refresh-board').disabled=false;}
}
function showWelcome(){
  $('cloud-board').classList.remove('hidden');refreshBoard();
}
window.FFTScores={begin,finish,showWelcome};
$('refresh-board').onclick=refreshBoard;
$('retry-score').onclick=submit;$('retry-pending').onclick=submit;
$('leaderboard-link').href='/?leaderboard=1';
if(fullBoard){$('welcome').classList.add('hidden');document.body.classList.add('leaderboard-screen');$('play-link').hidden=false;}
if(pending){status('มีคะแนนที่ยังไม่ได้บันทึกออนไลน์จากรอบก่อน กดส่งคะแนนอีกครั้งได้',true);submit();}
refreshBoard();
setInterval(()=>{if(!document.hidden&&!$('cloud-board').classList.contains('hidden'))refreshBoard();},15000);
window.addEventListener('online',()=>{if(pending)submit();else refreshBoard();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!$('cloud-board').classList.contains('hidden'))refreshBoard();});
