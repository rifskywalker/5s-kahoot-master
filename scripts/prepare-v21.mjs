import fs from 'node:fs';
const source=fs.readFileSync(new URL('../originals/FFT_5S_Play_V21_Result_Only.html',import.meta.url),'utf8');
let html=source;
function replace(before,after){if(!html.includes(before))throw Error('Original V21 changed; missing hook: '+before.slice(0,100));html=html.replace(before,after);}
replace('<main class="wrap">','<link rel="stylesheet" href="/src/v21-scores.css"><main class="wrap">');
replace('<script>const Q=', '<script type="module" src="/src/v21-scores.js"></script><script type="module">const Q=');
replace('return {question:x.question,options:o.map(v=>v.text),answer:o.findIndex(v=>v.correct)}','return {id:x.id,optionMap:o.map(v=>x.options.indexOf(v.text)),question:x.question,options:o.map(v=>v.text),answer:o.findIndex(v=>v.correct)}');
replace('let idx=0,round=[],answers=[],points=[]','let idx=0,round=[],answers=[],answerLog=[],points=[]');
replace('locked=true;answers[idx]=choice;', 'locked=true;answers[idx]=choice;answerLog[idx]={id:round[idx].id,choice:choice===null?null:round[idx].optionMap[choice],remainingMs:choice===null?0:Math.max(1,Math.floor(remaining))};');
replace("$('start').onclick=()=>{try{", "$('start').onclick=async()=>{try{");
replace("$('notice').textContent='';clearInterval(interval);", "$('start').disabled=true;setupAudio();await window.FFTScores.begin(id);$('notice').textContent='';clearInterval(interval);");
replace('idx=0;answers=[];points=[];', 'idx=0;answers=[];answerLog=[];points=[];');
replace("console.error(e)}};", "console.error(e)}finally{$('start').disabled=false}};");
replace("window.scrollTo(0,0)}\nlet fireworksCanvas", "window.FFTScores.finish({answers:answerLog});window.scrollTo(0,0)}\nlet fireworksCanvas");
replace("$('welcome').classList.remove('hidden')};", "$('welcome').classList.remove('hidden');window.FFTScores.showWelcome()};");
replace('<button id="again">', '<div id="cloud-status" class="cloud-score-status" role="status" aria-live="polite"></div><button id="retry-score" class="secondary" type="button" hidden>ส่งคะแนนอีกครั้ง</button><p id="my-best"></p><button id="again">');
replace('<div id="notice" role="alert"></div>', `<section class="card" id="cloud-board"><div class="cloud-board-heading"><h2>🏆 Leaderboard รวม</h2><button id="refresh-board" class="secondary" type="button">รีเฟรชอันดับ</button></div><p class="hint">คะแนนดีที่สุดของแต่ละ Employee ID • คะแนนเท่ากัน ใช้เวลาน้อยกว่าอยู่อันดับสูงกว่า</p><div id="cloud-notice" class="cloud-score-status" role="status" aria-live="polite"></div><button id="retry-pending" class="secondary" type="button" hidden>ส่งคะแนนรอบก่อนอีกครั้ง</button><p id="board-message" class="hint" role="status">กำลังโหลดอันดับ…</p><div class="board-scroll"><table id="leaderboard-table" hidden><thead><tr><th>อันดับ</th><th>Employee ID</th><th>คะแนน</th><th>ถูก</th><th>เวลา</th></tr></thead><tbody id="leaderboard-rows"></tbody></table></div><p class="cloud-note">อัปเดตอัตโนมัติทุก 15 วินาที • บันทึกเฉพาะรอบที่เล่นครบ 40 ข้อ • เวลาออนไลน์นับตั้งแต่เปิดรอบจนเซิร์ฟเวอร์รับผล</p><div class="cloud-links"><a id="leaderboard-link" href="/?leaderboard=1" target="_blank" rel="noopener">เปิดกระดานคะแนนเต็มจอ</a><a id="play-link" href="/" hidden>กลับไปเล่นเกม</a></div></section><div id="notice" role="alert"></div>`);
fs.writeFileSync(new URL('../index.html',import.meta.url),html);
console.log('Prepared original V21 with cloud scoring hooks; original visuals, audio and gameplay retained.');
