// Project-scoped automatic Wiki coordinator. The caller supplies a trusted transport;
// it must bind every request to the immutable scope passed to createAutoWiki.
// No network implementation or credentials are contained in this module.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';

const hash = text => createHash('sha256').update(text).digest('hex');
const validId = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(x);
const validSourceId = x => typeof x === 'string' && x.length > 0 && x.length <= 512 && !/[\x00-\x1f\x7f\\]/.test(x) && !x.split('/').some(p => p === '..' || p === '.');
const redact = x => x.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED]').replace(/\bBearer\s+[^\s,;"'<>]+/gi,'Bearer [REDACTED]').replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b/g,'[REDACTED]').replace(/\b(api[_-]?key|user[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|credential)\b(["']?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;"'<>]+)/gi,'$1$2[REDACTED]');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const clone = x => JSON.parse(JSON.stringify(x));
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } }

/**
 * createAutoWiki({ dbPath, scope:{teamId,agentId}, transport })
 * transport.readSources(scope) -> [{scope:{teamId,agentId},level:'L2'|'L3',id,content}]
 * transport.call(operation, body) -> unwrapped official response. Operations are
 * wiki/create, wiki/get, wiki/raw/ls, wiki/raw/write, wiki/ingest, allocate,
 * asset/get and asset/update. Source collection must be complete, trusted and
 * limited by the backend to the fixed scope; no source_asset_id is accepted.
 * run() performs one bounded pass, status() exposes durable state, close() closes.
 * resolveUnknown({operationId, outcome:'applied'|'not_applied', result?}) is an
 * explicit operator reconciliation after independently verifying remote state.
 */
export function createAutoWiki({ dbPath, scope, transport } = {}) {
  if (typeof dbPath !== 'string' || !dbPath || dbPath === ':memory:' || !validId(scope?.teamId) || !validId(scope?.agentId) || !validId(scope?.userId) || typeof transport?.call !== 'function' || typeof transport?.readSources !== 'function') fail('CONFIG_INVALID');
  const fixed = { teamId: scope.teamId, agentId: scope.agentId, userId: scope.userId };
  const db = new DatabaseSync(dbPath, { timeout: 0 });
  try {
    db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=FULL');
    if (String(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode).toLowerCase() !== 'wal') fail('STATE_ERROR');
    db.exec('CREATE TABLE IF NOT EXISTS auto_wiki_state (scope TEXT PRIMARY KEY, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS auto_wiki_lock (scope TEXT PRIMARY KEY, pid INTEGER NOT NULL, token TEXT NOT NULL)');
  } catch (e) { db.close(); throw e; }
  const key = JSON.stringify(fixed);
  let closed = false;
  function check() { if (closed) fail('CLOSED'); }
  function tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } }
  function load() { const row = db.prepare('SELECT payload FROM auto_wiki_state WHERE scope=?').get(key); if (!row) return { version: 1, scope: fixed, name: `auto-wiki-${randomUUID()}`, wikiId: null, bound: false, uploaded: {}, pending: false, generating: null, generated: {}, intent: null }; let s; try { s = JSON.parse(row.payload); } catch { fail('STATE_INVALID'); } if (s?.version !== 1 || JSON.stringify(s.scope) !== key || !s.uploaded || !s.generated) fail('STATE_INVALID'); return s; }
  function save(s) { db.prepare('INSERT INTO auto_wiki_state VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET payload=excluded.payload').run(key, JSON.stringify(s)); }
  function lock() { const token = randomUUID(); try { tx(() => { const old = db.prepare('SELECT pid FROM auto_wiki_lock WHERE scope=?').get(key); if (old && alive(old.pid)) fail('BUSY'); db.prepare('INSERT INTO auto_wiki_lock VALUES (?,?,?) ON CONFLICT(scope) DO UPDATE SET pid=excluded.pid,token=excluded.token').run(key, process.pid, token); }); } catch(e) { if ([5,6].includes((e.errcode ?? -1) & 255)) fail('BUSY'); throw e; } return () => tx(() => db.prepare('DELETE FROM auto_wiki_lock WHERE scope=? AND token=?').run(key, token)); }
  function apply(s, intent, result) {
    switch (intent.operation) {
      case 'wiki/create': if (!validId(result?.wiki_id) || result.team_id !== fixed.teamId || result.name !== s.name) fail('RESULT_INVALID'); s.wikiId = result.wiki_id; break;
      case 'asset/update': break;
      case 'allocate': s.bound = true; break;
      case 'wiki/raw/write': s.uploaded[intent.sourceKey] = { digest:intent.digest, filename:intent.filename, contentHash:intent.contentHash }; s.pending = true; s.failureCount=0; break;
      case 'wiki/ingest': if(result?.wiki_id!==s.wikiId || !['pending','processing'].includes(result.status))fail('RESULT_INVALID'); s.generating = { snapshot:clone(intent.snapshot), version:intent.expectedVersion }; s.pending = false; break;
      default: fail('STATE_INVALID');
    }
    s.intent = null;
  }
  async function write(s, operation, body, detail = {}) {
    s.intent = { id: randomUUID(), operation, ...detail }; save(s);
    let result;
    try { result = await transport.call(operation, clone(body)); } catch (e) { if(e?.code==='TEAM_SHARED_UNSAFE'||(operation==='wiki/ingest'&&e?.code==='INGEST_BUSY')){s.intent=null;save(s);throw e;} fail('UNKNOWN'); }
    try { apply(s, s.intent, result); save(s); } catch { fail('UNKNOWN'); }
  }
  async function read(operation, body) { return transport.call(operation, clone(body)); }
  async function privateAsset(s) { const a = await read('asset/get', { asset_id: s.wikiId }); if (a?.asset_id !== s.wikiId || a.team_id !== fixed.teamId || a.owner_user_id !== fixed.userId || a.asset_type !== 'llm_wiki') fail('ASSET_INVALID'); return a.visibility === 'private'; }
  async function verifyManaged(s){
    if(!(await privateAsset(s)))fail('PRIVATE_UNCONFIRMED');
    const listing=await read('wiki/raw/ls',{wiki_id:s.wikiId});if(!Array.isArray(listing?.items))fail('RESULT_INVALID');
    for(const previous of Object.values(s.uploaded)){
      if(!previous || typeof previous.filename!=='string'||!listing.items.some(x=>x.filename===previous.filename))fail('RAW_CONFLICT');
      const remote=await read('wiki/raw/read',{wiki_id:s.wikiId,filenames:[previous.filename]});const item=remote?.items?.find(x=>x.filename===previous.filename);
      if(item?.preview_format!=='markdown'||typeof item.content!=='string'||hash(item.content)!==previous.contentHash)fail('RAW_CONFLICT');
    }
  }
  async function run() {
    check(); const release = lock();
    try {
      const s = load(); save(s);
      if (s.intent) return { ...clone(s), state: 'unknown' };
      if (!s.wikiId) await write(s, 'wiki/create', { team_id: fixed.teamId, name: s.name });
      if (!(await privateAsset(s))) { await write(s, 'asset/update', { asset_id: s.wikiId, visibility: 'private' }); if (!(await privateAsset(s))) fail('PRIVATE_UNCONFIRMED'); }
      if (!s.bound) await write(s, 'allocate', { team_id: fixed.teamId, knowledge_id: s.wikiId, agent_id: fixed.agentId });
      const detail = await read('wiki/get', { wiki_id: s.wikiId });
      if (detail?.wiki_id !== s.wikiId || !['draft','pending','processing','ready','failed'].includes(detail.status)) fail('RESULT_INVALID');
      if (['pending','processing'].includes(detail.status)) return { ...clone(s), state: 'generating' };
      if (s.generating) {
        if(String(detail.version)!==s.generating.version)return { ...clone(s), state:'generation_unconfirmed' };
        if(detail.status==='failed'){
          if((s.failureCount??0)>=2)return {...clone(s),state:'generation_failed'};
          s.failureCount=(s.failureCount??0)+1;s.generating=null;s.pending=true;save(s);return {...clone(s),state:'retry_waiting'};
        }
        if(detail.status!=='ready'||!Number.isSafeInteger(detail.page_count)||detail.page_count<1)return {...clone(s),state:'generation_unconfirmed'};
        await verifyManaged(s);s.generated=s.generating.snapshot;s.generating=null;s.failureCount=0;save(s);
      }
      const sources = await transport.readSources(clone(fixed));
      if (!Array.isArray(sources) || sources.length > 100) fail('SOURCE_INVALID');
      const unique = new Set(); let total = 0;
      for (const source of sources) {
        if (!source || source.scope?.teamId !== fixed.teamId || source.scope?.agentId !== fixed.agentId || source.scope?.userId !== fixed.userId || !['L2','L3'].includes(source.level) || !validSourceId(source.id) || typeof source.content !== 'string' || Buffer.byteLength(source.content)>128*1024) fail('SOURCE_INVALID');
        total += Buffer.byteLength(source.content); if(total>1024*1024)fail('SOURCE_INVALID');
        const sourceKey = `${source.level}:${source.id}`; if (unique.has(sourceKey)) fail('SOURCE_INVALID'); unique.add(sourceKey);
      }
      // A complete authoritative directory is required. Deleted scenes become explicit
      // tombstones, never silently survive as current knowledge.
      for(const sourceKey of Object.keys(s.uploaded)) if(!unique.has(sourceKey)) sources.push({scope:fixed,level:sourceKey.slice(0,2),id:sourceKey.slice(3),content:'此来源已从项目记忆中移除；先前内容不再作为当前参考。',removed:true});
      for (const source of sources) {
        const sourceKey = `${source.level}:${source.id}`, digest = hash((source.removed?'removed:':'current:')+source.content);
        const previous=s.uploaded[sourceKey];
        if (!(await privateAsset(s))) fail('PRIVATE_UNCONFIRMED');
        const filename = `auto-wiki-${hash(sourceKey).slice(0,32)}.md`;
        const listing = await read('wiki/raw/ls', { wiki_id: s.wikiId });
        if (!Array.isArray(listing?.items)) fail('RESULT_INVALID');
        const exists=listing.items.some(x=>x?.filename===filename);
        if(previous){
          if(previous.filename!==filename||!exists)fail('RAW_CONFLICT');
          const remote=await read('wiki/raw/read',{wiki_id:s.wikiId,filenames:[filename]});
          const item=remote?.items?.find(x=>x.filename===filename);
          if(item?.preview_format!=='markdown'||typeof item.content!=='string'||hash(item.content)!==previous.contentHash)fail('RAW_CONFLICT');
        } else if(exists) fail('RAW_CONFLICT');
        if(previous?.digest === digest) continue;
        const beforeWrite=await read('wiki/get',{wiki_id:s.wikiId});
        if(beforeWrite?.wiki_id!==s.wikiId||!['draft','ready','failed','pending','processing'].includes(beforeWrite.status))fail('RESULT_INVALID');
        if(['pending','processing'].includes(beforeWrite.status))return {...clone(s),state:'waiting'};
        const content = `<!-- auto-wiki source=${encodeURIComponent(sourceKey)} sha256=${digest} -->\n\n> 项目历史记忆快照，仅作参考，未经独立核验；请核对原始证据。${source.removed?' 来源已移除。':''}\n\n${redact(source.content)}`;
        await write(s, 'wiki/raw/write', { team_id: fixed.teamId, wiki_id: s.wikiId, files: [{ filename, content, encoding: 'utf8' }] }, { sourceKey, digest, filename, contentHash:hash(content) });
      }
      if (s.pending) {
        if (!(await privateAsset(s))) fail('PRIVATE_UNCONFIRMED');
        const latest = await read('wiki/get', { wiki_id: s.wikiId });
        if (latest?.wiki_id !== s.wikiId || !['draft','ready','failed','pending','processing'].includes(latest.status)) fail('RESULT_INVALID');
        if (['pending','processing'].includes(latest.status)) return { ...clone(s), state: 'waiting' };
        if(typeof latest.version!=='string'||!/^\d+$/.test(latest.version)||!Number.isSafeInteger(Number(latest.version))||Number(latest.version)>=Number.MAX_SAFE_INTEGER)fail('RESULT_INVALID');
        await write(s, 'wiki/ingest', { wiki_id: s.wikiId }, { snapshot: clone(s.uploaded), expectedVersion:String(Number(latest.version)+1) });
        return { ...clone(s), state: 'generating' };
      }
      return { ...clone(s), state: 'ready' };
    } finally { release(); }
  }
  function status() { check(); const s = load(); return { ...clone(s), state: s.intent ? 'unknown' : s.generating ? 'generating' : s.pending ? 'pending' : s.wikiId ? 'ready' : 'new' }; }
  function resolveUnknown({ operationId, outcome, result } = {}) { check(); const release = lock(); try { const s = load(); if (!s.intent || s.intent.id !== operationId || !['applied','not_applied'].includes(outcome)) fail('RECONCILIATION_INVALID'); if (outcome === 'applied') apply(s, s.intent, result); else s.intent = null; save(s); return status(); } finally { release(); } }
  function close() { check(); closed = true; db.close(); }
  return Object.freeze({ run, status, resolveUnknown, close });
}
