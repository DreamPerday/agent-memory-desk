import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemorySyncEngine, TARGET_SESSION } from './engine.mjs';

// All inputs and capabilities are synthetic. Tests need only this application's
// engine and Node 24 built-ins, with no legacy package, network or real session.
const header = (sessionId = TARGET_SESSION) => ({ id: sessionId, version: 4, isSeeded: false, delegationDepth: 0, createdAt: 123456789 });
const newEngine = (statePath, sessionId) => new MemorySyncEngine({ statePath, ...(sessionId === undefined ? {} : { sessionId }) });
function initialize(statePath, sessionId = TARGET_SESSION, activationSeq = 0) {
  const engine = newEngine(statePath, sessionId);
  engine.initialize({ header: header(sessionId), activationSeq });
  return engine;
}
function eventsFor(specs = [{}], offset = 0, firstTurn = 0) {
  const events = [];
  const push = (type, data, extra = {}) => events.push({ seq: offset + events.length, type, data, ...extra });
  for (let i = 0; i < specs.length; i++) {
    const x = specs[i], turn = firstTurn + i;
    push('turn/start', { turn }); push('step/start', { turn, step: 0 });
    push('user/message', { role: 'user', source: { kind: 'user' }, content: x.blocks ?? [{ type: 'text', text: x.text ?? 'synthetic question' }] }, { surfaceOp: 'append' });
    if (x.context) push('request/context', x.context);
    push('assistant/message', { turn, step: 0, message: { role: 'assistant', source: { kind: 'model', provider: x.provider ?? 'openai', model: x.model ?? 'gpt-test' }, content: [{ type: 'text', text: x.answer ?? 'synthetic answer' }] } }, { surfaceOp: 'append' });
    push('step/end', { turn, step: 0 });
    if (!x.incomplete) push('turn/end', { turn, reason: { kind: 'completed' } });
  }
  return events;
}
const sync = (engine, sessionId, events, memory) => engine.sync({ header: header(sessionId), events }, memory);
function fakeMemory(options = {}) {
  const rows = [], creates = [], lookups = [];
  return {
    rows, creates, lookups,
    async create(record) {
      creates.push(structuredClone(record));
      if (options.failCreate) throw Error('SYNTHETIC_CREATE_SECRET');
      rows.push(structuredClone(record));
      if (options.lostResponse) { options.lostResponse = false; throw Error('SYNTHETIC_RESPONSE_SECRET'); }
    },
    async lookup(record) {
      lookups.push(structuredClone(record));
      if (options.failLookup) throw Error('SYNTHETIC_LOOKUP_SECRET');
      if (options.empty) return [];
      return rows.filter(r => r.sessionId === record.sessionId && r.marker === record.marker)
        .map(({ marker, fragment }) => structuredClone({ marker, fragment }));
    },
  };
}
async function inTemp(fn) {
  const root = realpathSync(tmpdir()), dir = mkdtempSync(join(root, 'memory-desk-engine-'));
  try { return await fn(dir); }
  finally {
    const actual = realpathSync(dir);
    assert.equal(dirname(actual), root);
    assert.ok(actual.startsWith(root + sep) && actual.includes('memory-desk-engine-'));
    rmSync(actual, { recursive: true });
  }
}
function stateAt(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return JSON.parse(db.prepare('SELECT payload FROM state WHERE singleton=1').get().payload); }
  finally { db.close(); }
}
// Golden metadata captured from the unmodified v1.0.1 engine using the exact
// synthetic header()/eventsFor() above. No actual session data is stored here.
const LEGACY_STATE = Object.freeze({
  version: 1, sessionId: TARGET_SESSION,
  headerHash: '46aff83455c1ae7dca3817dc30b1afabb55283d493f3ff6bc36a60ca12623aa0',
  activationSeq: 0, nextSeq: 6,
  prefixHash: '3195c7331f6db9617531414d12a5b48a6725320e38948eb99d4d9ee0e1d948a1',
  aligned: true, lastTurn: 0, confirmed: 2, blockedMessages: 0, skippedTurns: 0, active: null, pending: null,
});
const LEGACY_BUCKET = 'gpt-memory-v1-030b54dc23b39c27aac458dbf61365b8ffe37b50c25f4462cb62272eabb661c4';

test('session IDs accept the selected exact grammar and default to the legacy target', async () => inTemp(async dir => {
  const allowed = ['session-a', 'session-A9_-', 'session-' + 'x'.repeat(160), TARGET_SESSION];
  for (let i = 0; i < allowed.length; i++) {
    const e = initialize(join(dir, `allowed-${i}.sqlite`), allowed[i]);
    assert.equal(e.status().activationSeq, 0);
  }
  const defaultEngine = newEngine(join(dir, 'default.sqlite'));
  defaultEngine.initialize({ header: header(), activationSeq: 0 });
  assert.equal(defaultEngine.status().nextSeq, 0);
  for (const sessionId of ['', 'session-', 'session-' + 'x'.repeat(161), 'other-a', 'Session-a', 'session-a.b', 'session-a/b', 'session-a\\b', 'session-a b', 'session-中文', 'session-a\n', null, 1, {}]) {
    assert.throws(() => newEngine(join(dir, 'invalid.sqlite'), sessionId), { code: 'CONFIG_INVALID', message: 'CONFIG_INVALID' });
  }
  assert.ok(!existsSync(join(dir, 'invalid.sqlite')));
}));

test('custom sessions use isolated deterministic buckets, markers and source fragment IDs', async () => inTemp(async dir => {
  const sessionA = 'session-alpha_A-1', sessionB = 'session-beta_B-2', events = eventsFor(), memory = fakeMemory();
  const a = initialize(join(dir, 'a.sqlite'), sessionA), b = initialize(join(dir, 'b.sqlite'), sessionB);
  assert.equal((await sync(a, sessionA, events, memory)).confirmed, 2);
  assert.equal((await sync(b, sessionB, events, memory)).confirmed, 2);
  const [a0, a1, b0, b1] = memory.rows;
  assert.equal(a0.sessionId, a1.sessionId); assert.equal(b0.sessionId, b1.sessionId);
  assert.notEqual(a0.sessionId, b0.sessionId); assert.notEqual(a0.marker, b0.marker); assert.notEqual(a0.fragment.id, b0.fragment.id);
  assert.deepEqual(memory.rows.map(r => r.fragment.sessionId), [sessionA, sessionA, sessionB, sessionB]);
  assert.deepEqual(a.status().buckets, [a0.sessionId]); assert.deepEqual(b.status().buckets, [b0.sessionId]);
  const e = initialize(join(dir, 'a-reconnected.sqlite'), sessionA);
  const replayMemory = fakeMemory(); await sync(e, sessionA, events, replayMemory);
  assert.deepEqual(replayMemory.rows, memory.rows.slice(0, 2));
}));

test('a ledger bound to one custom session refuses another session and mismatched headers', async () => inTemp(async dir => {
  const path = join(dir, 'state.sqlite'), id = 'session-original', e = initialize(path, id), memory = fakeMemory();
  const wrong = newEngine(path, 'session-other');
  assert.throws(() => wrong.status(), { code: 'STATE_INVALID' });
  assert.throws(() => wrong.initialize({ header: header('session-other'), activationSeq: 0 }), { code: 'STATE_INVALID' });
  assert.equal((await sync(e, 'session-other', eventsFor(), memory)).code, 'SOURCE_INVALID');
  assert.equal(memory.creates.length, 0);
  assert.equal(stateAt(path).sessionId, id);
  assert.equal((await sync(e, id, eventsFor(), memory)).confirmed, 2);
}));

test('custom session root/header validation and immutable activation are unchanged', async () => inTemp(async dir => {
  const id = 'session-root', path = join(dir, 'state.sqlite'), e = initialize(path, id, 13);
  for (const changed of [{ version: 3 }, { isSeeded: true }, { parentSession: 'session-parent' }, { parentSessionId: 'session-parent' }, { origin: 'subagent' }, { delegationDepth: 1 }, { depth: 1 }, { inheritedEventCount: 1 }]) {
    assert.throws(() => e.initialize({ header: { ...header(id), ...changed }, activationSeq: 13 }), { code: 'SOURCE_INVALID' });
  }
  assert.throws(() => e.initialize({ header: header(id), activationSeq: 14 }), { code: 'ACTIVATION_CONFLICT' });
  assert.throws(() => e.initialize({ header: { ...header(id), createdAt: 999 }, activationSeq: 13 }), { code: 'ACTIVATION_CONFLICT' });
  assert.equal(e.status().activationSeq, 13);
  assert.equal(initialize(path, id, 13).status().activationSeq, 13);
}));

test('nonzero activation skips a partial old turn and uploads only the next new turn', async () => inTemp(async dir => {
  const id = 'session-future-only', path = join(dir, 'state.sqlite'), all = eventsFor([{}, {}]), activationSeq = 3;
  const e = initialize(path, id, activationSeq), memory = fakeMemory();
  assert.equal((await sync(e, id, all, memory)).code, 'SOURCE_INVALID');
  assert.equal(e.status().nextSeq, activationSeq); assert.equal(memory.creates.length, 0);
  const result = await sync(e, id, all.slice(activationSeq), memory);
  assert.equal(result.status, 'idle'); assert.equal(result.confirmed, 2); assert.equal(result.nextSeq, all.length);
  assert.deepEqual(memory.rows.map(r => r.fragment.turn), [1, 1]);
  assert.ok(memory.rows.every(r => r.fragment.seq >= 6));
  assert.equal((await sync(initialize(path, id, activationSeq), id, all.slice(activationSeq), memory)).confirmed, 2);
  assert.equal(memory.creates.length, 2);
}));

test('same ledger reconnect and repeated process-style restarts preserve checkpoints and never duplicate creates', async () => inTemp(async dir => {
  const id = 'session-restart', path = join(dir, 'state.sqlite'), events = eventsFor(), memory = fakeMemory();
  const original = initialize(path, id);
  assert.equal((await sync(original, id, events, memory)).confirmed, 2);
  const firstState = stateAt(path), firstStatus = original.status();
  for (let i = 0; i < 4; i++) {
    const restarted = initialize(path, id);
    assert.deepEqual(restarted.status(), firstStatus);
    assert.equal((await sync(restarted, id, events, memory)).confirmed, 2);
    assert.deepEqual(stateAt(path), firstState);
  }
  assert.equal(memory.creates.length, 2);
  const tail = eventsFor([{}], events.length, 1);
  assert.equal((await sync(newEngine(path, id), id, [...events, ...tail], memory)).confirmed, 4);
  assert.equal(memory.creates.length, 4);
  const changed = structuredClone([...events, ...tail]); changed[2].data.content[0].text = 'modified synthetic text';
  assert.equal((await sync(newEngine(path, id), id, changed, memory)).code, 'SOURCE_CHANGED');
  assert.equal(memory.creates.length, 4);
}));

test('unknown pending remains lookup-only through restarts and missing/failed lookup results', async () => inTemp(async dir => {
  const id = 'session-pending', path = join(dir, 'state.sqlite'), events = eventsFor(), options = { failCreate: true }, memory = fakeMemory(options);
  const first = await sync(initialize(path, id), id, events, memory);
  assert.equal(first.status, 'unknown'); assert.equal(first.pending, true); assert.equal(first.confirmed, 0);
  const pending = stateAt(path).pending;
  assert.equal(pending.ordinal, 0); assert.ok(pending.digest); assert.ok(pending.bucket); assert.ok(!('text' in pending));
  options.failCreate = false;
  for (let i = 0; i < 3; i++) {
    assert.equal((await sync(initialize(path, id), id, events, memory)).status, 'unknown');
    assert.deepEqual(stateAt(path).pending, pending);
  }
  options.failLookup = true;
  const failed = await sync(newEngine(path, id), id, events, memory);
  assert.equal(failed.code, 'UNKNOWN'); assert.equal(failed.pending, true);
  assert.equal(memory.creates.length, 1); assert.equal(memory.rows.length, 0);
  assert.ok(!JSON.stringify(failed).includes('SYNTHETIC_LOOKUP_SECRET'));
}));

test('a lost response confirms its existing pending by lookup after reconnect', async () => inTemp(async dir => {
  const id = 'session-response-lost', path = join(dir, 'state.sqlite'), events = eventsFor(), options = { lostResponse: true }, memory = fakeMemory(options);
  assert.equal((await sync(initialize(path, id), id, events, memory)).status, 'unknown');
  assert.equal(memory.creates.length, 1); assert.equal(memory.rows.length, 1);
  const restarted = newEngine(path, id);
  assert.equal(restarted.status().pending, true);
  assert.equal((await sync(restarted, id, events, memory)).confirmed, 2);
  assert.equal(memory.creates.length, 2); assert.equal(new Set(memory.rows.map(r => r.marker)).size, 2);
  assert.equal(restarted.status().pending, false);
}));

test('reconnecting through a new physical ledger path preserves the namespace and committed cursor', async () => inTemp(async dir => {
  const id = 'session-new-path', originalPath = join(dir, 'before.sqlite'), destination = join(dir, 'reconnected');
  const e = initialize(originalPath, id), events = eventsFor(), memory = fakeMemory();
  await sync(e, id, events, memory);
  const status = e.status(), state = stateAt(originalPath);
  // Copy only a checkpointed CLOSED test database, never a live WAL database.
  // No actual file is moved or overwritten, and both paths stay in our temp dir.
  const db = new DatabaseSync(originalPath); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  mkdirSync(destination); const newPath = join(destination, 'state.sqlite');
  copyFileSync(originalPath, newPath);
  const reconnected = newEngine(newPath, id);
  assert.deepEqual(reconnected.status(), status); assert.deepEqual(stateAt(newPath), state);
  assert.equal((await sync(reconnected, id, events, memory)).confirmed, 2); assert.equal(memory.creates.length, 2);
  const tail = eventsFor([{}], events.length, 1);
  assert.equal((await sync(reconnected, id, [...events, ...tail], memory)).confirmed, 4);
  assert.equal(memory.creates.length, 4); assert.deepEqual(e.status(), status);
}));

test('legacy target keeps exact v1.0.1 bucket, fragment IDs, markers, prefix and state payload', async () => inTemp(async dir => {
  const path = join(dir, 'state.sqlite'), e = newEngine(path), memory = fakeMemory();
  e.initialize({ header: header(), activationSeq: 0 });
  assert.equal((await sync(e, TARGET_SESSION, eventsFor(), memory)).status, 'idle');
  assert.deepEqual(e.status().buckets, [LEGACY_BUCKET]);
  assert.deepEqual(stateAt(path), LEGACY_STATE);
  assert.deepEqual(memory.rows.map(r => [r.sessionId, r.marker, r.fragment.id]), [
    [LEGACY_BUCKET, 'gpt-memory-v1:43a725e990ebce3066eed44032edbd5f951a0034c4181fa625d9546cc1278a1d', '41d02455a4ecd6ec6c4908adad8fbf8e33a0e07d5f894c10f9f6000d313fe9a5'],
    [LEGACY_BUCKET, 'gpt-memory-v1:9ed08eb11d5f12468617ad86f3dd2c26e07d3859d4ae59b011eed520cb7745f2', '149270bc42dd8d671855f77ce1d0ca377e778d3dc623bedf3073c957d89ae5ec'],
  ]);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
    assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE name='state'").get().sql, 'CREATE TABLE state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL) STRICT');
  } finally { db.close(); }
}));

test('a legacy v1.0.1 ledger payload resumes directly without schema or namespace migration', async () => inTemp(async dir => {
  const path = join(dir, 'legacy.sqlite'), db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL) STRICT');
  db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(LEGACY_STATE)); db.close();
  const e = initialize(path), memory = fakeMemory();
  assert.deepEqual(e.status().buckets, [LEGACY_BUCKET]);
  assert.equal((await sync(e, TARGET_SESSION, eventsFor(), memory)).confirmed, 2); assert.equal(memory.creates.length, 0);
  const all = [...eventsFor(), ...eventsFor([{}], 6, 1)];
  assert.equal((await sync(e, TARGET_SESSION, all, memory)).confirmed, 4);
  assert.equal(memory.creates.length, 2); assert.ok(memory.rows.every(r => r.sessionId === LEGACY_BUCKET));
}));

const childHeader = (id = 'session-team-child') => ({ ...header(id), parentSession: 'session-project-parent', origin: 'subagent', isSeeded: true, delegationDepth: 1 });
const childEngine = (path, id = 'session-team-child', firstOwnSeq = 6) => new MemorySyncEngine({ statePath: path, sessionId: id, allowDelegatedSession: true, firstOwnSeq });

test('delegated sessions require explicit opt-in while the old default root restriction is unchanged', async () => inTemp(async dir => {
  const h = childHeader(), memory = fakeMemory();
  for (const extra of [{}, { allowDelegatedSession: false }]) {
    const e = new MemorySyncEngine({ statePath: join(dir, `root-${Object.keys(extra).length}.sqlite`), sessionId: h.id, ...extra });
    assert.throws(() => e.initialize({ header: h, activationSeq: 6 }), { code: 'SOURCE_INVALID' });
    assert.equal((await e.sync({ header: h, events: eventsFor([{}], 6, 1) }, memory)).code, 'SOURCE_INVALID');
  }
  for (const isSeeded of [true, false]) {
    const e = childEngine(join(dir, `child-${isSeeded}.sqlite`));
    e.initialize({ header: { ...h, isSeeded }, activationSeq: 6 });
    assert.equal(e.status().activationSeq, 6);
  }
  assert.equal(memory.creates.length, 0);
}));

test('child own future sync never archives parent history or an already-open own turn', async () => inTemp(async dir => {
  const path = join(dir, 'child.sqlite'), h = childHeader(), firstOwnSeq = 6, activationSeq = 9;
  const all = eventsFor([{ text: 'parent transcript must stay excluded' }, { text: 'existing child turn must stay excluded' }, { text: 'new child user' }, { provider: 'deepseek-official' }]);
  const e = childEngine(path, h.id, firstOwnSeq), memory = fakeMemory();
  e.initialize({ header: h, activationSeq });
  assert.equal((await e.sync({ header: h, events: all }, memory)).code, 'SOURCE_INVALID');
  assert.equal(memory.creates.length, 0);
  const result = await e.sync({ header: h, events: all.slice(activationSeq) }, memory);
  assert.equal(result.status, 'idle'); assert.equal(result.confirmed, 2); assert.equal(result.skippedTurns, 1);
  assert.equal(result.nextSeq, all.length);
  assert.deepEqual(memory.rows.map(r => r.fragment.turn), [2, 2]);
  assert.ok(memory.rows.every(r => r.fragment.sessionId === h.id && r.fragment.seq >= 12));
  assert.ok(memory.rows.every(r => !r.fragment.text.includes('excluded')));
  const restarted = childEngine(path, h.id, firstOwnSeq);
  restarted.initialize({ header: h, activationSeq });
  assert.equal((await restarted.sync({ header: h, events: all.slice(activationSeq) }, memory)).confirmed, 2);
  assert.equal(memory.creates.length, 2);
}));

test('delegation flags and first-own counters reject malformed inputs before creating a ledger', async () => inTemp(async dir => {
  const path = join(dir, 'never.sqlite');
  for (const firstOwnSeq of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '6', null, true]) {
    assert.throws(() => new MemorySyncEngine({ statePath: path, firstOwnSeq }), { code: 'CONFIG_INVALID' });
  }
  for (const allowDelegatedSession of [null, 1, 'true', {}]) {
    assert.throws(() => new MemorySyncEngine({ statePath: path, allowDelegatedSession }), { code: 'CONFIG_INVALID' });
  }
  assert.equal(existsSync(path), false);
  const e = childEngine(path), h = childHeader();
  assert.throws(() => e.initialize({ header: h, activationSeq: 5 }), { code: 'CONFIG_INVALID' });
  assert.equal(existsSync(path), false);
  e.initialize({ header: h, activationSeq: 6 });
  assert.equal(e.status().activationSeq, 6);
}));

test('delegated mode validates exact source identity, version, typed lineage and nonnegative safe counters', async () => inTemp(async dir => {
  const e = childEngine(join(dir, 'child.sqlite')), h = childHeader();
  const malformed = [
    { id: 'session-impostor' }, { version: 3 }, { isSeeded: 'true' }, { isSeeded: null },
    { delegationDepth: undefined }, { delegationDepth: -1 }, { delegationDepth: 0.5 }, { delegationDepth: Number.MAX_SAFE_INTEGER + 1 },
    { parentSession: '' }, { parentSession: h.id }, { parentSession: 1 }, { parentSession: 'session-parent\n' },
    { parentSessionId: 'session-fake-alias' }, { origin: 'fake-origin' }, { origin: {} },
    { inheritedEventCount: -1 }, { inheritedEventCount: 1.5 }, { inheritedEventCount: Number.MAX_SAFE_INTEGER + 1 }, { depth: -1 },
  ];
  for (const patch of malformed) assert.throws(() => e.initialize({ header: { ...h, ...patch }, activationSeq: 12 }), { code: 'SOURCE_INVALID' });
  const counted = { ...h, inheritedEventCount: 10 };
  assert.throws(() => e.initialize({ header: counted, activationSeq: 9 }), { code: 'CONFIG_INVALID' });
  e.initialize({ header: counted, activationSeq: 10 });
  assert.equal(e.status().activationSeq, 10);
}));

test('complete delegated header remains frozen across restart and valid lineage changes fail before creates', async () => inTemp(async dir => {
  const path = join(dir, 'child.sqlite'), h = childHeader(), events = eventsFor([{}], 6, 1), memory = fakeMemory();
  const e = childEngine(path); e.initialize({ header: h, activationSeq: 6 });
  assert.equal((await e.sync({ header: h, events }, memory)).confirmed, 2);
  const originalState = stateAt(path);
  for (const patch of [{ parentSession: 'session-another-parent' }, { isSeeded: false }, { delegationDepth: 2 }, { createdAt: 987654321 }]) {
    const restarted = childEngine(path), changed = { ...h, ...patch };
    assert.throws(() => restarted.initialize({ header: changed, activationSeq: 6 }), { code: 'ACTIVATION_CONFLICT' });
    assert.equal((await restarted.sync({ header: changed, events }, memory)).code, 'SOURCE_CHANGED');
  }
  assert.deepEqual(stateAt(path), originalState); assert.equal(memory.creates.length, 2);
}));

test('a stricter first-own bound also rejects an existing ledger without changing its namespace or checkpoint', async () => inTemp(async dir => {
  const path = join(dir, 'child.sqlite'), h = childHeader(), memory = fakeMemory();
  const old = childEngine(path, h.id, 0); old.initialize({ header: h, activationSeq: 3 });
  const state = stateAt(path), stricter = childEngine(path, h.id, 6);
  assert.throws(() => stricter.status(), { code: 'ACTIVATION_CONFLICT' });
  assert.throws(() => stricter.initialize({ header: h, activationSeq: 3 }), { code: 'CONFIG_INVALID' });
  assert.equal((await stricter.sync({ header: h, events: eventsFor([{}], 3, 1) }, memory)).code, 'ACTIVATION_CONFLICT');
  assert.equal(memory.creates.length, 0); assert.deepEqual(stateAt(path), state);
}));

test('delegated pending survives reconnection as lookup-only and never leaks inherited text', async () => inTemp(async dir => {
  const path = join(dir, 'pending-child.sqlite'), h = childHeader(), events = eventsFor([{}], 6, 1), options = { failCreate: true }, memory = fakeMemory(options);
  const e = childEngine(path); e.initialize({ header: h, activationSeq: 6 });
  assert.equal((await e.sync({ header: h, events }, memory)).status, 'unknown');
  const pending = stateAt(path).pending; assert.ok(pending.seq >= 6);
  options.failCreate = false;
  for (let i = 0; i < 3; i++) {
    const restarted = childEngine(path); restarted.initialize({ header: h, activationSeq: 6 });
    const r = await restarted.sync({ header: h, events }, memory);
    assert.equal(r.status, 'unknown'); assert.equal(r.pending, true);
  }
  assert.equal(memory.creates.length, 1); assert.equal(memory.rows.length, 0);
  assert.deepEqual(stateAt(path).pending, pending);
}));

test('explicit delegated mode on the legacy root keeps every old namespace hash and SQL payload unchanged', async () => inTemp(async dir => {
  const path = join(dir, 'legacy-mode.sqlite'), memory = fakeMemory();
  const e = new MemorySyncEngine({ statePath: path, allowDelegatedSession: true, firstOwnSeq: 0 });
  e.initialize({ header: header(), activationSeq: 0 });
  assert.equal((await sync(e, TARGET_SESSION, eventsFor(), memory)).confirmed, 2);
  assert.deepEqual(stateAt(path), LEGACY_STATE); assert.deepEqual(e.status().buckets, [LEGACY_BUCKET]);
  assert.equal(memory.rows[0].marker, 'gpt-memory-v1:43a725e990ebce3066eed44032edbd5f951a0034c4181fa625d9546cc1278a1d');
  assert.equal(memory.rows[0].fragment.id, '41d02455a4ecd6ec6c4908adad8fbf8e33a0e07d5f894c10f9f6000d313fe9a5');
}));

const nativeEngine = (path, sessionId, extra = {}) => new MemorySyncEngine({ statePath: path, sessionId, modelPolicy: 'non-proxy', ...extra });

test('modelPolicy is explicit, validated and defaults to legacy GPT filtering', async () => inTemp(async dir => {
  const path = join(dir, 'invalid-policy.sqlite');
  for (const modelPolicy of [null, false, 1, '', 'all', 'nonproxy', {}, ['gpt']]) {
    assert.throws(() => new MemorySyncEngine({ statePath: path, modelPolicy }), { code: 'CONFIG_INVALID' });
  }
  assert.equal(existsSync(path), false);
  const id = 'session-legacy-filter', e = initialize(join(dir, 'default.sqlite'), id), memory = fakeMemory();
  const result = await sync(e, id, eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5' }, { provider: 'google', model: 'gemini-2.5-pro' }, {}]), memory);
  assert.equal(result.confirmed, 2); assert.equal(result.skippedTurns, 2);
  assert.deepEqual(memory.rows.map(r => r.fragment.turn), [2, 2]);
}));

test('non-proxy archives complete Claude and Gemini native user/model text including delegated own future rounds', async () => inTemp(async dir => {
  const h = childHeader('session-native-child'), e = nativeEngine(join(dir, 'native-child.sqlite'), h.id, { allowDelegatedSession: true, firstOwnSeq: 6 }), memory = fakeMemory();
  e.initialize({ header: h, activationSeq: 6 });
  const events = eventsFor([
    { provider: 'anthropic', model: 'claude-sonnet-4-5', context: { provider: 'anthropic', model: 'claude-sonnet-4-5' }, text: 'fictional Claude question', answer: 'fictional Claude answer' },
    { provider: 'google', model: 'models/gemini-2.5-pro', context: { provider: 'google', model: 'models/gemini-2.5-pro' }, text: 'fictional Gemini question', answer: 'fictional Gemini answer' },
  ], 6, 1);
  const result = await e.sync({ header: h, events }, memory);
  assert.equal(result.status, 'idle'); assert.equal(result.confirmed, 4); assert.equal(result.skippedTurns, 0);
  assert.deepEqual(memory.rows.map(r => [r.fragment.role, r.fragment.text]), [
    ['user', 'fictional Claude question'], ['assistant', 'fictional Claude answer'],
    ['user', 'fictional Gemini question'], ['assistant', 'fictional Gemini answer'],
  ]);
  assert.ok(memory.rows.every(r => r.fragment.sessionId === h.id && r.fragment.seq >= 6));
  const restarted = nativeEngine(join(dir, 'native-child.sqlite'), h.id, { allowDelegatedSession: true, firstOwnSeq: 6 });
  assert.equal((await restarted.sync({ header: h, events }, memory)).confirmed, 4);
  assert.equal(memory.creates.length, 4);
}));

test('non-proxy skips deepseek-official from any request or assistant provenance and continues later turns', async () => inTemp(async dir => {
  const id = 'session-proxy-excluded', e = nativeEngine(join(dir, 'state.sqlite'), id), memory = fakeMemory();
  e.initialize({ header: header(id), activationSeq: 0 });
  const events = eventsFor([
    { provider: 'deepseek-official', model: 'deepseek-chat', context: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { provider: 'anthropic', model: 'shared-model', context: { provider: 'deepseek-official', model: 'shared-model' } },
    { provider: 'google', model: 'gemini-2.5-flash' },
  ]);
  const result = await sync(e, id, events, memory);
  assert.equal(result.confirmed, 2); assert.equal(result.skippedTurns, 2);
  assert.deepEqual(memory.rows.map(r => r.fragment.turn), [2, 2]);
  const more = eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5' }], events.length, 3);
  more.splice(3, 0, { type: 'request/header', data: { header: { config: { provider: 'deepseek-official', model: 'claude-sonnet-4-5' } } } });
  more.forEach((event, i) => { event.seq = events.length + i; });
  assert.equal((await sync(e, id, [...events, ...more], memory)).confirmed, 2);
  assert.equal(memory.creates.length, 2);
}));

test('same model text cannot hide a mixed provider across context, header or multiple assistant steps', async () => inTemp(async dir => {
  const id = 'session-mixed-provider', e = nativeEngine(join(dir, 'state.sqlite'), id), memory = fakeMemory();
  e.initialize({ header: header(id), activationSeq: 0 });
  const events = eventsFor([{ provider: 'anthropic', model: 'shared-model', context: { provider: 'google', model: 'shared-model' } }]);
  const second = eventsFor([{ provider: 'anthropic', model: 'shared-model' }], events.length, 1);
  second.splice(3, 0, { type: 'request/header', data: { header: { config: { provider: 'google', model: 'shared-model' } } } });
  second.forEach((event, i) => { event.seq = events.length + i; });
  events.push(...second);
  const third = eventsFor([{ provider: 'anthropic', model: 'shared-model' }], events.length, 2);
  const end = third.pop();
  third.push({ type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'assistant/message', surfaceOp: 'append', data: { turn: 2, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'google', model: 'shared-model' }, content: [{ type: 'text', text: 'must not archive mixed provider' }] } } },
    { type: 'step/end', data: { turn: 2, step: 1 } }, end);
  third.forEach((event, i) => { event.seq = events.length + i; });
  events.push(...third);
  const result = await sync(e, id, events, memory);
  assert.equal(result.status, 'idle'); assert.equal(result.confirmed, 0); assert.equal(result.skippedTurns, 3);
  assert.equal(memory.creates.length, 0);
}));

test('matching native request headers and contexts qualify, but changed models and non-model assistant provenance do not', async () => inTemp(async dir => {
  const id = 'session-native-provenance', e = nativeEngine(join(dir, 'state.sqlite'), id), memory = fakeMemory();
  e.initialize({ header: header(id), activationSeq: 0 });
  const events = eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5', context: { provider: 'anthropic', model: 'claude-sonnet-4-5' } }]);
  events.splice(3, 0, { type: 'request/header', data: { header: { config: { provider: 'anthropic', model: 'claude-sonnet-4-5' } } } });
  events.forEach((event, i) => { event.seq = i; });
  const mismatch = eventsFor([{ provider: 'google', model: 'gemini-2.5-pro', context: { provider: 'google', model: 'gemini-2.5-flash' } }], events.length, 1);
  events.push(...mismatch);
  const fake = eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5' }], events.length, 2);
  fake.find(x => x.type === 'assistant/message').data.message.source.kind = 'tool'; events.push(...fake);
  const result = await sync(e, id, events, memory);
  assert.equal(result.confirmed, 2); assert.equal(result.skippedTurns, 2); assert.equal(memory.creates.length, 2);
}));

test('non-proxy rejects empty, unsafe or unbounded provider/model identifiers', async () => inTemp(async dir => {
  const id = 'session-native-invalid', e = nativeEngine(join(dir, 'state.sqlite'), id), memory = fakeMemory();
  e.initialize({ header: header(id), activationSeq: 0 });
  const bad = ['', ' ', ' route', 'route\n', 'route\u0000tail', 'route with spaces', 'x'.repeat(257), null, 2, {}];
  const events = [];
  for (const field of ['provider', 'model']) {
    for (const value of bad) {
      const turn = eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5' }], events.length, events.length);
      turn.find(x => x.type === 'assistant/message').data.message.source[field] = value;
      events.push(...turn);
    }
  }
  const result = await sync(e, id, events, memory);
  assert.equal(result.status, 'idle'); assert.equal(result.confirmed, 0); assert.equal(result.skippedTurns, bad.length * 2);
  assert.equal(memory.creates.length, 0);
}));

test('native pending remains lookup-only on reconnect with the same binding policy', async () => inTemp(async dir => {
  const id = 'session-native-pending', path = join(dir, 'state.sqlite'), options = { lostResponse: true }, memory = fakeMemory(options);
  const e = nativeEngine(path, id); e.initialize({ header: header(id), activationSeq: 0 });
  const events = eventsFor([{ provider: 'anthropic', model: 'claude-sonnet-4-5' }]);
  assert.equal((await sync(e, id, events, memory)).status, 'unknown');
  assert.equal(memory.creates.length, 1);
  assert.equal((await sync(nativeEngine(path, id), id, events, memory)).confirmed, 2);
  assert.equal(memory.creates.length, 2); assert.equal(new Set(memory.rows.map(r => r.marker)).size, 2);
}));

test('explicit model policies keep the legacy GPT wire, schema payload and every namespace hash identical', async () => inTemp(async dir => {
  for (const modelPolicy of ['gpt', 'non-proxy']) {
    const path = join(dir, `${modelPolicy}.sqlite`), e = new MemorySyncEngine({ statePath: path, modelPolicy }), memory = fakeMemory();
    e.initialize({ header: header(), activationSeq: 0 });
    assert.equal((await sync(e, TARGET_SESSION, eventsFor(), memory)).confirmed, 2);
    assert.deepEqual(stateAt(path), LEGACY_STATE); assert.deepEqual(e.status().buckets, [LEGACY_BUCKET]);
    assert.equal(memory.rows[0].marker, 'gpt-memory-v1:43a725e990ebce3066eed44032edbd5f951a0034c4181fa625d9546cc1278a1d');
    assert.equal(memory.rows[0].fragment.id, '41d02455a4ecd6ec6c4908adad8fbf8e33a0e07d5f894c10f9f6000d313fe9a5');
    assert.deepEqual(Object.keys(memory.rows[0]).sort(), ['fragment', 'marker', 'sessionId']);
    assert.deepEqual(Object.keys(memory.rows[0].fragment).sort(), ['id', 'part', 'role', 'seq', 'sessionId', 'text', 'turn']);
  }
}));

const TEAM_UUID = 'd324a729-96a8-4d43-a6f5-7b81f0cda109';
const PARENT_UUID = '7E3C26A1-672F-4F86-A02C-765DEBA49012';

test('canonical bare UUIDs and UUID parents are accepted without changing existing session-prefixed validation', async () => inTemp(async dir => {
  const valid = [TEAM_UUID, TEAM_UUID.toUpperCase(), 'aBcDeF01-2345-6789-aBcD-eF0123456789'];
  for (let i = 0; i < valid.length; i++) {
    const id = valid[i], e = nativeEngine(join(dir, `uuid-${i}.sqlite`), id, { allowDelegatedSession: true, firstOwnSeq: 6 });
    e.initialize({ header: { ...childHeader(id), parentSession: PARENT_UUID }, activationSeq: 6 });
    assert.equal(e.status().activationSeq, 6); assert.equal(stateAt(join(dir, `uuid-${i}.sqlite`)).sessionId, id);
  }
  const bad = [TEAM_UUID.replaceAll('-', ''), 'g' + TEAM_UUID.slice(1), TEAM_UUID.slice(1), TEAM_UUID + '0', '{' + TEAM_UUID + '}', TEAM_UUID + '\n', ' ' + TEAM_UUID, TEAM_UUID.replace('-', '_')];
  for (const id of bad) assert.throws(() => newEngine(join(dir, 'invalid-uuid.sqlite'), id), { code: 'CONFIG_INVALID' });
  const e = nativeEngine(join(dir, 'invalid-parent.sqlite'), TEAM_UUID, { allowDelegatedSession: true, firstOwnSeq: 6 });
  for (const parentSession of [...bad, TEAM_UUID]) assert.throws(() => e.initialize({ header: { ...childHeader(TEAM_UUID), parentSession }, activationSeq: 6 }), { code: 'SOURCE_INVALID' });
  assert.equal(existsSync(join(dir, 'invalid-uuid.sqlite')), false);
  assert.equal(existsSync(join(dir, 'invalid-parent.sqlite')), false);
}));

test('a bare UUID child archives only its own future native turn and resumes the same ledger without duplicates', async () => inTemp(async dir => {
  const path = join(dir, 'uuid-child.sqlite'), h = { ...childHeader(TEAM_UUID), parentSession: PARENT_UUID }, activationSeq = 9;
  const options = { allowDelegatedSession: true, firstOwnSeq: 6 }, e = nativeEngine(path, TEAM_UUID, options), memory = fakeMemory();
  e.initialize({ header: h, activationSeq });
  const all = eventsFor([{ text: 'inherited parent text excluded' }, { text: 'existing own partial turn excluded' }, { provider: 'anthropic', model: 'claude-sonnet-4-5', text: 'future UUID child question' }]);
  assert.equal((await e.sync({ header: h, events: all }, memory)).code, 'SOURCE_INVALID');
  const snapshot = all.slice(activationSeq);
  assert.equal((await e.sync({ header: h, events: snapshot }, memory)).confirmed, 2);
  assert.ok(memory.rows.every(r => r.fragment.sessionId === TEAM_UUID && r.fragment.turn === 2 && r.fragment.seq >= 12));
  assert.ok(memory.rows.every(r => !r.fragment.text.includes('excluded')));
  const status = e.status();
  for (let i = 0; i < 3; i++) {
    const restarted = nativeEngine(path, TEAM_UUID, options);
    restarted.initialize({ header: h, activationSeq });
    assert.deepEqual(restarted.status(), status);
    assert.equal((await restarted.sync({ header: h, events: snapshot }, memory)).confirmed, 2);
  }
  assert.equal(memory.creates.length, 2);
  const tail = eventsFor([{ provider: 'google', model: 'gemini-2.5-flash' }], all.length, 3);
  assert.equal((await nativeEngine(path, TEAM_UUID, options).sync({ header: h, events: [...snapshot, ...tail] }, memory)).confirmed, 4);
  assert.equal(memory.creates.length, 4);
}));

test('different bare UUID children remain isolated despite sharing one UUID parent and identical event text', async () => inTemp(async dir => {
  const ids = [TEAM_UUID, 'd324a729-96a8-4d43-a6f5-7b81f0cda110'], memory = fakeMemory(), events = eventsFor([{}], 6, 1);
  const options = { allowDelegatedSession: true, firstOwnSeq: 6 };
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], path = join(dir, `child-${i}.sqlite`), e = nativeEngine(path, id, options);
    const h = { ...childHeader(id), parentSession: PARENT_UUID };
    e.initialize({ header: h, activationSeq: 6 });
    assert.equal((await e.sync({ header: h, events }, memory)).confirmed, 2);
  }
  assert.notEqual(memory.rows[0].sessionId, memory.rows[2].sessionId);
  assert.notEqual(memory.rows[0].marker, memory.rows[2].marker);
  assert.notEqual(memory.rows[0].fragment.id, memory.rows[2].fragment.id);
  assert.deepEqual(memory.rows.map(r => r.fragment.sessionId), [ids[0], ids[0], ids[1], ids[1]]);
  const crossSession = nativeEngine(join(dir, 'child-0.sqlite'), ids[1], options);
  assert.throws(() => crossSession.status(), { code: 'STATE_INVALID' });
  const result = await crossSession.sync({ header: { ...childHeader(ids[1]), parentSession: PARENT_UUID }, events }, memory);
  assert.equal(result.code, 'STATE_INVALID'); assert.equal(memory.creates.length, 4);
}));

test('bare UUID child pending stays lookup-only across unknown restarts and advances only on an exact existing match', async () => inTemp(async dir => {
  const path = join(dir, 'uuid-pending.sqlite'), h = { ...childHeader(TEAM_UUID), parentSession: PARENT_UUID }, events = eventsFor([{}], 6, 1);
  const config = { allowDelegatedSession: true, firstOwnSeq: 6 }, options = { failCreate: true }, memory = fakeMemory(options);
  const e = nativeEngine(path, TEAM_UUID, config); e.initialize({ header: h, activationSeq: 6 });
  const first = await e.sync({ header: h, events }, memory);
  assert.equal(first.status, 'unknown'); assert.equal(first.pending, true); assert.equal(first.confirmed, 0);
  const pending = stateAt(path).pending;
  options.failCreate = false;
  for (let i = 0; i < 3; i++) {
    const restarted = nativeEngine(path, TEAM_UUID, config);
    restarted.initialize({ header: h, activationSeq: 6 });
    const result = await restarted.sync({ header: h, events }, memory);
    assert.equal(result.status, 'unknown'); assert.equal(result.confirmed, 0);
    assert.deepEqual(stateAt(path).pending, pending);
  }
  assert.equal(memory.creates.length, 1); assert.equal(memory.rows.length, 0);
  // A synthetic remote reconciliation makes the original pending observable.
  // The engine must confirm by lookup, then create only the next fragment.
  memory.rows.push(structuredClone(memory.creates[0]));
  const recovered = await nativeEngine(path, TEAM_UUID, config).sync({ header: h, events }, memory);
  assert.equal(recovered.status, 'idle'); assert.equal(recovered.confirmed, 2); assert.equal(recovered.pending, false);
  assert.equal(memory.creates.length, 2); assert.equal(new Set(memory.rows.map(r => r.marker)).size, 2);
}));

test('custom sessions retain 500-record buckets and legacy openai/gpt model filtering', async () => inTemp(async dir => {
  const id = 'session-many-records', path = join(dir, 'state.sqlite');
  const blocks = Array.from({ length: 500 }, (_, i) => ({ type: 'text', text: `synthetic block ${i}` }));
  const events = eventsFor([{ blocks }, { provider: 'other' }, { model: 'other-model' }, { context: { provider: 'openai', model: 'gpt-changed' } }, { incomplete: true }]);
  const memory = fakeMemory(), e = initialize(path, id), result = await sync(e, id, events, memory);
  assert.equal(result.status, 'incomplete'); assert.equal(result.confirmed, 501); assert.equal(result.skippedTurns, 3);
  assert.equal(result.buckets.length, 2); assert.equal(memory.rows[0].sessionId, memory.rows[499].sessionId);
  assert.notEqual(memory.rows[499].sessionId, memory.rows[500].sessionId);
  assert.equal((await sync(initialize(path, id), id, events, memory)).confirmed, 501);
  assert.equal(memory.creates.length, 501);
}));
