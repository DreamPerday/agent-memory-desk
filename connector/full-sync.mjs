// Node 24, original durable DSH events -> official Memory and Skill ingest.
// No network discovery, credentials, model bridge, or Tencent extraction logic.
// An ambiguous write is never resent. This is NOT an exactly-once guarantee.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ZERO = '0'.repeat(64), MAX_EVENTS = 200_000, MAX_BYTES = 128 * 1024 * 1024;
const MAX_TURN_MESSAGES = 50_000, MAX_OPERATIONS = 50_000, TIMEOUT_MS = 30_000;
const uint = n => Number.isSafeInteger(n) && n >= 0;
const idOK = id => typeof id === 'string' && /^(?:session-[A-Za-z0-9_-]{1,160}|[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12})$/.test(id) && id.trim() === id;
const routeOK = s => typeof s === 'string' && s.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(s) && s.trim() === s;
const proxyProvidersOK = values => Array.isArray(values) && values.length <= 128 && Array.from(values).every(routeOK) && new Set(values).size === values.length;
const remoteIdOK = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(s) && s.trim() === s;
const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const CODES = new Set(['CONFIG_INVALID','BINDING_CONFLICT','SOURCE_INVALID','SOURCE_CHANGED','STATE_INVALID','STATE_ERROR','BUSY','CAPACITY','ABORTED','SIGNAL_INVALID','CLOSED','UNKNOWN','LOOKUP_CONFLICT','SKILL_UNKNOWN']);
const codeOf = e => [5,6].includes((e?.errcode ?? -1) & 255) ? 'BUSY' : CODES.has(e?.code) ? e.code : 'STATE_ERROR';
function canonical(value, maxBytes = 16 * 1024 * 1024) {
  let nodes = 0, size = 0; const seen = new Set();
  const add = s => { size += Buffer.byteLength(s); if (size > maxBytes) fail('CAPACITY'); return s; };
  function visit(v, depth) {
    if (++nodes > 1_000_000 || depth > 40) fail('CAPACITY');
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v)) return add(JSON.stringify(v));
    if (!v || typeof v !== 'object') fail('SOURCE_INVALID');
    // A repeated reference to an already-finished object is a DAG node, not a cycle;
    // only an object on the current path is a real cycle. Live session events may
    // share sub-objects across fields, so reject cycles only.
    if (seen.has(v)) fail('SOURCE_INVALID');
    seen.add(v); let out;
    if (Array.isArray(v)) {
      const a=[]; for(let i=0;i<v.length;i++){if(!Object.hasOwn(v,i))fail('SOURCE_INVALID');a.push(visit(v[i],depth+1));}
      add('[]'+','.repeat(Math.max(0,v.length-1)));out='['+a.join(',')+']';
    } else {
      if (![Object.prototype,null].includes(Object.getPrototypeOf(v))) fail('SOURCE_INVALID');
      // JSON has no undefined: it drops such properties, so the canonical form must too.
      const keys=Object.keys(v).filter(k=>v[k]!==undefined).sort(), a=keys.map(k=>add(JSON.stringify(k)+':')+visit(v[k],depth+1));
      add('{}'+','.repeat(Math.max(0,keys.length-1)));out='{'+a.join(',')+'}';
    }
    seen.delete(v);return out;
  }
  return visit(value,0);
}
const digest = v => hash(canonical(v));
const chain = (prefix,h) => hash(prefix+':'+h);
function headerDigest(h, config) {
  if (!h || h.version !== 4 || h.id !== config.sessionId || typeof h.isSeeded !== 'boolean' ||
      !uint(h.delegationDepth ?? 0) || h.parentSession !== undefined && (!idOK(h.parentSession) || h.parentSession === h.id) ||
      h.origin !== undefined && h.origin !== 'subagent' || h.parentSessionId != null || h.parentId != null ||
      h.inheritedEventCount !== undefined && (!uint(h.inheritedEventCount) || h.inheritedEventCount > config.activationSeq)) fail('SOURCE_INVALID');
  return hash(canonical(h,64*1024));
}
function timestamp(ms) {
  if (!uint(ms) || ms > 8_640_000_000_000_000) fail('SOURCE_INVALID');
  return new Date(ms).toISOString();
}
function signalCheck(signal) { if(signal!==undefined && !(signal instanceof AbortSignal))fail('SIGNAL_INVALID');if(signal?.aborted)fail('ABORTED'); }
async function call(api,op,input,signal) {
  signalCheck(signal); let timer,abort;
  try {
    return await Promise.race([
      Promise.resolve().then(()=>{signalCheck(signal);return api(op,structuredClone(input),signal);}),
      new Promise((_,reject)=>{const stop=code=>reject(Object.assign(new Error(code),{code}));timer=setTimeout(()=>stop('UNKNOWN'),TIMEOUT_MS);if(signal){abort=()=>stop('ABORTED');signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();}}),
    ]);
  } catch(e) { if(signal?.aborted||e?.code==='ABORTED')fail('ABORTED');fail('UNKNOWN'); }
  finally{clearTimeout(timer);if(abort)signal.removeEventListener('abort',abort);}
}
function open(path,readOnly=false) {
  const db=new DatabaseSync(path,{readOnly,timeout:0});
  try {db.exec('PRAGMA busy_timeout=0');if(!readOnly){db.exec('PRAGMA synchronous=FULL');if(String(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode).toLowerCase()!=='wal'||db.prepare('PRAGMA synchronous').get().synchronous!==2)fail('STATE_ERROR');}return db;}
  catch(e){db.close();throw e;}
}
function transaction(db,fn) {db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out;}catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}}
function alive(pid) {if(!Number.isSafeInteger(pid)||pid<1)fail('STATE_INVALID');try{process.kill(pid,0);return true;}catch(e){if(e?.code==='ESRCH')return false;return true;}}
function acquire(db) {
  const token=randomUUID();
  transaction(db,()=>{const old=db.prepare('SELECT pid FROM writer WHERE singleton=1').get();if(old&&alive(old.pid))fail('BUSY');db.prepare('INSERT INTO writer VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET pid=excluded.pid,token=excluded.token').run(process.pid,token);});
  // A durable PID/token claim, not a timed lease. A live owner cannot be stolen.
  // SQLite write transactions end before every await. A dead PID can be reclaimed
  // under BEGIN IMMEDIATE; a reused/permission-hidden PID conservatively stays busy.
  return ()=>transaction(db,()=>{db.prepare('DELETE FROM writer WHERE singleton=1 AND token=?').run(token);});
}
function configEqual(a,b){return canonical(a)===canonical(b);}
function load(db){const row=db.prepare('SELECT payload FROM full_state WHERE singleton=1').get();if(!row)return null;let s;try{s=JSON.parse(row.payload);}catch{fail('STATE_INVALID');}if(s?.version!==2||!uint(s.nextSeq)||!/^([a-f0-9]{64})$/.test(s.prefixHash)||!uint(s.skippedTurns)||!uint(s.redactedMessages)||s.proxySkippedTurns!==undefined&&!uint(s.proxySkippedTurns)||s.config?.proxyOwnedProviders!==undefined&&!proxyProvidersOK(s.config.proxyOwnedProviders))fail('STATE_INVALID');return s;}
const save=(db,s)=>db.prepare('UPDATE full_state SET payload=? WHERE singleton=1').run(JSON.stringify(s));

// Redact credential-shaped material without adding transport envelopes to prose.
// This is a best-effort heuristic, not a complete secret detector.
function redact(text) {
  return text.replace(/-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?(?:-----END(?: [A-Z0-9]+)* PRIVATE KEY-----|$)/g,'[REDACTED PRIVATE KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi,'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|github_pat_[A-Za-z0-9_]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16})\b/g,'[REDACTED]')
    .replace(/((?:\b(?:api[\s_-]*key|access[\s_-]*token|refresh[\s_-]*token|secret(?:[\s_-]*(?:key|token))?|password|passwd|pwd|authorization|x-tdai-user-key)\b|密码|口令|密钥|秘钥|令牌)["'`\s]*(?:[:=：]|\bis\b|是为?)[\s"'`]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`,;，；}\])]+)/gi,'$1[REDACTED]');
}
function textOf(content) {if(!Array.isArray(content))return '';const texts=[];for(const b of content){if(b?.type==='text'){if(typeof b.text!=='string')fail('SOURCE_INVALID');texts.push(b.text);}}return texts.join('');}
function split(text,max=8192) {const out=[];let start=0;while(start<text.length){let end=Math.min(start+max,text.length);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1])&&/[\uDC00-\uDFFF]/.test(text[end]))end--;out.push(text.slice(start,end));start=end;}return out;}
// Committed session events expose surfaceOp either as a bare string or as
// {op,startSeq?,endSeq?}; both forms are the same surface declaration.
const opOf=e=>typeof e?.surfaceOp==='string'?e.surfaceOp:e?.surfaceOp?.op;
const ownAppend=e=>opOf(e)==='append'&&e.sourceEventSeqs===undefined;
// Tool ids may carry an upstream suffix such as "call_<hex>|fc"; the vertical bar
// is reserved elsewhere (queue keys), but here the id only labels a Skill message.
const safeTool=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\x00-\x1f\x7f]/.test(s);
function foldTurn(events,start,end,proxyOwnedProviders=[]) {
  const turn=events[start].data.turn;if(!uint(turn))fail('SOURCE_INVALID');
  const raw=[],skill=[],rawSources=[],skillSources=[],models=[],users=new Set(),calls=new Map(),excludedCalls=new Set();
  const skillParts=new Map();
  let step=null,lastStep=-1,bad=false,redacted=0,finalAssistantProvider=null;
  const addText=(role,text,e,target=skill,extra={})=>{if(!text&&role!=='tool_call'&&role!=='tool_result')return;const clean=redact(text);if(clean!==text)redacted++;const message={role,content:clean,timestamp:e.time,...extra};target.push(message);const part=skillParts.get(e.seq)??0;skillParts.set(e.seq,part+1);skillSources.push({seq:e.seq,part,role,hash:digest(message)});};
  const addRaw=(role,text,e)=>{if(!text)return;const clean=redact(text);if(clean!==text)redacted++;const iso=timestamp(e.time);let part=0;for(const content of split(clean)){const message={role,content,timestamp:iso,recorded_at:iso};raw.push(message);rawSources.push({seq:e.seq,part:part++,role,hash:digest(message)});}};
  const addCall=(id,name,raw,e)=>{
    // tool-call blocks carry arguments as a JSON string, while tool/call events
    // carry the parsed object. Normalise to the wire text the model produced.
    const args=typeof raw==='string'?raw:raw!==null&&typeof raw==='object'?JSON.stringify(raw):undefined;
    if(!safeTool(id)||!safeTool(name)||typeof args!=='string')fail('SOURCE_INVALID');
    if(calls.has(id)){if(calls.get(id).name!==name||calls.get(id).args!==args)bad=true;else if(e.type==='tool/call')calls.get(id).seq=e.seq;return;}
    calls.set(id,{name,args,seq:e.seq});
    if(/^(?:memory_project|tencent_memory|tencent_skill|tencent_knowledge|skill|tencent_memory_search|tencent_(?:memory|atomic)_(?:search|query)|tencent_(?:core|scenario)_(?:read|ls)|tencent_skill_(?:list|listing|search|get|read|files_read)|tencent_knowledge_(?:list|search|read|get))$/.test(name)){excludedCalls.add(id);return;}
    addText('tool_call',args,e,skill,{tool_name:name,tool_call_id:id});
  };
  for(let i=start+1;i<=end;i++) {
    const e=events[i],d=e.data;
    if(e.surfaceOp?.op==='replace'&&(e.sourceEventSeqs?.some(n=>users.has(n))||[...users].some(n=>uint(e.surfaceOp.startSeq)&&uint(e.surfaceOp.endSeq)&&n>=e.surfaceOp.startSeq&&n<=e.surfaceOp.endSeq)))bad=true;
    if(e.type==='step/start'){if(step||d.turn!==turn||!uint(d.step)||d.step<=lastStep)fail('SOURCE_INVALID');lastStep=d.step;step={id:d.step,assistants:0};}
    else if(e.type==='step/end'){if(!step||d.turn!==turn||d.step!==step.id)fail('SOURCE_INVALID');if(step.assistants!==1)bad=true;step=null;}
    else if(e.type==='user/message'&&ownAppend(e)&&d.role==='user'&&d.source?.kind==='user'){
      if(!step)bad=true;users.add(e.seq);const text=textOf(d.content);addRaw('user',text,e);addText('user',text,e);
    }else if((e.type==='user/message'||e.type==='developer/message')&&ownAppend(e)&&d.source?.kind!=='user'){
      // Host-injected context (time context, reminders, policy notices) is not the
      // user's own turn text. Skip it rather than discarding the whole turn.
      continue;
    }else if(e.type==='assistant/message'&&ownAppend(e)){
      if(!step||d.turn!==turn||d.step!==step.id)fail('SOURCE_INVALID');step.assistants++;
      const m=d.message,source=m?.source;if(d.interrupted===true||m?.role!=='assistant'||source?.kind!=='model'||!routeOK(source.provider)||!routeOK(source.model)){bad=true;continue;}
      finalAssistantProvider=source.provider;models.push([source.provider,source.model]);const text=textOf(m.content);addRaw('assistant',text,e);
      // Preserve text/tool-call order, never send reasoning or attachments.
      let group='';for(const block of m.content??[]){if(block?.type==='text')group+=block.text;else if(block?.type==='tool-call'){addText('assistant',group,e);group='';addCall(block.id,block.name,block.arguments,e);}}addText('assistant',group,e);
    }else if(e.type==='tool/call'){
      if(!step||d.turn!==turn||d.step!==step.id){bad=true;continue;}addCall(d.callId,d.name,d.arguments,e);
    }else if(e.type==='tool/result'){
      // Native append cites its tool/call seq. Those references are legitimate
      // provenance, unlike derived user/system/compaction messages.
      if(opOf(e)!=='append')continue;
      if(!step||d.turn!==turn||d.step!==step.id)fail('SOURCE_INVALID');
      const m=d.message,id=m?.toolCallId;
      if(m?.role!=='tool'||m.source?.kind!=='tool'||m.source.callId!==id||!safeTool(id)){bad=true;continue;}
      if(!calls.has(id)){bad=true;continue;}if(excludedCalls.has(id))continue;
      const call=calls.get(id);if(e.sourceEventSeqs?.some(n=>n!==call.seq)){bad=true;continue;}
      addText('tool_result',textOf(m.content),e,skill,{tool_name:call.name,tool_call_id:id});
    }else if(e.type==='request/header'||e.type==='request/context'){
      const c=e.type==='request/header'?d.header?.config:d;if(!routeOK(c?.provider)||!routeOK(c?.model))bad=true;else models.push([c.provider,c.model]);
    // assistant/attempt registers an admitted model attempt. A turn may carry one
    // without a committed assistant/message (an attempt ended by an inbox change
    // or a failed stream), so it is bookkeeping here; a turn that does produce a
    // message still has exactly one assistant/message per step.
    }else if(e.type==='assistant/attempt')continue;
    else if(e.type==='turn/end'){
      if(i!==end||d.turn!==turn||step)fail('SOURCE_INVALID');
      if(d.reason?.kind==='error'){bad=true;continue;}
      if(d.reason?.kind!=='completed')bad=true;
    }
    // Inbox splices, system replacements and other bookkeeping are never original
    // turn text; skip them instead of wedging the ledger.
    else if(e.type==='system/message'||e.type==='agent/inbox/spliced'||e.type==='compaction/prune')continue;
    // Bookkeeping that belongs to no folded turn (for example right at the
    // activation boundary) must not wedge the ledger.
    else if(d.turn===undefined&&!step)continue;
  }
  if(raw.length>MAX_TURN_MESSAGES||skill.length>MAX_TURN_MESSAGES)fail('CAPACITY');
  // Model/provider changes are valid committed history in V2. Source ownership,
  // not model brand, determines whether native or proxy is responsible.
  const proxySkipped=!bad&&finalAssistantProvider!==null&&proxyOwnedProviders.includes(finalAssistantProvider),exclude=bad||proxySkipped;
  return {turn,raw:exclude?[]:raw,skill:exclude?[]:skill,rawSources:exclude?[]:rawSources,skillSources:exclude?[]:skillSources,models,modelsHash:digest(models),skipped:Number(bad),proxySkipped:Number(proxySkipped),redacted};
}
function operations(events,hashes,start,end,folded) {
  const result=[];
  for(const [pipeline,messages,sources,size]of [['memory',folded.raw,folded.rawSources,100],['skill',folded.skill,folded.skillSources,500]]){
    for(let part=0,offset=0;offset<messages.length;part++,offset+=size){const input={messages:messages.slice(offset,offset+size)};result.push({id:digest([pipeline,events[start].seq,part]),pipeline,part,start:events[start].seq,end:events[end].seq,turn:folded.turn,count:input.messages.length,digest:digest(input),modelsHash:folded.modelsHash,metadata:canonical({sources:sources.slice(offset,offset+size),models:folded.models}),input});}
  }
  return result;
}
function stats(db,pipeline) {return Object.fromEntries(db.prepare('SELECT status,COUNT(*) n,COALESCE(SUM(count),0) messages FROM outbox WHERE pipeline=? GROUP BY status').all(pipeline).map(r=>[r.status,{operations:r.n,messages:r.messages}]));}
function snapshotStatus(db,s) {
  const memory=stats(db,'memory'),skill=stats(db,'skill'),sum=(x,key)=>x[key]?.messages??0;
  const accepted=sum(memory,'succeeded'),skillAccepted=sum(skill,'succeeded');
  const pending=sum(memory,'pending')+sum(memory,'unknown')+sum(skill,'pending')+sum(skill,'unknown');
  const disabled=s.config.sourceOwner==='proxy';
  const writer=db.prepare('SELECT pid FROM writer WHERE singleton=1').get(),isRunning=writer?alive(writer.pid):false;
  const rawState=disabled?'not-enabled':sum(memory,'unknown')?'failed':sum(memory,'pending')?(isRunning?'running':'failed'):sum(memory,'queued')?'queued':accepted?'succeeded':'queued';
  return {initialized:s.headerHash!==null,activationSeq:s.config.activationSeq,firstOwnSeq:s.config.firstOwnSeq,nextSeq:s.nextSeq,confirmed:accepted,pending:pending>0,
    skippedTurns:s.skippedTurns,proxySkippedTurns:s.proxySkippedTurns??0,redactedMessages:s.redactedMessages,sourceOwner:s.config.sourceOwner,outbox:{memory,skill},
    pipelines:{raw:{state:rawState,accepted,unknown:sum(memory,'pending')+sum(memory,'unknown')},memory:{state:disabled?'not-enabled':accepted?'queued':rawState==='failed'?'failed':'queued',evidence:accepted?'L0_ACCEPTED':'NO_EXTRACTION_EVIDENCE'},
      skill:{state:disabled?'not-enabled':sum(skill,'unknown')?'failed':sum(skill,'pending')?(isRunning?'running':'failed'):'queued',accepted:skillAccepted,unknown:sum(skill,'pending')+sum(skill,'unknown'),evidence:skillAccepted?'INGEST_ACCEPTED':'NO_EXTRACTION_EVIDENCE'}}};
}
function acknowledgement(data,count) {
  return data&&data.total_count===count&&Array.isArray(data.accepted_ids)&&data.accepted_ids.length===count&&data.accepted_ids.every(remoteIdOK)&&new Set(data.accepted_ids).size===count&&Array.isArray(data.accepted_versions)&&data.accepted_versions.length===count&&data.accepted_versions.every(v=>v==='v1');
}
async function reconcile(db,input,api,signal,sessionId) {
  const claimed=db.prepare('SELECT id FROM claimed WHERE id=?');
  const messages=input.messages, times=messages.map(m=>Date.parse(m.recorded_at));
  const query={time_start:timestamp(Math.min(...times)),time_end:timestamp(Math.max(...times)),limit:100,offset:0};
  let total,rows=[];const ids=new Set();
  for(let page=0;page<100;page++){
    const data=await call(api,'memory_query',{...query,offset:page*100},signal);
    if(!data||!uint(data.total)||data.total>10_000||!Array.isArray(data.messages)||data.messages.length!==Math.min(100,Math.max(0,data.total-page*100)))fail('UNKNOWN');
    if(total===undefined)total=data.total;else if(total!==data.total)fail('UNKNOWN');
    for(const row of data.messages){if(!remoteIdOK(row?.id)||ids.has(row.id)||row.session_id!==undefined&&row.session_id!==sessionId)fail('LOOKUP_CONFLICT');ids.add(row.id);rows.push(row);}
    if(ids.size===total)break;if(page===99)fail('UNKNOWN');
  }
  const found=new Array(messages.length);const groups=new Map();
  for(let index=0;index<messages.length;index++){const m=messages[index],key=canonical([m.role,m.content,m.recorded_at]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(index);}
  for(const [key,indices]of groups){const [role,content,time]=JSON.parse(key);const matches=rows.filter(r=>r.role===role&&r.content===content&&typeof r.timestamp==='string'&&Date.parse(r.timestamp)===Date.parse(time)&&!claimed.get(r.id));if(matches.length!==indices.length)fail(matches.length>indices.length?'LOOKUP_CONFLICT':'UNKNOWN');matches.sort((a,b)=>a.id.localeCompare(b.id));for(let i=0;i<indices.length;i++)found[indices[i]]=matches[i].id;}
  return found;
}

// Recover only the immutable constructor binding from an existing V2 ledger.
// Missing files return null; invalid/legacy/mismatched files never imply a fresh
// binding and must not trigger a fallback that resets the activation boundary.
export function readFullSyncBinding(options={}) {
  let db;
  try {
    if(!options||typeof options!=='object'||Array.isArray(options))fail('CONFIG_INVALID');
    const {statePath,sessionId,generation}=options;
    if(typeof statePath!=='string'||!statePath||statePath===':memory:'||statePath.includes('\0')||!idOK(sessionId)||typeof generation!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(generation)||generation.trim()!==generation)fail('CONFIG_INVALID');
    const path=resolve(statePath);
    let info;try{info=lstatSync(path);}catch(e){if(e?.code==='ENOENT')return null;throw e;}
    if(info.isSymbolicLink()||!info.isFile())fail('CONFIG_INVALID');
    for(let parent=dirname(path);;parent=dirname(parent)){
      const stat=lstatSync(parent);if(stat.isSymbolicLink()||!stat.isDirectory())fail('CONFIG_INVALID');
      if(dirname(parent)===parent)break;
    }
    db=open(path,true);
    if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='full_state'").get())fail('STATE_INVALID');
    const state=load(db),config=state?.config;
    if(!config||!idOK(config.sessionId)||typeof config.generation!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(config.generation)||config.generation.trim()!==config.generation||!uint(config.activationSeq)||!uint(config.firstOwnSeq)||config.activationSeq<config.firstOwnSeq||!['native','proxy'].includes(config.sourceOwner)||state.nextSeq<config.activationSeq||!(state.headerHash===null||typeof state.headerHash==='string'&&/^[a-f0-9]{64}$/.test(state.headerHash)))fail('STATE_INVALID');
    if(config.sessionId!==sessionId||config.generation!==generation)fail('BINDING_CONFLICT');
    return {activationSeq:config.activationSeq,firstOwnSeq:config.firstOwnSeq,sourceOwner:config.sourceOwner,...config.proxyOwnedProviders?.length?{proxyOwnedProviders:[...config.proxyOwnedProviders]}:{}};
  }catch(e){fail(codeOf(e));}finally{db?.close();}
}

export class FullSyncEngine {
  #path;#config;#closed=false;#active=null;#abort=new AbortController();
  constructor(options={}) {
    try {
      if(!options||typeof options!=='object'||Array.isArray(options))fail('CONFIG_INVALID');
      const {statePath,sessionId,activationSeq,firstOwnSeq=0,generation,sourceOwner='native',proxyOwnedProviders=[]}=options;
      if(typeof statePath!=='string'||!statePath||statePath===':memory:'||statePath.includes('\0')||!idOK(sessionId)||!uint(activationSeq)||!uint(firstOwnSeq)||activationSeq<firstOwnSeq||typeof generation!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(generation)||generation.trim()!==generation||!['native','proxy'].includes(sourceOwner)||!proxyProvidersOK(proxyOwnedProviders))fail('CONFIG_INVALID');
      const path=resolve(statePath);this.#path=join(realpathSync(dirname(path)),basename(path));
      if(existsSync(this.#path)&&(!lstatSync(this.#path).isFile()||lstatSync(this.#path).isSymbolicLink()))fail('CONFIG_INVALID');
      this.#config={sessionId,activationSeq,firstOwnSeq,generation,sourceOwner,...proxyOwnedProviders.length?{proxyOwnedProviders:[...proxyOwnedProviders].sort()}: {}};
      const db=open(this.#path);
      try{
        if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='state'").get()&&!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='full_state'").get())fail('BINDING_CONFLICT');
        db.exec(`CREATE TABLE IF NOT EXISTS writer(singleton INTEGER PRIMARY KEY CHECK(singleton=1),pid INTEGER NOT NULL,token TEXT NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS full_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,pipeline TEXT NOT NULL,part INTEGER NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,turn INTEGER NOT NULL,count INTEGER NOT NULL,digest TEXT NOT NULL,modelsHash TEXT NOT NULL,metadata TEXT NOT NULL,status TEXT NOT NULL,code TEXT,receipt TEXT) STRICT;
          CREATE TABLE IF NOT EXISTS claimed(id TEXT PRIMARY KEY,operation TEXT NOT NULL) STRICT;`);
        transaction(db,()=>{const s=load(db);if(s&&!configEqual(s.config,this.#config))fail('BINDING_CONFLICT');if(!s)db.prepare('INSERT INTO full_state VALUES(1,?)').run(JSON.stringify({version:2,config:this.#config,headerHash:null,nextSeq:activationSeq,prefixHash:ZERO,lastTurn:-1,skippedTurns:0,redactedMessages:0}));});
      }finally{db.close();}
    }catch(e){fail(CODES.has(e?.code)?e.code:'STATE_ERROR');}
  }
  status(){let db;try{db=open(this.#path,true);const s=load(db);if(!s||!configEqual(s.config,this.#config))fail('BINDING_CONFLICT');return snapshotStatus(db,s);}catch(e){fail(codeOf(e));}finally{db?.close();}}
  async sync(options={},api){
    if(!options||typeof options!=='object'||Array.isArray(options))return {...this.status(),status:'paused',code:'CONFIG_INVALID'};
    if(this.#closed)return {...this.status(),status:'paused',code:'CLOSED'};
    if(this.#active)return {...this.status(),status:'paused',code:'BUSY'};
    const work=this.#run(options,api);this.#active=work;
    try{return await work;}catch(e){let state;try{state=this.status();}catch{}return {...state,activationSeq:this.#config.activationSeq,status:'paused',code:codeOf(e)};}
    finally{if(this.#active===work)this.#active=null;}
  }
  async #run({header,events,signal}={},api){
    let db,release,s;
    const result=(status,code)=>({...snapshotStatus(db,s),status,...code?{code}:{}});
    try{
      signalCheck(signal);if(typeof api!=='function')fail('CONFIG_INVALID');
      signal=AbortSignal.any([this.#abort.signal,...signal?[signal]:[]]);
      db=open(this.#path);release=acquire(db);s=load(db);if(!s||!configEqual(s.config,this.#config))fail('BINDING_CONFLICT');
      const hh=headerDigest(header,this.#config);if(s.headerHash&&s.headerHash!==hh)fail('SOURCE_CHANGED');
      if(!Array.isArray(events))fail('SOURCE_INVALID');if(events.length>MAX_EVENTS)fail('CAPACITY');
      const source=[],hashes=[],prefixes=[ZERO];let bytes=0;
      for(let i=0;i<events.length;i++){
        signalCheck(signal);const e=events[i];if(!e||!uint(e.seq)||e.seq!==this.#config.activationSeq+i||e.seq===Number.MAX_SAFE_INTEGER||typeof e.type!=='string'||!e.data||typeof e.data!=='object'||Array.isArray(e.data))fail('SOURCE_INVALID');timestamp(e.time);
        if(e.sourceEventSeqs!==undefined&&(!Array.isArray(e.sourceEventSeqs)||e.sourceEventSeqs.length>10_000||!Array.from(e.sourceEventSeqs).every(n=>uint(n)&&n<e.seq)))fail('SOURCE_INVALID');
        const json=canonical(e);bytes+=Buffer.byteLength(json);if(bytes>MAX_BYTES)fail('CAPACITY');source.push(JSON.parse(json));hashes.push(hash(json));prefixes.push(chain(prefixes[i],hashes[i]));
      }
      events=source;let i=s.nextSeq-this.#config.activationSeq;
      if(i>events.length||prefixes[i]!==s.prefixHash)fail('SOURCE_CHANGED');
      const expected=new Map();let incomplete=false;
      // Reconstruct queued request bodies from immutable source; persistent state
      // stores coordinates/digests/receipts, never prose or tool credentials.
      let scan=0;
      while(scan<events.length){
        if(events[scan].type!=='turn/start'){scan++;continue;}
        // A turn/start nested before turn/end means the previous turn never closed
        // (process restart or an aborted stream). That is real history, not corruption:
        // stop this scan and leave the ledger to resume from the next closed turn.
        let end=scan+1;while(end<events.length&&events[end].type!=='turn/end'){if(events[end].type==='turn/start')break;end++;}
        if(end===events.length||events[end].type!=='turn/end'){incomplete=true;break;}
        if(this.#config.sourceOwner==='native'){
          const folded=foldTurn(events,scan,end,this.#config.proxyOwnedProviders),ops=operations(events,hashes,scan,end,folded);
          for(const op of ops)expected.set(op.id,op);
          if(scan>=i){
            if(folded.turn<=s.lastTurn)fail('SOURCE_INVALID');
            transaction(db,()=>{
              if(db.prepare('SELECT COUNT(*) n FROM outbox').get().n+ops.length>MAX_OPERATIONS)fail('CAPACITY');
              for(const op of ops)db.prepare('INSERT INTO outbox(id,pipeline,part,start,end,turn,count,digest,modelsHash,metadata,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(op.id,op.pipeline,op.part,op.start,op.end,op.turn,op.count,op.digest,op.modelsHash,op.metadata,'queued');
              s.lastTurn=folded.turn;s.skippedTurns+=folded.skipped;if(folded.proxySkipped)s.proxySkippedTurns=(s.proxySkippedTurns??0)+folded.proxySkipped;s.redactedMessages+=folded.redacted;s.nextSeq=events[end].seq+1;s.prefixHash=prefixes[end+1];s.headerHash=hh;save(db,s);
            });i=end+1;
          }
        }
        scan=end+1;
      }
      if(this.#config.sourceOwner==='proxy'){
        transaction(db,()=>{s.nextSeq=this.#config.activationSeq+events.length;s.prefixHash=prefixes.at(-1);s.headerHash=hh;save(db,s);});
        return result('idle');
      }
      // Advance non-turn activation tail and later derived events without emitting.
      let cursor=s.nextSeq-this.#config.activationSeq;
      while(cursor<events.length&&events[cursor].type!=='turn/start')cursor++;
      if(cursor!==s.nextSeq-this.#config.activationSeq||!s.headerHash)transaction(db,()=>{s.nextSeq=this.#config.activationSeq+cursor;s.prefixHash=prefixes[cursor];s.headerHash=hh;save(db,s);});
      for(const row of db.prepare('SELECT * FROM outbox ORDER BY start,part').all()){
        const op=expected.get(row.id);if(!op||op.digest!==row.digest||op.modelsHash!==row.modelsHash||op.metadata!==row.metadata||op.count!==row.count||op.start!==row.start||op.end!==row.end)fail('SOURCE_CHANGED');
      }
      let unknownCode=null;
      for(const pipeline of ['memory','skill']){
        for(const row of db.prepare("SELECT * FROM outbox WHERE pipeline=? AND status!='succeeded' ORDER BY start,part").all(pipeline)){
          signalCheck(signal);const op=expected.get(row.id);
          const set=(status,code=null,receipt=null)=>transaction(db,()=>db.prepare('UPDATE outbox SET status=?,code=?,receipt=? WHERE id=?').run(status,code,receipt===null?null:JSON.stringify(receipt),row.id));
          const succeed=(ids,receipt)=>transaction(db,()=>{
            for(const id of ids)db.prepare('INSERT INTO claimed VALUES(?,?)').run(id,row.id);
            db.prepare('UPDATE outbox SET status=?,code=NULL,receipt=? WHERE id=?').run('succeeded',JSON.stringify(receipt),row.id);
          });
          try{
            if(row.status==='pending'||row.status==='unknown'){
              if(pipeline==='skill'){unknownCode??='SKILL_UNKNOWN';break;}
              const ids=await reconcile(db,op.input,api,signal,this.#config.sessionId);signalCheck(signal);succeed(ids,{accepted_ids:ids,reconciled:true});continue;
            }
            if(row.status!=='queued')fail('STATE_INVALID');
            set('pending'); // WAL/FULL commit before any injected asynchronous call.
            const data=await call(api,pipeline==='memory'?'memory_add':'skill_conversation_add',op.input,signal);signalCheck(signal);
            if(pipeline==='memory'){
              if(!acknowledgement(data,row.count))fail('UNKNOWN');
              const claimedId=db.prepare('SELECT id FROM claimed WHERE id=?');if(data.accepted_ids.some(id=>claimedId.get(id)))fail('LOOKUP_CONFLICT');
              succeed(data.accepted_ids,{accepted_ids:data.accepted_ids,accepted_versions:data.accepted_versions});
            }else{
              if(!data||!['ok','archived'].includes(data.status))fail('UNKNOWN');
              const receipt={status:data.status};if(data.archived?.task_id&&remoteIdOK(data.archived.task_id))receipt.task_id=data.archived.task_id;
              succeed([],receipt);
            }
          }catch(e){
            const code=e?.code==='ABORTED'?'ABORTED':e?.code==='LOOKUP_CONFLICT'?'LOOKUP_CONFLICT':pipeline==='skill'?'SKILL_UNKNOWN':'UNKNOWN';
            set('unknown',code);unknownCode??=code;if(code==='ABORTED')throw e;break;
          }
        }
      }
      return result(unknownCode?'unknown':incomplete?'incomplete':'idle',unknownCode);
    }catch(e){const code=codeOf(e);if(db&&s)return result(code==='UNKNOWN'?'unknown':'paused',code);return {...this.status(),status:'paused',code};}
    finally{try{release?.();}finally{db?.close();}}
  }
  async close(){this.#closed=true;this.#abort.abort();await this.#active?.catch(()=>{});}
}
