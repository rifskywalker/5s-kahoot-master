import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {getServerConfig,databaseHeaders} from '../config.mjs';

const questions=JSON.parse(readFileSync(new URL('../data/v21-questions.json',import.meta.url),'utf8'));
export const version='v21-'+createHash('sha256').update(JSON.stringify(questions)).digest('hex').slice(0,16);
const messages={
  INVALID_INPUT:'ข้อมูลคำตอบไม่ถูกต้อง กรุณาเริ่มเล่นรอบใหม่',
  ATTEMPT_NOT_FOUND:'ไม่พบรอบการเล่น กรุณาเริ่มเล่นจากหน้าเว็บอีกครั้ง',
  ATTEMPT_EXPIRED:'รอบการเล่นหมดอายุแล้ว (48 ชั่วโมง)',
  INCOMPLETE_GAME:'ต้องเล่นให้ครบ 40 ข้อก่อนบันทึกคะแนน',
  UNAUTHORIZED:'ข้อมูลรอบการเล่นไม่ตรงกัน',
  INVALID_TIMING:'เวลาตอบไม่สอดคล้องกับเวลาเล่น กรุณาตรวจว่าคุณใช้เว็บรุ่นล่าสุด',
};
export function validateScoreRequest(b){
  if(!b||typeof b!=='object'||!['start','finish'].includes(b.action)||typeof b.token!=='string'||!/^[a-f0-9]{64}$/.test(b.token))throw Error('INVALID_INPUT');
  if(b.action==='start'&&(typeof b.employee!=='string'||!/^[a-zA-Z0-9_-]{1,30}$/.test(b.employee.trim())))throw Error('INVALID_INPUT');
  if(b.action==='finish'){
    if(!Array.isArray(b.answers)||b.answers.length!==40)throw Error('INCOMPLETE_GAME');
    const ids=new Set();
    for(const a of b.answers){
      if(!a||!Number.isInteger(a.id)||a.id<1||a.id>40||ids.has(a.id)||!Number.isInteger(a.remainingMs)||a.remainingMs<0||a.remainingMs>15000
        ||(a.choice!==null&&(!Number.isInteger(a.choice)||a.choice<0||a.choice>3))||(a.choice===null&&a.remainingMs!==0))throw Error('INVALID_INPUT');
      ids.add(a.id);
    }
  }
  return b;
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(!['GET','POST'].includes(req.method)){res.setHeader('Allow','GET, POST');return res.status(405).json({error:'ใช้ GET หรือ POST เท่านั้น'});}
  if(req.headers['sec-fetch-site']==='cross-site')return res.status(403).json({error:'ไม่อนุญาตคำขอจากเว็บไซต์อื่น'});
  const {url,key}=getServerConfig(process.env);
  if(!url||!key)return res.status(503).json({error:'ยังไม่ได้ตั้งค่า URL และคีย์เซิร์ฟเวอร์ของ Supabase บน Vercel'});
  try{
    let action,data={},token='';
    if(req.method==='GET'){
      const query=new URL(req.url,'http://localhost').searchParams;
      action=query.get('check')==='1'?'health':'leaderboard';
      const employee=(query.get('employee')||'').trim().toUpperCase();
      if(employee&&!/^[A-Z0-9_-]{1,30}$/.test(employee))throw Error('INVALID_INPUT');
      data={version,employee};
    }else{
      const b=validateScoreRequest(typeof req.body==='string'?JSON.parse(req.body):req.body);
      action=b.action;token=b.token;
      data=action==='start'?{employee:b.employee.trim().toUpperCase(),version,questions}:{answers:b.answers};
    }
    const response=await fetch(`${url.replace(/\/$/,'')}/rest/v1/rpc/solo_engine`,{
      method:'POST',headers:databaseHeaders(key),
      body:JSON.stringify({p_action:action,p_hash:token?createHash('sha256').update(token).digest('hex'):'',p_data:data}),signal:AbortSignal.timeout(20000),
    });
    const result=await response.json();
    if(!response.ok){
      const known=Object.keys(messages).find(k=>(result.message||'').includes(k));
      return res.status(known?409:503).json({error:known?messages[known]:'ระบบคะแนนยังไม่พร้อม กรุณารันไฟล์ supabase/solo-scores.sql ใน Supabase SQL Editor และตรวจคีย์เชื่อมต่อ'});
    }
    return res.status(200).json(result);
  }catch(error){return res.status(messages[error.message]?400:503).json({error:messages[error.message]||'เชื่อมต่อระบบคะแนนไม่สำเร็จ ลองส่งคะแนนอีกครั้งได้โดยไม่เริ่มเกมใหม่'});}
}
