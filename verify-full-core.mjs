// Real official-service verification in one clearly marked private test project.
// No model/provider configuration is changed; credentials never enter reports.
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {openStore} from './store.mjs';
import {createBackend} from './backend.mjs';
import {createOfficialCore} from './official-core.mjs';
const store=await openStore(fileURLToPath(new URL('./data/',import.meta.url)));
const reportPath=new URL('./verification/full-core-live.json',import.meta.url);
const report={startedAt:new Date().toISOString(),runId:'fullcore-'+Date.now(),stages:{},samples:[]};
let diagnostic=[];
async function persist(){await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');}
function emit(stage,detail){console.log(JSON.stringify({stage,...detail}));}
try{
 const backend=createBackend({...store});const catalog=await backend.catalog();
 const team=catalog.teams.find(t=>t.id===store.getSettings().defaultTeamId)??catalog.teams[0];if(!team)throw Error('NO_TEAM');
 const created=await backend.handle('/api/memories',{teamId:team.id,name:'[验证] 腾讯完整链路 '+report.runId,description:'本任务专用完整核心验收，合成案例；不使用训练历史。'});
 report.project={id:created.memory.id,teamId:team.id,userId:catalog.user.id,name:created.memory.name};
 const settings=store.getSettings();
 const getCredential=async()=>{const s=store.getSettings();const key=s.userKeyFile?(await readFile(s.userKeyFile,'utf8')).trim():s.userKey;return{apiKey:key,userKey:key};};
 const checkedFetch=async(url,options)=>{const response=await fetch(url,options);try{const e=await response.clone().json();if(e.code!==0)diagnostic.push({path:new URL(url).pathname,http:response.status,code:e.code,message:String(e.message??'').replace(/\b(?:sk-[\w-]{8,}|Bearer\s+\S+)/gi,'[REDACTED]').slice(0,240)});}catch{}return response;};
 const core=createOfficialCore({baseURL:settings.coreURL,panelURL:settings.panelURL,tenant:{team_id:team.id,agent_id:created.memory.id,user_id:catalog.user.id},sessionId:report.runId,getCredential,fetch:checkedFetch});
 const user='我们完成了一个跨平台Node.js状态写入修复，请保留这个可复用经验：'+report.runId+'。Windows/Linux读取状态文件时不能读到半截JSON。正确方案是在同目录创建唯一临时文件，写完并fsync，关闭句柄后rename原子发布；Windows发生EPERM/EBUSY只做有界退避重试。用故障注入和并发读写确认旧文件或新文件始终可解析。不要先删除旧文件。';
 const assistant='已验证解决流程 '+report.runId+'：同目录独占创建临时文件（wx），写入UTF-8 JSON并sync，关闭后rename。异常清理只删除本次临时文件。读者直接读正式路径，不看临时路径；文件不存在时使用明确初始化状态。Windows EPERM/EBUSY最多5次退避重试，每次确保句柄已关闭；Linux也使用同目录以保持同一文件系统。验证包括10个并发写者、100个读者、写入中途异常、Unicode内容、大对象、重启后可解析。不能用先删除旧文件再rename代替原子替换。';
 const now=new Date().toISOString();
 const raw=await core.request('memory_add',{messages:[{role:'user',content:user,timestamp:now,recorded_at:now},{role:'assistant',content:assistant,timestamp:now,recorded_at:now}]});
 report.stages.raw={accepted:raw.accepted_ids?.length??0,ids:raw.accepted_ids};await persist();emit('raw',report.stages.raw);
 const messages=[{role:'user',content:user,timestamp:Date.now()}];
 const steps=[['read','Inspect the status persistence implementation and its file lifecycle.','Confirmed the bug: writers truncate the destination before completing JSON.'],['write','Prepare an exclusive temporary file in the same directory; write all bytes and sync.','Patch prepared; original destination is retained until rename.'],['edit','Close the temporary descriptor before atomic replacement, including error handling.','All file handles close in finally; only the owned temporary file is cleaned.'],['pwsh','Run a bounded concurrent reader/writer scenario with JSON.parse on every observed snapshot.','100 readers and 10 writers completed; no partial JSON observed.'],['pwsh','Inject an exception halfway through temporary-file writing.','The original destination remains parseable after the injected failure.'],['pwsh','Verify Windows EPERM and EBUSY bounded retry with descriptors closed.','Retries are limited to 5 and only retry recognized transient errors.'],['pwsh','Verify POSIX same-directory rename and replacement behavior.','Readers observe either the previous complete JSON or the next complete JSON.'],['pwsh','Exercise Unicode strings and a 1MiB state document.','Round-trip data matches; encoding remains UTF-8.'],['pwsh','Restart the writer after a simulated interrupted run; inspect destination and orphan temporary file.','Destination loads successfully; orphan cleanup uses only the application-owned naming pattern.'],['pwsh','Run the full state persistence regression checks and summarize the reusable fix.','All checks passed. Prefer atomic same-directory publication; never delete the destination first.']];
 for(let i=0;i<steps.length;i++){const [name,arg,result]=steps[i];messages.push({role:'tool_call',tool_call_id:'verify-'+i,tool_name:name,content:JSON.stringify({verificationStep:arg}),timestamp:Date.now()},{role:'tool_result',tool_call_id:'verify-'+i,tool_name:name,content:result,timestamp:Date.now()});}
 messages.push({role:'assistant',content:assistant,timestamp:Date.now()});
 const skill=await core.request('skill_conversation_add',{messages});report.stages.skillIngest=skill;await persist();emit('skill-ingest',{status:skill.status,taskId:skill.archived?.task_id});
 const deadline=Date.now()+12*60*1000;
 while(Date.now()<deadline){
  const result=await Promise.allSettled([core.request('atomic_query',{limit:100}),core.request('scenario_ls',{}),core.request('core_read',{}),core.request('skill_list',{pagination:{limit:100,offset:0}}),core.request('pipeline_status',{})]);
  const values=result.map(x=>x.status==='fulfilled'?x.value:null);
  const [atomic,scenarios,profile,skills,pipeline]=values;
  const sample={at:new Date().toISOString(),atomic:atomic?.total??null,scenes:scenarios?.total??null,profile:typeof profile?.content==='string'&&profile.content.length>0,skills:skills?.total??null,pipeline:pipeline?Object.fromEntries(['l1','l2','l3'].map(k=>[k,{queued:pipeline[k]?.queued,running:pipeline[k]?.running}])):null};
  report.samples.push(sample);report.diagnostics=diagnostic;report.products={atomicIds:atomic?.items?.map(x=>x.id)??[],scenePaths:scenarios?.entries?.map(x=>x.path)??[],coreVersion:profile?.version??null,skillIds:skills?.items?.map(x=>x.skill_id)??[]};
  if((skills?.items??[]).length){const s=skills.items[0];const body=await core.request('skill_get',{skill_id:s.skill_id,version:s.version,include_content:true,include_manifest:true});report.stages.skillReadback={id:body.skill_id,version:body.version,name:body.name,contentChars:body.content?.length??0,resourceCount:body.manifest?.length??0};}
  if((atomic?.items??[]).length){const hit=await core.request('atomic_search',{query:report.runId,limit:5});report.stages.atomicRecall={count:hit.items?.length??0,ids:hit.items?.map(x=>x.id)??[]};}
  await persist();emit('products',sample);
  if(sample.atomic>0&&sample.scenes>0&&sample.profile&&sample.skills>0){report.complete=true;break;}
  await new Promise(r=>setTimeout(r,10000));
 }
 report.finishedAt=new Date().toISOString();report.complete=report.complete===true;await persist();emit('finished',{complete:report.complete,report:'verification/full-core-live.json'});
 if(!report.complete)process.exitCode=2;
}catch(e){report.failed={code:e.code??'VERIFICATION_FAILED',diagnostics:diagnostic};await persist();console.log(JSON.stringify({failed:report.failed}));process.exitCode=1;}finally{store.close();}
