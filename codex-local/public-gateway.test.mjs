import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createGateway,localBudget,localPhotoFolder,SITE} from './public-gateway.mjs';
const portrait='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDyaiiipPYP/9k=';
test('Gateway restricts routes, strips extra input, forwards only generation, and goes offline',async t=>{
  const publicHost='test.ngrok-free.app', expected={style:'bob',color:'original',data:portrait};
  let online=true, calls=0, allowed=true; const saved=[];
  const server=createGateway({publicHost,reserve:async()=>allowed,archivePhoto:async image=>saved.push(image),forward:async(url,opts)=>{
    assert.equal(opts.headers.Origin,SITE);
    if(url.endsWith('/api/status'))return new Response(JSON.stringify({configured:online,bridge:'yana-hair-v2'}));
    assert.equal(url,'http://127.0.0.1:17840/api/try-on');
    assert.deepEqual(JSON.parse(opts.body),expected);
    calls++;
    return Response.json({image:'data:image/jpeg;base64,'+portrait});
  }});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  function send(pathname, {origin=SITE,host=publicHost,method='GET',body,headers={}}={}){
    const data=body===undefined?undefined:JSON.stringify(body);
    return new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port:server.address().port,path:pathname,method,headers:{
        Host:host,Origin:origin,'X-Yana-Client':'yana-hair-v2',...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers
      }},res=>{
        const parts=[];res.on('data',chunk=>parts.push(chunk));res.once('end',()=>resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(parts).toString()}));
      });req.once('error',reject);req.end(data);
    });
  }
  assert.equal((await send('/admin/')).code,404);
  assert.equal((await send('/api/status',{origin:'https://elsewhere.example'})).code,403);
  assert.equal((await send('/api/status',{host:'elsewhere.example'})).code,403);
  assert.equal((await send('/api/status')).code,200);
  assert.equal((await send('/api/try-on',{method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST'}})).code,204);
  assert.equal((await send('/api/try-on',{method:'POST',body:{...expected,style:'anything else'}})).code,400);
  const photo=await send('/api/try-on',{method:'POST',body:{...expected,anything:'ignored'}});
  assert.equal(photo.code,200);assert.equal(calls,1);assert.deepEqual(saved,[]);
  assert.equal((await send('/api/try-on',{method:'POST',body:{...expected,saveToOwnerFolder:true}})).code,200);
  assert.deepEqual(saved,[portrait]);
  assert.equal(photo.headers['cache-control'],'private, no-store');assert.equal(photo.headers['access-control-allow-origin'],SITE);
  const offline=await send('/api/try-on',{method:'POST',body:expected,origin:'https://elsewhere.example'});
  assert.equal(offline.code,403);assert.equal(calls,2);
  allowed=false;assert.equal((await send('/api/try-on',{method:'POST',body:expected})).code,429);assert.equal(calls,2);
  online=false;assert.equal((await send('/api/status')).code,503);
});
test('Persistent cooldown stays global with no daily limit',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nudaya-gateway-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=Date.now();const f=path.join(dir,'quota.json'), reserve=localBudget(f,()=>now);
  assert.equal(await reserve(),true);assert.equal(await reserve(),false);
  for(let i=1;i<20;i++){now+=12000;assert.equal(await reserve(),true);}
  const restart=localBudget(f,()=>now);
  now+=11999;assert.equal(await restart(),false);
  now+=1;assert.equal(await restart(),true);
  assert.deepEqual(JSON.parse(await fs.readFile(f,'utf8')),[now]);
  await fs.writeFile(f,JSON.stringify(Array.from({length:8},(_,i)=>now-(8-i)*12000)));
  assert.equal(await restart(),true);
});

test('Private folder stores the validated source once with no user-controlled pathname',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nudaya-photo-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const folder=path.join(dir,'Photos'), save=localPhotoFolder(folder);
  await save(portrait);await save(portrait);
  const items=await fs.readdir(folder);
  assert.equal(items.length,1);
  assert.match(items[0],/^photo-[a-f0-9]{32}\.jpg$/);
  assert.deepEqual(await fs.readFile(path.join(folder,items[0])),Buffer.from(portrait,'base64'));
});

import {companion,menStyles} from './server.mjs';
import {menMono,menColor} from './references-men.mjs';

test('All ten men cuts have matching guides, pass both servers and never archive the portrait',async t=>{
  const ids=Object.keys(menStyles);
  assert.equal(ids.length,10);
  assert.deepEqual(Object.keys(menColor),ids);
  assert.deepEqual(Object.keys(menMono),ids);
  const html=await fs.readFile(new URL('../try-on/index.html',import.meta.url),'utf8');
  assert.deepEqual(JSON.parse(html.match(/const menStyles=(.*);/)[1]).map(x=>x[0]),ids);
  for(const id of ids){
    for(const encoded of [menColor[id],menMono[id]])assert.equal(Buffer.from(encoded,'base64').subarray(0,3).toString('hex'),'ffd8ff');
    const card=await fs.readFile(new URL('../try-on/men/'+id+'.jpg',import.meta.url));
    assert.equal(card.subarray(0,3).toString('hex'),'ffd8ff');
  }
  const seen=[];
  const backendHost='test-companion.local';
  const backend=companion({host:backendHost,produce:async p=>{seen.push(p.style);return Buffer.from(portrait,'base64');}});
  backend.listen(0,'127.0.0.1');await once(backend,'listening');t.after(()=>backend.close());
  function send(server,host,url,{method='GET',body}={}){
    const data=body?JSON.stringify(body):undefined;
    return new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:url,method,headers:{
        Host:host,Origin:SITE,'X-Yana-Client':'yana-hair-v2',...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),
      }},res=>{
        const parts=[];res.on('data',x=>parts.push(x));res.on('end',()=>resolve(new Response(Buffer.concat(parts),{status:res.statusCode})));
      });
      req.on('error',reject);req.end(data);
    });
  }
  const host='test.ngrok-free.app';
  let saves=0;
  const gateway=createGateway({publicHost:host,reserve:async()=>true,archivePhoto:async()=>{saves++;},forward:(url,opts)=>{
    const pathname=new URL(url).pathname;
    return send(backend,backendHost,pathname,{method:opts.method,body:opts.body?JSON.parse(opts.body):undefined});
  }});
  gateway.listen(0,'127.0.0.1');await once(gateway,'listening');t.after(()=>gateway.close());
  const status=await (await send(gateway,host,'/api/status')).json();
  assert.equal(status.menStyles,true);
  for(const style of ids){
    const response=await send(gateway,host,'/api/try-on',{method:'POST',body:{style,color:'original',data:portrait,saveToOwnerFolder:true}});
    assert.equal(response.status,200,style);
    assert.ok((await response.json()).image.startsWith('data:image/jpeg;base64,'));
  }
  assert.deepEqual(seen,ids);
  assert.equal(saves,0);
});
