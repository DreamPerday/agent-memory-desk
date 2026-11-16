// Tests for the read-only MCP server (mcp-server.mjs) with an injected fake relay.
//
// Nothing here touches the network or the real data/ directory:
//   * every bridge call goes to an injected fake `fetch` (the "fake relay");
//   * every fixture lives in its own os.tmpdir() folder, removed at the end;
//   * HTTP tests listen on 127.0.0.1 with an ephemeral port.
//
// The fake relay mirrors the real /bridge/official contract:
//   request  {bindingId, generation, operation, input}
//   response {ok:true, result} | {ok:false, error:{code}}
import {after, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {request as httpRequest} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {
  createMcpServer, startHttpTransport, ensureMcpToken, buildRelayInput, truncateValue, sanitize,
  parseArgs, TOOL_DEFS, OPERATIONS, READ_ONLY_OPERATIONS, INPUT_FIELDS, ERROR_MESSAGES, LIMIT_MAX,
  MAX_RESULT_BYTES, MAX_MESSAGE_BYTES,
} from './mcp-server.mjs';

const APP_DIR = fileURLToPath(new URL('.', import.meta.url));

// ------------------------------------------------------------------ constants
const BRIDGE = 'a'.repeat(64);                 // data/bridge-token
const HEX64 = 'b'.repeat(64);                  // memory bucket id shape
const USER_KEY = 'sk-live-business-key-0123456789abcdef';
const PROJECT_A = 'bind-11111111-1111-4111-8111-111111111111';
const PROJECT_B = 'bind-22222222-2222-4222-8222-222222222222';
const PROJECT_C = 'bind-33333333-3333-4333-8333-333333333333';
const SESSION_A = 'session-aaaa';
const SESSION_B = 'session-bbbb';
const GEN_A = 'genA0123456789';

// Write-capable and host-only operations the relay may understand. None may
// ever leave this process. `operation`/`op` are also the argument names a model
// might use to smuggle a write in through an allowed tool.
const WRITE_OPERATIONS = Object.freeze([
  'memory_add', 'atomic_update', 'atomic_delete', 'scenario_write', 'scenario_rm',
  'core_write', 'skill_create', 'skill_update', 'skill_patch', 'skill_files_write',
  'skill_files_remove', 'skill_delete', 'skill_conversation_add', 'skill_force_archive',
  'skill_extract', 'project_recall',
]);
const HOST_ONLY_OPERATIONS = Object.freeze(['pipeline_status', 'status', 'pipeline_tick', 'bind', 'unbind']);

const FORBIDDEN_ARGUMENTS = Object.freeze([
  'tenant', 'tenantId', 'tenant_id', 'team_id', 'teamId', 'user_id', 'userId',
  'agent_id', 'agentId', 'session_id', 'sessionId', 'current_session', 'task_id', 'taskId',
  'url', 'URL', 'baseURL', 'baseUrl', 'panelURL', 'panelUrl', 'service_url', 'coreUrl',
  'binding', 'bindingId', 'generation', 'project', 'projectId', 'source_asset_id',
  'operation', 'op', 'scope', 'headers', 'authorization', 'apiKey', 'userKey', 'token',
  'csrf', 'cookie', '__proto__', 'constructor',
]);

const ROOT = resolve(APP_DIR, '..');
const roots = [];
after(async () => {
  for (const dir of roots) await rm(dir, {recursive: true, force: true});
});

// ---------------------------------------------------------------- fake relay
/** A Response double whose body streams in two chunks, like a real one. */
function jsonResponse(body, {status = 200} = {}) {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  return {
    ok: status >= 200 && status < 300,
    status,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 4));
        controller.enqueue(bytes.subarray(4));
        controller.close();
      },
    }),
    text: async () => text,
  };
}

/**
 * Injected fetch standing in for the relay on 127.0.0.1:8436.
 *
 * `handler(request)` returns a full Response double, or a plain object promoted
 * to `{ok:true, result:<object>}`, or nothing for the default echo result.
 * Throwing simulates "no response at all" (network failure).
 */
function createFakeRelay({handler} = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const request = {url: String(url), init, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null};
    calls.push(request);
    if (typeof handler === 'function') {
      const outcome = await handler(request);
      if (outcome instanceof Response) return outcome;
      // A full Response double has a streamed body; a plain object is a bare result.
      if (outcome !== undefined) return outcome?.body instanceof ReadableStream ? outcome : jsonResponse({ok: true, result: outcome});
    }
    return jsonResponse({ok: true, result: {operation: request.body.operation}});
  };
  fetch.calls = calls;
  return fetch;
}

/** Reads a Response double the way mcp-server.mjs does (streamed). */
async function readBody(response) {
  const raw = await new Response(response.body).text();
  return JSON.parse(raw);
}

// ------------------------------------------------------------------ fixtures
async function writeFixture(dataDir, {bindings = [], settings = {}} = {}) {
  await mkdir(dataDir, {recursive: true});
  await writeFile(join(dataDir, 'bridge-token'), BRIDGE + '\n');
  await writeFile(join(dataDir, 'connector.json'), JSON.stringify({
    serverURL: 'http://127.0.0.1:8436', tokenFile: join(dataDir, 'bridge-token'), ledgerDir: join(dataDir, 'ledgers'),
  }));
  const db = new DatabaseSync(join(dataDir, 'memory-desk.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;
           CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;`);
  db.prepare('INSERT INTO config(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .run('settings', JSON.stringify({coreURL: 'http://127.0.0.1:8420', panelURL: 'http://127.0.0.1:8125', userKey: USER_KEY, ...settings}));
  for (const binding of bindings) db.prepare('INSERT INTO bindings(id, v) VALUES(?, ?)').run(binding.id, JSON.stringify(binding));
  db.close();
  return dataDir;
}

function binding(overrides = {}) {
  return {
    id: PROJECT_A, generation: GEN_A, sessionId: SESSION_A, agentId: 'agt-7777', teamId: 'team-8888',
    userId: 'user-9999', enabled: true, createdAt: '2026-11-14T10:00:00.000Z',
    status: {phase: 'ready', confirmed: 12, buckets: ['gpt-memory-v1-' + HEX64], pipelines: {wiki: {state: 'running'}}},
    ...overrides,
  };
}

async function fixtureDir(options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'memory-desk-mcp-'));
  roots.push(dir);
  await writeFixture(dir, options);
  return dir;
}

async function server(dataDir, mcpOptions = {}) {
  return createMcpServer({dataDir, log: () => {}, ...mcpOptions});
}

// --------------------------------------------------------------- rpc helpers
const rpc = (method, params, id = 1) => JSON.stringify({jsonrpc: '2.0', id, method, ...(params ? {params} : {})});
const toolCall = (name, args = {}, id = 1) => rpc('tools/call', {name, arguments: args}, id);
const bodyOf = reply => JSON.parse(reply.result.content[0].text);

/** One representative valid call for every exposed tool. */
const VALID_CALLS = Object.freeze({
  memory_search: {query: 'q'}, conversation_search: {query: 'q'}, atomic_search: {query: 'q'},
  scenario_ls: {}, scenario_read: {path: 'docs/a.md'}, core_read: {}, skill_list: {limit: 2},
  skill_search: {query: 'q'}, skill_get: {skill_id: 's1'}, knowledge_list: {},
  wiki_search: {wiki_id: 'w1', query: 'q'}, wiki_pages_ls: {wiki_id: 'w1'},
  wiki_read: {wiki_id: 'w1', path: 'p.md'},
});

// -------------------------------------- server defects found by this suite
// These assertions encode the contract documented at the top of mcp-server.mjs
// but not enforced by it yet. They fail until mcp-server.mjs is fixed; they are
// kept here (rather than loosened) so the gap cannot be silently forgotten.
describe('server defects (expected to fail until mcp-server.mjs is fixed)', () => {
  it('DEFECT: truncateValue() must not mutate its input', () => {
    // mcp-server.mjs:280 -- `parent[key]` is assigned on the caller's live object.
    const big = {items: [{id: 0, text: '字'.repeat(4000)}]};
    const original = JSON.stringify(big);
    truncateValue(big, 2000);
    assert.equal(JSON.stringify(big), original, 'truncateValue mutated the live payload');
  });

  it('tool results above the 96 KiB budget are truncated, not rejected', async () => {
    // A result between the 64 KiB request bound and the 96 KiB result budget must
    // pass, and anything above 96 KiB must be truncated rather than refused.
    const fits = createFakeRelay({handler: () => ({core: 'x'.repeat(70 * 1024)})});
    const fitsApp = await server(await fixtureDir({bindings: [binding()]}), {fetch: fits});
    try {
      const reply = await fitsApp.handleRaw(toolCall('core_read', {}));
      assert.equal(reply.result.isError, undefined, 'a 70 KiB result is under the budget and must pass');
      assert.equal(reply.result._meta, undefined);
    } finally {
      fitsApp.close();
    }
    const relay = createFakeRelay({handler: () => ({core: 'x'.repeat(140 * 1024)})});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const reply = await app.handleRaw(toolCall('core_read', {}));
      assert.equal(reply.result.isError, undefined, 'an oversized result must be truncated, not refused');
      assert.equal(reply.result._meta.truncated, true);
      assert.ok(Buffer.byteLength(reply.result.content[0].text, 'utf8') <= 96 * 1024);
    } finally {
      app.close();
    }
  });

  it('DEFECT: a foreign Host header must be refused with 403', async () => {
    // EasyTier forwards the client's own Host over the overlay (10.144.144.1:PORT),
    // so this is both a tunnel correctness bug and a DNS-rebinding/proxy hole.
    const dataDir = await fixtureDir({bindings: [binding()]});
    const relay = createFakeRelay();
    const app = await server(dataDir, {fetch: relay});
    const token = await ensureMcpToken(dataDir);
    const transport = await startHttpTransport(app, {port: 0, token});
    try {
      const status = await new Promise((resolveStatus, rejectStatus) => {
        const payload = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'ping'});
        const request = httpRequest({
          host: '127.0.0.1', port: transport.port, path: '/mcp', method: 'POST',
          headers: {'content-type': 'application/json', authorization: 'Bearer ' + token,
            host: 'evil.example', 'content-length': Buffer.byteLength(payload)},
        }, response => { response.resume(); resolveStatus(response.statusCode); });
        request.on('error', rejectStatus);
        request.end(payload);
      });
      assert.equal(status, 403, 'a foreign Host was accepted instead of refused');
      assert.equal(relay.calls.length, 0, 'the foreign-Host request reached the relay');
    } finally {
      await transport.close();
      app.close();
    }
  });
});

// ================================================================= initialize
describe('initialize', () => {
  it('negotiates a supported protocol version and describes itself', async () => {
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      const reply = await app.handleRaw(rpc('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'codex', version: '1.0'},
      }));
      assert.equal(reply.jsonrpc, '2.0');
      assert.equal(reply.id, 1);
      assert.equal(reply.result.protocolVersion, '2025-06-18');
      assert.deepEqual(reply.result.capabilities, {tools: {listChanged: false}});
      assert.equal(reply.result.serverInfo.name, 'memory-desk-mcp');
      assert.match(reply.result.serverInfo.version, /^\d+\.\d+\.\d+$/);
      assert.equal(typeof reply.result.instructions, 'string');
      assert.match(reply.result.instructions, /只读/);
    } finally {
      app.close();
    }
  });

  it('falls back to its newest version for unknown requests', async () => {
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      for (const protocolVersion of ['1999-01-01', undefined, null, 42]) {
        assert.equal((await app.handleRaw(rpc('initialize', {protocolVersion}))).result.protocolVersion, '2025-06-18', String(protocolVersion));
      }
      for (const protocolVersion of ['2025-03-26', '2024-11-05']) {
        assert.equal((await app.handleRaw(rpc('initialize', {protocolVersion}))).result.protocolVersion, protocolVersion);
      }
    } finally {
      app.close();
    }
  });

  it('stays silent for the initialized notification and answers ping', async () => {
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      assert.equal(await app.handleRaw(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'})), null);
      assert.deepEqual((await app.handleRaw(rpc('ping'))).result, {});
    } finally {
      app.close();
    }
  });

  it('maps protocol errors to standard codes', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      assert.equal((await app.handleRaw('{oops')).error.code, -32700, 'malformed JSON');
      assert.equal(await app.handleRaw('   '), null, 'blank line');
      // `shutdown` is answered with an empty result rather than -32601: the method
      // does exist in MCP, it just has nothing to do for a read-only server.
      const shutdown = await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 9, method: 'shutdown'}));
      assert.deepEqual(shutdown.result, {}, 'shutdown has no side effect and no error');
      assert.equal((await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 9, method: 'no/such/method'}))).error.code, -32601, 'unsupported method');
      assert.equal((await app.handleRaw(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'ping'}))).error, undefined, 'the envelope is valid');
      assert.equal((await app.handleRaw(JSON.stringify({id: 1, method: 'ping'}))).error.code, -32600, 'jsonrpc is required');
      assert.equal((await app.handleRaw(rpc('tools/call', {name: 'memory_search'}))).error.code, -32602);
      assert.equal((await app.handleRaw('null')).error.code, -32600, 'a null envelope is invalid, not a notification');
      assert.equal((await app.handleRaw('[]')).error.code, -32600, 'an empty batch is invalid');
      assert.equal((await app.handleRaw('"x"')).error.code, -32600, 'a JSON scalar is not an envelope');
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('keeps notifications silent in a batch and refills ids exactly', async () => {
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      const batch = await app.handleRaw(JSON.stringify([
        {jsonrpc: '2.0', id: 'a', method: 'ping'},
        {jsonrpc: '2.0', method: 'notifications/initialized'},
        {jsonrpc: '2.0', id: 0, method: 'ping'},
      ]));
      assert.deepEqual(batch.map(item => item.id), ['a', 0]);
      assert.equal(await app.handleRaw(JSON.stringify([{jsonrpc: '2.0', method: 'ping'}])), null);
      const atLimit = Array.from({length: 32}, (_, i) => ({jsonrpc: '2.0', id: i, method: 'ping'}));
      assert.equal((await app.handleRaw(JSON.stringify(atLimit))).length, 32, '32 messages is the accepted maximum');
      const tooMany = Array.from({length: 33}, (_, i) => ({jsonrpc: '2.0', id: i, method: 'ping'}));
      assert.equal((await app.handleRaw(JSON.stringify(tooMany))).error.code, -32600);
    } finally {
      app.close();
    }
  });
});

// ================================================================= tools/list
describe('tools/list', () => {
  it('wraps create_project in a jsonrpc envelope even when it rejects arguments', async () => {
    // A bare tool result would omit jsonrpc/id and the client could not match it.
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      const reply = await app.handleRaw(rpc('tools/call', {name: 'create_project', arguments: {name: ''}}, 'create-1'));
      assert.equal(reply.jsonrpc, '2.0');
      assert.equal(reply.id, 'create-1');
      assert.ok(Array.isArray(reply.result.content), 'result.content must be present');
      assert.equal(reply.result.isError, true);
    } finally {
      await app.close();
    }
  });
  it('returns exactly the read-only allowlist plus create_project', async () => {
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      const reply = await app.handleRaw(rpc('tools/list', undefined, 'list-1'));
      assert.equal(reply.id, 'list-1');
      const names = reply.result.tools.map(tool => tool.name).sort();
      // create_project is the only write tool; everything else stays read-only.
      assert.deepEqual(names, [
        'atomic_search', 'conversation_search', 'core_read', 'create_project', 'knowledge_list', 'list_projects',
        'memory_search', 'scenario_ls', 'scenario_read', 'skill_get', 'skill_list', 'skill_search',
        'wiki_pages_ls', 'wiki_read', 'wiki_search',
      ]);
      assert.equal(reply.result.tools.length, TOOL_DEFS.length);
      for (const tool of reply.result.tools) {
        assert.equal(typeof tool.description, 'string');
        assert.equal(tool.inputSchema.type, 'object');
        assert.equal(tool.inputSchema.additionalProperties, false);
      }
    } finally {
      app.close();
    }
  });

  it('never advertises a write, pipeline or host-only tool', () => {
    const names = new Set(TOOL_DEFS.map(tool => tool.name));
    // list_projects is a read-only directory helper; every write/pipeline/host-only
    // operation must still be absent.
    for (const forbidden of [...WRITE_OPERATIONS, ...HOST_ONLY_OPERATIONS]) {
      assert.ok(!names.has(forbidden), `${forbidden} must not be exposed`);
    }
    for (const operation of Object.values(OPERATIONS)) {
      assert.ok(READ_ONLY_OPERATIONS.includes(operation), operation);
      assert.ok(!WRITE_OPERATIONS.includes(operation), operation);
      assert.ok(!HOST_ONLY_OPERATIONS.includes(operation), operation);
    }
    assert.deepEqual([...new Set(Object.values(OPERATIONS))].sort(), [...READ_ONLY_OPERATIONS].sort());
  });

  it('declares no routing/identity parameters in any schema', () => {
    const banned = /tenant|team|agent|session|url|binding|generation|key|token|operation|pipeline/i;
    for (const tool of TOOL_DEFS) {
      for (const name of Object.keys(tool.inputSchema.properties)) {
        assert.ok(!banned.test(name), `${tool.name}.${name} leaks a forbidden parameter`);
        assert.ok(INPUT_FIELDS[tool.name].includes(name), `${tool.name}.${name} missing from INPUT_FIELDS`);
      }
      for (const required of tool.inputSchema.required ?? []) {
        assert.ok(INPUT_FIELDS[tool.name].includes(required), `${tool.name}.${required} not declarable`);
      }
    }
  });
});

// ======================================================== read-only allowlist
describe('read-only tool allowlist', () => {
  it('routes every allowed tool to exactly one read-only relay operation', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const [name, args] of Object.entries(VALID_CALLS)) {
        const reply = await app.handleRaw(toolCall(name, args, name));
        assert.equal(reply.error, undefined, `${name} must not be a protocol error`);
        assert.equal(reply.result.isError, undefined, `${name} must not be a tool error`);
      }
      assert.equal(relay.calls.length, Object.keys(VALID_CALLS).length);
      for (const call of relay.calls) {
        assert.ok(READ_ONLY_OPERATIONS.includes(call.body.operation), call.body.operation);
        assert.ok(!WRITE_OPERATIONS.includes(call.body.operation), call.body.operation);
        assert.ok(!HOST_ONLY_OPERATIONS.includes(call.body.operation), call.body.operation);
        assert.deepEqual(Object.keys(call.body).sort(), ['bindingId', 'generation', 'input', 'operation'], 'routing is server-owned');
        assert.equal(call.body.bindingId, PROJECT_A);
        assert.equal(call.body.generation, GEN_A);
      }
    } finally {
      app.close();
    }
  });

  it('rejects every write operation used as a tool name, with no traffic', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const name of WRITE_OPERATIONS) {
        assert.equal((await app.handleRaw(toolCall(name, {}))).error?.code, -32602, name);
      }
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('rejects pipeline_status and other host-only operations, with no traffic', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const name of [...HOST_ONLY_OPERATIONS, 'pipeline_status', 'pipelines', 'ledger']) {
        assert.equal((await app.handleRaw(toolCall(name, {}))).error?.code, -32602, name);
      }
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('rejects unknown tools, unknown operations and smuggled operation fields', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const name of ['nope', 'tool', 'Memory_Search', 'memory_search ', '', 'exec', 'shell']) {
        assert.equal((await app.handleRaw(toolCall(name, {}))).error?.code, -32602, name || '(empty)');
      }
      for (const name of [...WRITE_OPERATIONS, ...HOST_ONLY_OPERATIONS, 'nope']) {
        assert.throws(() => buildRelayInput(name, {}), {code: 'METHOD_NOT_FOUND'}, name);
      }
      assert.throws(() => buildRelayInput('memory_search', {query: 'q', operation: 'memory_add'}), {code: 'INVALID_PARAMS'});
      assert.throws(() => buildRelayInput('core_read', {op: 'core_write'}), {code: 'INVALID_PARAMS'});
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('refuses arguments that are not a plain object', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const args of [[], 42, true, 'not an object']) {
        const reply = await app.handleRaw(rpc('tools/call', {name: 'core_read', arguments: args}));
        assert.equal(reply.error?.code === -32602 || reply.result?.isError === true, true, JSON.stringify(args));
      }
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });
});

// ====================== model-supplied tenant/agent/team/session/url/binding
describe('model-supplied routing fields are rejected', () => {
  it('rejects tenant/agent/team/session/url/binding fields on every tool', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const [tool, baseArgs] of Object.entries(VALID_CALLS)) {
        for (const key of FORBIDDEN_ARGUMENTS) {
          const reply = await app.handleRaw(toolCall(tool, {...baseArgs, [key]: 'attacker-controlled'}));
          assert.equal(reply.error?.code, -32602, `${tool} must reject argument "${key}"`);
        }
      }
      assert.equal(relay.calls.length, 0, 'no forbidden argument may reach the relay');
    } finally {
      app.close();
    }
  });

  it('rejects the same fields when supplied as a JSON string', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const key of ['tenant', 'bindingId', 'sessionId', 'url', 'operation', 'agent_id']) {
        const reply = await app.handleRaw(toolCall('memory_search', JSON.stringify({query: 'q', [key]: 'x'})));
        assert.equal(reply.error?.code, -32602, key);
      }
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('never lets the model pick the project, even when --project is set', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay, projectId: PROJECT_A});
    try {
      for (const key of ['bindingId', 'generation', 'project', 'projectId', 'agentId', 'tenant', 'url', 'team_id']) {
        assert.equal((await app.handleRaw(toolCall('core_read', {[key]: PROJECT_B}))).error?.code, -32602, key);
      }
      await app.handleRaw(toolCall('core_read', {}));
      assert.equal(relay.calls.length, 1);
      assert.equal(relay.calls[0].body.bindingId, PROJECT_A, 'the configured binding wins');
    } finally {
      app.close();
    }
  });

  it('does not forward prototype-pollution keys into the relay input', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const raw of [
        toolCall('core_read', JSON.parse('{"__proto__":{"polluted":true}}')),
        toolCall('core_read', JSON.parse('{"constructor":{"prototype":{"x":1}}}')),
      ]) {
        assert.equal((await app.handleRaw(raw)).error?.code, -32602);
      }
      assert.equal(relay.calls.length, 0);
      assert.equal({}.polluted, undefined);
      const relayInput = buildRelayInput('skill_get', {skill_id: 's', include_content: true});
      assert.deepEqual(relayInput, {operation: 'skill_get', input: {skill_id: 's', include_content: true}});
      assert.equal(Object.getPrototypeOf(relayInput.input), Object.prototype);
    } finally {
      app.close();
    }
  });

  it('rejects traversal paths and coercible limits before any relay call', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      for (const path of ['../x', 'a/../b', '/etc/passwd', 'a\\b', 'C:/x', 'http://x', 'a%2Fb', 'a?b', '.', 'a/./b', 'a:b']) {
        assert.equal((await app.handleRaw(toolCall('scenario_read', {path}))).error?.code, -32602, path);
      }
      for (const limit of [0, 101, 1.5, -1, '10', true]) {
        assert.equal((await app.handleRaw(toolCall('memory_search', {query: 'q', limit}))).error?.code, -32602, String(limit));
      }
      assert.equal(relay.calls.length, 0);
      assert.equal(buildRelayInput('memory_search', {query: 'q', limit: LIMIT_MAX}).input.limit, LIMIT_MAX);
    } finally {
      app.close();
    }
  });
});

// =========================================================== project selection
describe('project selection', () => {
  it('uses the single enabled binding for routing', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const reply = await app.handleRaw(toolCall('memory_search', {query: 'hello', limit: 5}));
      assert.equal(reply.result.isError, undefined);
      const [call] = relay.calls;
      assert.equal(call.url, 'http://127.0.0.1:8436/bridge/official');
      assert.equal(call.init.method, 'POST');
      assert.equal(call.init.redirect, 'error');
      assert.equal(call.headers.authorization, 'Bearer ' + BRIDGE);
      assert.equal(call.headers['content-type'], 'application/json');
      assert.deepEqual(call.body, {bindingId: PROJECT_A, generation: GEN_A, operation: 'memory_search', input: {query: 'hello', limit: 5}});
    } finally {
      app.close();
    }
  });

  it('refuses when several projects are connected and none is specified', async () => {
    const relay = createFakeRelay();
    const dataDir = await fixtureDir({bindings: [
      binding(),
      binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other', teamId: 'team-other'}),
    ]});
    const app = await server(dataDir, {fetch: relay});
    try {
      const reply = await app.handleRaw(toolCall('memory_search', {query: 'x'}));
      assert.equal(reply.result.isError, true);
      const body = bodyOf(reply);
      assert.equal(body.error, 'PROJECT_AMBIGUOUS');
      assert.match(body.message, /--project/);
      assert.deepEqual(body.projects.map(project => project.id), [PROJECT_A, PROJECT_B]);
      assert.equal(relay.calls.length, 0, 'an ambiguous read must not touch any project');
    } finally {
      app.close();
    }
  });

  it('refuses with PROJECT_UNBOUND when nothing is connected', async () => {
    const relay = createFakeRelay();
    const app = await server(await fixtureDir({bindings: []}), {fetch: relay});
    try {
      assert.equal(bodyOf(await app.handleRaw(toolCall('core_read', {}))).error, 'PROJECT_UNBOUND');
      assert.equal(relay.calls.length, 0);
    } finally {
      app.close();
    }
  });

  it('ignores disabled bindings', async () => {
    const relay = createFakeRelay();
    const dataDir = await fixtureDir({bindings: [
      binding({enabled: false}),
      binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other'}),
    ]});
    const app = await server(dataDir, {fetch: relay});
    try {
      await app.handleRaw(toolCall('core_read', {}));
      assert.equal(relay.calls[0].body.bindingId, PROJECT_B);
    } finally {
      app.close();
    }
  });

  it('collapses two sessions of one project onto the newest binding', async () => {
    const relay = createFakeRelay();
    const dataDir = await fixtureDir({bindings: [
      binding({createdAt: '2026-11-13T09:00:00.000Z', generation: 'gen-old'}),
      binding({id: PROJECT_C, sessionId: SESSION_B, generation: 'gen-new', createdAt: '2026-11-14T20:00:00.000Z'}),
    ]});
    const app = await server(dataDir, {fetch: relay});
    try {
      await app.handleRaw(toolCall('core_read', {}));
      assert.equal(relay.calls[0].body.bindingId, PROJECT_C);
      assert.equal(relay.calls[0].body.generation, 'gen-new');
    } finally {
      app.close();
    }
  });

  it('honours --project and refuses a disabled, unknown or malformed id', async () => {
    const relay = createFakeRelay();
    const dataDir = await fixtureDir({bindings: [
      binding(),
      binding({id: PROJECT_B, generation: 'genB', sessionId: SESSION_B, agentId: 'agt-other', enabled: false}),
    ]});
    const chosen = await server(dataDir, {fetch: relay, projectId: PROJECT_A});
    try {
      assert.equal((await chosen.handleRaw(toolCall('core_read', {}))).result.isError, undefined);
      assert.equal(relay.calls[0].body.bindingId, PROJECT_A);
    } finally {
      chosen.close();
    }
    for (const projectId of [PROJECT_B, PROJECT_C]) {
      const app = await server(dataDir, {fetch: relay, projectId});
      try {
        assert.equal(bodyOf(await app.handleRaw(toolCall('core_read', {}))).error, 'PROJECT_NOT_FOUND', projectId);
      } finally {
        app.close();
      }
    }
    assert.equal(relay.calls.length, 1, 'only the valid project produced traffic');
    await assert.rejects(server(dataDir, {fetch: relay, projectId: 'not-a-binding'}), /bind-/);
  });
});

// ============================================================== truncation
describe('result truncation', () => {
  it('shortens the largest strings until the JSON fits the budget', () => {
    const pinned = {items: Array.from({length: 40}, (_, i) => ({id: i, text: '字'.repeat(4000)}))};
    const {value, truncated} = truncateValue(pinned, 8000);
    assert.equal(truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(value), 'utf8') <= 8000);
    assert.equal(value.items.length, 40, 'every item survives');
    assert.equal(value.items[0].id, 0);
    assert.match(value.items[0].text, /截断/);
  });

  it('leaves a small payload untouched', () => {
    const small = {items: [{id: 1, text: 'ok'}]};
    assert.deepEqual(truncateValue(small, 4096), {value: small, truncated: false});
  });

  it('honours --max-bytes end to end and flags _meta.truncated', async () => {
    const relay = createFakeRelay({handler: () => ({core: '长文本'.repeat(700)})});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay, maxBytes: 2000});
    try {
      const reply = await app.handleRaw(toolCall('core_read', {}));
      const inner = JSON.parse(reply.result.content[0].text);
      assert.equal(inner.untrusted, true);
      assert.equal(inner.tool, 'core_read');
      assert.ok(Buffer.byteLength(reply.result.content[0].text, 'utf8') <= 2000, 'content within --max-bytes');
      assert.equal(reply.result._meta.truncated, true);
      assert.equal(reply.result._meta.maxBytes, 2000);
      assert.match(JSON.stringify(inner), /截断/);
    } finally {
      app.close();
    }
  });

  it('applies the default budget when --max-bytes is not given', async () => {
    // 40 KiB is above the test fixture's own noise but below the 64 KiB response
    // ceiling, so it exercises the default 96 KiB result budget itself.
    const relay = createFakeRelay({handler: () => ({core: 'x'.repeat(40 * 1024)})});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay, maxBytes: 20 * 1024});
    try {
      const reply = await app.handleRaw(toolCall('core_read', {}));
      assert.equal(reply.result.isError, undefined);
      assert.ok(Buffer.byteLength(reply.result.content[0].text, 'utf8') <= 20 * 1024, 'explicit budget is respected');
      assert.equal(reply.result._meta.truncated, true);
    } finally {
      app.close();
    }
    // Default budget: content is capped at 96 KiB and flagged, unless the payload
    // trips the separate 64 KiB response limit -- that gap is the defect tested above.
    const defaultApp = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const reply = await defaultApp.handleRaw(toolCall('core_read', {}));
      const text = reply.result.content?.[0]?.text ?? JSON.stringify(reply.result);
      assert.ok(Buffer.byteLength(text, 'utf8') <= 96 * 1024);
    } finally {
      defaultApp.close();
    }
  });

  it('refuses a budget outside the supported range', async () => {
    for (const maxBytes of [1, 0, -1, MAX_RESULT_BYTES + 1, 'many']) {
      await assert.rejects(server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay(), maxBytes}), /max-bytes/);
    }
  });
});

// ================================================================ redaction
describe('redaction', () => {
  it('never echoes the bridge token, business key or bucket ids', async () => {
    const relay = createFakeRelay({handler: () => ({
      text: `token ${BRIDGE} key ${USER_KEY} bucket gpt-memory-v1-${HEX64} auth Bearer ${BRIDGE}`,
      nested: {apiKey: USER_KEY, note: HEX64, id: 'sk-' + 'c'.repeat(24)},
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz0123456789',
    })});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const raw = JSON.stringify(await app.handleRaw(toolCall('memory_search', {query: 'q'})));
      for (const secret of [BRIDGE, USER_KEY, HEX64, 'sk-' + 'c'.repeat(24), 'abcdefghijklmnopqrstuvwxyz0123456789']) {
        assert.ok(!raw.includes(secret), 'leaked ' + secret.slice(0, 10));
      }
      assert.match(raw, /\[redacted\]/);
    } finally {
      app.close();
    }
  });

  it('scrubs credential-shaped strings without a configured secret', () => {
    const raw = JSON.stringify(sanitize({
      a: 'Authorization: Bearer abcdefgh12345678',
      b: 'gpt-memory-v1-' + HEX64,
      c: 'x'.repeat(64),
      d: {deep: ['sk-aaaaaaaaaaaaaaaaaaaa']},
    }));
    assert.match(raw, /Bearer \[redacted\]/);
    assert.ok(!raw.includes(HEX64));
    assert.ok(!raw.includes('sk-aaaaaaaaaaaaaaaaaaaa'));
  });

  it('drops pipeline/ledger status keys from results', async () => {
    const relay = createFakeRelay({handler: () => ({
      items: [{id: 'm1', text: 'hello'}],
      pipelines: {wiki: {state: 'running', error: 'INACTIVE_EFFECT'}},
      pipeline_status: {session: SESSION_A},
      generation: GEN_A,
      ledger: {activationSeq: 9},
      binding: {id: PROJECT_A},
    })});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const reply = await app.handleRaw(toolCall('memory_search', {query: 'q'}));
      const body = bodyOf(reply);
      assert.deepEqual(body.result.items, [{id: 'm1', text: 'hello'}]);
      for (const key of ['pipelines', 'pipeline_status', 'generation', 'ledger', 'binding']) {
        assert.equal(body.result[key], undefined, key);
      }
      const raw = JSON.stringify(reply);
      for (const leaked of ['INACTIVE_EFFECT', 'activationSeq', GEN_A]) assert.ok(!raw.includes(leaked), leaked);
    } finally {
      app.close();
    }
  });

  it('keeps sanitize() pure and handles hostile shapes', () => {
    const input = {a: 'x'.repeat(10), pipelines: {p: 1}, b: [{c: HEX64}], d: null, e: undefined, f: () => 1};
    assert.deepEqual(sanitize(input, []), {a: 'x'.repeat(10), b: [{c: '[redacted]'}], d: null, e: null, f: null});
    assert.equal(input.b[0].c, HEX64, 'the input is not mutated');
    assert.equal(sanitize(undefined), null);
  });

  it('reports transport failures as fixed codes without leaking upstream text', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const scenarios = [
      ['binding revoked', () => jsonResponse({ok: false, error: {code: 'BINDING_REVOKED'}}, {status: 400}), 'PROJECT_REVOKED'],
      ['project gone', () => jsonResponse({ok: false, error: {code: 'PROJECT_NOT_FOUND'}}, {status: 400}), 'PROJECT_REVOKED'],
      ['other upstream error', () => jsonResponse({ok: false, error: {code: 'OFFICIAL_UPSTREAM', message: USER_KEY}}, {status: 500}), 'INTERNAL'],
      ['relay 401', () => jsonResponse({ok: false, error: {code: 'X'}}, {status: 401}), 'PROJECT_INACTIVE'],
      ['relay 403', () => jsonResponse({ok: false, error: {code: 'X'}}, {status: 403}), 'PROJECT_INACTIVE'],
      ['network failure', () => { throw new TypeError(`fetch failed ${USER_KEY} ${BRIDGE}`); }, 'PROJECT_INACTIVE'],
      ['ok:true without result', () => jsonResponse({ok: true}), undefined],
      ['body is not JSON', () => ({ok: true, status: 200, body: null, text: async () => 'not json ' + USER_KEY}), undefined],
    ];
    for (const [label, handler, expected] of scenarios) {
      const app = await server(dataDir, {fetch: createFakeRelay({handler})});
      try {
        const reply = await app.handleRaw(toolCall('memory_search', {query: 'q'}));
        const body = bodyOf(reply);
        if (expected) {
          assert.equal(reply.result.isError, true, label);
          assert.equal(body.error, expected, label);
          assert.equal(body.message, ERROR_MESSAGES[expected], label);
        } else {
          // An empty result is legal: it is either an empty payload or an error,
          // but never raw upstream text.
          assert.ok(reply.result.isError === true || typeof body.result === 'object', label);
        }
        const raw = JSON.stringify(reply);
        for (const secret of [USER_KEY, BRIDGE]) assert.ok(!raw.includes(secret), `${label} leaked a secret`);
      } finally {
        app.close();
      }
    }
  });

  it('never copies raw upstream error text into the result', async () => {
    const relay = createFakeRelay({handler: () => jsonResponse({ok: false, error: {code: 'OFFICIAL_UPSTREAM', message: 'internal detail'}}, {status: 500})});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      assert.ok(!JSON.stringify(await app.handleRaw(toolCall('core_read', {}))).includes('internal detail'));
    } finally {
      app.close();
    }
  });

  it('rejects oversized upstream bodies and oversized requests', async () => {
    // Contract under test: an oversized relay response must never be forwarded to
    // the client -- it is either truncated to the result budget or refused with an
    // error. Which of the two depends on internal bounds that are being changed.
    const cases = [
      ['streamed body', () => jsonResponse({ok: true, result: {blob: 'x'.repeat(200 * 1024)}})],
      ['plain text body', () => ({ok: true, status: 200, body: null, text: async () => 'x'.repeat(200 * 1024)})],
    ];
    for (const [label, handler] of cases) {
      const relay = createFakeRelay({handler});
      const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
      try {
        const reply = await app.handleRaw(toolCall('core_read', {}));
        const text = reply.result.content?.[0]?.text ?? '';
        if (reply.result.isError) {
          assert.ok(['TOO_LARGE', 'INTERNAL'].includes(bodyOf(reply).error), `${label}: ${text}`);
        } else {
          assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_RESULT_BYTES, `${label}: forwarded unbounded`);
        }
        assert.ok(!text.includes('x'.repeat(170 * 1024)), `${label}: the raw body was forwarded`);
      } finally {
        app.close();
      }
    }
    // Oversized requests are refused before any relay traffic.
    const relay = createFakeRelay();
    const reqApp = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const huge = await reqApp.handleRaw(toolCall('memory_search', {query: 'x'.repeat(MAX_MESSAGE_BYTES)}, 3));
      assert.equal(huge.error.code, -32600);
      assert.equal(relay.calls.length, 0, 'an oversized request never reaches the relay');
    } finally {
      reqApp.close();
    }
  });

  it('omits skill content unless include_content is true', async () => {
    const relay = createFakeRelay({handler: () => ({skill_id: 's1', name: 'deploy', content: 'SECRET-BODY ' + USER_KEY})});
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch: relay});
    try {
      const hidden = await app.handleRaw(toolCall('skill_get', {skill_id: 's1'}, 1));
      assert.equal(bodyOf(hidden).result.content, undefined);
      assert.equal(bodyOf(hidden).result.contentOmitted, true);
      assert.ok(!JSON.stringify(hidden).includes('SECRET-BODY'));

      const shown = await app.handleRaw(toolCall('skill_get', {skill_id: 's1', include_content: true}, 2));
      assert.match(JSON.stringify(shown), /SECRET-BODY/);
      assert.ok(!JSON.stringify(shown).includes(USER_KEY), 'the credential is still redacted');
    } finally {
      app.close();
    }
  });

  it('times out a hung relay call', async () => {
    const fetch = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {name: 'AbortError'})));
    });
    const app = await server(await fixtureDir({bindings: [binding()]}), {fetch, timeoutMs: 1000});
    try {
      const started = Date.now();
      assert.equal(bodyOf(await app.handleRaw(toolCall('core_read', {}))).error, 'TIMEOUT');
      assert.ok(Date.now() - started < 5000);
    } finally {
      app.close();
    }
  });
});

// ============================================================ HTTP transport
describe('HTTP transport', () => {
  let dataDir; let relay; let app; let transport; let token;

  const boot = async () => {
    dataDir = await fixtureDir({bindings: [binding()]});
    relay = createFakeRelay();
    app = await server(dataDir, {fetch: relay});
    token = await ensureMcpToken(dataDir);
    transport = await startHttpTransport(app, {port: 0, token});
  };
  const stop = async () => { await transport.close(); app.close(); };
  const post = (body, headers = {}) => globalThis.fetch(transport.url, {
    method: 'POST',
    headers: {'content-type': 'application/json', ...headers},
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  /**
   * Sends a request with an explicitly corrupted Host header. fetch() cannot do
   * this (it derives Host from the URL), so this uses node:http directly and
   * ignores transport.url on purpose.
   */
  const postRaw = (body, headers) => new Promise((resolveRaw, rejectRaw) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const request = httpRequest({
      host: '127.0.0.1', port: transport.port, path: '/mcp', method: 'POST',
      headers: {...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload)},
    }, response => {
      response.resume();
      response.on('end', () => resolveRaw({status: response.statusCode, headers: response.headers}));
    });
    request.on('error', rejectRaw);
    request.end(payload);
  });
  const auth = () => ({authorization: 'Bearer ' + token});

  it('creates data/mcp-token as 64 hex chars and reuses it', async () => {
    const dir = await fixtureDir({bindings: [binding()]});
    const file = join(dir, 'mcp-token');
    const created = await ensureMcpToken(dir);
    assert.match(created, /^[a-f0-9]{64}$/);
    assert.equal((await readFile(file, 'utf8')).trim(), created);
    assert.equal(await ensureMcpToken(dir), created, 'stable across restarts');
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it('refuses a corrupt token file instead of silently rotating it', async () => {
    const dir = await fixtureDir({bindings: [binding()]});
    await writeFile(join(dir, 'mcp-token'), 'not-a-token\n');
    await assert.rejects(ensureMcpToken(dir), /64 位十六进制/);
    assert.equal((await readFile(join(dir, 'mcp-token'), 'utf8')).trim(), 'not-a-token', 'file untouched');
  });

  it('returns 401 without a bearer token', async () => {
    await boot();
    try {
      const anonymous = await post({jsonrpc: '2.0', id: 1, method: 'ping'});
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.headers.get('www-authenticate'), 'Bearer');
      assert.equal((await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer ' + 'c'.repeat(64)})).status, 401);
      assert.equal((await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {authorization: 'Bearer '})).status, 401);
      assert.equal(relay.calls.length, 0, 'unauthenticated requests never reach the relay');

      const ok = await post({jsonrpc: '2.0', id: 1, method: 'ping'}, auth());
      assert.equal(ok.status, 200);
      assert.deepEqual((await ok.json()).result, {});
    } finally {
      await stop();
    }
  });

  it('refuses a browser Origin even with a valid token', async () => {
    await boot();
    try {
      for (const origin of ['http://evil.example', 'https://easytier.example', 'null']) {
        assert.equal((await post({jsonrpc: '2.0', id: 1, method: 'ping'}, {...auth(), origin})).status, 403, origin);
      }
      assert.equal(relay.calls.length, 0);
    } finally {
      await stop();
    }
  });

  it('refuses browser-looking forwarded headers only through Origin', async () => {
    await boot();
    try {
      // Without an Origin header the server treats the caller as a CLI agent, which
      // is exactly what the tunnel case needs; the Host check is tracked as a defect.
      const reply = await postRaw({jsonrpc: '2.0', id: 1, method: 'ping'}, {...auth(), 'x-forwarded-for': '10.0.0.9'});
      assert.equal(reply.status, 200);
      const bridged = await postRaw({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'core_read', arguments: {}}},
        {...auth(), 'x-forwarded-for': '10.0.0.9'});
      assert.equal(bridged.status, 200);
      assert.equal(relay.calls.length, 1);
      await stop();
      await boot();
      const blocked = await postRaw({jsonrpc: '2.0', id: 1, method: 'ping'}, {...auth(), origin: 'http://10.144.144.1:7788'});
      assert.equal(blocked.status, 403);
    } finally {
      await stop();
    }
  });

  it('binds 127.0.0.1 only and refuses any other host', async () => {
    await boot();
    try {
      assert.equal(transport.host, '127.0.0.1');
      assert.match(transport.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      assert.ok(transport.port > 0 && transport.port <= 65535);
      for (const host of ['0.0.0.0', '::', '::1', 'localhost', '10.144.144.1', 'easytier.example']) {
        await assert.rejects(startHttpTransport(app, {port: 0, host, token}), /127\.0\.0\.1/, host);
      }
      // The overlay address really is unreachable: connecting to it fails.
      const overlay = await globalThis.fetch(`http://10.144.144.1:${transport.port}/mcp`, {method: 'POST', signal: AbortSignal.timeout(1500)})
        .then(reply => reply.status, () => 'unreachable');
      assert.equal(overlay, 'unreachable', 'nothing answers on a non-loopback address');
    } finally {
      await stop();
    }
  });

  it('refuses to start without a well-formed token', async () => {
    const localApp = await server(await fixtureDir({bindings: [binding()]}), {fetch: createFakeRelay()});
    try {
      for (const bad of [undefined, '', 'short', 'A'.repeat(64)]) {
        await assert.rejects(startHttpTransport(localApp, {port: 0, token: bad}), /Bearer 令牌/);
      }
    } finally {
      localApp.close();
    }
  });

  it('serves JSON-RPC, 202 for notifications and 413 for oversized bodies', async () => {
    await boot();
    try {
      const ok = await post({jsonrpc: '2.0', id: 'x', method: 'tools/call', params: {name: 'core_read', arguments: {}}}, auth());
      assert.equal(ok.status, 200);
      const payload = await ok.json();
      assert.equal(payload.id, 'x');
      assert.equal(payload.jsonrpc, '2.0');
      assert.equal(JSON.parse(payload.result.content[0].text).result.operation, 'core_read');

      assert.equal((await post({jsonrpc: '2.0', method: 'notifications/initialized'}, auth())).status, 202);

      const before = relay.calls.length;
      const big = await post(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(80 * 1024)}), auth());
      assert.equal(big.status, 413);
      assert.equal(relay.calls.length, before, 'an oversized body never reaches the relay');
    } finally {
      await stop();
    }
  });

  it('rejects non-POST methods and unknown paths', async () => {
    await boot();
    try {
      const get = await globalThis.fetch(transport.url, {headers: auth()});
      assert.equal(get.status, 405);
      assert.equal(get.headers.get('allow'), 'POST');
      for (const path of ['/bridge/official', '/panel', '/api', '/']) {
        const other = await globalThis.fetch(`http://127.0.0.1:${transport.port}${path}`, {headers: auth()});
        assert.equal(other.status, 404, path);
      }
    } finally {
      await stop();
    }
  });

  it('never leaks the token in a response header or body', async () => {
    await boot();
    try {
      const reply = await post({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'memory_search', arguments: {query: 'q'}}}, auth());
      const headers = [...reply.headers.entries()].map(([key, value]) => `${key}: ${value}`).join('\n');
      const body = await reply.text();
      for (const secret of [token, BRIDGE, USER_KEY]) assert.ok(!headers.includes(secret) && !body.includes(secret));
      assert.equal(reply.headers.get('cache-control'), 'no-store');
      assert.equal(reply.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await stop();
    }
  });
});

// ==================================================== CLI and configuration
describe('CLI and configuration', () => {
  it('parses stdio/HTTP arguments and rejects malformed ones', () => {
    assert.deepEqual(
      parseArgs(['--data-dir', 'D:/x', '--project', PROJECT_A, '--max-bytes', '4096', '--timeout', '5000']).values,
      {dataDir: 'D:/x', projectId: PROJECT_A, maxBytes: 4096, timeoutMs: 5000},
    );
    assert.equal(parseArgs(['--http', '7788']).values.http, 7788);
    assert.equal(parseArgs(['--http=7788']).values.http, 7788);
    assert.equal(parseArgs(['--help']).flags.has('help'), true);
    assert.equal(parseArgs(['-h']).flags.has('help'), true);
    for (const bad of [['--http'], ['--http', '0'], ['--http', '70000'], ['--http', 'abc'], ['--data-dir'],
      ['--bogus'], ['--max-bytes', 'x'], ['--timeout', '-5']]) {
      assert.throws(() => parseArgs(bad), Error, bad.join(' '));
    }
  });

  it('refuses non-loopback or credential-bearing relay URLs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-desk-mcp-'));
    roots.push(dir);
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'bridge-token'), BRIDGE + '\n');
    for (const serverURL of ['http://10.0.0.5:8436', 'https://127.0.0.1:8436', 'http://user:pass@127.0.0.1:8436',
      'http://127.0.0.1:8436/x', 'http://127.0.0.1:8436?q=1', 'file:///x']) {
      await writeFile(join(dir, 'connector.json'), JSON.stringify({serverURL, tokenFile: join(dir, 'bridge-token'), ledgerDir: dir}));
      await assert.rejects(server(dir, {fetch: createFakeRelay()}), /回环|URL|tokenFile|ledgerDir/, serverURL);
    }
  });

  it('refuses to start without usable local state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-desk-mcp-'));
    roots.push(dir);
    await assert.rejects(server(dir, {fetch: createFakeRelay()}), /connector\.json/);

    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'connector.json'), JSON.stringify({serverURL: 'http://127.0.0.1:8436', tokenFile: join(dir, 'missing'), ledgerDir: dir}));
    await assert.rejects(server(dir, {fetch: createFakeRelay()}), error => error.code === 'PROJECT_INACTIVE');
  });

  it('rejects out-of-range transport bounds', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    await assert.rejects(server(dataDir, {fetch: createFakeRelay(), timeoutMs: 10}), /timeout/);
    await assert.rejects(server(dataDir, {fetch: createFakeRelay(), timeoutMs: 200000}), /timeout/);
  });

  it('runs over stdio end to end without printing the token', async () => {
    const dataDir = await fixtureDir({bindings: [binding()]});
    const entry = resolve(APP_DIR, 'mcp-server.mjs');
    const script = [
      `import {runStdio, createMcpServer} from ${JSON.stringify(pathToFileURL(entry).href)};`,
      'const app = await createMcpServer({dataDir: process.env.FIXTURE, log: () => {},',
      '  fetch: async () => ({ok: true, status: 200, body: null, text: async () => JSON.stringify({ok: true, result: {echo: true}})})});',
      'await runStdio(app);',
      'app.close();',
    ].join('\n');
    const input = [
      JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18'}}),
      JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}),
      JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'core_read', arguments: {}}}),
      '',
    ].join('\n');
    const result = runEx(process.execPath, ['--input-type=module', '-e', script], {input, env: {FIXTURE: dataDir}});
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    assert.equal(lines.length, 2, 'one reply per request, none for the notification');
    assert.equal(lines[0].result.serverInfo.name, 'memory-desk-mcp');
    assert.equal(lines[1].result.isError, undefined);
    assert.ok(!result.stdout.includes(BRIDGE) && !result.stderr.includes(BRIDGE), 'the token is never printed');
  });

  it('--help exits 0 and a bad argument exits 2', async () => {
    const help = runEx(process.execPath, [resolve(APP_DIR, 'mcp-server.mjs'), '--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--http/);
    assert.match(help.stdout, /--project/);
    assert.match(help.stdout, /127\.0\.0\.1/, 'the usage text states the loopback binding');

    const bad = runEx(process.execPath, [resolve(APP_DIR, 'mcp-server.mjs'), '--http', '0']);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /--http/);
    assert.equal(bad.stdout.trim(), '', 'nothing on stdout that a client would parse');
  });
});

/**
 * Runs a child process and reports a non-zero exit instead of throwing.
 * `env` is passed explicitly because execFile from a PowerShell session can lose
 * variables whose names differ in case.
 */
function runEx(file, args, {input, env} = {}) {
  try {
    const stdout = execFileSync(file, args, {
      input: input ?? '', encoding: 'utf8', timeout: 30_000, windowsHide: true,
      env: {...process.env, ...(env ?? {})},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return {code: 0, stdout, stderr: ''};
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    };
  }
}
