import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from './backend.mjs';

// All transports are injected. Tests never contact services or read real keys,
// discover sessions, install packages, or create remote memory.
const KEY = 'mock-business-key-only';
const USER = 'usr-owner';
const TEAM = 'team-owned';
const AGENT = 'agent-owned';
const ROOT = 'session-test-root';
const BUCKET = 'gpt-memory-v1-' + 'a'.repeat(64);
const OLD_BUCKET = 'gpt-memory-v1-' + 'b'.repeat(64);
const FOREIGN_BUCKET = 'gpt-memory-v1-' + 'c'.repeat(64);
const LEGACY_SOURCE = 'session-8067beb7-aeae-4f89-b498-a1dc15ebb766';
const LEGACY_HISTORY = 'dsh-history-' + LEGACY_SOURCE;
const reply = data => Response.json({ code: 0, data });
const binding = (patch = {}) => ({ id: 'bind-test', generation: 'generation-1', sessionId: ROOT, agentId: AGENT, teamId: TEAM,
  userId: USER, enabled: true, createdAt: '2026-01-01T00:00:00.000Z', status: { phase: 'ready', confirmed: 1, pending: false, buckets: [BUCKET], activationSeq: 10 }, ...patch });
const record = (patch = {}) => ({ sessionId: BUCKET, marker: 'gpt-memory-v1:' + 'd'.repeat(64),
  fragment: { id: 'e'.repeat(64), sessionId: ROOT, seq: 12, turn: 0, part: '0.0', role: 'user', text: 'A synthetic project note.' }, ...patch });
function harness(options = {}) {
  const state = {
    settings: { coreURL: 'http://127.0.0.1:8420', proxyURL: 'http://127.0.0.1:8096', panelURL: 'http://127.0.0.1:8125', userKey: KEY, defaultTeamId: TEAM },
    sessions: [{ id: ROOT, title: 'Synthetic root', provider: 'openai', model: 'gpt-test', eligible: true, live: true }],
    bindings: [], online: true, requests: [], mutations: [], saves: [],
    ...options.state,
  };
  const backend = createBackend({
    getSettings: () => structuredClone(state.settings), getBindings: () => structuredClone(state.bindings),
    getSessions: () => structuredClone(state.sessions), connectorStatus: () => ({ online: state.online, lastSeen: new Date().toISOString() }),
    saveSettings: async patch => { state.saves.push(structuredClone(patch)); Object.assign(state.settings, patch); },
    mutateBinding: async (op, input) => {
      state.mutations.push({ op, input: structuredClone(input) });
      assert.equal(input.bindingGrant, true);
      if (op === 'disconnect') {
        const existing = state.bindings.find(b => b.id === input.id);
        existing.enabled = false;
        return structuredClone(existing);
      }
      for (const b of state.bindings) if (b.sessionId === input.sessionId && b.enabled) b.enabled = false;
      const next = binding({ id: 'bind-' + (state.bindings.length + 1), generation: 'generation-' + (state.bindings.length + 1),
        sessionId: input.sessionId, agentId: input.agentId, teamId: input.teamId, userId: input.userId,
        status: { phase: 'waiting', confirmed: 0, pending: false, buckets: [] } });
      state.bindings.push(next);
      return structuredClone(next);
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : undefined;
      const request = { url, path, init, body };
      state.requests.push(request);
      if (options.fetch) {
        const result = await options.fetch(request, state);
        if (result !== undefined) return result;
      }
      if (path === '/health') return Response.json({ status: 'ok' });
      if (path === '/v3/meta/auth/verify') return reply({ valid: true, user: { user_id: USER, username: 'Synthetic owner' } });
      if (path === '/v3/meta/team/list') return reply({ items: [{ team_id: TEAM, name: 'Synthetic team', owner_user_id: USER }], total: 1, offset: body.offset, limit: body.limit });
      if (path === '/v3/meta/agent/list') return reply({ items: [{ agent_id: AGENT, team_id: TEAM, owner_user_id: USER, name: 'Synthetic memory', visibility: 'private' }], total: 1 });
      if (path === '/v3/meta/agent/get') return reply({ agent_id: body.agent_id, team_id: TEAM, owner_user_id: USER, visibility: 'private' });
      if (path === '/v3/meta/agent/create') return reply({ ...body, agent_id: 'agent-created' });
      if (path === '/v3/conversation/search') return reply({ messages: [] });
      if (path === '/v3/conversation/add') return reply({ total_count: 1, accepted_ids: ['message-created'], accepted_versions: ['v1'] });
      if (path === '/v3/conversation/query') return reply({ total: 0, messages: [] });
      throw new Error('Unmocked synthetic endpoint');
    },
  });
  return { backend, state };
}
async function rejectsCode(operation, code) {
  await assert.rejects(operation, error => error.code === code && error.message !== KEY && !error.message.includes(KEY));
}

test('catalog uses Tencent auth schema, paginates, and filters to owned visible agents', async () => {
  const agents = Array.from({ length: 101 }, (_, i) => ({ agent_id: 'agent-' + i, team_id: TEAM, owner_user_id: USER, visibility: 'private', name: 'Memory ' + i }));
  agents[1].owner_user_id = 'usr-foreign'; agents[2].team_id = 'team-invisible'; agents[3].status = 'inactive';
  agents[4].name = 'reflected ' + KEY;
  const { backend, state } = harness({ fetch: request => {
    if (request.path === '/v3/meta/agent/list') {
      assert.deepEqual(Object.keys(request.body).sort(), ['limit', 'offset', 'owner_user_id']);
      assert.equal(request.body.owner_user_id, USER);
      return reply({ items: agents.slice(request.body.offset, request.body.offset + 100), total: agents.length });
    }
  } });
  const result = await backend.catalog();
  assert.equal(result.ok, true); assert.equal(result.memories.length, 98);
  assert.equal(result.user.id, USER);
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.deepEqual(state.requests.filter(r => r.path.endsWith('agent/list')).map(r => r.body.offset), [0, 100]);
  const auth = state.requests.find(r => r.path.endsWith('auth/verify'));
  assert.deepEqual(auth.body, { user_key: KEY });
  assert.equal(auth.init.headers['x-tdai-user-key'], KEY);
  assert.equal(auth.init.headers['x-tdai-service-id'], 'default');
  assert.equal(auth.init.redirect, 'error'); assert.ok(auth.init.signal instanceof AbortSignal);
});

test('catalog refuses oversized or inconsistent pagination rather than presenting incomplete ownership', async () => {
  for (const data of [{ items: [], total: 1001 }, { items: [], total: 1 }]) {
    const { backend } = harness({ fetch: ({ path }) => path.endsWith('agent/list') ? reply(data) : undefined });
    await rejectsCode(() => backend.catalog(), data.total > 1000 ? 'CATALOG_LIMIT' : 'INVALID_RESPONSE');
  }
});

test('memory creation is private and supplies verified owner metadata', async () => {
  const { backend, state } = harness();
  const result = await backend.handle('/api/memories', { teamId: TEAM, name: ' Project memory ', description: 'Synthetic description' });
  assert.deepEqual(result.memory, { id: 'agent-created', name: 'Project memory', teamId: TEAM, ownerId: USER });
  const created = state.requests.find(r => r.path.endsWith('agent/create')).body;
  assert.equal(created.visibility, 'private'); assert.equal(created.owner_user_id, USER);
  assert.equal(JSON.parse(created.metadata_json).owner_user_id, USER);
  assert.equal(state.requests.filter(r => r.path.endsWith('/create')).length, 1);
  await rejectsCode(() => backend.handle('/api/memories', { teamId: 'team-not-visible', name: 'Forbidden' }), 'TEAM_NOT_FOUND');
});

test('settings preserve blank credentials, omit secrets, and restrict insecure remote URLs', async () => {
  const { backend, state } = harness();
  const saved = await backend.handle('/api/settings', { userKey: '   ', defaultTeamId: TEAM });
  assert.equal(state.settings.userKey, KEY); assert.ok(!Object.hasOwn(state.saves[0], 'userKey'));
  assert.equal(saved.settings.credentialConfigured, true); assert.ok(!JSON.stringify(saved).includes(KEY));
  for (const coreURL of ['http://remote.example:8420', 'https://user:password@example.com', 'http://127.0.0.1:8420/?key=bad', 'file:///tmp/test', 'https://example.com/private', 'https://example.com/#fragment']) {
    await rejectsCode(() => backend.handle('/api/settings', { coreURL }), 'INVALID_URL');
  }
  await backend.handle('/api/settings', { coreURL: 'https://memory.example', userKey: 'replacement-mock-key' });
  assert.equal(state.settings.coreURL, 'https://memory.example');
  assert.equal(state.settings.userKey, 'replacement-mock-key');
});

test('credentials and verification change with current settings on subsequent I/O', async () => {
  const { backend, state } = harness();
  await backend.catalog();
  state.settings.userKey = 'rotated-mock-key';
  await backend.catalog();
  const auth = state.requests.filter(r => r.path.endsWith('auth/verify'));
  assert.equal(auth.length, 2); assert.equal(auth[1].body.user_key, 'rotated-mock-key');
  assert.equal(state.requests.at(-1).init.headers['x-tdai-user-key'], 'rotated-mock-key');
});

test('missing credential files fail safely without path or raw error exposure', async () => {
  const { backend, state } = harness();
  state.settings.userKeyFile = 'Z:\\mock-only-nonexistent-directory\\credential-never-created';
  await assert.rejects(() => backend.catalog(), error => error.code === 'CREDENTIAL_ERROR' && !error.message.includes('mock-only') && !error.message.includes(KEY));
  assert.equal(state.requests.length, 0);
});

test('only connector-reported eligible sessions can be connected, with UI grants and identical no-op', async () => {
  const { backend, state } = harness();
  await rejectsCode(() => backend.handle('/api/bindings', { sessionId: 'session-unknown', agentId: AGENT, teamId: TEAM }), 'SESSION_NOT_ELIGIBLE');
  state.sessions.push({ id: 'session-child', eligible: false, parentSessionId: ROOT });
  await rejectsCode(() => backend.handle('/api/bindings', { sessionId: 'session-child', agentId: AGENT, teamId: TEAM }), 'SESSION_NOT_ELIGIBLE');
  assert.equal(state.mutations.length, 0);
  const result = await backend.handle('/api/bindings', { sessionId: ROOT, agentId: AGENT, teamId: TEAM, userId: 'usr-forged', bindingGrant: false });
  assert.equal(result.binding.userId, USER); assert.equal(state.mutations[0].input.bindingGrant, true);
  await backend.handle('/api/bindings', { sessionId: ROOT, agentId: AGENT, teamId: TEAM });
  assert.equal(state.mutations.length, 1);
  state.online = false;
  await rejectsCode(() => backend.handle('/api/bindings', { sessionId: ROOT, agentId: AGENT, teamId: TEAM }), 'CONNECTOR_OFFLINE');
  await rejectsCode(() => backend.bridgeMemory({ action: 'connect', bindingId: 'bind-1', generation: 'generation-1' }), 'INVALID_INPUT');
  assert.equal(state.mutations.length, 1);
});

test('local UI disconnect works without Core credentials and preserves historical bindings', async () => {
  const { backend, state } = harness({ state: { bindings: [binding()] } });
  delete state.settings.userKey; state.online = false;
  const result = await backend.handle('/api/bindings/disconnect', { id: 'bind-test' });
  assert.equal(result.binding.enabled, false); assert.equal(state.bindings.length, 1);
  assert.equal(state.requests.length, 0); assert.equal(state.mutations[0].op, 'disconnect');
  state.settings.userKey = KEY; state.online = true;
  const reconnected = await backend.handle('/api/bindings', { sessionId: ROOT, agentId: AGENT, teamId: TEAM });
  assert.notEqual(reconnected.binding.generation, 'generation-1'); assert.equal(state.bindings.length, 2);
});

test('bridge fixes tenant, bucket and source for create and lookup', async () => {
  const prepared = record();
  const { backend, state } = harness({ state: { bindings: [binding()] }, fetch: ({ path, body }) => {
    if (path === '/v3/conversation/query') return reply({ total: 1, messages: [{ id: 'message-existing', team_id: TEAM, agent_id: AGENT, user_id: USER,
      session_id: BUCKET, role: 'user', content: JSON.stringify({ marker: prepared.marker, fragment: prepared.fragment }) }] });
  } });
  const input = { bindingId: 'bind-test', generation: 'generation-1', record: prepared, teamId: 'team-forged' };
  assert.equal(await backend.bridgeMemory({ action: 'create', ...input }), null);
  const found = await backend.bridgeMemory({ action: 'lookup', ...input });
  assert.equal(found.length, 1); assert.equal(found[0].fragment.sessionId, ROOT);
  for (const request of state.requests.filter(r => r.path.startsWith('/v3/conversation/'))) {
    assert.equal(request.body.session_id, BUCKET); assert.equal(request.body.user_id, USER);
    assert.equal(request.body.agent_id, AGENT); assert.equal(request.body.team_id, TEAM);
    assert.match(request.init.headers.authorization, /^Bearer \S+$/);
    assert.ok(!request.init.headers.authorization.includes(KEY));
    assert.equal(request.init.headers['x-tdai-user-key'], KEY);
  }
});

test('lookup rejects a foreign source or reflected credential in stored confirmation records', async () => {
  for (const fragment of [{ ...record().fragment, sessionId: 'session-other' }, { ...record().fragment, text: KEY }]) {
    const { backend } = harness({ state: { bindings: [binding()] }, fetch: ({ path }) => {
      if (path === '/v3/conversation/query') return reply({ total: 1, messages: [{ id: 'message-corrupted', team_id: TEAM, agent_id: AGENT, user_id: USER,
        session_id: BUCKET, role: 'user', content: JSON.stringify({ marker: record().marker, fragment }) }] });
    } });
    await rejectsCode(() => backend.bridgeMemory({ action: 'lookup', bindingId: 'bind-test', generation: 'generation-1', record: record() }), 'INVALID_RESPONSE');
  }
});

test('bridge rejects stale generations, revoked bindings and forged fragment sources before writes', async () => {
  const { backend, state } = harness({ state: { bindings: [binding()] } });
  const input = { action: 'create', bindingId: 'bind-test', generation: 'generation-1', record: record() };
  await rejectsCode(() => backend.bridgeMemory({ ...input, generation: 'old-generation' }), 'BINDING_REVOKED');
  await rejectsCode(() => backend.bridgeMemory({ ...input, record: record({ fragment: { ...record().fragment, sessionId: 'session-other' } }) }), 'INVALID_RECORD');
  await rejectsCode(() => backend.bridgeMemory({ ...input, record: record({ sessionId: 'arbitrary-session' }) }), 'INVALID_RECORD');
  await rejectsCode(() => backend.bridgeMemory({ ...input, record: record({ fragment: { ...record().fragment, seq: 1 } }) }), 'INVALID_RECORD');
  state.bindings[0].enabled = false;
  await rejectsCode(() => backend.bridgeMemory(input), 'BINDING_REVOKED');
  assert.equal(state.requests.filter(r => r.path === '/v3/conversation/add').length, 0);
  assert.equal(state.mutations.length, 0);
});

test('bridge rechecks disconnect after asynchronous tenant verification', async () => {
  const { backend, state } = harness({ state: { bindings: [binding()] }, fetch: ({ path }, current) => {
    if (path.endsWith('agent/get')) current.bindings[0].enabled = false;
  } });
  await rejectsCode(() => backend.bridgeMemory({ action: 'create', bindingId: 'bind-test', generation: 'generation-1', record: record() }), 'BINDING_REVOKED');
  assert.equal(state.requests.filter(r => r.path === '/v3/conversation/add').length, 0);
});

test('search uses same-memory historical bindings and exact sessions, never cross-agent search', async () => {
  const old = binding({ id: 'bind-old', generation: 'old', enabled: false, sessionId: 'session-old', status: { buckets: [OLD_BUCKET, 'forged-bucket'] } });
  const legacy = binding({ id: 'bind-legacy', sessionId: LEGACY_SOURCE, legacy: true, enabled: false, status: { buckets: [] } });
  const foreign = binding({ id: 'bind-other', agentId: 'agent-other', sessionId: 'session-foreign', status: { buckets: [FOREIGN_BUCKET] } });
  const { backend, state } = harness({ state: { bindings: [binding(), old, legacy, foreign] }, fetch: ({ path, body }) => {
    if (path === '/v3/conversation/search' && body.session_id === BUCKET) return reply({ messages: [
      { id: 'hit-safe', role: 'user', content: JSON.stringify({ marker: record().marker, fragment: { ...record().fragment, text: 'project ' + KEY } }), score: 0.8 },
      { id: 'hit-cross-source', role: 'user', content: JSON.stringify({ marker: record().marker, fragment: { ...record().fragment, sessionId: 'session-foreign' } }), score: 0.9 },
    ] });
  } });
  const result = await backend.handle('/api/search', { agentId: AGENT, teamId: TEAM, query: 'project', limit: 10 });
  const queried = state.requests.filter(r => r.path === '/v3/conversation/search').map(r => r.body.session_id);
  assert.deepEqual(new Set(queried), new Set([BUCKET, OLD_BUCKET, LEGACY_SOURCE, LEGACY_HISTORY]));
  assert.ok(!queried.includes('session-foreign')); assert.ok(!queried.includes(FOREIGN_BUCKET));
  assert.ok(state.requests.every(r => !r.path.includes('atomicsearch')));
  assert.equal(result.items.length, 1); assert.equal(result.items[0].sourceSession, ROOT);
  assert.ok(!JSON.stringify(result).includes(KEY)); assert.equal(result.partial, true);
});

test('legacy historical import is included only for its exact original memory', async () => {
  const { backend, state } = harness({ state: { bindings: [binding({ agentId: 'agent-legacy', legacy: true, sessionId: LEGACY_SOURCE, status: { buckets: [] } }), binding()] } });
  await backend.handle('/api/search', { agentId: AGENT, teamId: TEAM, query: 'test' });
  assert.ok(!state.requests.some(r => r.body?.session_id === LEGACY_HISTORY || r.body?.session_id === LEGACY_SOURCE));
});

test('all failed searches explicitly report partial instead of successful empty recall', async () => {
  const { backend } = harness({ state: { bindings: [binding()] }, fetch: ({ path }) => {
    if (path === '/v3/conversation/search') throw new Error('raw error with ' + KEY);
  } });
  const result = await backend.handle('/api/search', { agentId: AGENT, teamId: TEAM, query: 'test' });
  assert.equal(result.ok, true); assert.equal(result.partial, true); assert.deepEqual(result.items, []);
  assert.match(result.warning, /检索不完整/); assert.ok(!JSON.stringify(result).includes(KEY));
});

test('health alone never yields model readiness or confirmed recall', async () => {
  const { backend } = harness({ state: { online: false }, fetch: ({ path }) => path.endsWith('auth/verify') ? reply({ valid: false, user: null }) : undefined });
  const result = await backend.handle('/api/check', {});
  const checks = Object.fromEntries(result.checks.map(check => [check.name, check]));
  assert.equal(checks.core.state, 'pass'); assert.equal(checks.proxy.state, 'pass'); assert.equal(checks.auth.state, 'fail');
  assert.equal(checks.connector.state, 'warn'); assert.equal(checks.sync.state, 'warn'); assert.equal(checks.recall.state, 'warn');
  assert.match(checks.upstream.detail, /DeepSeek/); assert.ok(!JSON.stringify(result).includes(KEY));
});

test('guide validates SSH substitutions and supplies placeholders for every client', async () => {
  const { backend, state } = harness();
  for (const client of ['dsh', 'claude-code', 'codex', 'openclaw', 'custom']) {
    const guide = await backend.handle('/api/guide', { client, agentId: AGENT, teamId: TEAM, host: 'memory.example', sshUser: 'memory_user' });
    assert.equal(guide.ok, true); assert.ok(!JSON.stringify(guide).includes(KEY));
    assert.ok(guide.notes.some(note => note.includes('DeepSeek')));
    assert.ok(guide.steps.some(step => step.includes('ssh -N') && step.endsWith('memory_user@memory.example')));
    assert.ok(guide.notes.some(note => note.includes('start-linux.sh') && note.includes('24')));
    assert.match(guide.config, /<[A-Z_]+>/);
  }
  for (const patch of [{ host: 'host;whoami', sshUser: 'user' }, { host: '-oProxyCommand=bad', sshUser: 'user' }, { host: 'example.com', sshUser: 'a;whoami' }, { host: 'example.com', sshUser: '-root' }, { host: 'a\nother', sshUser: 'user' }]) {
    await rejectsCode(() => backend.handle('/api/guide', { client: 'custom', ...patch }), 'INVALID_INPUT');
  }
  assert.equal(state.requests.length, 0);
});

test('bounded metadata transport rejects redirects, oversized bodies and malformed envelopes with sanitized errors', async () => {
  const cases = [
    ['REDIRECT_ERROR', () => new Response('', { status: 302, headers: { location: 'https://untrusted.example/' } })],
    ['RESPONSE_TOO_LARGE', () => new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } })],
    ['RESPONSE_TOO_LARGE', () => new Response(new Uint8Array(2 * 1024 * 1024 + 1))],
    ['INVALID_RESPONSE', () => new Response('not json ' + KEY)],
    ['API_ERROR', () => Response.json({ code: 123, message: 'raw error ' + KEY, data: {} })],
    ['AUTH_FAILED', () => new Response(KEY, { status: 401 })],
    ['TRANSPORT_ERROR', () => { throw new Error('raw transport ' + KEY); }],
  ];
  for (const [code, response] of cases) {
    const { backend } = harness({ fetch: () => response() });
    await assert.rejects(() => backend.catalog(), error => error.code === code && !error.message.includes(KEY) && !error.message.includes('untrusted.example'));
  }
});

test('native timeout cancels an unresponsive mock without leaking credentials', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let observedSignal;
  const { backend } = harness({ fetch: ({ init }) => { observedSignal = init.signal; return new Promise(() => {}); } });
  const pending = backend.catalog();
  for (let index = 0; index < 10 && !observedSignal; index++) await Promise.resolve();
  assert.ok(observedSignal);
  const assertion = rejectsCode(() => pending, 'TIMEOUT');
  t.mock.timers.tick(10001);
  await assertion; assert.equal(observedSignal.aborted, true);
});
