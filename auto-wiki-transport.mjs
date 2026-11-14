// Trusted host-only adapter. Private metadata is checked before sending source
// content. Official Panel raw/write still has its own team-level boundary.
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const valid = v => typeof v === 'string' && ID.test(v);
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = code => Object.assign(new Error(`Auto Wiki transport: ${code}`), { code });
const checkId = v => { if (!valid(v)) throw fail('INVALID_INPUT'); return v; };
const endpoint = v => {
  try { const u = new URL(v); if (typeof v !== 'string' || v !== v.trim() || /[\s\\]/.test(v) || u.username || u.password || u.search || u.hash || u.pathname !== '/' || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)))) throw 0; return u.origin; }
  catch { throw fail('INVALID_CONFIG'); }
};
async function credential(settings) {
  try {
    let key;
    if (settings.userKeyFile) {
      const f = await open(settings.userKeyFile, 'r');
      try { const s = await f.stat(); if (!s.isFile() || s.size > 16384) throw 0; const b = Buffer.alloc(16385), { bytesRead } = await f.read(b, 0, b.length, 0); if (bytesRead > 16384) throw 0; key = b.subarray(0, bytesRead).toString('utf8').trim(); }
      finally { await f.close(); }
    } else key = settings.userKey?.trim();
    if (typeof key !== 'string' || !key || key.length > 16384 || /[^\x21-\x7e]/.test(key)) throw 0;
    return key;
  } catch { throw fail('CREDENTIAL_ERROR'); }
}
const filename = v => typeof v === 'string' && v.length > 0 && v.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(v) && v !== '.' && v !== '..';
export function createAutoWikiTransport({ store, backend, fetch: fetchFn = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (!store || typeof store.getBindings !== 'function' || typeof store.getSettings !== 'function' || typeof backend?.bridgeOfficial !== 'function' || typeof fetchFn !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw fail('INVALID_CONFIG');
  function bind(bindingId, generation) {
    checkId(bindingId); if (typeof generation !== 'string' || !generation || generation.length > 256) throw fail('INVALID_INPUT');
    const find = () => { const all = store.getBindings(); if (!Array.isArray(all)) throw fail('BINDING_REVOKED'); return all.find(b => b.id === bindingId && b.enabled === true && b.generation === generation); };
    const initial = find();
    if (!initial || ![initial.teamId, initial.agentId, initial.userId, initial.sessionId].every(valid)) throw fail('BINDING_REVOKED');
    const scope = Object.freeze({ teamId: initial.teamId, agentId: initial.agentId, userId: initial.userId, sessionId: initial.sessionId });
    const guard = () => { const b = find(); if (!b || Object.keys(scope).some(k => b[k] !== scope[k])) throw fail('BINDING_REVOKED'); };
    let signature;
    async function context() {
      guard(); const settings = await store.getSettings(); guard(); if (!obj(settings)) throw fail('INVALID_CONFIG');
      const key = await credential(settings); guard(); const core = endpoint(settings.coreURL), panel = endpoint(settings.panelURL);
      const current = createHash('sha256').update(core + '\0' + panel + '\0' + key).digest('hex');
      if (signature && signature !== current) throw fail('CREDENTIAL_CHANGED'); signature ??= current; return { key, core, panel };
    }
    async function post(ctx, base, route, body) {
      guard(); if (!route.endsWith('/auth/verify') && JSON.stringify(body).includes(ctx.key)) throw fail('INVALID_INPUT');
      const controller = new AbortController(); let timer, reader;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(fail('TIMEOUT')); }, timeoutMs); });
      try {
        const work = (async () => {
          const r = await fetchFn(base + route, { method:'POST', redirect:'error', signal:controller.signal, headers: { 'content-type':'application/json', accept:'application/json', 'x-tdai-service-id':'default', 'x-tdai-user-key':ctx.key, authorization:`Bearer ${ctx.key}`, 'x-tdai-team-id':scope.teamId, 'x-tdai-user-id':scope.userId, 'x-tdai-agent-id':scope.agentId }, body:JSON.stringify(body) });
          guard(); if (r?.status === 409) throw fail('BUSY'); if (!r?.ok || r.redirected) throw fail('HTTP_ERROR'); if (!r.body?.getReader) throw fail('INVALID_RESPONSE');
          reader = r.body.getReader(); const chunks = []; let size = 0;
          while (true) { const part = await reader.read(); if (part.done) break; if (!(part.value instanceof Uint8Array) || (size += part.value.length) > 8 * 1024 * 1024) throw fail('INVALID_RESPONSE'); chunks.push(part.value); }
          guard(); const text = Buffer.concat(chunks).toString('utf8'); if (text.includes(ctx.key)) throw fail('INVALID_RESPONSE');
          let value; try { value = JSON.parse(text); } catch { throw fail('INVALID_RESPONSE'); }
          if (!obj(value) || !Number.isInteger(value.code)) throw fail('INVALID_RESPONSE'); if (value.code === 409) throw fail('BUSY'); if (value.code !== 0) throw fail('UPSTREAM_ERROR'); return value.data ?? null;
        })();
        const result = await Promise.race([work, timeout]); guard(); return result;
      } catch (e) { guard(); throw fail(['TIMEOUT','BUSY','HTTP_ERROR','UPSTREAM_ERROR','INVALID_RESPONSE'].includes(e?.code) ? e.code : 'TRANSPORT_ERROR'); }
      finally { clearTimeout(timer); if (reader) try { void reader.cancel().catch(() => {}); } catch {} }
    }
    async function authorized() {
      const ctx = await context(); const user = await post(ctx, ctx.core, '/v3/meta/auth/verify', { user_key:ctx.key });
      if (user?.valid !== true || user.user?.user_id !== scope.userId) throw fail('AUTH_FAILED');
      const agent = await post(ctx, ctx.core, '/v3/meta/agent/get', { agent_id:scope.agentId });
      if (agent?.agent_id !== scope.agentId || agent.team_id !== scope.teamId || agent.owner_user_id !== scope.userId || (agent.status && agent.status !== 'active')) throw fail('FORBIDDEN');
      const after = await context(); if (after.key !== ctx.key) throw fail('CREDENTIAL_CHANGED'); return ctx;
    }
    async function request(kind, route, body) { const ctx = await authorized(); return post(ctx, kind === 'panel' ? ctx.panel : ctx.core, route, body); }
    async function metadata(wikiId, requirePrivate = true) {
      checkId(wikiId); const a = await request('core', '/v3/meta/asset/get', { asset_id:wikiId });
      if (a?.asset_id !== wikiId || a.team_id !== scope.teamId || a.owner_user_id !== scope.userId || a.asset_type !== 'llm_wiki' || (a.status && !['active','draft'].includes(a.status)) || (requirePrivate && a.visibility !== 'private')) throw fail('FORBIDDEN'); return a;
    }
    async function privateCall(wikiId, route, body) { await metadata(wikiId); const result = await request('panel', route, body); await metadata(wikiId); return result; }
    async function singleMember(){
      const page=await request('core','/v3/meta/team-member/list',{team_id:scope.teamId,limit:2,offset:0});
      if(!Array.isArray(page?.items)||page.total!==1||page.items.length!==1||page.items[0].user_id!==scope.userId||page.items[0].status!=='active')throw fail('TEAM_SHARED_UNSAFE');
    }
    async function memory(operation, input = {}) {
      await authorized(); guard(); let result; try { result = await backend.bridgeOfficial({ bindingId, generation, operation, input }); } catch { guard(); throw fail('OFFICIAL_ERROR'); }
      guard(); const ctx = await context(); if (JSON.stringify(result)?.includes(ctx.key)) throw fail('INVALID_RESPONSE'); return result;
    }
    return Object.freeze({
      coreRead: () => memory('core_read'), scenarioList: () => memory('scenario_ls'),
      scenarioRead: path => { if (typeof path !== 'string' || !path || path.length > 512 || /[\\\x00-\x1f:%?#]/.test(path) || path.startsWith('/') || path.split('/').some(s => s === '.' || s === '..')) throw fail('INVALID_INPUT'); return memory('scenario_read', { path }); },
      async create(name) {
        if (typeof name !== 'string' || !name.trim() || name.length > 120) throw fail('INVALID_INPUT');
        await singleMember();
        const result = await request('panel', '/api/v1/knowledge/wiki/create', { team_id:scope.teamId, name:name.trim() });
        const id = checkId(result?.wiki_id); if(result.team_id!==scope.teamId || result.name!==name.trim() || result.owner_user_id!==scope.userId)throw fail('INVALID_RESPONSE'); await metadata(id, false); await request('core', '/v3/meta/asset/update', { asset_id:id, visibility:'private' }); await metadata(id); return { wiki_id:id, team_id:scope.teamId, name:name.trim() };
      },
      async list() {
        const result = await request('panel', '/api/v1/knowledge/wiki/list', { team_id:scope.teamId }); if (!Array.isArray(result?.items) || result.items.length > 2000) throw fail('INVALID_RESPONSE');
        const items = []; for (const row of result.items) { if (!valid(row?.wiki_id)) throw fail('INVALID_RESPONSE'); try { await metadata(row.wiki_id); items.push(row); } catch (e) { if (e.code !== 'FORBIDDEN') throw e; } } guard(); return { items, total:items.length };
      },
      assetGet: wikiId => metadata(wikiId, false),
      get: wikiId => privateCall(wikiId, '/api/v1/knowledge/wiki/get', { wiki_id:wikiId }),
      pageList: wikiId => privateCall(wikiId, '/api/v1/knowledge/wiki/page/ls', { wiki_id:wikiId }),
      rawList: wikiId => privateCall(wikiId, '/api/v1/knowledge/wiki/raw/ls', { wiki_id:wikiId }),
      rawRead(wikiId, filenames) { if (!Array.isArray(filenames) || !filenames.length || filenames.length > 100 || !filenames.every(filename)) throw fail('INVALID_INPUT'); return privateCall(wikiId, '/api/v1/knowledge/wiki/raw/read', { wiki_id:wikiId, filenames:[...filenames] }); },
      async rawWrite(wikiId, files) {
        if (!Array.isArray(files) || !files.length || files.length > 10 || !files.every(f => obj(f) && Object.keys(f).every(k => ['filename','content','encoding'].includes(k)) && filename(f.filename) && typeof f.content === 'string' && f.content.length <= 4 * 1024 * 1024 && ['utf8','base64'].includes(f.encoding))) throw fail('INVALID_INPUT');
        await singleMember();
        const copy = files.map(f => ({ filename:f.filename, content:f.content, encoding:f.encoding })); return privateCall(wikiId, '/api/v1/knowledge/wiki/raw/write', { team_id:scope.teamId, wiki_id:wikiId, files:copy });
      },
      async ingest(wikiId){
        await metadata(wikiId);let result;
        try{result=await request('panel','/api/v1/knowledge/wiki/ingest',{wiki_id:wikiId});}catch(e){if(e.code==='BUSY')throw fail('INGEST_BUSY');throw e;}
        await metadata(wikiId);return result;
      },
      allocate: wikiId => privateCall(wikiId, '/api/v1/knowledge/allocate', { team_id:scope.teamId, knowledge_id:wikiId, agent_id:scope.agentId }),
      async ensurePrivate(wikiId) { await metadata(wikiId, false); await request('core', '/v3/meta/asset/update', { asset_id:wikiId, visibility:'private' }); await metadata(wikiId); return { wiki_id:wikiId, visibility:'private' }; },
    });
  }
  return Object.freeze({ bind });
}
