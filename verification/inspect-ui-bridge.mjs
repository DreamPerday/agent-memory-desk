const base='http://127.0.0.1:8436';
const root=await fetch(base);
const html=await root.text();
const match=html.match(/src="([^"]*main-[^"]*\.js)"/);
const url=match?new URL(match[1],base).href:null;
let bundle=null;
if(url){const res=await fetch(url);const js=await res.text();bundle={status:res.status,chars:js.length,hasBridge:js.includes('/bridge/'),hasWebSocket:js.includes('WebSocket'),hasMemoryProject:js.includes('memory_project')};}
console.log(JSON.stringify({rootStatus:root.status,bundle}));
