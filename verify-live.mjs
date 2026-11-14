import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const base='http://127.0.0.1:8436';
try{
 const first=await fetch(base+'/api/bootstrap'),state=await first.json();
 const cookie=first.headers.get('set-cookie').split(';')[0];
 const api=async(path,value)=>{const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',cookie,'x-memory-csrf':state.csrf},body:JSON.stringify(value)});const b=await r.json();if(!r.ok||!b.ok)throw Error('API_CHECK_FAILED');return b;};
 const catalog=await api('/api/catalog',{}),project=catalog.memories.find(m=>m.id==='agt-og77yp56g7');
 if(!project)throw Error('LEGACY_PROJECT_MISSING');
 const search=await api('/api/search',{agentId:project.id,teamId:project.teamId,query:'V11',limit:2});
 const checks=await api('/api/check',{agentId:project.id,teamId:project.teamId});
 const report={checkedAt:new Date().toISOString(),node:process.versions.node,platform:process.platform,url:base,version:state.version,uiHttpStatus:(await fetch(base)).status,connector:state.connector,credentialConfigured:state.settings.credentialConfigured,projects:catalog.memories.map(p=>({id:p.id,name:p.name})),search:{ok:search.ok,partial:search.partial,count:search.items.length,sources:search.items.map(i=>i.sourceSession)},checks:checks.checks,bindings:state.bindings.map(b=>({id:b.id,sessionId:b.sessionId,projectId:b.agentId,parentBindingId:b.parentBindingId,enabled:b.enabled,legacy:b.legacy??false,status:b.status})),limitations:['deepseek-official remains on its old account-default proxy space; no project rerouting claim','No browser-control tool: no simulated visual or clipboard acceptance'],sha256:{}};
 const sources=['server.mjs','store.mjs','backend.mjs','lib/client.mjs','connector/index.mjs','connector/engine.mjs','connector/team-host-v1.3.0.mjs','connector/package.json','public/index.html','public/app.js','public/style.css','README.md'];
 for(const source of sources)report.sha256[source]=createHash('sha256').update(await readFile(new URL(source,import.meta.url))).digest('hex');
 await mkdir(new URL('./verification/',import.meta.url),{recursive:true});await writeFile(new URL('./verification/live-check.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({url:report.url,version:report.version,connectorOnline:report.connector.online,projects:report.projects,recall:report.search,bindings:report.bindings.map(b=>({sessionId:b.sessionId,projectId:b.projectId,parentBindingId:b.parentBindingId,...b.status})),report:'verification/live-check.json'}));
 if(!report.connector.online||report.search.count<1||report.search.partial)process.exitCode=1;
}catch{console.error('LIVE_VERIFICATION_FAILED');process.exitCode=1;}
