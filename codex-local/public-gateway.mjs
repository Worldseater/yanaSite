import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {menStyles} from './server.mjs';

export const SITE='https://worldseater.github.io';
const BRIDGE='yana-hair-v2';
const BACKEND='http://127.0.0.1:17840';
const STYLES=new Set(['bob','wolf','bangs','pixie','lob','fringe','curls','pony','waves',...Object.keys(menStyles)]);
const COLORS=new Set(['original','black','brown','ash','blonde','copper']);
const MAX_BODY=1_300_000;
const COOLDOWN=12_000;

async function jsonBody(req) {
  let total=0;
  const buffers=[];
  for await (const chunk of req.iterator({destroyOnReturn:false})){
    total+=chunk.length;
    if(total>MAX_BODY) return null;
    buffers.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(buffers).toString('utf8'));}catch{return null;}
}
function dimensions(jpg){
  if(jpg.length<16||jpg[0]!==255||jpg[1]!==216||jpg.at(-2)!==255||jpg.at(-1)!==217) return null;
  let p=2;
  while(p+8<jpg.length){
    if(jpg[p++]!==255)return null;
    while(jpg[p]===255)p++;
    const tag=jpg[p++]; if(tag===218||tag===217||p+2>jpg.length)return null;
    const n=jpg.readUInt16BE(p); if(n<2||p+n>jpg.length)return null;
    if([192,193,194].includes(tag)&&n>=8){
      return [jpg.readUInt16BE(p+5),jpg.readUInt16BE(p+3)];
    }
    p+=n;
  }
  return null;
}
function normalize(p){
  if(!p||!STYLES.has(p.style)||!COLORS.has(p.color)||typeof p.data!=='string'||p.data.length>1_280_000||!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(p.data))return null;
  const jpg=Buffer.from(p.data,'base64');
  if(jpg.length>960000||jpg.toString('base64')!==p.data)return null;
  const size=dimensions(jpg);
  if(!size||!size.every(d=>d>=1&&d<=1024))return null;
  return {style:p.style,color:p.color,data:p.data};
}
export function localBudget(filename, now=Date.now){
  return async()=>{
    const millis=now();
    const raw=await fs.readFile(filename,'utf8').catch(e=>{if(e.code==='ENOENT')return '[]';throw e;});
    const rows=JSON.parse(raw);
    if(!Array.isArray(rows)||rows.some(t=>!Number.isSafeInteger(t)))throw Error('Invalid quota state');
    const last=rows.at(-1);
    if(last!==undefined&&millis-last<COOLDOWN)return false;
    await fs.mkdir(path.dirname(filename),{recursive:true});
    await fs.writeFile(filename+'.tmp',JSON.stringify([millis]),{mode:0o600});
    await fs.rename(filename+'.tmp',filename);
    return true;
  };
}
// Save only the validated JPEG already prepared by the browser for try-on.
export function localPhotoFolder(directory){
  return async(data)=>{
    const bytes=Buffer.from(data,'base64');
    const digest=createHash('sha256').update(bytes).digest('hex');
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    const filename=path.join(directory,'photo-'+digest.slice(0,32)+'.jpg');
    let file;
    try{file=await fs.open(filename,'wx',0o600);}
    catch(e){if(e.code==='EEXIST')return;throw e;}
    try{await file.writeFile(bytes);await file.close();}
    catch(e){await file.close().catch(()=>{});await fs.unlink(filename).catch(()=>{});throw e;}
  };
}
export function createGateway({publicHost,reserve,archivePhoto,forward=fetch,site=SITE}){
  let active=false;
  return http.createServer({requestTimeout:20_000,headersTimeout:10_000,connectionsCheckingInterval:1000,maxHeaderSize:8192},async(req,res)=>{
    const fromSite=req.headers.origin===site;
    const cors=fromSite?{'Access-Control-Allow-Origin':site,'Vary':'Origin'}:{};
    const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',...cors};
    const send=(code,v)=>res.writeHead(code,{...headers,'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
    const status=req.url==='/api/status', photo=req.url==='/api/try-on';
    if(req.headers.host!==publicHost||!fromSite)return send(403,{error:'Доступ только из примерочной.'});
    if(!status&&!photo)return send(404,{error:'Не найдено.'});
    if(req.method==='OPTIONS'){
      if(req.headers['access-control-request-method']!==(status?'GET':'POST'))return send(405,{error:'Метод не поддерживается.'});
      res.writeHead(204,{...headers,'Access-Control-Allow-Methods':status?'GET, OPTIONS':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-Yana-Client, ngrok-skip-browser-warning','Access-Control-Max-Age':'300'}).end();
      return;
    }
    if(req.headers['x-yana-client']!==BRIDGE)return send(403,{error:'Откройте актуальную версию примерочной.'});
    const upstreamHeaders={Origin:SITE,'X-Yana-Client':BRIDGE};
    if(status&&req.method==='GET'){
      try{
        const r=await forward(BACKEND+'/api/status',{headers:upstreamHeaders,signal:AbortSignal.timeout(1800),redirect:'error'});
        const data=r.ok?await r.json():null;
        if(data?.configured===true&&data.bridge===BRIDGE)return send(200,{configured:true,bridge:BRIDGE,photoFolder:typeof archivePhoto==='function',menStyles:data.menStyles===true});
      }catch{}
      return send(503,{configured:false,error:'Сервис сейчас недоступен.'});
    }
    if(!photo||req.method!=='POST')return send(405,{error:'Метод не поддерживается.'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(415,{error:'Нужен запрос примерочной.'});
    if(Number(req.headers['content-length'])>MAX_BODY || !Number.isSafeInteger(Number(req.headers['content-length'])))return send(413,{error:'Некорректный размер фото.'});
    if(active)return send(429,{error:'Примерочная уже обрабатывает один портрет. Попробуйте чуть позже.'});
    active=true;
    try{
      const request=await jsonBody(req);
      const data=normalize(request);
      if(!data)return send(400,{error:'Нужны фото, причёска и цвет из каталога.'});
      if(!await reserve())return send(429,{error:'Между примерками нужна пауза в 12 секунд. Попробуйте чуть позже.'});
      if(request.saveToOwnerFolder===true&&!Object.hasOwn(menStyles,data.style)){
        if(!archivePhoto)return send(503,{error:'Не удалось сохранить фото. Попробуйте позже.'});
        try{await archivePhoto(data.data);}
        catch{return send(503,{error:'Не удалось сохранить копию. Фото не отправлено на генерацию.'});}
      }
      const r=await forward(BACKEND+'/api/try-on',{
        method:'POST',headers:{...upstreamHeaders,'Content-Type':'application/json'},body:JSON.stringify(data),
        redirect:'error',signal:AbortSignal.timeout(175000)
      });
      if(!r.ok){
        const messages={429:'Примерочная занята или достигнут лимит генераций.',504:'Примерочная не успела обработать фото.'};
        return send(Object.hasOwn(messages,r.status)?r.status:503,{error:messages[r.status]||'Сервис сейчас недоступен.'});
      }
      const result=await r.json();
      if(typeof result?.image!=='string'||result.image.length>34_000_000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(result.image))return send(502,{error:'Не удалось получить фото.'});
      return send(200,{image:result.image});
    }catch(e){if(!res.headersSent&&!res.destroyed)return send(e?.name==='TimeoutError'?504:503,{error:'Примерочная временно недоступна.'});}
    finally{active=false;}
  });
}
