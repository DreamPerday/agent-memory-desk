/** Node 24 transport adapter for the official MemoryCore and MemoryPanel APIs.
 * This module does not implement extraction, ranking, summarisation or retries.
 * request() is a trusted-host API; never expose pipeline_status as a model tool.
 * All returned history, prompts, skill bodies and knowledge text are untrusted data.
 */
const MAX_BYTES = 8 * 1024 * 1024;
const CACHE_MS = 2000;
const MAX_DIRECTORY = 2000;
const MESSAGES = Object.freeze({
  INVALID_INPUT: 'Invalid official core input.',
  INVALID_CONFIG: 'Invalid official core configuration.',
  REVOKED: 'Official core binding is no longer active.',
  ABORTED: 'Official core request was cancelled.',
  TIMEOUT: 'Official core request timed out.',
  CREDENTIAL: 'Official core credential is unavailable.',
  TRANSPORT: 'Official core transport failed.',
  HTTP: 'Official core HTTP request failed.',
  NOT_FOUND: 'Official core resource was not found.',
  UPSTREAM: 'Official core operation failed.',
  RESPONSE: 'Invalid official core response.',
  TOO_LARGE: 'Official core payload exceeds the size limit.',
  FORBIDDEN: 'Official core resource is outside the permitted project scope.',
  DIRECTORY_LIMIT: 'Official core directory exceeds the supported bound.',
  PANEL_UNAVAILABLE: 'Official Panel endpoint is not configured.',
});
export class OfficialCoreError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.TRANSPORT);
    this.name = 'OfficialCoreError';
    this.code = Object.hasOwn(MESSAGES, code) ? code : 'TRANSPORT';
  }
}
const fail = code => { throw new OfficialCoreError(code); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const forbidden = new Set([
  'team_id', 'user_id', 'agent_id', 'session_id', 'task_id', 'space_id', 'owner_agent_id',
  'teamId', 'userId', 'agentId', 'sessionId', 'taskId', 'serviceId', 'service_id',
  'baseURL', 'baseUrl', 'panelURL', 'panelUrl', 'service_url', 'url', 'URL', 'scope',
  'tenant', 'headers', 'authorization', 'Authorization', 'apiKey', 'userKey', 'user_key',
  '__proto__', 'prototype', 'constructor',
]);
// Copy data properties only: no getters, custom prototypes, toJSON or input mutation races.
function copyInput(value, depth = 0, budget = { nodes: 0 }) {
  if (++budget.nodes > 50000 || depth > 20) fail('INVALID_INPUT');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('INVALID_INPUT');
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_BYTES) fail('TOO_LARGE');
    return value;
  }
  if (typeof value !== 'object') fail('INVALID_INPUT');
  const array = Array.isArray(value);
  if ((!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || (array && Object.getPrototypeOf(value) !== Array.prototype)) fail('INVALID_INPUT');
  const out = array ? [] : {};
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || forbidden.has(key) || (array && !/^(0|[1-9]\d*)$/.test(key))) fail('INVALID_INPUT');
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !Object.hasOwn(d, 'value') || !d.enumerable) fail('INVALID_INPUT');
    out[key] = copyInput(d.value, depth + 1, budget);
  }
  if (array && out.length !== value.length) fail('INVALID_INPUT');
  return out;
}
const string = (min = 1, max = MAX_BYTES) => v => typeof v === 'string' && v.length >= min && v.length <= max;
const integer = (min, max = Number.MAX_SAFE_INTEGER) => v => Number.isSafeInteger(v) && v >= min && v <= max;
const boolean = v => typeof v === 'boolean';
const choice = (...values) => v => values.includes(v);
const iso = v => typeof v === 'string' && v.length <= 64
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const id = v => string(1, 256)(v) && !/[|\x00-\x20\x7f]/.test(v);
function safePath(v, empty = false) {
  return string(empty ? 0 : 1, 512)(v) && !/[\\\x00-\x1f\x7f:%?#]/.test(v)
    && !v.startsWith('/') && !v.split('/').some(s => s === '..' || s === '.');
}
function objectSchema(fields, required = []) {
  return v => isObject(v) && Object.keys(v).every(k => Object.hasOwn(fields, k) && fields[k](v[k]))
    && required.every(k => Object.hasOwn(v, k));
}
const arrayOf = (validate, min, max) => v => Array.isArray(v) && v.length >= min && v.length <= max
  && Array.from(v).every(validate);
const pagination = objectSchema({ limit: integer(1, 1000), offset: integer(0) });
const resource = objectSchema({ path: safePath, content: string(0), encoding: choice('utf-8', 'base64'),
  mime_type: string(0, 128), is_executable: boolean }, ['path', 'content', 'encoding']);
const memoryMessage = objectSchema({ role: choice('user', 'assistant'), content: string(1, 8192),
  timestamp: iso, recorded_at: iso }, ['role', 'content']);
function skillMessage(extract) {
  const shape = objectSchema({ role: choice('user', 'assistant', 'system', 'tool_call', 'tool_result'),
    content: string(extract ? 1 : 0), timestamp: extract ? iso : v => iso(v) || (Number.isSafeInteger(v) && v >= 0),
    tool_name: string(1, 128), tool_call_id: string(1, 128) }, ['role', 'content']);
  return v => shape(v) && (!['tool_call', 'tool_result'].includes(v.role) || string(1, 128)(v.tool_call_id));
}
const sourceLocator = { source_asset_id: id };
const timeFields = { time_start: iso, time_end: iso };
const memoryPage = { limit: integer(1, 100), offset: integer(0), ...timeFields };
const locator = { skill_id: id };
const version = { version: integer(1) };
const expected = { expected_version: integer(1) };
const includes = { include_content: boolean, include_manifest: boolean };
const definitions = {};
function define(name, route, fields = {}, required = [], options = {}) {
  definitions[name] = Object.freeze({ route, validate: objectSchema(fields, required), ...options });
}
define('memory_add', '/v3/conversation/add', { messages: arrayOf(memoryMessage, 1, 100) }, ['messages'], { write: true, session: true });
define('memory_query', '/v3/conversation/query', { ...memoryPage, current_session: boolean, ...sourceLocator }, [], { memoryRead: true });
define('memory_search', '/v3/conversation/search', { query: string(1, 2048), limit: integer(1, 100), ...timeFields, current_session: boolean, ...sourceLocator }, ['query'], { memoryRead: true });
define('memory_count', '/v3/conversation/count', { ...timeFields, ...sourceLocator }, [], { memoryRead: true });
define('atomic_query', '/v3/atomic/query', { ...memoryPage, type: string(1, 128), ...sourceLocator }, [], { memoryRead: true });
define('atomic_search', '/v3/atomic/search', { query: string(1, 2048), limit: integer(1, 100), type: string(1, 128), ...timeFields, ...sourceLocator }, ['query'], { memoryRead: true });
define('atomic_update', '/v3/atomic/update', { id, content: string(0, 8192), background: string(0, 8192) }, ['id', 'content'], { write: true });
define('atomic_delete', '/v3/atomic/delete', { ids: arrayOf(id, 1, 5000) }, ['ids'], { write: true, empty: true });
define('atomic_count', '/v3/atomic/count', { type: string(1, 128), ...timeFields, ...sourceLocator }, [], { memoryRead: true });
define('scenario_ls', '/v3/scenario/ls', { path_prefix: v => safePath(v, true), ...sourceLocator }, [], { memoryRead: true });
define('scenario_read', '/v3/scenario/read', { path: safePath, ...sourceLocator }, ['path'], { memoryRead: true });
define('scenario_write', '/v3/scenario/write', { path: safePath, content: string(0), summary: string(0, 8192) }, ['path', 'content'], { write: true });
define('scenario_rm', '/v3/scenario/rm', { path: safePath }, ['path'], { write: true, empty: true });
define('scenario_count', '/v3/scenario/count', { path_prefix: v => safePath(v, true), ...sourceLocator }, [], { memoryRead: true });
define('core_read', '/v3/core/read', sourceLocator, [], { memoryRead: true });
define('core_write', '/v3/core/write', { content: string(0) }, ['content'], { write: true });
define('core_count', '/v3/core/count', sourceLocator, [], { memoryRead: true });
define('project_recall', null, { query: string(1, 2048), limit: integer(1, 100) }, ['query']);
define('pipeline_status', '/v2/pipeline/status', {}, [], { hostOnly: true });
define('skill_conversation_add', '/v3/skill/conversation/add', { messages: arrayOf(skillMessage(false), 1, 500), strict_mode: boolean }, ['messages'], { write: true, session: true, timeout: 60000 });
define('skill_force_archive', '/v3/skill/conversation/force-archive', { reason: string(0, 2000) }, [], { write: true, session: true, timeout: 60000 });
define('skill_extract', '/v3/skill/extract', { messages: arrayOf(skillMessage(true), 1, 500), reason: string(1, 500),
  options: objectSchema({ max_iterations: integer(1, 64) }), strict_mode: boolean }, ['messages'], { write: true, session: true, timeout: 120000 });
define('skill_listing', '/v3/skill/listing', { query: string(0, 2048), char_budget: integer(0, 64000), mode: choice('auto', 'activity') }, [], { collection: true });
define('skill_list', '/v3/skill/list', { filters: objectSchema({ name_prefix: string(1, 64), status: arrayOf(choice('active', 'archived'), 1, 2) }), pagination }, [], { collection: true });
define('skill_search', '/v3/skill/search', { query: string(1, 2048), top_k: integer(1, 50), mode: choice('bm25', 'embedding', 'hybrid') }, ['query'], { collection: true });
define('skill_get', '/v3/skill/get', { ...locator, ...version, ...includes }, ['skill_id'], { skill: true });
define('skill_get_by_name', '/v3/skill/get-by-name', { skill_name: string(1, 64), ...version, ...includes }, ['skill_name'], { byName: true });
define('skill_create', '/v3/skill/create', { name: string(1, 64), content: string(1), resources: arrayOf(resource, 0, 100), metadata: isObject }, ['name', 'content'], { write: true });
define('skill_update', '/v3/skill/update', { ...locator, ...expected, content: string(1) }, ['skill_id', 'expected_version', 'content'], { write: true, skill: true });
define('skill_patch', '/v3/skill/patch', { ...locator, ...expected, old_string: string(1), new_string: string(0), replace_all: boolean }, ['skill_id', 'expected_version', 'old_string', 'new_string'], { write: true, skill: true });
define('skill_versions', '/v3/skill/versions', { ...locator, pagination }, ['skill_id'], { skill: true });
define('skill_files_read', '/v3/skill/files/read', { ...locator, ...version, path: safePath, encoding: choice('utf-8', 'base64') }, ['skill_id', 'path'], { skill: true });
define('skill_files_write', '/v3/skill/files/write', { ...locator, ...expected, files: arrayOf(resource, 1, 100) }, ['skill_id', 'expected_version', 'files'], { write: true, skill: true });
define('skill_files_remove', '/v3/skill/files/remove', { ...locator, ...expected, paths: arrayOf(safePath, 1, 100) }, ['skill_id', 'expected_version', 'paths'], { write: true, skill: true, empty: true });
define('skill_export', '/v3/skill/export', { ...locator, ...version, format: choice('zip') }, ['skill_id'], { skill: true });
define('skill_delete', '/v3/skill/delete', locator, ['skill_id'], { write: true, skill: true, action: 'delete', empty: true });
define('asset_list', null);
define('knowledge_list', '/api/v1/knowledge/agent-fixed', {}, [], { panel: true });
define('wiki_search', '/api/v1/knowledge/wiki/search', { wiki_id: id, query: string(1, 2048), limit: integer(1, 100) }, ['wiki_id', 'query'], { panel: true, assetType: 'llm_wiki', assetKey: 'wiki_id' });
define('wiki_read', '/api/v1/knowledge/wiki/page/read', { wiki_id: id, path: safePath }, ['wiki_id', 'path'], { panel: true, assetType: 'llm_wiki', assetKey: 'wiki_id' });
define('code_search', '/api/v1/knowledge/code-graph/search', { code_graph_id: id, query: string(1, 2048), kind: string(1, 64), limit: integer(1, 100) }, ['code_graph_id', 'query'], { panel: true, assetType: 'code_graph', assetKey: 'code_graph_id' });
define('code_explore', '/api/v1/knowledge/code-graph/explore', { code_graph_id: id, query: string(1, 2048) }, ['code_graph_id', 'query'], { panel: true, assetType: 'code_graph', assetKey: 'code_graph_id' });
define('code_get', '/api/v1/knowledge/code-graph/get', { code_graph_id: id }, ['code_graph_id'], { panel: true, assetType: 'code_graph', assetKey: 'code_graph_id' });
Object.freeze(definitions);
export const OFFICIAL_OPERATIONS = Object.freeze(Object.keys(definitions));
export const MODEL_OPERATIONS = Object.freeze(OFFICIAL_OPERATIONS.filter(op => !definitions[op].hostOnly));

function endpoint(value, optional = false) {
  if (optional && value === undefined) return null;
  try {
    const u = new URL(value);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) fail('INVALID_CONFIG');
    return u.href.replace(/\/+$/, '');
  } catch { fail('INVALID_CONFIG'); }
}
function credentialHeaders(value) {
  // Strings are gateway bearer credentials; metadata additionally requires userKey.
  const c = typeof value === 'string' ? { apiKey: value } : value;
  if (!isObject(c)) fail('CREDENTIAL');
  const apiKey = c.apiKey ?? c.bearer;
  const userKey = c.userKey ?? c.user_key;
  const valid = v => typeof v === 'string' && v.length > 0 && v.length <= 16384 && !/[\r\n\x00]/.test(v);
  if (apiKey !== undefined && !valid(apiKey)) fail('CREDENTIAL');
  if (userKey !== undefined && !valid(userKey)) fail('CREDENTIAL');
  if (apiKey === undefined && userKey === undefined) fail('CREDENTIAL');
  return { ...(apiKey !== undefined ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...(userKey !== undefined ? { 'x-tdai-user-key': userKey } : {}) };
}
function boundedJSON(value) {
  let text;
  try { text = JSON.stringify(value); } catch { fail('INVALID_INPUT'); }
  if (typeof text !== 'string') fail('INVALID_INPUT');
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) fail('TOO_LARGE');
  return text;
}
function safeError(error) { return error instanceof OfficialCoreError ? error : new OfficialCoreError('TRANSPORT'); }

// Official scenario storage is rooted at scene_blocks/. The gateway prepends that directory
// to every path, while scenario_ls returns paths relative to it. A model copying the
// "scene_blocks/..." form it sees in persona text would otherwise address
// scene_blocks/scene_blocks/... — reads answered null and writes returned HTTP 404.
// Accept both spellings here; validation still runs on the normalized value.
const SCENE_PATH_OPERATIONS = new Set(['scenario_ls', 'scenario_read', 'scenario_write', 'scenario_rm', 'scenario_count']);
function normalizeSceneInput(operation, input) {
  if (!SCENE_PATH_OPERATIONS.has(operation)) return;
  const strip = value => {
    let path = value;
    while (path.startsWith('scene_blocks/')) path = path.slice('scene_blocks/'.length);
    return path;
  };
  if (typeof input.path === 'string') input.path = strip(input.path);
  if (typeof input.path_prefix === 'string') input.path_prefix = strip(input.path_prefix);
}

export function createOfficialCore({ baseURL, panelURL, tenant, sessionId, getCredential,
  fetch: fetchImpl = globalThis.fetch, serviceId = 'default', check = () => true } = {}) {
  const base = endpoint(baseURL);
  const panel = endpoint(panelURL, true);
  if (!isObject(tenant) || !Object.keys(tenant).every(k => ['team_id', 'user_id', 'agent_id', 'task_id'].includes(k))
    || !['team_id', 'user_id', 'agent_id'].every(k => id(tenant[k]))
    || (tenant.task_id !== undefined && !string(1, 128)(tenant.task_id))
    || !id(sessionId) || !id(serviceId) || typeof getCredential !== 'function'
    || typeof fetchImpl !== 'function' || typeof check !== 'function') fail('INVALID_CONFIG');
  const scope = Object.freeze({ team_id: tenant.team_id, user_id: tenant.user_id, agent_id: tenant.agent_id,
    ...(tenant.task_id !== undefined ? { task_id: tenant.task_id } : {}) });
  let cacheVersion = 0;
  const cache = new Map();
  function guard() {
    let active = false;
    try { active = check() === true; } catch { /* fixed error below */ }
    if (!active) { cache.clear(); fail('REVOKED'); }
  }
  function signalCheck(signal) { guard(); if (signal?.aborted) fail('ABORTED'); }
  function invalidate() { cacheVersion++; cache.clear(); }
  async function cached(key, signal, load) {
    signalCheck(signal);
    const c = cache.get(key);
    if (c && Date.now() < c.expires) return structuredClone(c.value);
    const revision = cacheVersion;
    const value = await load();
    signalCheck(signal);
    if (revision === cacheVersion) cache.set(key, { value: structuredClone(value), expires: Date.now() + CACHE_MS });
    return value;
  }
  async function post(route, body, signal, { timeout = 20000, panel: usePanel = false, empty = false, requestScope = scope } = {}) {
    signalCheck(signal);
    if (usePanel && !panel) fail('PANEL_UNAVAILABLE');
    const payload = boundedJSON(body);
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    let rejectAbort;
    const cancelled = new Promise((_, reject) => { rejectAbort = () => reject(new OfficialCoreError(timedOut ? 'TIMEOUT' : 'ABORTED')); });
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
    const race = promise => Promise.race([Promise.resolve(promise), cancelled]);
    let reader;
    try {
      let credential;
      try { credential = await race(Promise.resolve().then(() => getCredential())); }
      catch (e) { if (controller.signal.aborted) throw e; fail('CREDENTIAL'); }
      signalCheck(signal);
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json',
        ...credentialHeaders(credential), 'x-tdai-service-id': serviceId,
        'x-tdai-team-id': requestScope.team_id, 'x-tdai-user-id': requestScope.user_id, 'x-tdai-agent-id': requestScope.agent_id,
        ...(requestScope.task_id ? { 'x-tdai-task-id': requestScope.task_id } : {}),
        ...(body.session_id ? { 'x-tdai-session-id': body.session_id } : {}) };
      // All routing comes from the immutable table above, never from input or asset service_url.
      const response = await race(fetchImpl(`${usePanel ? panel : base}${route}`, {
        method: 'POST', headers, body: payload, redirect: 'error', signal: controller.signal,
      }));
      signalCheck(signal);
      if (!response?.ok) fail(response?.status === 404 ? 'NOT_FOUND' : 'HTTP');
      const length = response.headers?.get('content-length');
      if (length && /^\d+$/.test(length) && Number(length) > MAX_BYTES) fail('TOO_LARGE');
      if (!response.body?.getReader) fail('RESPONSE');
      reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { value, done } = await race(reader.read());
        if (done) break;
        if (!(value instanceof Uint8Array)) fail('RESPONSE');
        total += value.byteLength;
        if (total > MAX_BYTES) fail('TOO_LARGE');
        chunks.push(value);
      }
      signalCheck(signal);
      let env;
      try { env = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))); }
      catch { fail('RESPONSE'); }
      if (!isObject(env) || !Number.isInteger(env.code)) fail('RESPONSE');
      if (env.code !== 0) fail('UPSTREAM');
      if (!Object.hasOwn(env, 'data') && !empty) fail('RESPONSE');
      signalCheck(signal);
      return env.data ?? null;
    } catch (error) {
      guard();
      if (controller.signal.aborted) fail(timedOut ? 'TIMEOUT' : 'ABORTED');
      throw safeError(error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      controller.signal.removeEventListener('abort', rejectAbort);
      // Cancel unread/error response bodies without waiting on an uncooperative server.
      if (reader) { try { void reader.cancel().catch(() => {}); } catch {} }
    }
  }
  const meta = (path, input, signal) => post(`/v3/meta${path}`, input, signal);
  const data = (route, input, signal, options) => post(route, { ...input, ...scope }, signal, options);
  function validAgent(agent, agentId = scope.agent_id, owner = true) {
    if (!isObject(agent) || agent.agent_id !== agentId || agent.team_id !== scope.team_id
      || !id(agent.owner_user_id) || (owner && agent.owner_user_id !== scope.user_id)
      || (agent.status && agent.status !== 'active')) fail('FORBIDDEN');
    return agent;
  }
  async function project(signal) {
    return cached('project', signal, async () => validAgent(await meta('/agent/get', { agent_id: scope.agent_id }, signal)));
  }
  async function bindings(signal) {
    return cached('bindings', signal, async () => {
      await project(signal);
      const items = [];
      let total = 0;
      for (let offset = 0; offset < MAX_DIRECTORY; offset += 100) {
        const page = await meta('/agent-fixed-asset/list-with-detail', {
          agent_id: scope.agent_id, apply_visibility_filter: true, touch_usage: false, limit: 100, offset,
        }, signal);
        validAgent(page?.agent);
        if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0) fail('RESPONSE');
        total = page.total;
        for (const item of page.items) {
          if (!isObject(item) || !id(item.asset_id) || !['skill', 'llm_wiki', 'code_graph', 'chat_memory'].includes(item.asset_type)) fail('RESPONSE');
          items.push(item);
        }
        // Filtered pages can be empty while total counts unfiltered bindings.
        if (offset + 100 >= total) return items;
      }
      fail('DIRECTORY_LIMIT');
    });
  }
  async function acl(assetId, action, signal) {
    const result = await meta('/acl/check', { user_id: scope.user_id, agent_id: scope.agent_id, asset_id: assetId, action }, signal);
    if (result?.allowed !== true) fail('FORBIDDEN');
  }
  async function asset(assetId, type, signal, action = 'read') {
    // ACL and asset/get are deliberately never cached across calls.
    const result = await meta('/asset/get', { asset_id: assetId }, signal);
    if (!isObject(result) || result.asset_id !== assetId || result.team_id !== scope.team_id || result.asset_type !== type
      || (result.status && result.status !== 'active' && !(type === 'llm_wiki' && result.status === 'draft'))
      || (type === 'llm_wiki' && id(result.owner_user_id) && result.owner_user_id !== scope.user_id)) fail('FORBIDDEN');
    await acl(assetId, 'read', signal);
    if (type === 'skill') await acl(assetId, 'use', signal);
    if (!['read', 'use'].includes(action)) await acl(assetId, action, signal);
    return result;
  }
  async function ownSkills(signal) {
    return cached('ownSkills', signal, async () => {
      const items = [];
      for (let offset = 0; offset < MAX_DIRECTORY; offset += 100) {
        const page = await data('/v3/skill/list', { filters: { owner_agent_id: scope.agent_id }, pagination: { limit: 100, offset } }, signal);
        if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0) fail('RESPONSE');
        for (const row of page.items) {
          if (row.team_id !== scope.team_id || row.owner_agent_id !== scope.agent_id || !id(row.skill_id)) fail('FORBIDDEN');
          items.push(row);
        }
        if (offset + 100 >= page.total) return items;
      }
      fail('DIRECTORY_LIMIT');
    });
  }
  async function authorizeSkill(skillId, signal, action = 'read', requestedVersion) {
    const bound = (await bindings(signal)).some(b => b.asset_type === 'skill' && b.asset_id === skillId);
    if (!bound && !(await ownSkills(signal)).some(s => s.skill_id === skillId)) fail('FORBIDDEN');
    await asset(skillId, 'skill', signal, action);
    const summary = await data('/v3/skill/get', { skill_id: skillId, include_content: false, include_manifest: false,
      ...(requestedVersion !== undefined ? { version: requestedVersion } : {}) }, signal);
    if (summary?.skill_id !== skillId || summary.team_id !== scope.team_id || !id(summary.owner_agent_id)
      || (!bound && summary.owner_agent_id !== scope.agent_id)) fail('FORBIDDEN');
    return summary;
  }
  async function directory(signal) {
    const items = [];
    const errors = [];
    for (const b of await bindings(signal)) {
      try {
        await asset(b.asset_id, b.asset_type, signal);
        // Whitelisted directory fields only: content_ref/service_url/metadata are not routing instructions.
        items.push({ asset_id: b.asset_id, asset_type: b.asset_type, name: b.name,
          description: b.description ?? null, injection_mode: b.injection_mode,
          priority: b.priority, visibility: b.visibility, status: b.status });
      } catch (e) {
        if (e instanceof OfficialCoreError && e.code === 'FORBIDDEN') errors.push({ asset_id: b.asset_id, code: e.code });
        else throw e;
      }
    }
    return { items, total: items.length, partial: errors.length > 0, errors };
  }
  async function liveMemoryBindings(signal) {
    // A borrowed read never uses the general two-second metadata cache. Resolve
    // only this project's direct chat_memory bindings, not a source's bindings.
    validAgent(await meta('/agent/get', { agent_id: scope.agent_id }, signal));
    const items = [], seen = new Set();
    for (let offset = 0; offset < MAX_DIRECTORY; offset += 100) {
      const page = await meta('/agent-fixed-asset/list-with-detail', {
        agent_id: scope.agent_id, asset_types: ['chat_memory'], apply_visibility_filter: true,
        touch_usage: false, limit: 100, offset,
      }, signal);
      validAgent(page?.agent);
      if (!Array.isArray(page.items) || page.items.length > 100 || !integer(0)(page.total)) fail('RESPONSE');
      for (const entry of page.items) {
        if (!isObject(entry) || !id(entry.asset_id) || typeof entry.asset_type !== 'string') fail('RESPONSE');
        if (entry.asset_type !== 'chat_memory') continue;
        if (seen.has(entry.asset_id)) fail('RESPONSE');
        seen.add(entry.asset_id); items.push(entry);
      }
      if (offset + 100 >= page.total) return items;
    }
    fail('DIRECTORY_LIMIT');
  }
  async function borrowedSources(signal) {
    const items = [], errors = [], seen = new Set([scope.agent_id]);
    for (const entry of await liveMemoryBindings(signal)) {
      try {
        const detail = await asset(entry.asset_id, 'chat_memory', signal);
        const prefix = `chat_memory-${detail.team_id}-`;
        if (!detail.asset_id.startsWith(prefix)) fail('FORBIDDEN');
        const agentId = detail.asset_id.slice(prefix.length);
        if (!id(agentId)) fail('FORBIDDEN');
        if (seen.has(agentId)) continue;
        const agent = validAgent(await meta('/agent/get', { agent_id: agentId }, signal), agentId, false);
        if (!id(detail.owner_user_id) || detail.owner_user_id !== agent.owner_user_id
          || detail.asset_id !== `chat_memory-${agent.team_id}-${agent.agent_id}`) fail('FORBIDDEN');
        seen.add(agentId);
        items.push({
          source: { asset_id: detail.asset_id, agent_id: agent.agent_id,
            name: string(1, 512)(agent.name) ? agent.name : string(1, 512)(entry.name) ? entry.name : agent.agent_id },
          scope: { team_id: agent.team_id, user_id: agent.owner_user_id, agent_id: agent.agent_id },
        });
        if (items.length === 2) break; // official Proxy: self + at most two direct imports
      } catch (error) {
        const e = safeError(error);
        if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
        errors.push({ asset_id: entry.asset_id, code: e.code });
      }
    }
    return { items, partial: errors.length > 0, errors };
  }
  async function borrowedSource(assetId, signal) {
    const result = await borrowedSources(signal);
    const source = result.items.find(item => item.source.asset_id === assetId);
    if (!source) fail('FORBIDDEN');
    return source;
  }
  function validateBorrowedResult(value, source) {
    // Some official read responses omit isolation fields (L0 search, L2, L3).
    // When a response exposes one, reject inconsistencies before releasing data.
    const rows = [value, ...(Array.isArray(value?.messages) ? value.messages : []),
      ...(Array.isArray(value?.items) ? value.items : [])];
    for (const row of rows) if (isObject(row)) {
      for (const key of ['team_id', 'user_id', 'agent_id']) {
        if (row[key] !== undefined && row[key] !== source.scope[key]) fail('FORBIDDEN');
      }
    }
  }
  async function recall(input, signal) {
    const limit = input.limit ?? 5, errors = [], items = [], successfulReads = [];
    const self = { source: { asset_id: `chat_memory-${scope.team_id}-${scope.agent_id}`,
      agent_id: scope.agent_id, name: scope.agent_id }, scope };
    let sources = [];
    try {
      const resolved = await borrowedSources(signal); sources = resolved.items;
      errors.push(...resolved.errors.map(e => ({ operation: 'source_resolve', ...e })));
    } catch (error) {
      const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
      errors.push({ operation: 'source_resolve', code: e.code });
    }
    for (const source of [self, ...sources]) {
      for (const [operation, layer, key] of [['memory_search', 'l0', 'messages'], ['atomic_search', 'l1', 'items']]) {
        try {
          const result = await request(operation, { query: input.query, limit,
            ...(source === self ? {} : { source_asset_id: source.source.asset_id }) }, signal);
          if (!Array.isArray(result?.[key]) || result[key].length > 100) fail('RESPONSE');
          validateBorrowedResult(result, source);
          if (result.partial) errors.push({ source: source.source, operation, code: 'RESPONSE' });
          const hits = result[key].map(row => {
            if (!isObject(row) || !id(row.id) || typeof row.content !== 'string'
              || row.score !== undefined && (typeof row.score !== 'number' || !Number.isFinite(row.score))) fail('RESPONSE');
            const sourceSession = typeof row.session_id === 'string' && id(row.session_id) ? row.session_id : null;
            return { id: row.id, layer, content: row.content, text: row.content, source: source.source,
              sourceSession, ...(typeof row.role === 'string' ? { role: row.role } : {}),
              ...(typeof row.type === 'string' ? { type: row.type } : {}),
              ...(row.score !== undefined ? { score: row.score } : {}) };
          });
          items.push(...hits);
          successfulReads.push({ asset_id: source.source.asset_id, layer });
        } catch (error) {
          const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
          errors.push({ source: source.source, operation, code: e.code });
        }
      }
    }
    // Drop both layers if an import is revoked while another read is in flight.
    const revoked = new Set();
    for (const source of sources) {
      try {
        const current = await borrowedSource(source.source.asset_id, signal);
        if (JSON.stringify(current.scope) !== JSON.stringify(source.scope)) fail('FORBIDDEN');
      } catch (error) {
        const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
        revoked.add(source.source.asset_id); errors.push({ source: source.source, operation: 'source_recheck', code: e.code });
      }
    }
    const filtered = items.filter(item => !revoked.has(item.source.asset_id));
    filtered.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
    signalCheck(signal);
    const successfulRequests = successfulReads.filter(read => !revoked.has(read.asset_id)).length;
    return { ok: successfulRequests > 0, untrusted: true, items: filtered.slice(0, limit), partial: errors.length > 0, errors };
  }
  async function filterSkills(result, listing, signal) {
    if (!isObject(result)) fail('RESPONSE');
    const inputRows = listing ? [...(result.hits ?? []), ...(result.candidates ?? [])] : result.items;
    if (!Array.isArray(inputRows) || inputRows.length > MAX_DIRECTORY) fail('RESPONSE');
    const allowed = new Set();
    for (const skillId of new Set(inputRows.map(s => s?.skill_id))) {
      if (!id(skillId)) fail('RESPONSE');
      try { await authorizeSkill(skillId, signal); allowed.add(skillId); }
      catch (e) { if (!(e instanceof OfficialCoreError && e.code === 'FORBIDDEN')) throw e; }
    }
    if (listing) {
      const filtered = inputRows.some(s => !allowed.has(s.skill_id));
      return { ...result, listing: filtered ? '' : result.listing,
        hits: (result.hits ?? []).filter(s => allowed.has(s.skill_id)),
        candidates: (result.candidates ?? []).filter(s => allowed.has(s.skill_id)), filtered };
    }
    const items = result.items.filter(s => allowed.has(s.skill_id) && s.team_id === scope.team_id);
    return { ...result, items, ...(items.length !== result.items.length ? { total: items.length, filtered: true } : {}) };
  }
  async function request(operation, input = {}, signal) {
    signalCheck(signal);
    let def;
    try {
      if (typeof operation !== 'string' || !Object.hasOwn(definitions, operation)) fail('INVALID_INPUT');
      def = definitions[operation];
      if (def.hostOnly) fail('FORBIDDEN');
      input = copyInput(input);
      normalizeSceneInput(operation, input);
      if (!def.validate(input)) fail('INVALID_INPUT');
      boundedJSON(input);
      await project(signal);
      if (operation === 'project_recall') return await recall(input, signal);
      let source = null;
      if (input.source_asset_id !== undefined) {
        if (!def.memoryRead || def.write || input.current_session === true) fail('FORBIDDEN');
        source = await borrowedSource(input.source_asset_id, signal);
      }
      if (operation === 'asset_list') return await directory(signal);
      if (operation === 'knowledge_list') {
        const allowed = new Set((await directory(signal)).items.filter(a => ['llm_wiki', 'code_graph'].includes(a.asset_type)).map(a => a.asset_id));
        const r = await post(def.route, { agent_id: scope.agent_id }, signal, def);
        if (!Array.isArray(r?.items)) fail('RESPONSE');
        const items = r.items.filter(a => allowed.has(a.knowledge_id) && ['llm_wiki', 'code_graph'].includes(a.asset_type)
          && (a.agent_id === undefined || a.agent_id === scope.agent_id));
        return { ...r, items, total: items.length, filtered: items.length !== r.items.length };
      }
      if (def.assetType) {
        if (!(await bindings(signal)).some(b => b.asset_id === input[def.assetKey] && b.asset_type === def.assetType)) fail('FORBIDDEN');
        await asset(input[def.assetKey], def.assetType, signal);
      }
      if (def.byName) {
        const rows = (await ownSkills(signal)).filter(s => s.name === input.skill_name);
        if (rows.length !== 1) fail('FORBIDDEN');
        await authorizeSkill(rows[0].skill_id, signal, 'read', input.version);
      }
      if (def.skill) await authorizeSkill(input.skill_id, signal, def.action ?? (def.write ? 'write' : 'read'), input.version);
      let body = { ...input };
      delete body.source_asset_id;
      if (Object.hasOwn(body, 'current_session')) {
        if (body.current_session) body.session_id = sessionId;
        delete body.current_session;
      }
      if (def.session) body.session_id = sessionId;
      if (['skill_conversation_add', 'skill_force_archive', 'skill_extract'].includes(operation)) body.space_id = serviceId;
      if (operation === 'skill_conversation_add') body.messages = body.messages.map(m => ({ ...m,
        ...(typeof m.timestamp === 'string' ? { timestamp: Date.parse(m.timestamp) } : {}) }));
      if (operation === 'skill_list') body.filters = { ...body.filters, owner_agent_id: scope.agent_id };
      if (operation === 'wiki_read') { body.refs = [body.path]; delete body.path; }
      if (operation === 'wiki_search') body.limit ??= 20;
      if (operation === 'code_search') { body.limit ??= 10; if (body.kind === 'any') delete body.kind; }
      // pipeline status contains global session identifiers; do not inject it into context/model output.
      const result = source
        ? await post(def.route, { ...body, ...source.scope }, signal, { ...def, requestScope: source.scope })
        : def.panel || def.hostOnly ? await post(def.route, def.hostOnly ? {} : body, signal, def)
          : await data(def.route, body, signal, def);
      signalCheck(signal);
      if (source) {
        const current = await borrowedSource(source.source.asset_id, signal);
        if (JSON.stringify(current.scope) !== JSON.stringify(source.scope)) fail('FORBIDDEN');
        validateBorrowedResult(result, source);
      }
      if (def.collection) return await filterSkills(result, operation === 'skill_listing', signal);
      if (def.skill && operation === 'skill_versions') {
        if (!Array.isArray(result?.items) || result.items.some(s => s.skill_id !== input.skill_id || s.team_id !== scope.team_id)) fail('FORBIDDEN');
      }
      if (operation === 'skill_get' || def.byName) {
        if (result?.team_id !== scope.team_id || (def.byName && result.owner_agent_id !== scope.agent_id)
          || (!def.byName && result.skill_id !== input.skill_id)) fail('FORBIDDEN');
      }
      return result;
    } catch (error) { guard(); throw safeError(error); }
    finally { if (def?.write) invalidate(); }
  }
  async function context(signal) {
    signalCheck(signal);
    const result = { untrusted: true, core: null, scenarios: null, skills: null, assets: null,
      prompt: null, importedAgents: [], borrowed: [], partial: false, errors: [], truncated: [] };
    // Per-section bounds are JSON UTF-8 byte limits, in addition to the transport's 8 MiB bound.
    const limits = { core: 128 * 1024, scenarios: 128 * 1024, skills: 128 * 1024, assets: 128 * 1024, prompt: 64 * 1024 };
    const operations = [
      ['core', () => request('core_read', {}, signal)],
      ['scenarios', () => request('scenario_ls', {}, signal)],
      ['skills', () => request('skill_listing', { char_budget: 32000 }, signal)],
      ['assets', () => request('asset_list', {}, signal)],
      ['prompt', async () => { const a = validAgent(await meta('/agent/get', { agent_id: scope.agent_id }, signal)); return a.prompt ?? null; }],
    ];
    // Sequential loading bounds metadata fanout and keeps errors attributable to sections.
    for (const [section, load] of operations) {
      try {
        const value = await load();
        if (Buffer.byteLength(JSON.stringify(value), 'utf8') > limits[section]) {
          result.truncated.push(section); result.errors.push({ section, code: 'TOO_LARGE' }); result.partial = true;
        } else result[section] = value;
        if (value?.partial) { result.partial = true; result.errors.push({ section, code: 'FORBIDDEN' }); }
      } catch (error) {
        const e = safeError(error);
        if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
        result.partial = true; result.errors.push({ section, code: e.code });
      }
    }
    try {
      const imported = await borrowedSources(signal);
      result.importedAgents = imported.items.map(item => ({ ...item.source,
        team_id: item.scope.team_id, user_id: item.scope.user_id }));
      if (imported.partial) { result.partial = true; result.errors.push(...imported.errors.map(e => ({ section: 'borrowed', ...e }))); }
      for (const item of imported.items) {
        const borrowed = { source: item.source, core: null, scenarios: null, partial: false, errors: [] };
        for (const [section, operation] of [['core', 'core_read'], ['scenarios', 'scenario_ls']]) {
          try {
            const value = await request(operation, { source_asset_id: item.source.asset_id }, signal);
            if (Buffer.byteLength(JSON.stringify(value), 'utf8') > limits[section]) fail('TOO_LARGE');
            borrowed[section] = value;
          } catch (error) {
            const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
            borrowed.partial = true; borrowed.errors.push({ section, code: e.code });
          }
        }
        // Revalidate after both sections so a mid-read revocation releases no
        // previously fetched body from that borrowed source.
        try {
          const current = await borrowedSource(item.source.asset_id, signal);
          if (JSON.stringify(current.scope) !== JSON.stringify(item.scope)) fail('FORBIDDEN');
        } catch (error) {
          const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
          borrowed.core = null; borrowed.scenarios = null; borrowed.partial = true;
          borrowed.errors.push({ section: 'source_recheck', code: e.code });
        }
        result.borrowed.push(borrowed);
        if (borrowed.partial) { result.partial = true; result.errors.push({ section: 'borrowed', asset_id: item.source.asset_id, code: 'FORBIDDEN' }); }
      }
    } catch (error) {
      const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
      result.partial = true; result.errors.push({ section: 'borrowed', code: e.code });
    }
    // A later borrowed source may have been read after an earlier one's ACL or
    // binding changed; recheck all sources before releasing the combined context.
    for (const borrowed of result.borrowed) {
      try {
        const current = await borrowedSource(borrowed.source.asset_id, signal);
        const original = result.importedAgents.find(item => item.asset_id === borrowed.source.asset_id);
        if (!original || current.scope.user_id !== original.user_id || current.scope.team_id !== original.team_id
          || current.source.agent_id !== original.agent_id) fail('FORBIDDEN');
      } catch (error) {
        const e = safeError(error); if (['REVOKED', 'ABORTED'].includes(e.code)) throw e;
        borrowed.core = null; borrowed.scenarios = null; borrowed.partial = true;
        borrowed.errors.push({ section: 'source_recheck', code: e.code });
        result.partial = true; result.errors.push({ section: 'borrowed', asset_id: borrowed.source.asset_id, code: e.code });
      }
    }
    signalCheck(signal);
    return result;
  }
  return Object.freeze({ request, context, project_recall: (input, signal) => request('project_recall', input, signal) });
}
