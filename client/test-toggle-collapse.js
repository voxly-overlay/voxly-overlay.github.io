"use strict";
const http = require("http");
const WebSocket = require("ws");
function getJson(url){return new Promise((res,rej)=>{http.get(url,r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{res(JSON.parse(b))}catch(e){rej(e)}})}).on("error",rej)})}
(async()=>{
  const pages = await getJson("http://localhost:9223/json");
  const page = pages.find(p=>p.type==="page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.once("open",res);ws.once("error",rej)});
  let id=1;
  ws.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression:"window.chatAPI.toggleCollapse()"}}));
  await new Promise(r=>setTimeout(r,400));
  ws.close();
  console.log("TOGGLED");
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
