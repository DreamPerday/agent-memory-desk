// Read-only integration proof: no text, aliases or credentials are saved in reports.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {resolve,join} from 'node:path';
const root=resolve(new URL('..',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
const url='http://127.0.0.1:8436';
const bootstrap=await fetch(url+'/api/bootstrap'),boot=await bootstrap.json();assert.equal(boot.version,'2.0.2');
const cookie=bootstrap.headers.get('set-cookie').split(';')[0];
const binding=boot.bindings.find(b=>b.enabled&&b.sessionId==='session-40ec3ced-da22-4dba-be99-a1051f2650ee');assert(binding);
const settings=JSON.parse(await readFile(new URL('../data/connector.json',import.meta.url),'utf8'));
const token=(await readFile(settings.tokenFile,'utf8')).trim();
async function official(operation,input={}){
 const r=await fetch(url+'/bridge/official',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({bindingId:binding.id,generation:binding.generation,operation,input})});
 const result=await r.json();assert(r.ok&&result.ok===true,operation+' failed: '+(result.error?.code??r.status));return result.result;
}
const context=await official('context');assert.equal(context.partial,false);assert(context.core?.content?.length>0);assert(context.scenarios.entries.length>0);
const scene=await official('scenario_read',{path:context.scenarios.entries[0].path});assert(scene.content.length>0);
const recall=await official('project_recall',{query:'borrowed chat-memory project_recall',limit:3});assert(recall.ok);
const skill=await official('skill_get',{skill_id:'skl-KlIuACFWma4E',include_content:true,include_manifest:true});assert(skill.content.length>0);
const newSkill=await official('skill_get',{skill_id:'skl-G63bsLtpI5MN',include_content:false,include_manifest:true});
const member=boot.bindings.find(b=>b.enabled&&b.sessionId==='018ead50-ab8e-42ee-80f2-b49d558d24e1');assert(member);
const ledger=new DatabaseSync(join(settings.ledgerDir,member.generation+'.full-v2.sqlite'),{readOnly:true});
const receipts=ledger.prepare('SELECT pipeline,status,count,receipt FROM outbox').all();ledger.close();
const matched=receipts.some(r=>r.pipeline==='skill'&&r.status==='succeeded'&&JSON.parse(r.receipt??'{}').task_id===newSkill.task_id);
assert(matched,'Fresh official Skill must link to the real member archive receipt');
const login=await fetch(url+'/api/panel-session',{method:'POST',headers:{'content-type':'application/json',cookie,'x-memory-csrf':boot.csrf,origin:url},body:'{}'});
assert(login.ok);const session=await login.json();assert(session.ok&&session.auth.user.user_id===binding.userId);
const headers={'content-type':'application/json',cookie,'x-tdai-service-id':'default','x-tdai-user-key':session.auth.user_key};
const auth=await fetch(url+'/api/v1/meta/auth/verify',{method:'POST',headers,body:JSON.stringify({user_key:session.auth.user_key})});const verified=await auth.json();assert(auth.ok&&verified.code===0&&verified.data.valid===true);
const unauthorized=await fetch(url+'/api/v1/meta/auth/verify',{method:'POST',headers:{...headers,cookie:''},body:JSON.stringify({user_key:session.auth.user_key})});assert.equal(unauthorized.status,401);
const page=await fetch(url),html=await page.text();assert(page.ok);const assets=[...html.matchAll(/src="([^"]+\.js)"/g)].map(m=>m[1]);assert(assets.length);
for(const asset of assets)assert((await fetch(url+asset)).ok);
const report={at:new Date().toISOString(),version:boot.version,main:{bindingId:binding.id,project:binding.agentId,status:binding.status.phase,error:binding.status.error,nextSeq:binding.status.nextSeq},nativeSkill:{name:'tencent-pig-literature-breakthrough-review-c6bd2bac',id:skill.skill_id,version:skill.version,contentChars:skill.content.length,contentSHA256:createHash('sha256').update(skill.content).digest('hex'),leadNativeLoad:'Observed successful skill tool call in this session',memberProof:'native-teammate-skill-proof.json'},layeredContext:{partial:context.partial,coreChars:context.core.content.length,sceneCount:context.scenarios.entries.length,sceneBodyChars:scene.content.length,borrowedSources:context.borrowed.length,recallOK:recall.ok},memberIngest:{sessionId:member.sessionId,project:member.agentId,parentBindingId:member.parentBindingId,acceptedMemoryMessages:receipts.filter(r=>r.pipeline==='memory'&&r.status==='succeeded').reduce((n,r)=>n+r.count,0),acceptedSkillMessages:receipts.filter(r=>r.pipeline==='skill'&&r.status==='succeeded').reduce((n,r)=>n+r.count,0),newOfficialSkill:{id:newSkill.skill_id,name:newSkill.name,version:newSkill.version,taskId:newSkill.task_id,matchedRealMemberArchiveReceipt:matched}},officialUI:{staticBundles:assets.length,localLogin:true,opaqueAliasVerified:true,aliasWithoutCookieRejected:true,visualClickVerification:false}};
await writeFile(new URL('runtime-live-2.0.2.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
