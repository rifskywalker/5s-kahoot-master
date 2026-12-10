import { createServer } from 'vite';
import { loadEnv } from 'vite';
import handler from '../api/game.js';

Object.assign(process.env,loadEnv('development',process.cwd(),''));
const apiPlugin = {
  name:'local-game-api',
  configureServer(server) {
    server.middlewares.use('/api/game',async(req,res)=>{
      const chunks=[]; let length=0;
      for await(const chunk of req) { length+=chunk.length; if(length>8192){res.statusCode=413;res.end();return;} chunks.push(chunk); }
      try{req.body=JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{res.statusCode=400;res.end('{"error":"ข้อมูล JSON ไม่ถูกต้อง"}');return;}
      res.status=(code)=>{res.statusCode=code;return res;};
      res.json=(body)=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(body));};
      await handler(req,res);
    });
  },
};
const server=await createServer({plugins:[apiPlugin],server:{host:'0.0.0.0'}});
await server.listen();server.printUrls();
