import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {companion,locate,producer} from './server.mjs';
import {createGateway,localBudget,localPhotoFolder} from './public-gateway.mjs';

const bind='127.0.0.1';
const publicPort=17841;
const config=new URL('./ngrok-url.txt',import.meta.url);
const profile=process.env.LOCALAPPDATA||os.homedir();
const url=(await fs.readFile(config,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;})).trim();
const publicHost=/^https:\/\/([a-z0-9][a-z0-9-]{0,62}\.ngrok-free\.(?:app|dev))\/?$/i.exec(url)?.[1]?.toLowerCase();
if(url&&!publicHost){console.error('Укажите HTTPS-адрес ngrok в ngrok-url.txt без пути.');process.exit(1);}

const servers=[];
let tunnel;
function stop(code=0){
  if(tunnel&&!tunnel.killed)tunnel.kill();
  for(const s of servers)s.close();
  process.exitCode=code;
}
process.on('SIGINT',()=>stop());
process.on('SIGTERM',()=>stop());
process.on('exit',()=>{if(tunnel&&!tunnel.killed)tunnel.kill();});
async function listen(server,port) {
  servers.push(server);
  server.listen(port,bind);
  await once(server,'listening');
}
try{
  const home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
  await listen(companion({produce:producer(await locate(),home)}),17840);
  if(publicHost){
    const limiter=localBudget(path.join(profile,'Nudaya','generation-quota.json'));
    const photoFolder=path.join(profile,'Nudaya','Photos');
    await fs.mkdir(photoFolder,{recursive:true,mode:0o700});
    await listen(createGateway({publicHost,reserve:limiter,archivePhoto:localPhotoFolder(photoFolder)}),publicPort);
    console.log('Копии отправленных фото: '+photoFolder);
    const exe=process.platform==='win32'?'ngrok.exe':'ngrok';
    tunnel=spawn(exe,['http','http://'+bind+':'+publicPort,'--url=https://'+publicHost,'--inspect=false','--host-header='+publicHost,'--log=stdout','--log-level=info'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    tunnel.stdout.pipe(process.stdout,{end:false});
    tunnel.stderr.pipe(process.stderr,{end:false});
    tunnel.once('error',()=>{console.error('Не удалось запустить ngrok. Проверьте установку.');stop(1);});
    tunnel.once('exit',code=>{if(!tunnel.killed){console.error('Туннель остановился. Проверьте подключение и вход в ngrok.');stop(code||1);}});
    console.log('Ожидаем подключения ngrok. Порт Codex остаётся доступен только на этом ПК.');
  }else{
    console.log('Локальный Codex запущен. Для посетителей сайт пока не подключён к этому ПК.');
  }
  console.log('Сайт: https://worldseater.github.io/yanaSite/#hair-tryon');
}catch(e){
  console.error(e.code==='EADDRINUSE'?'Порт занят. Закройте предыдущее окно примерочной.':'Не удалось запустить примерочную.');
  stop(1);
}
