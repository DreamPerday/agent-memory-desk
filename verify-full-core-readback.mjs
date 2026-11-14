import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {openStore} from './store.mjs';
import {createOfficialCore} from './official-core.mjs';
const path=new URL('./verification/full-core-live.json',import.meta.url),report=JSON.parse(await readFile(path,'utf8'));
if(!report.runId?.startsWith('fullcore-')||!report.project?.name?.startsWith('[验证] 腾讯完整链路 '))throw Error('VERIFICATION_FIXTURE_REQUIRED');
const store=await openStore(fileURLToPath(new URL('./data/',import.meta.url)));
const errors=[];
try{
 const s=store.getSettings(),p=report.project;
 const core=createOfficialCore({baseURL:s.coreURL,panelURL:s.panelURL,tenant:{team_id:p.teamId,user_id:p.userId,agent_id:p.id},sessionId:report.runId,getCredential:async()=>{const x=store.getSettings(),key=x.userKeyFile?(await readFile(x.userKeyFile,'utf8')).trim():x.userKey;return{apiKey:key,userKey:key};},fetch:async(url,options)=>{const r=await fetch(url,options);try{const j=await r.clone().json();if(j.code!==0)errors.push({path:new URL(url).pathname,code:j.code,message:String(j.message??'').replace(/sk-[\w-]+|Bearer\s+\S+/gi,'[REDACTED]').slice(0,240)});}catch{}return r;}});
 const atomic=await core.request('atomic_query',{limit:100}),scenes=await core.request('scenario_ls',{}),profile=await core.request('core_read',{}),skills=await core.request('skill_list',{pagination:{limit:100,offset:0}}),context=await core.context();
 report.readback={at:new Date().toISOString(),atomic:atomic.total,scenes:scenes.total,coreAvailable:!!profile.content,coreVersion:profile.version,skills:skills.total,contextPartial:context.partial,contextErrors:context.errors,skillCandidates:context.skills?.candidates?.map(c=>({id:c.skill_id,name:c.name,version:c.version}))??[]};
 if(skills.items?.length){
  const summary=skills.items[0];let body=await core.request('skill_get',{skill_id:summary.skill_id,version:summary.version,include_content:true,include_manifest:true});
  report.stages.skillReadback={id:body.skill_id,name:body.name,version:body.version,contentChars:body.content?.length??0,contentSHA256:createHash('sha256').update(body.content??'').digest('hex'),resourceCount:body.manifest?.length??0};
  if(!report.stages.skillResourceRoundtrip){
   const relative='references/memory-desk-verification.txt',content='Synthetic verification resource '+report.runId+'\n';
   const updated=await core.request('skill_files_write',{skill_id:body.skill_id,expected_version:body.version,files:[{path:relative,content,encoding:'utf-8',mime_type:'text/plain'}]});
   const file=await core.request('skill_files_read',{skill_id:body.skill_id,version:updated.version,path:relative});
   const versions=await core.request('skill_versions',{skill_id:body.skill_id,pagination:{limit:100,offset:0}});
   if(file.content!==content||updated.version<=body.version)throw Error('RESOURCE_ROUNDTRIP_FAILED');
   report.stages.skillResourceRoundtrip={id:body.skill_id,previousVersion:body.version,version:updated.version,path:relative,matched:true,versionCount:versions.total};
   report.stages.skillReadback.version=updated.version;
  }
 }
 const recall=await core.request('atomic_search',{query:report.runId,limit:5});report.stages.atomicRecall={count:recall.items?.length??0,ids:recall.items?.map(x=>x.id)??[]};
 report.complete=report.readback.atomic>0&&report.readback.scenes>0&&report.readback.coreAvailable&&report.readback.skills>0&&report.stages.skillResourceRoundtrip?.matched===true;
 report.moduleFixes=[{issue:'Official metadata pagination limit is 100; client requested 200',resolution:'Use 100 for metadata and owner-Skill preflight pages. Prior failed samples and diagnostics retained.'}];
 report.readbackErrors=errors;report.finishedAt=new Date().toISOString();await writeFile(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({projectId:p.id,complete:report.complete,readback:report.readback,resource:report.stages.skillResourceRoundtrip,errors}));if(!report.complete)process.exitCode=2;
}catch(e){report.readbackFailed={code:e.code??e.message,errors};await writeFile(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({failed:report.readbackFailed}));process.exitCode=1;}finally{store.close();}
