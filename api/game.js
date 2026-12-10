import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getServerConfig,databaseHeaders } from '../config.mjs';

const questions = JSON.parse(readFileSync(fileURLToPath(new URL('../data/questions.json', import.meta.url)), 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('hex');
const messages = {
  ROOM_NOT_FOUND: 'ไม่พบห้อง หรือห้องหมดอายุแล้ว', UNAUTHORIZED: 'สิทธิ์เข้าห้องไม่ถูกต้อง กรุณาเข้าห้องอีกครั้ง',
  GAME_ALREADY_STARTED: 'เกมเริ่มแล้ว กรุณารอห้องรอบใหม่', ROOM_FULL: 'ห้องเต็มแล้ว (สูงสุด 150 คน)',
  EMPLOYEE_EXISTS: 'รหัสพนักงานนี้อยู่ในห้องแล้ว หากเป็นคุณ ให้กลับเข้าจากเครื่องและเบราว์เซอร์เดิม',
  QUESTION_CLOSED: 'หมดเวลาหรือคำถามเปลี่ยนแล้ว', INVALID_TRANSITION: 'สถานะเกมเปลี่ยนแล้ว กรุณาลองใหม่',
  NO_PLAYERS: 'ต้องมีผู้เล่นอย่างน้อย 1 คนก่อนเริ่ม', INVALID_INPUT: 'ข้อมูลไม่ถูกต้อง',
};

export function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('INVALID_INPUT');
  const allowed = ['create','join','state','start','reveal','next','end','answer'];
  if (!allowed.includes(body.action)) throw Error('INVALID_INPUT');
  if (body.action !== 'create' && !/^\d{6}$/.test(body.code || '')) throw Error('INVALID_INPUT');
  if (!['create','join'].includes(body.action) && !/^[a-f0-9]{64}$/.test(body.token || '')) throw Error('UNAUTHORIZED');
  if (body.action === 'join') {
    if (typeof body.employee !== 'string' || !/^[a-zA-Z0-9_-]{1,30}$/.test(body.employee.trim())) throw Error('INVALID_INPUT');
    if (typeof body.name !== 'string' || !body.name.trim() || [...body.name.trim()].length > 40) throw Error('INVALID_INPUT');
  }
  if (body.action === 'answer' && (!Number.isInteger(body.choice) || body.choice < 0 || body.choice > 3 || !Number.isInteger(body.index) || body.index < 0 || body.index >= 40)) throw Error('INVALID_INPUT');
  if (body.action === 'create') {
    if (!Number.isInteger(body.duration) || body.duration < 10 || body.duration > 60 || !Number.isInteger(body.count) || body.count < 1 || body.count > 40) throw Error('INVALID_INPUT');
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 80) throw Error('INVALID_INPUT');
  }
  return body;
}

export function makeQuestions(count, randomize) {
  const result = structuredClone(questions);
  if (randomize) {
    for (let i=result.length-1; i>0; i--) { const j=randomInt(i+1); [result[i],result[j]]=[result[j],result[i]]; }
  }
  return result.slice(0,count);
}

export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const {url,key,password}=getServerConfig(process.env);
  if(req.method==='GET'){
    const checks={url:Boolean(url),serverKey:Boolean(key),hostPassword:Boolean(password),database:false};
    let message='';
    if(url&&key){
      try{
        const response=await fetch(`${url.replace(/\/$/,'')}/rest/v1/rpc/quiz_engine`,{
          method:'POST',headers:databaseHeaders(key),
          body:JSON.stringify({p_action:'state',p_code:'000000',p_hash:'diagnostic-no-player',p_data:{}}),
          signal:AbortSignal.timeout(8000),
        });
        const result=await response.json();
        checks.database=!response.ok&&(result.message||'').includes('ROOM_NOT_FOUND');
        if(!checks.database)message=response.status===401||response.status===403?'ตรวจ URL และ service_role / secret key ว่าเป็นของโปรเจกต์เดียวกัน':'ตรวจว่ารัน supabase/schema.sql ทั้งไฟล์ใน Supabase SQL Editor แล้ว';
      }catch{message='ติดต่อ Supabase ไม่สำเร็จ ตรวจ Project URL และสถานะโปรเจกต์';}
    }
    const missing=[];
    if(!url)missing.push('SUPABASE_URL หรือ NEXT_PUBLIC_SUPABASE_URL');
    if(!key)missing.push('SUPABASE_SERVICE_ROLE_KEY หรือ SUPABASE_SECRET_KEY');
    if(!password)missing.push('HOST_PASSWORD');
    const ready=Object.values(checks).every(Boolean);
    return res.status(200).json({ready,checks,missing,message:missing.length?`ยังขาด ${missing.join(', ')} — เพิ่มใน Vercel Settings → Environment Variables แล้ว Redeploy`:ready?'เชื่อมต่อฐานข้อมูลเกมได้แล้ว และตั้งค่ารหัสผู้จัดแล้ว':message});
  }
  if (req.method !== 'POST') { res.setHeader('Allow','GET, POST'); return res.status(405).json({error:'ใช้ GET หรือ POST เท่านั้น'}); }
  // Browser cross-origin POSTs are not allowed; no permissive CORS headers.
  if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({error:'ไม่อนุญาตคำขอจากเว็บไซต์อื่น'});
  const missing=[];
  if(!url)missing.push('SUPABASE_URL หรือ NEXT_PUBLIC_SUPABASE_URL');
  if(!key)missing.push('SUPABASE_SERVICE_ROLE_KEY หรือ SUPABASE_SECRET_KEY');
  if(!password)missing.push('HOST_PASSWORD');
  if(missing.length)return res.status(503).json({error:`ยังขาด ${missing.join(', ')} — เพิ่มใน Vercel Environment Variables แล้ว Redeploy`});
  try {
    const b=validate(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    let token=b.token, code=b.code, data={};
    if (b.action==='create') {
      if (typeof b.password!=='string' || !timingSafeEqual(Buffer.from(hash(b.password)),Buffer.from(hash(password)))) {
        return res.status(401).json({error:'รหัสผ่านผู้จัดไม่ถูกต้อง'});
      }
      token=newToken(); code=String(randomInt(100000,1000000));
      data={title:b.title.trim(),duration:b.duration,questions:makeQuestions(b.count,b.randomize===true)};
    } else if (b.action==='join') {
      token=newToken(); data={employee:b.employee.trim().toUpperCase(),name:b.name.trim()};
    } else if (b.action==='answer') data={index:b.index,choice:b.choice};
    let response, result;
    for (let attempt=0; attempt<5; attempt++) {
      response=await fetch(`${url.replace(/\/$/,'')}/rest/v1/rpc/quiz_engine`,{
        method:'POST',headers:databaseHeaders(key),
        body:JSON.stringify({p_action:b.action,p_code:code,p_hash:hash(token),p_data:data}),
        signal:AbortSignal.timeout(20000),
      });
      result=await response.json();
      if(b.action==='create' && result.code==='23505') {code=String(randomInt(100000,1000000));continue;}
      break;
    }
    if (!response.ok) {
      const known=Object.keys(messages).find(k=>(result.message||'').includes(k));
      return res.status(known==='UNAUTHORIZED'?401:known?409:503).json({error:known?messages[known]:'ติดต่อฐานข้อมูลไม่สำเร็จ ตรวจว่ารัน supabase/schema.sql แล้ว และค่า Supabase ถูกต้อง'});
    }
    return res.status(200).json(['create','join'].includes(b.action)?{...result,token}:result);
  } catch (error) {
    const known=messages[error.message];
    return res.status(known?400:503).json({error:known||'เชื่อมต่อระบบไม่สำเร็จ กรุณาลองใหม่'});
  }
}
