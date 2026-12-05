'use strict';
/* Пиксельная проверка модалки превью Магазина: реальный скриншот в .shots/
   и анализ области оригинального текста (яркие пиксели) + радужной рамки. */
const path = require('path'), fs = require('fs'), os = require('os'), zlib = require('zlib');
const { spawn } = require('child_process');
const clientDir = path.join(__dirname, '..', 'client');
const electronBin = path.join(clientDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const probeFile = path.join(os.tmpdir(), 'voxly-shot-' + process.pid + '.js');
const port = 9900 + (process.pid % 90);
const need = (n) => require(path.join(clientDir, 'node_modules', n));
const wsmod = need('ws');
fs.writeFileSync(probeFile, `
const path = require('path'); const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('remote-debugging-port', '${port}');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 760, height: 676, webPreferences: { contextIsolation: true } });
  win.loadFile(path.join(${JSON.stringify(path.join(clientDir, 'renderer'))}, 'shop.html'));
});`);
const child = spawn(electronBin, [probeFile], { stdio: 'ignore', windowsHide: true });
const http = require('http');
function waitPort(ms){const t0=Date.now();return new Promise((res,rej)=>{const tick=()=>{http.get({host:'127.0.0.1',port,path:'/json/list'},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>{try{const p=JSON.parse(b).find(t=>t.type==='page');if(p)return res(p.webSocketDebuggerUrl);}catch(e){}retry();});}).on('error',retry);};const retry=()=>{if(Date.now()-t0>ms)rej(new Error('debug port'));else setTimeout(tick,150);};tick();});}
function decodePNG(buf){
  let p=8,w=0,h=0,ct=0;const idat=[];
  while(p<buf.length){const len=buf.readUInt32BE(p);const type=buf.toString('ascii',p+4,p+8);const data=buf.slice(p+8,p+8+len);
    if(type==='IHDR'){w=data.readUInt32BE(0);h=data.readUInt32BE(4);ct=data[9];}else if(type==='IDAT')idat.push(data);else if(type==='IEND')break;p+=12+len;}
  const raw=zlib.inflateSync(Buffer.concat(idat));const bpp=ct===6?4:3,stride=w*bpp,out=Buffer.alloc(h*stride);
  for(let y=0;y<h;y++){const f=raw[y*(stride+1)];const line=raw.slice(y*(stride+1)+1,(y+1)*(stride+1));
    for(let x=0;x<stride;x++){const a=x>=bpp?out[y*stride+x-bpp]:0,b=y>0?out[(y-1)*stride+x]:0,c=(x>=bpp&&y>0)?out[(y-1)*stride+x-bpp]:0;let v=line[x];
      if(f===1)v+=a;else if(f===2)v+=b;else if(f===3)v+=((a+b)>>1);else if(f===4){const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);v+=(pa<=pb&&pa<=pc)?a:(pb<=pc?b:c);}
      out[y*stride+x]=v&255;}}
  return {w,h,bpp,data:out};
}
(async()=>{
  const ws=new wsmod(await waitPort(30000),{perMessageDeflate:false});
  let id=0;const pend=new Map();
  ws.on('message',d=>{const m=JSON.parse(d.toString());if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}});
  const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
  await new Promise(r=>ws.on('open',r));
  const ev=async(e)=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});return r.result&&r.result.result?r.result.result.value:undefined;};
  for(let i=0;i<80;i++){if(await ev('document.readyState+"|"+(!!window.VoxlyShopPreview && !!window.VoxlyShopCatalog && typeof init==="function")')==='complete|true')break;await new Promise(r=>setTimeout(r,200));}
  await ev('window.VoxlyShopPreview.open("trade_highlight")');
  await new Promise(r=>setTimeout(r,700));
  const shot=await send('Page.captureScreenshot',{format:'png'});
  const dir=path.join(__dirname,'..','.shots');fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'shop-preview-trade.png');
  fs.writeFileSync(file,Buffer.from(shot.result.data,'base64'));
  const rects=await ev(`(()=>{const R=e=>{const r=e.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)];};
    return JSON.stringify({capsule:R(document.querySelector('.pv-banner-solo .chat-enter-text')),bubble:R(document.querySelector('.msg-trade-hl'))});})()`);
  const img=decodePNG(fs.readFileSync(file));
  const R=JSON.parse(rects);
  const bright=(r,thr=200)=>{let n=0,t=0;for(let y=r[1]+2;y<r[1]+r[3]-2;y++)for(let x=r[0]+4;x<r[0]+r[2]-4;x++){if(y<0||x<0||y>=img.h||x>=img.w)continue;const i=(y*img.w+x)*img.bpp;t++;if(img.data[i]>thr&&img.data[i+1]>thr-10&&img.data[i+2]>120)n++;}return [n,t];};
  const [bn,bt]=bright(R.capsule);
  let ringCol=0;
  const [bx,by,bw,bh]=R.bubble;
  for(let y=by-5;y<=by+bh+5;y++)for(let x=bx-5;x<=bx+bw+5;x++){
    const edge=(y<by+1||y>by+bh-1||x<bx+1||x>bx+bw-1);
    if(!edge||y<0||x<0||y>=img.h||x>=img.w)continue;
    const i=(y*img.w+x)*img.bpp;const r=img.data[i],g=img.data[i+1],b=img.data[i+2];
    if(Math.max(r,g,b)>120&&Math.max(r,g,b)-Math.min(r,g,b)>50)ringCol++;
  }
  console.log('shot:', file);
  console.log('capsule text bright pixels:', bn+'/'+bt+' ('+(100*bn/Math.max(bt,1)).toFixed(1)+'%)');
  console.log('rainbow ring pixels:', ringCol);
  ws.close();child.kill();
  const ok = bt>200 && bn/bt>0.03 && ringCol>150;
  process.exit(ok?0:1);
})().catch(e=>{console.error('fail',e.message);child.kill();process.exit(1);});
process.on('exit',()=>{try{child.kill();}catch(_){}try{fs.unlinkSync(probeFile);}catch(_){}});
