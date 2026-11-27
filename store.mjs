import {DatabaseSync} from 'node:sqlite';
import {mkdir,readFile,writeFile,lstat,chmod} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
const idRE=/^(?:session-[A-Za-z0-9_-]{1,160}|[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})$/;
const safeId=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(s);
export const fail=(code,message=code)=>Object.assign(new Error(message),{code});
export async function openStore(dataDir){
 const dir=resolve(dataDir);await mkdir(dir,{recursive:true,mode:0o700});
 if((await lstat(dir)).isSymbolicLink())throw fail('INVALID_DATA_DIR');
 if(process.platform!=='win32')await chmod(dir,0o700);
 const db=new DatabaseSync(join(dir,'memory-desk.sqlite'));db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=1000;CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;');
 const get=k=>{const r=db.prepare('SELECT v FROM config WHERE k=?').get(k);return r?JSON.parse(r.v):null;};
 const put=(k,v)=>db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,JSON.stringify(v));
 let settings=get('settings')??{coreURL:'http://127.0.0.1:8420',proxyURL:'http://127.0.0.1:8096',panelURL:'http://127.0.0.1:8125',defaultTeamId:'',agentSelection:true,autoJoinMembers:true};
 let sessions=[],lastSeen=null;
 const bindings=()=>db.prepare('SELECT v FROM bindings ORDER BY rowid').all().map(r=>JSON.parse(r.v));
 const saveBinding=b=>{db.prepare('INSERT INTO bindings(id,v) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET v=excluded.v').run(b.id,JSON.stringify(b));return structuredClone(b);};
 let bridgeToken;
 const tokenPath=join(dir,'bridge-token');
 try{bridgeToken=(await readFile(tokenPath,'utf8')).trim();}catch(e){if(e.code!=='ENOENT')throw e;bridgeToken=randomBytes(32).toString('hex');await writeFile(tokenPath,bridgeToken+'\n',{mode:0o600,flag:'wx'});}
 if(!/^[a-f0-9]{64}$/.test(bridgeToken))throw fail('INVALID_BRIDGE_TOKEN');
 const api={dir,tokenPath,bridgeToken,getSettings:()=>structuredClone(settings),getBindings:bindings,getSessions:()=>structuredClone(sessions),getMemoryOptOut:()=>structuredClone(get('memoryOptOut')??[]),async setMemoryOptOut(sessionId,optedOut){if(typeof sessionId!=='string'||!idRE.test(sessionId))throw fail('INVALID_INPUT');if(typeof optedOut!=='boolean')throw fail('INVALID_INPUT');const current=new Set(get('memoryOptOut')??[]);if(optedOut)current.add(sessionId);else current.delete(sessionId);put('memoryOptOut',[...current]);return {ok:true,sessionId,optedOut};},connectorStatus:()=>({online:!!lastSeen&&Date.now()-lastSeen<30000,lastSeen:lastSeen?new Date(lastSeen).toISOString():null}),
  async saveSettings(patch){
   settings={...settings,...patch};
   if(Object.hasOwn(patch,'userKey')){if(patch.userKey){await writeFile(join(dir,'user-key'),patch.userKey,{mode:0o600});settings.userKeyFile=join(dir,'user-key');}delete settings.userKey;}
   put('settings',settings);return api.getSettings();
  },
  // A conversation-level opt-out. Deliberately narrow: it records the decision, suspends
  // that conversation's own binding, and excludes it from member auto-join. It does not
  // disable the feature globally, delete the project, or affect other conversations.
  //
  // Reversal must restore what opting out suspended, otherwise the user is left with no
  // memory and no explanation — the exact defect this version fixes. The binding is
  // re-enabled rather than recreated, so its generation (and therefore the official-side
  // session identity and the local ledger) stays the same.
  async optOutSession(input){
   const sessionId=input?.sessionId;
   if(typeof sessionId!=='string'||!idRE.test(sessionId))throw fail('INVALID_INPUT');
   if(typeof input?.optOut!=='boolean')throw fail('INVALID_INPUT');
   const optOut=input.optOut;
   await api.setMemoryOptOut(sessionId,optOut);

   const active=bindings().find(b=>b.enabled===true&&b.sessionId===sessionId);
   // The suspended binding this feature created; it carries optedOutAt for that reason.
   const suspended=bindings().filter(b=>b.sessionId===sessionId&&b.enabled!==true&&b.optedOutAt).sort((a,b)=>String(b.optedOutAt).localeCompare(String(a.optedOutAt)))[0];
   let restored=null,disconnected=null;

   if(optOut){
    put('memberExclusions',[...new Set([...(get('memberExclusions')??[]),sessionId])]);
    if(active){
     disconnected=saveBinding({...active,enabled:false,disconnectedAt:new Date().toISOString(),optedOutAt:new Date().toISOString()});
    }
   }else{
    put('memberExclusions',(get('memberExclusions')??[]).filter(id=>id!==sessionId));
    // Nothing else may be active for this conversation: one DSH session has one binding.
    if(!active&&suspended){
     const {disconnectedAt,optedOutAt,...rest}=suspended;
     restored=saveBinding({...rest,enabled:true,reconnectedAt:new Date().toISOString()});
    }
   }
   return {ok:true,sessionId,optedOut:optOut,disconnected:!!disconnected,restored:restored?restored.id:null};
  },
  async mutateBinding(op,input){
   if(input?.bindingGrant!==true)throw fail('USER_ACTION_REQUIRED');
   if(op==='disconnect'){
    const b=bindings().find(b=>b.id===input.id);if(!b)throw fail('BINDING_NOT_FOUND','没有找到该连接。');
    put('memberExclusions',[...new Set([...(get('memberExclusions')??[]),b.sessionId])]);
    const revoked=saveBinding({...b,enabled:false,disconnectedAt:new Date().toISOString()});
    const revokedIds=new Set([b.id]);
    for(let depth=0;depth<8;depth++)for(const child of bindings())if(child.enabled&&revokedIds.has(child.parentBindingId)){saveBinding({...child,enabled:false,disconnectedAt:new Date().toISOString()});revokedIds.add(child.id);}
    return revoked;
   }
   if(op!=='connect'||!idRE.test(input.sessionId)||!safeId(input.agentId)||!safeId(input.teamId)||!safeId(input.userId))throw fail('INVALID_BINDING');
   if(!api.connectorStatus().online)throw fail('CONNECTOR_OFFLINE','请先启动 DSH 连接组件。');
   const s=sessions.find(s=>s.id===input.sessionId&&s.eligible===true);if(!s)throw fail('SESSION_NOT_ELIGIBLE','请在 DSH 中打开可连接的根对话。');
   // An explicit connect clears this conversation's opt-out: the user changed their mind.
   put('memoryOptOut',(get('memoryOptOut')??[]).filter(id=>id!==input.sessionId));
   const parent=s.parentSessionId&&bindings().find(b=>b.enabled&&b.sessionId===s.parentSessionId);
   if(parent&&(parent.agentId!==input.agentId||parent.teamId!==input.teamId))throw fail('MEMBER_PROJECT_LOCKED','团队成员应跟随主对话的项目。');
   const previous=bindings().find(b=>b.enabled&&b.sessionId===input.sessionId);
   if(previous&&previous.agentId===input.agentId&&previous.teamId===input.teamId&&previous.userId===input.userId)return previous;
   if(previous)throw fail('ALREADY_CONNECTED','请先断开原记忆库，再连接新记忆库。');
   const b={id:'bind-'+randomUUID(),generation:randomBytes(16).toString('hex'),sessionId:input.sessionId,agentId:input.agentId,teamId:input.teamId,userId:input.userId,enabled:true,...parent?{parentBindingId:parent.id}:{},createdAt:new Date().toISOString(),status:{phase:'waiting',confirmed:0,pending:false,buckets:[]}};
   put('memberExclusions',(get('memberExclusions')??[]).filter(id=>id!==input.sessionId));
   return saveBinding(b);
  },
  // A binding owned by a remote client rather than a DSH conversation. Remote clients
  // have no reported session, so the eligibility checks used by 'connect' cannot apply;
  // this creates an explicit remote binding instead. It carries remote:true so the
  // connector's session reconciliation leaves it alone, and it is idempotent per
  // project so repeated creates do not pile up bindings.
  async createRemoteBinding(input){
   if(!safeId(input?.agentId)||!safeId(input?.teamId)||!safeId(input?.userId))throw fail('INVALID_BINDING');
   const existing=bindings().find(b=>b.enabled===true&&b.remote===true&&b.agentId===input.agentId&&b.teamId===input.teamId&&b.userId===input.userId);
   if(existing)return existing;
   const b={id:'bind-'+randomUUID(),generation:randomBytes(16).toString('hex'),
    sessionId:'session-mcp-remote-'+randomUUID(),agentId:input.agentId,teamId:input.teamId,userId:input.userId,
    enabled:true,remote:true,title:typeof input.name==='string'?input.name.slice(0,200):null,
    createdAt:new Date().toISOString(),status:{phase:'ready',confirmed:0,pending:false,buckets:[]}};
   return saveBinding(b);
  },
  poll(input){
   if(input?.connectorId!=='dsh-local'||!Array.isArray(input.sessions)||input.sessions.length>1000||!Array.isArray(input.statuses)||input.statuses.length>1000)throw fail('INVALID_BRIDGE_MESSAGE');
   sessions=input.sessions.filter(s=>idRE.test(s.id)).map(s=>({id:s.id,title:String(s.title??s.id).slice(0,200),cwd:String(s.cwd??'').slice(0,1000),provider:String(s.provider??'').slice(0,128),model:String(s.model??'').slice(0,128),live:s.live===true,eligible:s.eligible===true,parentSessionId:idRE.test(s.parentSessionId??'')?s.parentSessionId:null,memberName:typeof s.memberName==='string'?s.memberName.slice(0,120):null}));
   lastSeen=Date.now();
   for(const item of input.statuses){
    const b=bindings().find(b=>b.enabled&&b.id===item.bindingId&&b.generation===item.generation);if(!b)continue;
    const s=item.status??{};
    if(!['waiting','ready','syncing','pending-review','attention','offline','disconnected'].includes(s.phase))continue;
    const safe={phase:s.phase,confirmed:Number.isSafeInteger(s.confirmed)&&s.confirmed>=0?s.confirmed:0,pending:s.pending===true,buckets:Array.isArray(s.buckets)?s.buckets.filter(x=>/^gpt-memory-v1-[a-f0-9]{64}$/.test(x)).slice(0,2001):[],activationSeq:Number.isSafeInteger(s.activationSeq)?s.activationSeq:null,nextSeq:Number.isSafeInteger(s.nextSeq)?s.nextSeq:null,lastSync:typeof s.lastSync==='string'?s.lastSync:null,error:typeof s.error==='string'&&/^[A-Z_]{1,48}$/.test(s.error)?s.error:null,provider:String(s.provider??'').slice(0,128),model:String(s.model??'').slice(0,128),recallOk:s.recallOk===true,toolRegistered:s.toolRegistered===true,skippedTurns:Number.isSafeInteger(s.skippedTurns)?s.skippedTurns:0};
    if(s.pipelineVersion===2)safe.pipelineVersion=2;
     if(['native','proxy'].includes(s.sourceOwner))safe.sourceOwner=s.sourceOwner;
     if(s.diagnosis&&typeof s.diagnosis==='object'&&s.diagnosis!==null){
      const d=s.diagnosis,shapes=v=>Array.isArray(v)?v.slice(0,3).map(x=>({seq:Number.isSafeInteger(x?.seq)?x.seq:null,type:typeof x?.type==='string'?x.type.slice(0,64):null,op:typeof x?.op==='string'?x.op.slice(0,32):null})):[];
      safe.diagnosis={code:typeof d.code==='string'&&/^[A-Z_]{1,48}$/.test(d.code)?d.code:null,start:Number.isSafeInteger(d.start)?d.start:null,count:Number.isSafeInteger(d.count)?d.count:null,first:shapes(d.first),headerKeys:Array.isArray(d.headerKeys)?d.headerKeys.slice(0,24).map(k=>String(k).slice(0,64)):[]};
     }
     if(s.pipelines&&typeof s.pipelines==='object'){
      safe.pipelines={};
      for(const name of ['raw','memory','skill']){
       const p=s.pipelines[name];if(!p||!['not-enabled','queued','running','succeeded','failed'].includes(p.state))continue;
       const text=v=>typeof v==='string'?v.replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{20,})\b/g,'[REDACTED]').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,600):undefined;
       safe.pipelines[name]={state:p.state,...p.enabled===false?{enabled:false}:{},...text(p.error)?{error:text(p.error)}:{},...text(p.detail)?{detail:text(p.detail)}:{},...typeof p.updatedAt==='string'&&Number.isFinite(Date.parse(p.updatedAt))?{updatedAt:p.updatedAt}:{}};
      }
     }
     const meta=sessions.find(x=>x.id===b.sessionId);
     saveBinding({...b,...meta?{title:meta.title,memberName:meta.memberName,parentSessionId:meta.parentSessionId}:{},status:safe});
   }
   // Runtime ancestry is supplied only by the locally paired DSH connector.
   // Members get their own ledger while sharing one human-facing project.
   if(settings.autoJoinMembers!==false){
    for(let depth=0;depth<8;depth++){
     let added=false;
     for(const s of sessions){
      if(!s.eligible||!s.parentSessionId||(get('memberExclusions')??[]).includes(s.id)||(get('memoryOptOut')??[]).includes(s.parentSessionId)||bindings().some(b=>b.enabled&&b.sessionId===s.id))continue;
      const parent=bindings().find(b=>b.enabled&&b.sessionId===s.parentSessionId);if(!parent)continue;
      saveBinding({id:'bind-'+randomUUID(),generation:randomBytes(16).toString('hex'),sessionId:s.id,title:s.title,memberName:s.memberName,parentSessionId:s.parentSessionId,agentId:parent.agentId,teamId:parent.teamId,userId:parent.userId,enabled:true,parentBindingId:parent.id,createdAt:new Date().toISOString(),status:{phase:'waiting',confirmed:0,pending:false,buckets:[]}});added=true;
     }
     if(!added)break;
    }
   }
   // The connector needs the opt-out list to render refusing tools for a root
   // conversation the user deliberately kept out of project memory.
   return {ok:true,bindings:bindings().filter(b=>b.enabled),optOut:get('memoryOptOut')??[]};
  },
  async migrateLegacy({runtimeDir}){
   if(get('legacyMigrated'))return;
   const tenant=JSON.parse(await readFile(join(runtimeDir,'.tenant.json'),'utf8'));
   const state=JSON.parse(await readFile(join(runtimeDir,'.gpt-memory-state','status.json'),'utf8'));
   if(state.sessionId!=='session-8067beb7-aeae-4f89-b498-a1dc15ebb766'||!safeId(tenant.user_id)||!safeId(tenant.agent_id)||!safeId(tenant.team_id))throw fail('INVALID_LEGACY_STATE');
   await api.saveSettings({userKeyFile:join(runtimeDir,'.user-key'),defaultTeamId:tenant.team_id,defaultAgentId:tenant.agent_id,projectAliases:{[tenant.agent_id]:'养猪研发'}});
   saveBinding({id:'legacy-script-training',generation:'legacy-v1',sessionId:state.sessionId,agentId:tenant.agent_id,teamId:tenant.team_id,userId:tenant.user_id,enabled:true,legacy:true,createdAt:new Date().toISOString(),status:{...state.engine,phase:'waiting'}});
   put('legacyMigrated',true);
  },
  close:()=>db.close()
 };
 return api;
}
