import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfficialCore, OfficialCoreError } from './official-core.mjs';

const NODE = 'tenant-team';
const USER = 'tenant-user';
const AGENT = 'tenant-agent';
const SESSION = 'session-1';

function response(data, code = 0) {
  return new Response(JSON.stringify({ code, ...(data === undefined ? {} : { data }) }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function makeCore(fetchImpl, check = () => true) {
  return createOfficialCore({
    baseURL: 'http://127.0.0.1:8437',
    panelURL: 'http://127.0.0.1:8438',
    tenant: { team_id: NODE, user_id: USER, agent_id: AGENT },
    sessionId: SESSION,
    getCredential: () => ({ apiKey: 'synthetic-key', userKey: 'synthetic-user-key' }),
    fetch: fetchImpl,
    check,
  });
}

function agent() {
  return { agent_id: AGENT, team_id: NODE, owner_user_id: USER, status: 'active', prompt: 'safe prompt' };
}

function urlPath(url) { return new URL(url).pathname; }

function baseFetch(calls, extra = () => undefined) {
  return async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: urlPath(url), body, headers: init.headers, signal: init.signal });
    const override = await extra(url, init, body);
    if (override) return override;
    if (urlPath(url) === '/v3/meta/agent/get') return response(agent());
    return response({ ok: true });
  };
}

test('core validates real schemas, integers, five roles and fixed tenant/session routing', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls));
  await assert.rejects(() => core.request('memory_query', { limit: 1.5 }), e => e instanceof OfficialCoreError && e.code === 'INVALID_INPUT');
  await assert.rejects(() => core.request('memory_query', { scope: 'attacker' }), e => e.code === 'INVALID_INPUT');

  const messages = [
    { role: 'user', content: 'u', timestamp: 1 },
    { role: 'assistant', content: 'a', timestamp: 2 },
    { role: 'system', content: 's', timestamp: 3 },
    { role: 'tool_call', content: 'call', tool_call_id: 'tc' },
    { role: 'tool_result', content: 'result', tool_call_id: 'tc' },
  ];
  const result = await core.request('skill_conversation_add', { messages, strict_mode: true });
  assert.deepEqual(result, { ok: true });
  const sent = calls.find(c => c.path === '/v3/skill/conversation/add');
  assert.deepEqual(sent.body.messages, messages);
  assert.equal(sent.body.session_id, SESSION);
  assert.equal(sent.body.space_id, 'default');
  assert.equal(sent.body.team_id, NODE);
  assert.equal(sent.body.user_id, USER);
  assert.equal(sent.body.agent_id, AGENT);
  assert.equal(sent.body.scope, undefined);

  await core.request('memory_query', { current_session: true });
  await core.request('memory_query', { current_session: false });
  const sessionQuery = calls.filter(c => c.path === '/v3/conversation/query');
  assert.equal(sessionQuery[0].body.session_id, SESSION);
  assert.equal(sessionQuery[1].body.session_id, undefined);
});

test('core uses the frozen knowledge-api.ts agent-fixed BFF route and filters foreign rows', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls, (url, init, body) => {
    if (urlPath(url) === '/v3/meta/agent-fixed-asset/list-with-detail') return response({ agent: agent(), items: [{ asset_id: 'wiki-1', asset_type: 'llm_wiki' }], total: 1 });
    if (urlPath(url) === '/v3/meta/asset/get') return response({ asset_id: 'wiki-1', asset_type: 'llm_wiki', team_id: NODE, status: 'draft' });
    if (urlPath(url) === '/v3/meta/acl/check') return response({ allowed: true });
    if (urlPath(url) === '/api/v1/knowledge/agent-fixed') return response({ items: [
      { knowledge_id: 'wiki-1', asset_type: 'llm_wiki', agent_id: AGENT },
      { knowledge_id: 'other', asset_type: 'llm_wiki', agent_id: 'other-agent' },
    ], total: 2 });
    return undefined;
  }));
  const result = await core.request('knowledge_list');
  assert.deepEqual(result.items, [{ knowledge_id: 'wiki-1', asset_type: 'llm_wiki', agent_id: AGENT }]);
  const panelCall = calls.find(c => c.path === '/api/v1/knowledge/agent-fixed');
  assert.equal(panelCall.body.agent_id, AGENT);
});

test('core returns official data, maps 200 envelope errors, and allows missing delete data', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls, (url, init, body) => {
    if (urlPath(url) === '/v3/atomic/update') return response({ message: 'upstream rejected' }, 17);
    if (urlPath(url) === '/v3/atomic/delete') return response(undefined);
    return undefined;
  }));
  await assert.rejects(() => core.request('atomic_update', { id: 'm1', content: 'x' }), e => e.code === 'UPSTREAM');
  assert.equal(await core.request('atomic_delete', { ids: ['m1'] }), null);
  const deleteCall = calls.find(c => c.path === '/v3/atomic/delete');
  assert.equal(deleteCall.body.team_id, NODE);
});

test('core abort and revocation stop in-flight work', async () => {
  let release;
  const calls = [];
  const pendingFetch = baseFetch(calls, async (url, init) => {
    if (urlPath(url) !== '/v3/meta/agent/get') {
      await new Promise((resolve, reject) => {
        release = resolve;
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return response({ ok: true });
  });
  const core = makeCore(pendingFetch);
  const controller = new AbortController();
  const aborted = core.request('core_read', {}, controller.signal);
  controller.abort();
  await assert.rejects(aborted, e => e.code === 'ABORTED');
  release?.();

  let active = true;
  let finish;
  const revokedFetch = baseFetch([], async (url, init) => {
    if (urlPath(url) === '/v3/core/read') {
      await new Promise(resolve => { finish = resolve; });
      return response({ content: 'late' });
    }
    return undefined;
  });
  const revoked = makeCore(revokedFetch, () => active).request('core_read');
  await new Promise(resolve => setImmediate(resolve));
  active = false;
  finish?.();
  await assert.rejects(revoked, e => e.code === 'REVOKED');
});

test('core denies foreign skill assets before returning upstream content', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls, (url, init, body) => {
    if (urlPath(url) === '/v3/meta/agent-fixed-asset/list-with-detail') {
      return response({ agent: agent(), items: [{ asset_id: 'skill-foreign', asset_type: 'skill' }], total: 1 });
    }
    if (urlPath(url) === '/v3/meta/asset/get') {
      return response({ asset_id: 'skill-foreign', asset_type: 'skill', team_id: 'other-team', status: 'active' });
    }
    if (urlPath(url) === '/v3/meta/acl/check') return response({ allowed: true });
    return undefined;
  }));
  await assert.rejects(() => core.request('skill_get', { skill_id: 'skill-foreign' }), e => e.code === 'FORBIDDEN');
  assert.equal(calls.some(c => c.path === '/v3/skill/get'), false);
});

test('core context exposes stable sections and partial errors without leaking pipeline status', async () => {
  const core = makeCore(baseFetch([], (url, init, body) => {
    if (urlPath(url) === '/v3/core/read') return response({ text: 'core' });
    if (urlPath(url) === '/v3/scenario/ls') return response({ items: [] });
    if (urlPath(url) === '/v3/skill/listing') return response({ listing: '', hits: [], candidates: [] });
    if (urlPath(url) === '/v3/meta/agent-fixed-asset/list-with-detail') return response({ agent: agent(), items: [], total: 0 });
    return undefined;
  }));
  const context = await core.context();
  assert.deepEqual(Object.keys(context).sort(), ['assets', 'borrowed', 'core', 'errors', 'importedAgents', 'partial', 'prompt', 'scenarios', 'skills', 'truncated', 'untrusted'].sort());
  assert.equal(context.untrusted, true);
  assert.equal(Object.hasOwn(context, 'pipeline_status'), false);
});

const borrowedAgent = (suffix, extra = {}) => ({ agent_id: `agt-${suffix}`, team_id: NODE,
  owner_user_id: `owner-${suffix}`, name: `Source ${suffix}`, status: 'active', ...extra });
const borrowedAsset = (source, extra = {}) => ({ asset_id: `chat_memory-${source.team_id}-${source.agent_id}`,
  asset_type: 'chat_memory', team_id: source.team_id, owner_user_id: source.owner_user_id,
  name: `Memory of ${source.name}`, visibility: 'team', status: 'active', ...extra });
function borrowedFixture(count = 2, override = () => undefined) {
  const calls = [], agents = Array.from({ length: count }, (_, i) => borrowedAgent(String(i + 1)));
  const assets = agents.map(a => borrowedAsset(a));
  const state = { bound: assets.map(a => a.asset_id), allowed: true, active: true };
  const fetch = baseFetch(calls, async (url, init, body) => {
    const path = urlPath(url);
    const custom = await override({ path, body, headers: init.headers, state, assets, agents, calls });
    if (custom) return custom;
    if (path === '/v3/meta/agent/get') {
      if (body.agent_id === AGENT) return response(agent());
      return response(agents.find(a => a.agent_id === body.agent_id) ?? null);
    }
    if (path === '/v3/meta/agent-fixed-asset/list-with-detail') {
      const items = assets.filter(a => state.bound.includes(a.asset_id));
      return response({ agent: agent(), items: items.slice(body.offset, body.offset + body.limit), total: items.length });
    }
    if (path === '/v3/meta/asset/get') return response(assets.find(a => a.asset_id === body.asset_id) ?? null);
    if (path === '/v3/meta/acl/check') return response({ allowed: state.allowed });
    if (path === '/v3/core/read') return response({ content: 'core for ' + body.agent_id });
    if (path === '/v3/scenario/ls') return response({ items: [{ path: 'scene.md', summary: 'scene for ' + body.agent_id }] });
    if (path === '/v3/scenario/read') return response({ content: 'scene body for ' + body.agent_id });
    if (path.endsWith('/count')) return response({ total: 1 });
    if (path === '/v3/skill/listing') return response({ listing: '', hits: [], candidates: [] });
    if (path === '/v3/conversation/search' || path === '/v3/conversation/query') return response({ messages: [{
      id: 'msg-' + body.agent_id, role: 'user', content: 'L0 for ' + body.agent_id,
      ...(path.endsWith('/query') ? { session_id: 'session-source-' + body.agent_id } : {}), score: body.agent_id === AGENT ? 0.3 : 0.8,
    }], total: 1 });
    if (path === '/v3/atomic/search' || path === '/v3/atomic/query') return response({ items: [{ id: 'atomic-' + body.agent_id,
      type: 'experience', content: 'L1 for ' + body.agent_id, team_id: body.team_id, user_id: body.user_id,
      agent_id: body.agent_id, score: body.agent_id === AGENT ? 0.2 : 0.9 }], total: 1 });
    return undefined;
  });
  return { core: makeCore(fetch, () => state.active), state, agents, assets, calls, fetch };
}

test('wiki assets owned by another user in the same team and host-only status are refused', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls, (url, init, body) => {
    const path = urlPath(url);
    if (path === '/v3/meta/agent-fixed-asset/list-with-detail') return response({ agent: agent(), items: [
      { asset_id: 'skl-foreign', asset_type: 'skill' }, { asset_id: 'wiki-other', asset_type: 'llm_wiki' },
      { asset_id: 'wiki-mine', asset_type: 'llm_wiki' }], total: 3 });
    if (path === '/v3/meta/asset/get') return response({
      asset_id: body.asset_id, asset_type: body.asset_id.startsWith('wiki') ? 'llm_wiki' : 'skill',
      team_id: NODE, status: 'active', owner_user_id: body.asset_id === 'wiki-mine' ? USER : 'another-user',
      visibility: body.asset_id === 'wiki-mine' ? 'private' : 'team' });
    if (path === '/v3/meta/acl/check') return response({ allowed: true });
    if (path.startsWith('/api/v1/knowledge/wiki')) return response({ items: [], results: [], count: 0 });
    return undefined;
  }));
  await assert.rejects(core.request('wiki_search', { wiki_id: 'wiki-other', query: 'x' }), e => e.code === 'FORBIDDEN');
  await assert.rejects(core.request('wiki_read', { wiki_id: 'wiki-other', path: 'page.md' }), e => e.code === 'FORBIDDEN');
  assert.equal(calls.some(c => c.path.startsWith('/api/v1/knowledge/wiki')), false);
  await assert.rejects(core.request('pipeline_status', {}), e => e.code === 'FORBIDDEN');
  assert.equal(calls.some(c => c.path === '/v2/pipeline/status'), false);
  await core.request('wiki_search', { wiki_id: 'wiki-mine', query: 'x' });
  assert.equal(calls.some(c => c.path === '/api/v1/knowledge/wiki/search' && c.body.wiki_id === 'wiki-mine'), true);
});

test('borrowed L0/L1/L2/L3 reads resolve live bound assets, ACL and source owner into both body and headers', async () => {
  const f = borrowedFixture(1), source = f.assets[0].asset_id;
  const operations = [
    ['memory_query', {}], ['memory_search', { query: 'fixture' }], ['memory_count', {}],
    ['atomic_query', {}], ['atomic_search', { query: 'fixture' }], ['atomic_count', {}],
    ['scenario_ls', {}], ['scenario_read', { path: 'scene.md' }], ['scenario_count', {}],
    ['core_read', {}], ['core_count', {}],
  ];
  for (const [operation, input] of operations) await f.core.request(operation, { ...input, source_asset_id: source });
  const reads = f.calls.filter(c => !c.path.startsWith('/v3/meta/'));
  assert.equal(reads.length, operations.length);
  for (const call of reads) {
    assert.equal(call.body.team_id, NODE); assert.equal(call.body.user_id, f.agents[0].owner_user_id);
    assert.equal(call.body.agent_id, f.agents[0].agent_id); assert.equal(call.headers['x-tdai-agent-id'], f.agents[0].agent_id);
    assert.equal(call.headers['x-tdai-user-id'], f.agents[0].owner_user_id); assert.equal(call.headers['x-tdai-team-id'], NODE);
    assert.equal(call.body.source_asset_id, undefined); assert.equal(call.body.session_id, undefined);
    assert.equal(call.headers['x-tdai-session-id'], undefined);
  }
  assert.ok(f.calls.filter(c => c.path === '/v3/meta/acl/check').length >= operations.length * 2);
  const directories = f.calls.filter(c => c.path === '/v3/meta/agent-fixed-asset/list-with-detail');
  assert.ok(directories.every(c => c.body.agent_id === AGENT && c.body.apply_visibility_filter === true));
  assert.ok(directories.every(c => c.body.asset_types.length === 1 && c.body.asset_types[0] === 'chat_memory'));
  await f.core.request('core_read');
  assert.equal(f.calls.at(-1).body.agent_id, AGENT);
});

test('source_asset_id is strictly read-only and cannot route arbitrary tenant IDs, URLs, session IDs or skill writes', async () => {
  const f = borrowedFixture(1), source_asset_id = f.assets[0].asset_id;
  const writes = [
    ['memory_add', { messages: [{ role: 'user', content: 'never write' }] }],
    ['atomic_update', { id: 'atomic-1', content: 'never write' }], ['atomic_delete', { ids: ['atomic-1'] }],
    ['core_write', { content: 'never write' }], ['scenario_write', { path: 'p.md', content: 'never write' }],
    ['scenario_rm', { path: 'p.md' }], ['skill_conversation_add', { messages: [{ role: 'user', content: 'never write' }] }],
    ['skill_extract', { messages: [{ role: 'user', content: 'never write' }] }],
    ['skill_get', { skill_id: 'borrowed-skill' }], ['pipeline_status', {}], ['asset_list', {}],
    ['project_recall', { query: 'fixture' }],
  ];
  for (const [operation, input] of writes) await assert.rejects(f.core.request(operation, { ...input, source_asset_id }), e => e.code === (operation === 'pipeline_status' ? 'FORBIDDEN' : 'INVALID_INPUT'));
  for (const field of ['agent_id', 'user_id', 'team_id', 'session_id', 'agentId', 'baseURL', 'service_url']) {
    await assert.rejects(f.core.request('core_read', { source_asset_id, [field]: 'attacker' }), e => e.code === 'INVALID_INPUT');
  }
  await assert.rejects(f.core.request('core_read', { source_asset_id, recurse: true }), e => e.code === 'INVALID_INPUT');
  await assert.rejects(f.core.request('memory_query', { source_asset_id, current_session: true }), e => e.code === 'FORBIDDEN');
  assert.equal(f.calls.some(c => !c.path.startsWith('/v3/meta/')), false);
});

test('unbound source locators and cross-team asset/agent or mismatched owner cannot cause borrowed data reads', async () => {
  const cases = [
    f => { f.state.bound = []; },
    f => { f.assets[0].team_id = 'another-team'; },
    f => { f.agents[0].team_id = 'another-team'; },
    f => { f.assets[0].owner_user_id = 'different-owner'; },
    f => { f.agents[0].status = 'archived'; },
    f => { f.assets[0].status = 'archived'; },
    f => { f.state.allowed = false; },
  ];
  for (const change of cases) {
    const f = borrowedFixture(1); change(f);
    await assert.rejects(f.core.request('core_read', { source_asset_id: f.assets[0].asset_id }), e => e.code === 'FORBIDDEN');
    assert.equal(f.calls.some(c => c.path === '/v3/core/read'), false);
  }
  const f = borrowedFixture(1);
  await assert.rejects(f.core.request('core_read', { source_asset_id: 'chat_memory-other-team-agt-attacker' }), e => e.code === 'FORBIDDEN');
  assert.equal(f.calls.some(c => c.path === '/v3/meta/agent/get' && c.body.agent_id === 'agt-attacker'), false);
});

test('binding and ACL revocations take effect immediately even inside the general metadata cache window', async () => {
  const f = borrowedFixture(1), input = { source_asset_id: f.assets[0].asset_id };
  await f.core.request('asset_list'); // Populate the old general bindings cache.
  assert.ok((await f.core.request('core_read', input)).content);
  f.state.bound = [];
  const count = f.calls.filter(c => c.path === '/v3/core/read').length;
  await assert.rejects(f.core.request('core_read', input), e => e.code === 'FORBIDDEN');
  assert.equal(f.calls.filter(c => c.path === '/v3/core/read').length, count);
  f.state.bound = [input.source_asset_id];
  await f.core.request('core_read', input);
  f.state.allowed = false;
  await assert.rejects(f.core.request('core_read', input), e => e.code === 'FORBIDDEN');
  assert.equal(f.calls.filter(c => c.path === '/v3/core/read').length, count + 1);
});

test('a source revoked while its data request is in flight releases no late content', async () => {
  const f = borrowedFixture(1, ({ path, body, state }) => {
    if (path === '/v3/core/read' && body.agent_id !== AGENT) { state.bound = []; return response({ content: 'LATE_BODY_MUST_NOT_ESCAPE' }); }
  });
  await assert.rejects(f.core.request('core_read', { source_asset_id: f.assets[0].asset_id }), e => e.code === 'FORBIDDEN');
});

test('source resolution is not recursive and is capped at self plus two direct same-team imports', async () => {
  const f = borrowedFixture(3);
  const context = await f.core.context();
  assert.equal(context.borrowed.length, 2); assert.equal(context.importedAgents.length, 2);
  assert.deepEqual(context.borrowed.map(x => x.source.agent_id), f.agents.slice(0, 2).map(x => x.agent_id));
  assert.ok(f.calls.filter(c => c.path === '/v3/meta/agent-fixed-asset/list-with-detail').every(c => c.body.agent_id === AGENT));
  assert.equal(f.calls.some(c => c.path === '/v3/core/read' && c.body.agent_id === f.agents[2].agent_id), false);
  await assert.rejects(f.core.request('core_read', { source_asset_id: f.assets[2].asset_id }), e => e.code === 'FORBIDDEN');
});

test('context reads borrowed core and scene index with source attribution and isolated per-section errors', async () => {
  const f = borrowedFixture(2, ({ path, body, agents }) => {
    if (path === '/v3/scenario/ls' && body.agent_id === agents[1].agent_id) return response(null, 502);
  });
  const result = await f.core.context();
  assert.equal(result.partial, true); assert.equal(result.borrowed.length, 2);
  const first = result.borrowed[0], second = result.borrowed[1];
  assert.deepEqual(first.source, { asset_id: f.assets[0].asset_id, agent_id: f.agents[0].agent_id, name: f.agents[0].name });
  assert.equal(first.core.content, 'core for ' + f.agents[0].agent_id); assert.equal(first.scenarios.items.length, 1); assert.equal(first.partial, false);
  assert.equal(second.core.content, 'core for ' + f.agents[1].agent_id); assert.equal(second.scenarios, null); assert.equal(second.partial, true);
  assert.deepEqual(second.errors, [{ section: 'scenarios', code: 'UPSTREAM' }]);
  assert.equal(result.core.content, 'core for ' + AGENT);
});

test('project_recall queries both official L0/L1 self and borrowed scopes and returns attributed results with missing sessions left null', async () => {
  const f = borrowedFixture(2);
  const result = await f.core.project_recall({ query: 'fixture', limit: 20 });
  assert.equal(result.ok, true); assert.equal(result.partial, false); assert.equal(result.untrusted, true); assert.equal(result.items.length, 6);
  assert.deepEqual(new Set(result.items.map(x => x.source.agent_id)), new Set([AGENT, ...f.agents.map(a => a.agent_id)]));
  assert.deepEqual(new Set(result.items.map(x => x.layer)), new Set(['l0', 'l1']));
  assert.ok(result.items.every(x => x.source.asset_id.startsWith('chat_memory-') && x.content === x.text));
  assert.ok(result.items.every(x => x.sourceSession === null));
  const reads = f.calls.filter(c => ['/v3/conversation/search', '/v3/atomic/search'].includes(c.path));
  assert.equal(reads.length, 6); assert.ok(reads.every(c => c.body.query === 'fixture' && c.body.limit === 20));
  assert.deepEqual(reads.map(c => c.body.user_id), [USER, USER, f.agents[0].owner_user_id, f.agents[0].owner_user_id, f.agents[1].owner_user_id, f.agents[1].owner_user_id]);
  const viaRequest = await f.core.request('project_recall', { query: 'fixture', limit: 1 });
  assert.equal(viaRequest.items.length, 1); assert.equal(viaRequest.items[0].layer, 'l1');
});

test('project_recall preserves self results on borrowed transport failure and reports safe source errors', async () => {
  const f = borrowedFixture(1, ({ path, body }) => {
    if (['/v3/conversation/search', '/v3/atomic/search'].includes(path) && body.agent_id !== AGENT) throw Error('PRIVATE_TOKEN_MUST_NOT_ESCAPE');
  });
  const result = await f.core.project_recall({ query: 'fixture', limit: 10 });
  assert.equal(result.ok, true); assert.equal(result.partial, true); assert.equal(result.items.length, 2);
  assert.ok(result.items.every(x => x.source.agent_id === AGENT));
  assert.ok(result.errors.some(x => x.source?.asset_id === f.assets[0].asset_id && x.code === 'TRANSPORT'));
  assert.ok(!JSON.stringify(result).includes('PRIVATE_TOKEN_MUST_NOT_ESCAPE'));
});

test('project_recall reports ok false when every self and borrowed layer search fails', async () => {
  const f = borrowedFixture(2, ({ path }) => {
    if (['/v3/conversation/search', '/v3/atomic/search'].includes(path)) throw Error('PRIVATE_ALL_FAILED');
  });
  const result = await f.core.project_recall({ query: 'fixture', limit: 10 });
  assert.equal(result.ok, false); assert.equal(result.partial, true); assert.deepEqual(result.items, []);
  assert.equal(result.errors.length, 6);
  assert.ok(result.errors.every(e => ['memory_search', 'atomic_search'].includes(e.operation) && e.code === 'TRANSPORT'));
  assert.deepEqual(new Set(result.errors.map(e => e.source.agent_id)), new Set([AGENT, ...f.agents.map(a => a.agent_id)]));
  assert.ok(!JSON.stringify(result).includes('PRIVATE_ALL_FAILED'));
});

test('project_recall distinguishes successful empty searches and a single successful layer from total failure', async () => {
  for (const singleLayer of [false, true]) {
    const f = borrowedFixture(0, ({ path }) => {
      if (path === '/v3/conversation/search') return response({ messages: [] });
      if (path === '/v3/atomic/search') {
        if (singleLayer) throw Error('synthetic atomic outage');
        return response({ items: [] });
      }
    });
    const result = await f.core.project_recall({ query: 'fixture' });
    assert.equal(result.ok, true); assert.deepEqual(result.items, []);
    assert.equal(result.partial, singleLayer); assert.equal(result.errors.length, singleLayer ? 1 : 0);
  }
});

test('a successful borrowed search revoked before aggregation cannot turn otherwise total failure into ok true', async () => {
  const f = borrowedFixture(1, ({ path, body, state, agents }) => {
    if (path === '/v3/conversation/search' && body.agent_id === agents[0].agent_id) return response({ messages: [] });
    if (path === '/v3/atomic/search' && body.agent_id === agents[0].agent_id) state.bound = [];
    if (['/v3/conversation/search', '/v3/atomic/search'].includes(path)) throw Error('synthetic search outage');
  });
  const result = await f.core.project_recall({ query: 'fixture' });
  assert.equal(result.ok, false); assert.equal(result.partial, true); assert.deepEqual(result.items, []);
  assert.ok(result.errors.some(e => e.operation === 'source_recheck' && e.code === 'FORBIDDEN'));
});

test('project_recall drops a source from every layer if its binding is revoked during later source reads', async () => {
  const f = borrowedFixture(2, ({ path, body, state, agents, assets }) => {
    if (path === '/v3/atomic/search' && body.agent_id === agents[1].agent_id) state.bound = [assets[1].asset_id];
  });
  const result = await f.core.project_recall({ query: 'fixture', limit: 20 });
  assert.equal(result.partial, true); assert.ok(!result.items.some(x => x.source.agent_id === f.agents[0].agent_id));
  assert.ok(result.items.some(x => x.source.agent_id === f.agents[1].agent_id));
  assert.ok(result.errors.some(x => x.operation === 'source_recheck' && x.code === 'FORBIDDEN'));
});

test('borrowed responses exposing inconsistent tenant IDs are rejected before model-visible output', async () => {
  const f = borrowedFixture(1, ({ path, body }) => {
    if (path === '/v3/atomic/search' && body.agent_id !== AGENT) return response({ items: [{ id: 'foreign', content: 'FORBIDDEN_BODY', team_id: 'other-team' }] });
  });
  await assert.rejects(f.core.request('atomic_search', { query: 'fixture', source_asset_id: f.assets[0].asset_id }), e => e.code === 'FORBIDDEN');
  const result = await f.core.project_recall({ query: 'fixture', limit: 10 });
  assert.equal(result.partial, true); assert.ok(!JSON.stringify(result).includes('FORBIDDEN_BODY'));
});

test('context suppresses an earlier source body if it is revoked while a later borrowed source loads', async () => {
  const f = borrowedFixture(2, ({ path, body, state, assets, agents }) => {
    if (path === '/v3/scenario/ls' && body.agent_id === agents[1].agent_id) state.bound = [assets[1].asset_id];
  });
  const result = await f.core.context();
  const first = result.borrowed.find(x => x.source.agent_id === f.agents[0].agent_id);
  const second = result.borrowed.find(x => x.source.agent_id === f.agents[1].agent_id);
  assert.equal(first.core, null); assert.equal(first.scenarios, null); assert.equal(first.partial, true);
  assert.equal(second.core.content, 'core for ' + f.agents[1].agent_id);
  assert.equal(result.partial, true);
  assert.ok(!JSON.stringify(result.borrowed).includes('core for ' + f.agents[0].agent_id));
});

test('borrowed reads ignore source service URLs and self task/session while self operations keep their original routing', async () => {
  const f = borrowedFixture(1);
  f.assets[0].service_url = 'https://untrusted.invalid/must-not-request';
  f.assets[0].content_ref = { agent_id: 'attacker', user_id: 'attacker' };
  const core = createOfficialCore({ baseURL: 'http://127.0.0.1:8437', panelURL: 'http://127.0.0.1:8438',
    tenant: { team_id: NODE, user_id: USER, agent_id: AGENT, task_id: 'self-task' }, sessionId: SESSION,
    getCredential: () => ({ apiKey: 'synthetic-key', userKey: 'synthetic-user-key' }), fetch: f.fetch });
  await core.request('memory_query', { source_asset_id: f.assets[0].asset_id, current_session: false });
  const borrowed = f.calls.find(c => c.path === '/v3/conversation/query');
  assert.equal(borrowed.body.agent_id, f.agents[0].agent_id); assert.equal(borrowed.body.user_id, f.agents[0].owner_user_id);
  assert.equal(borrowed.body.task_id, undefined); assert.equal(borrowed.body.session_id, undefined);
  assert.equal(borrowed.headers['x-tdai-task-id'], undefined); assert.equal(borrowed.headers['x-tdai-session-id'], undefined);
  assert.ok(f.calls.every(c => c.body.agent_id !== 'attacker'));
  await core.request('memory_query', { current_session: true });
  const own = f.calls.at(-1); assert.equal(own.body.agent_id, AGENT); assert.equal(own.body.task_id, 'self-task');
  assert.equal(own.body.session_id, SESSION); assert.equal(own.headers['x-tdai-task-id'], 'self-task');
});

test('live ACL reads prevent private or deleted borrowed sources from returning any content even when names are listed', async () => {
  const f = borrowedFixture(1);
  await f.core.request('asset_list');
  f.assets[0].visibility = 'private'; f.state.allowed = false;
  const result = await f.core.context();
  assert.equal(result.borrowed.length, 0); assert.equal(result.partial, true);
  assert.ok(!f.calls.some(c => c.path === '/v3/core/read' && c.body.agent_id === f.agents[0].agent_id));
  const recalled = await f.core.project_recall({ query: 'fixture', limit: 10 });
  assert.ok(recalled.items.every(x => x.source.agent_id === AGENT)); assert.equal(recalled.partial, true);
});

test('revoked project closure and aborted requests cannot return self or borrowed project recalls', async () => {
  const f = borrowedFixture(1);
  f.state.active = false;
  await assert.rejects(f.core.project_recall({ query: 'fixture' }), e => e.code === 'REVOKED');
  const other = borrowedFixture(1), ctl = new AbortController(); ctl.abort();
  await assert.rejects(other.core.project_recall({ query: 'fixture' }, ctl.signal), e => e.code === 'ABORTED');
});

test('scenario paths accept the scene_blocks prefix shown in persona text and send the relative path core expects', async () => {
  const calls = [];
  const core = makeCore(baseFetch(calls));
  const rel = '训练巡检-认证与自动汇总.md';
  await core.request('scenario_read', { path: `scene_blocks/${rel}` });
  await core.request('scenario_write', { path: `scene_blocks/${rel}`, content: 'updated', summary: 's' });
  await core.request('scenario_rm', { path: 'scene_blocks/old.md' });
  await core.request('scenario_ls', { path_prefix: 'scene_blocks/' });
  const scene = calls.filter(c => c.path.startsWith('/v3/scenario/'));
  assert.deepEqual(scene.map(c => c.path), [
    '/v3/scenario/read', '/v3/scenario/write', '/v3/scenario/rm', '/v3/scenario/ls',
  ]);
  assert.equal(scene[0].body.path, rel);
  assert.equal(scene[1].body.path, rel);
  assert.equal(scene[1].body.content, 'updated');
  assert.equal(scene[2].body.path, 'old.md');
  assert.equal(scene[3].body.path_prefix, '');

  calls.length = 0;
  await core.request('scenario_read', { path: 'plain.md' });
  assert.equal(calls.find(c => c.path === '/v3/scenario/read').body.path, 'plain.md');
  await assert.rejects(() => core.request('scenario_read', { path: 'scene_blocks/../secret.md' }), e => e.code === 'INVALID_INPUT');
});

test('an official HTTP 404 is reported as NOT_FOUND instead of a generic HTTP failure', async () => {
  const core = makeCore(baseFetch([], url => new URL(url).pathname === '/v3/scenario/write'
    ? new Response(JSON.stringify({ code: 404, message: 'Scenario file not found: missing.md' }), { status: 404, headers: { 'content-type': 'application/json' } })
    : undefined));
  await assert.rejects(() => core.request('scenario_write', { path: 'missing.md', content: 'x' }), e => e instanceof OfficialCoreError && e.code === 'NOT_FOUND');
});
