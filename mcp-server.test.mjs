// Tests for the read-only MCP server. Every bridge call is simulated: the real
// Memory Desk, official-core and Tencent services are never contacted.
import {after, before, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {Readable, Writable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';

import {
  createMcpServer, startHttpTransport, ensureMcpToken, runStdio, buildRelayInput, truncateValue, sanitize,
  parseArgs, TOOL_DEFS, OPERATIONS, READ_ONLY_OPERATIONS, INPUT_FIELDS, ERROR_MESSAGES, LIMIT_MAX,
} from './mcp-server.mjs';

/** Feed `input` through runStdio and return the written lines. */
async function collectStdio(app, input) {
  const readEnd = new Readable({read() {}});
  let buffer = '';
  const writeEnd = new Writable({write(chunk, enc, callback) { buffer += String(chunk); callback(); }});
  const run = runStdio(app, {input: readEnd, output: writeEnd});
  readEnd.push(input);
  readEnd.push(null);
  await run;
  return buffer.split('\n').filter(Boolean);
}

const BRIDGE = 'a'.repeat(64);
const PROJECT_A = 'bind-11111111-1111-4111-8111-111111111111';
const PROJECT_B = 'bind-22222222-2222-4222-8222-222222222222';
const PROJECT_C = 'bind-33333333-3333-4333-8333-333333333333';
const SESSION_A = 'session-aaaa';
const SESSION_B = 'session-bbbb';
const GEN_A = 'genA0123456789';
const USER_KEY = 'sk-live-business-key-0123456789abcdef';
const HEX64 = 'b'.repeat(64);

// Every write-capable operation the relay could ever understand. None of these
// may appear in a bridge request built by the MCP server.
const WRITE_OPERATIONS = Object.freeze([
  'memory_add', 'atomic_update', 'atomic_delete', 'scenario_write', 'scenario_rm',
  'core_write', 'skill_create', 'skill_update', 'skill_patch', 'skill_files_write',
  'skill_files_remove', 'skill_delete', 'skill_conversation_add', 'skill_force_archive',
  'skill_extract', 'pipeline_status', 'project_recall',
]);

function response(body, {status = 200} = {}) {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  return {
    ok: status >= 200 && status < 300,
    status,
    body: new ReadableStream({
      start(controller) { controller.enqueue(bytes.subarray(0, 4)); controller.enqueue(bytes.subarray(4)); controller.close(); },
    }),
    text: async () => text,
  };
}

/** A fetch double that records calls and answers /bridge/official deterministically. */
function createBridgeMock({handler} = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const request = {url: String(url), init, body: init.body ? JSON.parse(init.body) : null, headers: init.headers ?? {}};
    calls.push(request);
    if (handler) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    return response({ok: true, result: {operation: request.body.operation}});
  };
  fetch.calls = calls;
  return fetch;
}

async function writeFixture(dataDir, {bindings, settings = {}} = {}) {
  await mkdir(dataDir, {recursive: true});
  await writeFile(join(dataDir, 'bridge-token'), BRIDGE + '\n');
  await writeFile(join(dataDir, 'connector.json'), JSON.stringify({
    serverURL: 'http://127.0.0.1:8436', tokenFile: join(dataDir, 'bridge-token'),
    ledgerDir: join(dataDir, 'ledgers'),
  }));
  const db = new DatabaseSync(join(dataDir, 'memory-desk.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;');
  db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
    .run('settings', JSON.stringify({coreURL: 'http://127.0.0.1:8420', panelURL: 'http://127.0.0.1:8125', ...(settings.userKeyFile ? {} : {userKey: USER_KEY}), ...settings}));
  for (const binding of bindings ?? []) db.prepare('INSERT INTO bindings(id,v) VALUES(?,?)').run(binding.id, JSON.stringify(binding));
  db.close();
}

function binding(overrides = {}) {
  return {
    id: PROJECT_A, generation: GEN_A, sessionId: SESSION_A, agentId: 'agt-7777', teamId: 'team-8888',
    userId: 'user-9999', enabled: true, createdAt: '2026-11-14T10:00:00.000Z',
    status: {phase: 'ready', confirmed: 12, buckets: ['gpt-memory-v1-' + HEX64], pipelines: {wiki: {state: 'running'}}},
    ...overrides,
  };
}

const roots = [];
after(async () => { for (const dir of roots) await rm(dir, {recursive: true, force: true}); });
async function fixtureDir(options) {
  const dir = await mkdtemp(join(tmpdir(), 'memory-desk-mcp-'));
  roots.push(dir);
  await writeFixture(dir, options);
  return dir;
}
async function server(options, mcpOptions = {}) {
  const app = await createMcpServer({dataDir: options.dataDir ?? options, ...mcpOptions, log: () => {}});
  return app;
}

describe('tool catalogue', () => {
  it('exposes the read-only allowlist plus the two write tools, and never pipeline_status', () => {
    const names = TOOL_DEFS.map(tool => tool.name).sort();
    assert.deepEqual(names, ['atomic_search', 'conversation_search', 'core_read', 'create_project', 'knowledge_list',
      'list_projects', 'memory_search', 'scenario_ls', 'scenario_read', 'skill_get', 'skill_list', 'skill_search',
      'use_project', 'wiki_pages_ls', 'wiki_read', 'wiki_search']);
    // Two deliberate writes, neither of which routes through the relay:
    //   create_project — creates an agent and a remote binding on the Tencent side;
    //   use_project    — switches this server process to another already-connected
    //                    project, so one MCP entry can serve several projects.
    // Neither adds a relay write operation, so READ_ONLY_OPERATIONS stays exact.
    for (const forbidden of [...WRITE_OPERATIONS, 'pipeline_status']) {
      assert.ok(!names.includes(forbidden), `${forbidden} must not be a tool`);
    }
    for (const operation of READ_ONLY_OPERATIONS) assert.ok(!WRITE_OPERATIONS.includes(operation), operation);
    assert.deepEqual([...new Set(Object.values(OPERATIONS))].sort(), READ_ONLY_OPERATIONS.slice().sort());
  });

  it('declares additionalProperties:false and no tenant/url/agent parameters anywhere', () => {
    const banned = /tenant|team|agent|session|url|binding|generation|key|token|operation/i;
    for (const tool of TOOL_DEFS) {
      assert.equal(tool.inputSchema.additionalProperties, false);
      for (const name of Object.keys(tool.inputSchema.properties)) {
        assert.ok(!banned.test(name), `${tool.name}.${name} leaks a forbidden parameter`);
        assert.ok(INPUT_FIELDS[tool.name].includes(name), `${tool.name}.${name} missing from INPUT_FIELDS`);
      }
    }
  });
});

describe('argument validation', () => {
  it('accepts strict limits 1..100', () => {
    assert.deepEqual(buildRelayInput('memory_search', {query: 'q', limit: 1}).input, {query: 'q', limit: 1});
    assert.deepEqual(buildRelayInput('memory_search', {query: 'q', limit: LIMIT_MAX}).input, {query: 'q', limit: LIMIT_MAX});
    assert.deepEqual(buildRelayInput('memory_search', {query: 'q'}).input, {query: 'q'});
  });

  it('rejects coercible, out-of-range, fractional and non-numeric limits', () => {
    for (const limit of [0, 101, 1.5, -1, '10', true, {}, [], Number.NaN, Number.POSITIVE_INFINITY, 1e9]) {
      assert.throws(() => buildRelayInput('memory_search', {query: 'q', limit}), {code: 'INVALID_PARAMS'}, String(limit));
      assert.throws(() => buildRelayInput('wiki_search', {wiki_id: 'w', query: 'q', limit}), {code: 'INVALID_PARAMS'});
    }
    assert.throws(() => buildRelayInput('wiki_pages_ls', {wiki_id: 'w', offset: -1}), {code: 'INVALID_PARAMS'});
    assert.throws(() => buildRelayInput('wiki_pages_ls', {wiki_id: 'w', offset: '3'}), {code: 'INVALID_PARAMS'});
  });

  it('rejects tenant, URL, agent, session and operation parameters', () => {
    const extra = ['tenant', 'team_id', 'teamId', 'user_id', 'agent_id', 'agentId', 'session_id', 'sessionId',
      'url', 'baseURL', 'panelURL', 'operation', 'bindingId', 'generation', 'source_asset_id', 'headers',
      'authorization', 'userKey', 'apiKey', 'token', 'scope', 'pipeline_status', '__proto__', 'service_url'];
    for (const key of extra) {
      assert.throws(() => buildRelayInput('memory_search', {query: 'q', [key]: 'x'}), {code: 'INVALID_PARAMS'}, key);
    }
    assert.throws(() => buildRelayInput('core_read', {agent_id: 'agt'}), {code: 'INVALID_PARAMS'});
    assert.throws(() => buildRelayInput('knowledge_list', {tenant: 'x'}), {code: 'INVALID_PARAMS'});
  });

  it('rejects traversal, absolute and scheme-ish paths', () => {
    for (const path of ['../x', 'a/../b', '/etc/passwd', 'a\\b', 'http://x', 'a%2Fb', 'a?b', '.', 'a/./b']) {
      assert.throws(() => buildRelayInput('scenario_read', {path}), {code: 'INVALID_PARAMS'}, path);
    }
    assert.throws(() => buildRelayInput('scenario_ls', {path_prefix: '../'}), {code: 'INVALID_PARAMS'});
    assert.equal(buildRelayInput('scenario_read', {path: 'docs/a.md'}).input.path, 'docs/a.md');
  });

  it('refuses write operations and unknown tools at the translator', () => {
    for (const name of [...WRITE_OPERATIONS, 'nope', 'tool']) {
      assert.throws(() => buildRelayInput(name, {}), {code: 'METHOD_NOT_FOUND'}, name);
    }
  });

  it('does not copy unknown prototype pollution keys into relay input', () => {
    const relay = buildRelayInput('skill_get', {skill_id: 'skill-1', include_content: true});
    assert.deepEqual(relay, {operation: 'skill_get', input: {skill_id: 'skill-1', include_content: true}});
    assert.equal(Object.getPrototypeOf(relay.input), Object.prototype);
  });
});

describe('project selection', () => {
  it('selects the single enabled binding and sends server-owned routing', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'hello', limit: 5}}}));
    assert.equal(reply.error, undefined, JSON.stringify(reply.result ?? reply.error));
    assert.equal(fetch.calls.length, 1);
    const [call] = fetch.calls;
    assert.equal(call.url, 'http://127.0.0.1:8436/bridge/official');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.headers.authorization, 'Bearer ' + BRIDGE);
    assert.equal(call.init.redirect, 'error');
    assert.deepEqual(Object.keys(call.body).sort(), ['bindingId', 'generation', 'input', 'operation']);
    assert.equal(call.body.bindingId, PROJECT_A);
    assert.equal(call.body.generation, GEN_A);
    assert.equal(call.body.operation, 'memory_search');
    assert.deepEqual(call.body.input, {query: 'hello', limit: 5});
    assert.ok(!reply.result.isError, 'tool result must not be an error: ' + JSON.stringify(reply.result));
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(body.untrusted, true);
    assert.equal(body.tool, 'memory_search');
    assert.deepEqual(body.result, {operation: 'memory_search'});
    app.close();
  });

  it('skips disabled bindings', async () => {
    const dataDir = await fixtureDir({bindings: [binding({enabled: false}), binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other'})]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].body.bindingId, PROJECT_B);
    app.close();
  });

  it('reports PROJECT_UNBOUND with no bridge traffic', async () => {
    const dataDir = await fixtureDir({bindings: []});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(reply.result.isError, true);
    assert.equal(JSON.parse(reply.result.content[0].text).error, 'PROJECT_UNBOUND');
    assert.equal(fetch.calls.length, 0);
    app.close();
  });

  it('refuses to read across projects and lists the choices', async () => {
    const dataDir = await fixtureDir({bindings: [
      binding(),
      binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other', teamId: 'team-other', createdAt: '2026-11-14T12:00:00.000Z'}),
    ]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'x'}}}));
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(reply.result.isError, true);
    assert.equal(body.error, 'PROJECT_AMBIGUOUS');
    assert.deepEqual(body.projects.map(project => project.id), [PROJECT_A, PROJECT_B]);
    assert.equal(fetch.calls.length, 0, 'no cross-project read may happen');

    const listing = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 8, method: 'tools/call', params: {name: 'list_projects', arguments: {}}}));
    // The listing is per project now, not per session: each row carries the project
    // id plus the binding that can read it.
    const rows = JSON.parse(listing.result.content[0].text).projects;
    assert.deepEqual(rows.map(project => project.projectId).sort(), ['agt-7777', 'agt-other']);
    assert.deepEqual(rows.map(project => project.bindingId).sort(), [PROJECT_A, PROJECT_B].sort());
    app.close();
  });

  it('binds the newest binding when several sessions share one project', async () => {
    const dataDir = await fixtureDir({bindings: [
      binding({createdAt: '2026-11-13T09:00:00.000Z', generation: 'gen-old'}),
      binding({id: PROJECT_C, sessionId: SESSION_B, generation: 'gen-new', createdAt: '2026-11-14T20:00:00.000Z'}),
    ]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(fetch.calls[0].body.bindingId, PROJECT_C);
    assert.equal(fetch.calls[0].body.generation, 'gen-new');
    app.close();
  });

  it('honours --project and rejects a disabled, unknown or cross-project id', async () => {
    const dataDir = await fixtureDir({bindings: [
      binding(),
      binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other', enabled: false}),
    ]});
    const fetch = createBridgeMock();
    const chosen = await server(dataDir, {fetch, projectId: PROJECT_A});
    const ok = await chosen.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(ok.error, undefined);
    assert.equal(fetch.calls[0].body.bindingId, PROJECT_A);
    chosen.close();

    for (const projectId of [PROJECT_B, PROJECT_C]) {
      const app = await server(dataDir, {fetch, projectId});
      const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
      assert.equal(JSON.parse(reply.result.content[0].text).error, 'PROJECT_NOT_FOUND');
      app.close();
    }
    assert.equal(fetch.calls.length, 1);
    await assert.rejects(server(dataDir, {fetch, projectId: 'not-a-binding'}), /bind-/);
  });

  it('never targets a project id supplied by the model', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    for (const key of ['bindingId', 'generation', 'projectId', 'agentId', 'tenant', 'url']) {
      const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {[key]: 'x'}}}));
      assert.equal(reply.error.code, -32602, key);
    }
    assert.equal(fetch.calls.length, 0);
    app.close();
  });
});

describe('no write operation can be reached', () => {
  it('sends only allowlisted operations for every tool', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch}, {});
    const calls = {
      memory_search: {query: 'q'}, conversation_search: {query: 'q'}, atomic_search: {query: 'q'},
      scenario_ls: {}, scenario_read: {path: 'a.md'}, core_read: {}, skill_list: {limit: 2},
      skill_search: {query: 'q'}, skill_get: {skill_id: 's1'}, knowledge_list: {},
      wiki_search: {wiki_id: 'w1', query: 'q'}, wiki_pages_ls: {wiki_id: 'w1'}, wiki_read: {wiki_id: 'w1', path: 'p.md'},
    };
    for (const [name, args] of Object.entries(calls)) {
      const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: name, method: 'tools/call', params: {name, arguments: args}}));
      assert.equal(reply.error, undefined, name);
      assert.ok(!reply.result.isError, `${name}: ${reply.result.content?.[0]?.text}`);
    }
    assert.equal(fetch.calls.length, Object.keys(calls).length);
    for (const call of fetch.calls) {
      assert.ok(READ_ONLY_OPERATIONS.includes(call.body.operation), call.body.operation);
      assert.ok(!WRITE_OPERATIONS.includes(call.body.operation));
      assert.equal(call.body.input.team_id, undefined);
      assert.equal(call.body.input.session_id, undefined);
      assert.equal(call.body.input.current_session, undefined);
    }
    app.close();
  });

  it('rejects write-shaped and pipeline tool names without traffic', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock();
    const app = await server(dataDir, {fetch});
    for (const name of [...WRITE_OPERATIONS, 'pipeline_status', 'project_recall', 'memory_add', 'skill_delete']) {
      const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {}}}));
      assert.equal(reply.error.code, -32602, name);
    }
    assert.equal(fetch.calls.length, 0);
    app.close();
  });
});

describe('JSON-RPC protocol surface', () => {
  let dataDir; let fetch; let app;
  before(async () => {
    dataDir = await fixtureDir({bindings: [binding()]});
    fetch = createBridgeMock();
    app = await server(dataDir, {fetch});
  });
  after(() => app.close());

  const call = raw => app.handleRaw(raw);
  const rpc = (method, params, id = 1) => JSON.stringify({jsonrpc: '2.0', id, method, ...(params ? {params} : {})});

  it('initializes with a supported protocol version', async () => {
    const reply = await call(rpc('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'claude-code', version: '1'}}));
    assert.equal(reply.result.protocolVersion, '2025-06-18');
    assert.equal(reply.result.serverInfo.name, 'memory-desk-mcp');
    assert.deepEqual(reply.result.capabilities, {tools: {listChanged: false}});
    const fallback = await call(rpc('initialize', {protocolVersion: '1999-01-01'}));
    assert.equal(fallback.result.protocolVersion, '2025-06-18');
    assert.equal(fallback.result.serverInfo.version, '1.0.0');
  });

  it('answers ping, lists tools and stays silent for notifications', async () => {
    assert.deepEqual((await call(rpc('ping'))).result, {});
    const list = await call(rpc('tools/list'));
    assert.equal(list.result.tools.length, TOOL_DEFS.length);
    assert.equal(list.id, 1);
    for (const method of ['notifications/initialized', 'notifications/cancelled', 'initialized', 'exit']) {
      assert.equal(await call(JSON.stringify({jsonrpc: '2.0', method, params: {}})), null, method);
    }
  });

  it('shutdown completes without any side effect', async () => {
    const before = fetch.calls.length;
    const reply = await call(rpc('shutdown'));
    assert.deepEqual(reply.result, {});
    assert.equal(reply.error, undefined);
    assert.equal(fetch.calls.length, before);
  });

  it('maps protocol errors to standard codes', async () => {
    assert.equal((await call('{oops')).error.code, -32700);
    assert.equal((await call('   ')), null);
    assert.equal((await call(rpc('nope'))).error.code, -32601);
    assert.equal((await call(JSON.stringify({id: 1, method: 'ping'}))).error.code, -32600);
    assert.equal((await call(rpc('tools/call', {name: 'memory_search'}))).error.code, -32602, 'missing query');
    assert.equal((await call(rpc('tools/call', {name: 'core_read', arguments: []}))).error.code, -32602);
    assert.equal((await call(rpc('tools/call', {name: 'core_read', arguments: '{"__proto__":1}'}))).error.code, -32602);
    const huge = await call(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'x'.repeat(70 * 1024)}}}));
    assert.equal(huge.error.code, -32600);
  });

  it('supports batches and refills ids exactly', async () => {
    const batch = await call(JSON.stringify([
      {jsonrpc: '2.0', id: 'a', method: 'ping'},
      {jsonrpc: '2.0', method: 'notifications/initialized'},
      {jsonrpc: '2.0', id: 0, method: 'ping'},
    ]));
    assert.deepEqual(batch.map(item => item.id), ['a', 0]);
    assert.equal(await call(JSON.stringify([{jsonrpc: '2.0', method: 'ping'}])), null);
    assert.equal((await call('[]')).error.code, -32600);
  });

  it('treats malformed JSON-RPC envelopes as invalid requests', async () => {
    assert.equal((await call('[]')).error.code, -32600);
    assert.equal((await call('null')).error.code, -32600);
    assert.equal((await call('"x"')).error.code, -32600);
  });
});

describe('redaction, truncation and status hiding', () => {
  it('never returns the bridge token, business key or bucket ids', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock({handler: () => response({ok: true, result: {
      text: `token ${BRIDGE} key ${USER_KEY} bucket gpt-memory-v1-${HEX64} auth Bearer ${BRIDGE}`,
      nested: {apiKey: USER_KEY, note: HEX64},
    }})});
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'q'}}}));
    const text = JSON.stringify(reply);
    for (const secret of [BRIDGE, USER_KEY, HEX64]) assert.ok(!text.includes(secret), 'leaked ' + secret.slice(0, 8));
    assert.match(text, /\[redacted\]/);
    app.close();
  });

  it('drops pipeline status keys from tool results', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock({handler: () => response({ok: true, result: {
      items: [{id: 'm1', text: 'hello'}],
      pipelines: {wiki: {state: 'running', error: 'INACTIVE_EFFECT'}},
      pipeline_status: {session: SESSION_A},
      generation: GEN_A,
      ledger: {activationSeq: 9},
    }})});
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'q'}}}));
    const body = JSON.parse(reply.result.content[0].text);
    assert.deepEqual(body.result.items, [{id: 'm1', text: 'hello'}]);
    for (const key of ['pipelines', 'pipeline_status', 'generation', 'ledger']) assert.equal(body.result[key], undefined, key);
    const raw = JSON.stringify(reply);
    for (const leaked of ['INACTIVE_EFFECT', 'running', GEN_A]) assert.ok(!raw.includes(leaked), leaked);
    app.close();
  });

  it('sanitize() is pure and sanitize([..]) handles hostile shapes', () => {
    const input = {a: 'x'.repeat(10), pipelines: {p: 1}, b: [{c: HEX64}], d: null};
    const out = sanitize(input, []);
    assert.deepEqual(out, {a: 'x'.repeat(10), b: [{c: '[redacted]'}], d: null});
    assert.equal(input.b[0].c, HEX64, 'input untouched');
    assert.deepEqual(sanitize(undefined), null);
  });

  it('truncates oversized content within the byte budget', () => {
    const big = {items: Array.from({length: 40}, (_, i) => ({id: i, text: '字'.repeat(4000)}))};
    const original = JSON.stringify(big);
    const {value, truncated} = truncateValue(structuredClone(big), 8000);
    assert.equal(truncated, true);
    assert.ok(JSON.stringify(value).length <= 8000);
    // Every item survives, only text bodies are shortened and marked.
    assert.equal(value.items.length, 40);
    assert.match(value.items[0].text, /截断/);
    assert.equal(JSON.stringify(big), original, 'input untouched');
  });

  it('tool results honour --max-bytes end to end', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    // ~600 KB of corpus text: well inside the relay ceiling, far outside the budget.
    const body = '长文本'.repeat(4000);
    const fetch = createBridgeMock({handler: () => response({ok: true, result: {sections: Array.from({length: 20}, () => body)}})});
    const app = await server(dataDir, {fetch, maxBytes: 2000});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.ok(!reply.result.isError, JSON.stringify(reply.result));
    const text = reply.result.content[0].text;
    assert.ok(Buffer.byteLength(text, 'utf8') <= 2000, 'content within budget: ' + Buffer.byteLength(text, 'utf8'));
    assert.equal(reply.result._meta.truncated, true);
    assert.match(text, /截断/);
    assert.ok(!text.includes(body.slice(0, 500)), 'the long body must be cut, not echoed whole');
    app.close();

    // The default budget stays well below the transport ceilings.
    const defaultApp = await server(dataDir, {fetch});
    const small = await defaultApp.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.ok(Buffer.byteLength(small.result.content[0].text, 'utf8') <= 96 * 1024);
    assert.equal(small.result._meta.truncated, true);
    defaultApp.close();
  });

  it('rejects only payloads beyond the relay transport ceiling', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    // Larger than MAX_RELAY_BYTES (1 MiB): refused as TOO_LARGE without echoing it.
    const fetch = createBridgeMock({handler: () => response({ok: true, result: {blob: 'x'.repeat(1200 * 1024)}})});
    const app = await server(dataDir, {fetch});
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(reply.result.isError, true);
    assert.equal(JSON.parse(reply.result.content[0].text).error, 'TOO_LARGE');
    app.close();
  });
  it('reports transport failures with sanitized codes only', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const scenarios = [
      () => response({ok: false, error: {code: 'BINDING_REVOKED', message: 'secret ' + BRIDGE}}, {status: 400}),
      () => response({ok: false, error: {code: 'OFFICIAL_UPSTREAM', message: USER_KEY}}, {status: 400}),
      () => response({ok: false, error: {code: 'X'}}, {status: 401}),
      () => { throw new TypeError('fetch failed ' + USER_KEY); },
      () => response({ok: true, result: undefined}),
      () => ({ok: true, status: 200, body: null, text: async () => 'not json ' + USER_KEY}),
    ];
    const expected = ['PROJECT_REVOKED', 'INTERNAL', 'PROJECT_INACTIVE', 'PROJECT_INACTIVE', 'INTERNAL', 'INTERNAL'];
    for (const [index, handler] of scenarios.entries()) {
      const fetch = createBridgeMock({handler});
      const app = await server(dataDir, {fetch});
      const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'q'}}}));
      if (index === 4) {
        // An explicitly empty success is NOT an error and must not leak the envelope.
        assert.ok(!reply.result.isError, JSON.stringify(reply.result));
        const payload = JSON.parse(reply.result.content[0].text);
        assert.deepEqual(payload.result, {isEmpty: true});
        app.close();
        continue;
      }
      const body = JSON.parse(reply.result.content[0].text);
      assert.equal(body.error, expected[index], `scenario ${index}`);
      assert.equal(body.message, ERROR_MESSAGES[expected[index]]);
      const raw = JSON.stringify(reply);
      assert.ok(!raw.includes(USER_KEY) && !raw.includes(BRIDGE), `scenario ${index} leaked a secret`);
      app.close();
    }
  });

  it('times out a hung bridge call', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {name: 'AbortError'})));
    });
    const app = await server(dataDir, {fetch, timeoutMs: 1000});
    const started = Date.now();
    const reply = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}}));
    assert.equal(JSON.parse(reply.result.content[0].text).error, 'TIMEOUT');
    assert.ok(Date.now() - started < 5000);
    app.close();
  });

  it('omits skill content unless include_content is true', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock({handler: () => response({ok: true, result: {skill_id: 's1', name: 'deploy', content: 'SECRET-BODY ' + USER_KEY}})});
    const app = await server(dataDir, {fetch});
    const hidden = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'skill_get', arguments: {skill_id: 's1'}}}));
    const hiddenBody = JSON.parse(hidden.result.content[0].text);
    assert.equal(hiddenBody.result.content, undefined);
    assert.equal(hiddenBody.result.contentOmitted, true);
    assert.ok(!JSON.stringify(hidden).includes('SECRET-BODY'));

    const shown = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'skill_get', arguments: {skill_id: 's1', include_content: true}}}));
    assert.match(JSON.stringify(shown), /SECRET-BODY/);
    assert.ok(!JSON.stringify(shown).includes(USER_KEY), 'key still redacted');
    app.close();
  });
});

describe('HTTP transport', () => {
  let dataDir; let fetch; let app; let transport; let token;

  before(async () => {
    dataDir = await fixtureDir({bindings: [binding()]});
    fetch = createBridgeMock();
    app = await server(dataDir, {fetch});
    token = await ensureMcpToken(dataDir);
    transport = await startHttpTransport(app, {port: 0, token});
  });
  after(async () => { await transport.close(); app.close(); });

  const post = (body, headers = {}) => globalThis.fetch(transport.url, {
    method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  it('creates data/mcp-token with 0600 and 64 hex chars, then reuses it', async () => {
    const file = join(dataDir, 'mcp-token');
    const content = (await readFile(file, 'utf8')).trim();
    assert.match(content, /^[a-f0-9]{64}$/);
    assert.equal(content, token);
    assert.equal(await ensureMcpToken(dataDir), token);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it('binds loopback only', async () => {
    assert.equal(transport.host, '127.0.0.1');
    assert.match(transport.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    for (const host of ['0.0.0.0', 'localhost', '::1']) {
      await assert.rejects(startHttpTransport(app, {port: 0, host, token}), /127\.0\.0\.1/, host);
    }
    await assert.rejects(startHttpTransport(app, {port: 0, token: 'short'}), /令牌/);
  });

  it('requires the Bearer token', async () => {
    const anonymous = await post({jsonrpc: '2.0', id: 1, method: 'ping'});
    assert.equal(anonymous.status, 401);
    const wrong = await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer ' + 'c'.repeat(64)});
    assert.equal(wrong.status, 401);
    const ok = await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer ' + token});
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).result, {});
  });

  it('rejects browser origins even with a valid token', async () => {
    const reply = await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer ' + token, origin: 'http://evil.example'});
    assert.equal(reply.status, 403);
  });

  it('serves JSON-RPC, 202 for notifications and 413 for oversized bodies', async () => {
    const body = await post({jsonrpc: '2.0', id: 'x', method: 'tools/call', params: {name: 'core_read', arguments: {}}}, {authorization: 'Bearer ' + token});
    assert.equal(body.status, 200);
    const payload = await body.json();
    assert.equal(payload.id, 'x');
    assert.equal(JSON.parse(payload.result.content[0].text).result.operation, 'core_read');

    const notification = await post({jsonrpc: '2.0', method: 'notifications/initialized'}, {authorization: 'Bearer ' + token});
    assert.equal(notification.status, 202);

    const big = await post(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(80 * 1024)}), {authorization: 'Bearer ' + token});
    assert.equal(big.status, 413);
    assert.equal(fetch.calls.length, 1, 'no bridge traffic for rejected bodies');
  });

  it('rejects non-POST and unknown paths', async () => {
    const get = await globalThis.fetch(transport.url, {headers: {authorization: 'Bearer ' + token}});
    assert.equal(get.status, 405);
    const notFound = await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer ' + token});
    assert.equal(notFound.status, 200);
    const other = await globalThis.fetch(transport.url.replace('/mcp', '/bridge/official'), {headers: {authorization: 'Bearer ' + token}});
    assert.equal(other.status, 404);
  });
});

describe('CLI and configuration', () => {
  it('parses stdio and HTTP arguments and rejects unknown ones', () => {
    assert.deepEqual(parseArgs(['--data-dir', 'D:/x', '--project', PROJECT_A, '--max-bytes', '4096', '--timeout', '5000']).values,
      {dataDir: 'D:/x', projectId: PROJECT_A, maxBytes: 4096, timeoutMs: 5000});
    assert.equal(parseArgs(['--http', '7788']).values.http, 7788);
    assert.equal(parseArgs(['--http=7788']).values.http, 7788);
    assert.equal(parseArgs(['--help']).flags.has('help'), true);
    for (const bad of [['--http'], ['--http', '0'], ['--http', 'abc'], ['--data-dir'], ['--bogus'], ['--max-bytes', 'x']]) {
      assert.throws(() => parseArgs(bad), Error, bad.join(' '));
    }
  });

  it('serves the stdio transport line-by-line without any extra output', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const fetch = createBridgeMock();
    const app = await createMcpServer({dataDir, fetch, log: () => {}});
    try {
      const input = [
        JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'codex', version: '1'}}}),
        JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}),
        JSON.stringify({jsonrpc: '2.0', id: 'b', method: 'tools/list'}),
        '{not json',
        '',
        JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'core_read', arguments: {}}}),
      ].join('\n') + '\n';
      const lines = await collectStdio(app, input);
      assert.equal(lines.length, 4, lines.map(line => line.slice(0, 40)).join(' | '));
      const [init, list, broken, call] = lines.map(line => JSON.parse(line));
      assert.equal(init.result.protocolVersion, '2025-03-26');
      assert.deepEqual(list.result.tools.map(tool => tool.name).sort(), TOOL_DEFS.map(tool => tool.name).sort());
      assert.equal(broken.error.code, -32700);
      assert.equal(call.result.content.length, 1);
      assert.equal(fetch.calls.length, 1);
      assert.equal(fetch.calls[0].body.operation, 'core_read');
    } finally {
      app.close();
    }
  });

  it('refuses a bridge token that is not 64 lowercase hex', async () => {
    for (const token of ['sk-' + 'q'.repeat(61), 'A'.repeat(64), 'short', '']) {
      const dataDir = await fixtureDir({bindings: [binding()]});
      await writeFile(join(dataDir, 'bridge-token'), token + '\n');
      await assert.rejects(createMcpServer({dataDir, fetch: createBridgeMock()}), error => error.code === 'PROJECT_INACTIVE');
    }
  });

  it('refuses non-loopback or credential-bearing server URLs and missing config', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-desk-mcp-'));
    roots.push(dir);
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'bridge-token'), BRIDGE + '\n');
    for (const serverURL of ['http://10.0.0.5:8436', 'https://127.0.0.1:8436', 'http://user:pass@127.0.0.1:8436', 'file:///x']) {
      await writeFile(join(dir, 'connector.json'), JSON.stringify({serverURL, tokenFile: join(dir, 'bridge-token'), ledgerDir: dir}));
      await assert.rejects(createMcpServer({dataDir: dir, fetch: createBridgeMock()}), /回环|URL/, serverURL);
    }
    await writeFile(join(dir, 'connector.json'), JSON.stringify({serverURL: 'http://127.0.0.1:8436', tokenFile: join(dir, 'missing'), ledgerDir: dir}));
    await assert.rejects(createMcpServer({dataDir: dir, fetch: createBridgeMock()}), error => error.code === 'PROJECT_INACTIVE');
    await rm(join(dir, 'connector.json'));
    await assert.rejects(createMcpServer({dataDir: dir, fetch: createBridgeMock()}), /connector\.json/);
  });

  it('binds one database handle per server and releases it on close', async () => {
    // Windows cannot unlink an open sqlite file, so this also proves close().
    const dataDir = await fixtureDir({bindings: [binding()]});
    const app = await server(dataDir, {fetch: createBridgeMock()});
    app.close();
    await rm(dataDir, {recursive: true, force: true});
  });

  it('rejects out-of-range transport bounds', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    await assert.rejects(server(dataDir, {fetch: createBridgeMock(), maxBytes: 1}), /max-bytes/);
    await assert.rejects(server(dataDir, {fetch: createBridgeMock(), timeoutMs: 10}), /timeout/);
  });
});
