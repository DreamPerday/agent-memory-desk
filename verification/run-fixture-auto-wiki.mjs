// Real, project-scoped validation against the dedicated pre-existing synthetic fixture.
// It creates a new private Wiki only in the fixture's official team; it does not
// connect or modify any production conversation binding. No credentials/content logged.
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {openStore} from '../store.mjs';
import {createBackend} from '../backend.mjs';
import {createAutoWikiRuntime} from '../auto-wiki-runtime.mjs';
import {createAutoWikiTransport} from '../auto-wiki-transport.mjs';
const root=fileURLToPath(new URL('..',import.meta.url)),proofDir=process.argv.includes('--resume-reconciled')?join(root,'verification','auto-wiki-fixture-cc4c42ca-ad66-422f-ae3c-a8e9ac4846d6'):join(root,'verification','auto-wiki-fixture-'+randomUUID());
if(!process.argv.includes('--resume-reconciled'))await mkdir(proofDir,{recursive:false});
const real=await openStore(join(root,'data'));
const binding={id:'bind-fixture',generation:'fixture',enabled:true,teamId:'team-og77zq07cr',agentId:'agt-p4uy4pyyls',userId:'usr-og77rn8p3s',sessionId:'session-fixture-wiki'};
const store={...real,dir:proofDir,getBindings:()=>[binding],getSessions:()=>[],mutateBinding:async()=>{throw Error('UNSUPPORTED');}};
const backend=createBackend({...store});const runtime=createAutoWikiRuntime({store,backend,intervalMs:1000});
const evidence={fixtureAgent:binding.agentId,sharedOfficialTeam:true,productionSessionConnected:false,startedAt:new Date().toISOString(),samples:[]};
try{
 if(process.argv.includes('--incremental')||process.argv.includes('--incremental-violet')){
  const violet=process.argv.includes('--incremental-violet');
  const base={bindingId:binding.id,generation:binding.generation};
  const listing=await backend.bridgeOfficial({...base,operation:'scenario_ls',input:{}});
  if(!Array.isArray(listing.entries)||listing.entries.length!==1)throw Error('FIXTURE_SCENE_MISMATCH');
  const path=listing.entries[0].path,previous=await backend.bridgeOfficial({...base,operation:'scenario_read',input:{path}});
  if(typeof previous.content!=='string'||previous.content.includes(violet?'紫罗兰回执':'AUTO_WIKI_INCREMENTAL_TEST'))throw Error('FIXTURE_ALREADY_MODIFIED');
  await writeFile(join(proofDir,violet?'fixture-scene-before-violet.md':'fixture-scene-before-incremental.md'),previous.content,{flag:'wx'});
  const body=previous.content.replace(/^-----META-START-----\n[\s\S]*?\n-----META-END-----\n?\n?/,'');
  const addition=violet?'\n\n## 紫罗兰回执：原子发布后的恢复审计（合成示例）\n\n在 Node.js 跨平台原子 JSON 发布流程中，紫罗兰回执要求分三步：先计算临时文件 SHA256，再执行 rename 原子替换，最后重新读取目标文件校验同一摘要。若最后一步失败则停止发布并保留临时文件，不能推断写入成功。该示例专供自动 Wiki 增量测试。':'\n\n## AUTO_WIKI_INCREMENTAL_TEST\n\n这是专用合成项目的自动 Wiki 增量验证内容。';
  await backend.bridgeOfficial({...base,operation:'scenario_write',input:{path,content:body+addition}});
  evidence.syntheticSceneAdded=true;
 }
 const deadline=Date.now()+6*60*1000;
 while(Date.now()<deadline){
  await runtime.tick();const state=runtime.status()[0]??{state:'not-started'};
  if(evidence.samples.at(-1)?.state!==state.state||evidence.samples.at(-1)?.error!==state.error){evidence.samples.push({at:new Date().toISOString(),...state});console.log(JSON.stringify(evidence.samples.at(-1)));}
  if(state.state==='attention'||state.state==='unknown'||state.state==='generation_failed'||state.state==='generation_unconfirmed')break;
  if(state.state==='ready'&&state.wikiId){
   const t=createAutoWikiTransport({store,backend}).bind(binding.id,binding.generation);
   const detail=await t.get(state.wikiId),pages=await t.pageList(state.wikiId),raw=await t.rawList(state.wikiId);
   if(!Array.isArray(pages?.items)||!pages.items.length)throw Error('NO_PAGES');
   const page=pages.items.find(p=>typeof p.path==='string'&&p.path.length>0);if(!page)throw Error('NO_PAGE_PATH');
   const content=await backend.bridgeOfficial({bindingId:binding.id,generation:binding.generation,operation:'wiki_read',input:{wiki_id:state.wikiId,path:page.path}});
   const text=JSON.stringify(content);if(text.length<30)throw Error('EMPTY_PAGE');
   const before=raw.items.length;await runtime.tick();const after=(await t.rawList(state.wikiId)).items.length;
   evidence.readback={status:detail.status,version:detail.version,pageCount:detail.page_count,listedPages:pages.items.length,firstPagePath:page.path,readbackSHA256:createHash('sha256').update(text).digest('hex'),readbackChars:text.length,rawFilesBefore:before,rawFilesAfter:after,duplicateFree:before===after};
   break;
  }
  await new Promise(r=>setTimeout(r,5000));
 }
} catch(e){evidence.error=typeof e?.code==='string'?e.code:'TEST_FAILED';console.log(JSON.stringify({error:evidence.error}));}
finally{await runtime.close();real.close();evidence.finishedAt=new Date().toISOString();await writeFile(join(proofDir,process.argv.includes('--incremental-violet')?'evidence-incremental-violet.json':process.argv.includes('--incremental')?'evidence-incremental-v2.json':process.argv.includes('--resume-reconciled')?'evidence-resume.json':'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({evidenceDir:proofDir,result:evidence.readback?'readback-verified':'not-verified',error:evidence.error??null}));}
