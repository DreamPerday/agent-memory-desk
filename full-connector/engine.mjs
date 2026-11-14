// Self-contained Node 24 ESM. The Host supplies durable original events and the
// memory capability; this module performs no network or session discovery.
// A committed pending record is NEVER created again, even when lookup is empty.
// This sacrifices automatic progress after an ambiguous failure; it is not an
// exactly-once guarantee. Secret detection is heuristic, not full redaction.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const TARGET_SESSION = 'session-8067beb7-aeae-4f89-b498-a1dc15ebb766';
const ZERO = '0'.repeat(64);
const MAX_EVENTS = 200_000;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_EVENT_BYTES = 16 * 1024 * 1024;
const MAX_FRAGMENTS = 25_000;
const MAX_CONFIRMED = 1_000_000;
const CALL_TIMEOUT = 30_000;
const CODES = new Set(['CONFIG_INVALID', 'SOURCE_INVALID', 'SOURCE_CHANGED', 'ACTIVATION_CONFLICT', 'STATE_INVALID', 'STATE_ERROR', 'NOT_INITIALIZED', 'BUSY', 'CAPACITY', 'CONFLICT', 'SIGNAL_INVALID', 'ABORTED', 'UNKNOWN']);
const uint = n => Number.isSafeInteger(n) && n >= 0;
const sessionIdValid = id => typeof id === 'string' && /^(?:session-[a-zA-Z0-9_-]{1,160}|[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})$/.test(id) && id.trim() === id;
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const safeError = e => Object.assign(new Error(CODES.has(e?.code) ? e.code : 'STATE_ERROR'), { code: CODES.has(e?.code) ? e.code : 'STATE_ERROR' });
const busy = e => typeof e?.errcode === 'number' && [5, 6].includes(e.errcode & 255);

// Bounded canonical JSON; rejects non-JSON values, cycles, holes and deep inputs.
function canonical(value, limit = MAX_EVENT_BYTES) {
  let nodes = 0, bytes = 0;
  const seen = new Set();
  const count = s => { bytes += Buffer.byteLength(s, 'utf8'); if (bytes > limit) fail('CAPACITY'); return s; };
  function visit(v, depth) {
    if (++nodes > 1_000_000 || depth > 40) fail('CAPACITY');
    if (v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return count(JSON.stringify(v));
    if (!v || typeof v !== 'object' || seen.has(v)) fail('SOURCE_INVALID');
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      const values = [];
      for (let i = 0; i < v.length; i++) { if (!Object.hasOwn(v, i)) fail('SOURCE_INVALID'); values.push(visit(v[i], depth + 1)); }
      count('[' + ','.repeat(Math.max(0, v.length - 1)) + ']'); out = '[' + values.join(',') + ']';
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(v))) fail('SOURCE_INVALID');
      const keys = Object.keys(v).sort(), values = [];
      for (const key of keys) values.push(count(JSON.stringify(key) + ':') + visit(v[key], depth + 1));
      count('{' + ','.repeat(Math.max(0, keys.length - 1)) + '}'); out = '{' + values.join(',') + '}';
    }
    seen.delete(v); return out;
  }
  return visit(value, 0);
}
const digest = v => hash(canonical(v));
const chain = (prefix, eventHash) => hash(prefix + ':' + eventHash);
function headerHash(header, sessionId, allowDelegatedSession = false) {
  if (!header || header.id !== sessionId || header.version !== 4) fail('SOURCE_INVALID');
  if (!allowDelegatedSession) {
    // Preserve the original root-only contract unless the connector explicitly
    // opts in for this exact session and supplies its first own event offset.
    if (header.isSeeded !== false || header.parentSession != null || header.parentSessionId != null || header.parentId != null || header.origin != null ||
        (header.delegationDepth != null && header.delegationDepth !== 0) || (header.depth != null && header.depth !== 0) ||
        (header.inheritedEventCount != null && header.inheritedEventCount !== 0)) fail('SOURCE_INVALID');
  } else {
    if (typeof header.isSeeded !== 'boolean' || !uint(header.delegationDepth) ||
        (header.parentSession !== undefined && (!sessionIdValid(header.parentSession) || header.parentSession === sessionId)) ||
        header.parentSessionId != null || header.parentId != null ||
        (header.origin !== undefined && header.origin !== 'subagent') ||
        (header.depth !== undefined && !uint(header.depth)) ||
        (header.inheritedEventCount !== undefined && !uint(header.inheritedEventCount))) fail('SOURCE_INVALID');
  }
  // Mode and filesystem path are deliberately not part of the namespace. The
  // complete immutable source header still binds every ledger and legacy hash.
  return hash(canonical(header, 64 * 1024));
}
function checkSignal(signal) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) fail('SIGNAL_INVALID');
  if (signal?.aborted) fail('ABORTED');
}
async function invoke(method, owner, record, signal) {
  checkSignal(signal);
  let timer, abort;
  try {
    return await Promise.race([
      Promise.resolve().then(() => { checkSignal(signal); return method.call(owner, structuredClone(record), signal); }),
      new Promise((_, reject) => {
        const stop = code => reject(Object.assign(new Error(code), { code }));
        timer = setTimeout(() => stop('UNKNOWN'), CALL_TIMEOUT);
        if (signal) { abort = () => stop('ABORTED'); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); }
      }),
    ]);
  } catch (e) { if (e?.code === 'ABORTED' || signal?.aborted) fail('ABORTED'); fail('UNKNOWN'); }
  finally { clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); }
}
function open(path, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly, timeout: 0 });
  try {
    db.exec('PRAGMA busy_timeout=0');
    if (!readOnly) {
      db.exec('PRAGMA synchronous=FULL');
      if (String(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode).toLowerCase() !== 'wal' || db.prepare('PRAGMA synchronous').get().synchronous !== 2) fail('STATE_ERROR');
    }
    return db;
  } catch (e) { db.close(); throw e; }
}
function binding(s) { return digest([s.sessionId, s.headerHash, s.activationSeq]); }
function bucketId(s, ordinal) { return 'gpt-memory-v1-' + digest([binding(s), Math.floor(ordinal / 500)]); }
function fresh(sessionId, hh, activationSeq) {
  return { version: 1, sessionId, headerHash: hh, activationSeq, nextSeq: activationSeq, prefixHash: ZERO,
    aligned: false, lastTurn: -1, confirmed: 0, blockedMessages: 0, skippedTurns: 0, active: null, pending: null };
}
function validateState(s, sessionId) {
  if (!s || s.version !== 1 || s.sessionId !== sessionId || !hex(s.headerHash) || !uint(s.activationSeq) || !uint(s.nextSeq) ||
      s.nextSeq < s.activationSeq || !hex(s.prefixHash) || typeof s.aligned !== 'boolean' || !Number.isSafeInteger(s.lastTurn) || s.lastTurn < -1 ||
      !uint(s.confirmed) || s.confirmed > MAX_CONFIRMED || !uint(s.blockedMessages) || !uint(s.skippedTurns)) fail('STATE_INVALID');
  if (s.active !== null) {
    const a = s.active;
    if (!s.aligned || !uint(a.start) || a.start !== s.nextSeq || !uint(a.end) || a.end <= a.start || !hex(a.hash) ||
        !uint(a.index) || !uint(a.count) || a.count < 1 || a.count > MAX_FRAGMENTS || a.index >= a.count || a.index > s.confirmed) fail('STATE_INVALID');
  }
  if (s.pending !== null) {
    const p = s.pending;
    if (!s.active || !uint(p.seq) || p.seq < s.active.start || p.seq > s.active.end || typeof p.part !== 'string' || !/^\d+\.\d+$/.test(p.part) ||
        !['user', 'assistant'].includes(p.role) || !hex(p.digest) || !hex(p.id) || p.ordinal !== s.confirmed || p.bucket !== bucketId(s, s.confirmed)) fail('STATE_INVALID');
  }
  if (!s.active && s.pending) fail('STATE_INVALID');
}
function load(db, sessionId) {
  const row = db.prepare('SELECT payload FROM state WHERE singleton=1').get();
  if (!row) return null;
  if (typeof row.payload !== 'string' || row.payload.length > 16_384) fail('STATE_INVALID');
  let s; try { s = JSON.parse(row.payload); } catch { fail('STATE_INVALID'); }
  validateState(s, sessionId); return s;
}
function save(db, s) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO state(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload').run(JSON.stringify(s));
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}
function publicStatus(s) {
  if (!s) return { initialized: false, activationSeq: null, nextSeq: null, confirmed: 0, pending: false, buckets: [], blockedMessages: 0, skippedTurns: 0 };
  const count = Math.ceil((s.confirmed + (s.pending ? 1 : 0)) / 500);
  return { initialized: true, activationSeq: s.activationSeq, nextSeq: s.nextSeq, confirmed: s.confirmed, pending: !!s.pending,
    buckets: Array.from({ length: count }, (_, i) => bucketId(s, i * 500)), blockedMessages: s.blockedMessages, skippedTurns: s.skippedTurns };
}
const suspicious = s => /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+\/-]{6,}={0,2}|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16})\b|(?:\b(?:pass(?:word|wd|phrase)?|pwd|secret(?:[\s_-]*(?:key|token))?|(?:api|access|refresh|auth|session|client|private)[\s_-]*(?:key|token|secret)|token|authorization)\b|密码|口令|密钥|秘钥|令牌|私钥)["'`\s]*(?:[:=：]|\bis\b|是为?)[\s"'`]*[^\s"'`,;，；}\])]{1,}/i.test(s);
function messageBlocks(message) {
  if (!Array.isArray(message?.content)) return { blocks: [], blocked: false };
  const all = message.content.filter(b => typeof b?.text === 'string').map(b => b.text);
  if (all.some(suspicious) || suspicious(all.join('')) || suspicious(all.join('\n'))) return { blocks: [], blocked: true };
  const blocks = [];
  for (let i = 0; i < message.content.length; i++) {
    const b = message.content[i];
    if (b?.type === 'text') { if (typeof b.text !== 'string') fail('SOURCE_INVALID'); if (b.text) blocks.push({ index: i, text: b.text }); }
  }
  return { blocks, blocked: false };
}
function splitFragments(s, turn, seq, role, blocks, out) {
  for (const { index, text } of blocks) {
    let offset = 0, chunk = 0;
    while (offset < text.length) {
      let end = offset, encoded = 0;
      while (end < text.length) {
        const cp = String.fromCodePoint(text.codePointAt(end));
        const cost = Buffer.byteLength(JSON.stringify(cp), 'utf8') - 2;
        if (encoded + cost > 6500) break;
        encoded += cost; end += cp.length;
      }
      if (end === offset || out.length >= MAX_FRAGMENTS) fail('CAPACITY');
      const part = `${index}.${chunk++}`;
      out.push({ id: digest([binding(s), seq, part]), sessionId: s.sessionId, turn, seq, part, role, text: text.slice(offset, end) });
      offset = end;
    }
  }
}
function isOriginal(e) { return e.surfaceOp === 'append' && e.sourceEventSeqs === undefined; }
const routeIdValid = id => typeof id === 'string' && id.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(id) && id.trim() === id;
function modelOf(provider, model, modelPolicy) {
  if (modelPolicy === 'non-proxy') return routeIdValid(provider) && routeIdValid(model) && provider !== 'deepseek-official';
  return provider === 'openai' && typeof model === 'string' && /^gpt-[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model);
}
function replacementsUser(e, users) {
  if (e.surfaceOp?.op !== 'replace') return false;
  if (e.sourceEventSeqs?.some(seq => users.has(seq))) return true;
  const { startSeq, endSeq } = e.surfaceOp;
  return uint(startSeq) && uint(endSeq) && [...users].some(seq => seq >= startSeq && seq <= endSeq);
}
function parseTurn(events, start, end, s, modelPolicy) {
  const number = events[start].data.turn, users = new Set(), messages = [], models = [];
  if (!uint(number) || number <= s.lastTurn) fail('SOURCE_INVALID');
  let step = null, lastStep = -1, bad = false, blocked = 0;
  for (let i = start + 1; i <= end; i++) {
    const e = events[i], d = e.data;
    if (replacementsUser(e, users)) bad = true;
    if (e.type === 'step/start') {
      if (step || d.turn !== number || !uint(d.step) || d.step <= lastStep) fail('SOURCE_INVALID');
      lastStep = d.step; step = { number: d.step, assistants: 0 };
    } else if (e.type === 'step/end') {
      if (!step || d.turn !== number || d.step !== step.number) fail('SOURCE_INVALID');
      if (step.assistants !== 1) bad = true; step = null;
    } else if (e.type === 'user/message') {
      if (d.role === 'user' && d.source?.kind === 'user' && isOriginal(e)) {
        users.add(e.seq); if (!step) bad = true;
        const m = messageBlocks(d); blocked += Number(m.blocked); messages.push({ seq: e.seq, role: 'user', blocks: m.blocks });
      }
    } else if (e.type === 'assistant/message') {
      if (!isOriginal(e)) continue; // derived/compacted messages are never imported
      if (!step || d.turn !== number || d.step !== step.number) fail('SOURCE_INVALID');
      step.assistants++;
      const m = d.message, source = m?.source;
      if (d.interrupted === true || m?.role !== 'assistant' || source?.kind !== 'model' || !modelOf(source.provider, source.model, modelPolicy)) bad = true;
      else { models.push([source.provider, source.model]); const b = messageBlocks(m); blocked += Number(b.blocked); messages.push({ seq: e.seq, role: 'assistant', blocks: b.blocks }); }
    } else if (e.type === 'request/context' || e.type === 'request/header') {
      const c = e.type === 'request/header' ? d.header?.config : d;
      if (!modelOf(c?.provider, c?.model, modelPolicy)) bad = true; else models.push([c.provider, c.model]);
    } else if (e.type === 'assistant/attempt') bad = true;
    else if (e.type === 'turn/end') {
      if (i !== end || d.turn !== number || step) fail('SOURCE_INVALID');
      if (d.reason?.kind !== 'completed') bad = true;
    }
  }
  const fragments = [];
  if (!bad && models.length && models.every(([provider, model]) => provider === models[0][0] && model === models[0][1])) {
    for (const m of messages) splitFragments(s, number, m.seq, m.role, m.blocks, fragments);
  } else bad = true;
  return { turn: number, fragments, blocked, skipped: Number(bad) };
}

export class MemorySyncEngine {
  #path; #lockPath; #sessionId; #allowDelegatedSession; #firstOwnSeq; #modelPolicy;
  constructor(options = {}) {
    try {
      if (!options || typeof options !== 'object' || Array.isArray(options)) fail('CONFIG_INVALID');
      const { statePath, sessionId = TARGET_SESSION, allowDelegatedSession = false, firstOwnSeq = 0, modelPolicy = 'gpt' } = options;
      if (!sessionIdValid(sessionId) || typeof allowDelegatedSession !== 'boolean' || !uint(firstOwnSeq) || !['gpt', 'non-proxy'].includes(modelPolicy) || typeof statePath !== 'string' || !statePath || statePath === ':memory:' || statePath.includes('\0')) fail('CONFIG_INVALID');
      const path = resolve(statePath);
      this.#path = join(realpathSync(dirname(path)), basename(path)); this.#lockPath = this.#path + '.lock.sqlite'; this.#sessionId = sessionId;
      this.#allowDelegatedSession = allowDelegatedSession; this.#firstOwnSeq = firstOwnSeq; this.#modelPolicy = modelPolicy;
      // Policy belongs to the connector's immutable binding, not the legacy
      // ledger schema/namespace. Reconnect using the original binding policy.
      for (const file of [this.#path, this.#lockPath]) if (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink())) fail('CONFIG_INVALID');
    } catch { fail('CONFIG_INVALID'); }
  }
  #acquire() {
    let lock, db;
    try {
      // Separate SQLite lock transaction survives awaits. No expiring lease,
      // takeover timer or retry loop can steal ownership from a live writer.
      lock = open(this.#lockPath); lock.exec('BEGIN IMMEDIATE');
      db = open(this.#path);
      db.exec('CREATE TABLE IF NOT EXISTS state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL) STRICT');
      return { db, release() { try { db.close(); } finally { try { lock.exec('ROLLBACK'); } finally { lock.close(); } } } };
    } catch (e) { try { db?.close(); } finally { try { lock?.close(); } catch {} } if (busy(e)) fail('BUSY'); throw e; }
  }
  initialize(options = {}) {
    let handle;
    try {
      if (!options || typeof options !== 'object' || Array.isArray(options)) fail('CONFIG_INVALID');
      const { header, activationSeq } = options;
      if (!uint(activationSeq) || activationSeq < this.#firstOwnSeq) fail('CONFIG_INVALID');
      const hh = headerHash(header, this.#sessionId, this.#allowDelegatedSession);
      if (activationSeq < (header.inheritedEventCount ?? 0)) fail('CONFIG_INVALID');
      handle = this.#acquire();
      let s = load(handle.db, this.#sessionId);
      if (s && (s.headerHash !== hh || s.activationSeq !== activationSeq)) fail('ACTIVATION_CONFLICT');
      if (!s) { s = fresh(this.#sessionId, hh, activationSeq); save(handle.db, s); }
      return publicStatus(s);
    } catch (e) { throw safeError(e); } finally { handle?.release(); }
  }
  status() {
    let db;
    try {
      if (!existsSync(this.#path)) return null;
      db = open(this.#path, true); const s = load(db, this.#sessionId);
      if (s && s.activationSeq < this.#firstOwnSeq) fail('ACTIVATION_CONFLICT');
      return s ? publicStatus(s) : null;
    } catch (e) { if (busy(e)) fail('BUSY'); throw safeError(e); } finally { db?.close(); }
  }
  async sync(options = {}, memory) {
    let handle, s;
    const result = (status, code) => ({ status, ...(code ? { code } : {}), ...publicStatus(s) });
    try {
      if (!options || typeof options !== 'object' || Array.isArray(options)) fail('CONFIG_INVALID');
      let { header, events, signal } = options;
      checkSignal(signal);
      if (typeof memory?.create !== 'function' || typeof memory?.lookup !== 'function') fail('CONFIG_INVALID');
      const hh = headerHash(header, this.#sessionId, this.#allowDelegatedSession);
      handle = this.#acquire(); s = load(handle.db, this.#sessionId);
      if (!s) fail('NOT_INITIALIZED');
      if (s.activationSeq < Math.max(this.#firstOwnSeq, header.inheritedEventCount ?? 0)) fail('ACTIVATION_CONFLICT');
      if (s.headerHash !== hh) fail('SOURCE_CHANGED');
      if (!Array.isArray(events)) fail('SOURCE_INVALID');
      if (events.length > MAX_EVENTS) fail('CAPACITY');
      // Validate/hash once per run, from activation only. Clone before awaiting
      // injected code so its mutations cannot alter this run's durable snapshot.
      let bytes = 0;
      const hashes = [], snapshot = [];
      for (let i = 0; i < events.length; i++) {
        checkSignal(signal);
        const e = events[i];
        if (!e || e.seq !== s.activationSeq + i || !uint(e.seq) || e.seq === Number.MAX_SAFE_INTEGER || typeof e.type !== 'string' || !e.data || typeof e.data !== 'object' || Array.isArray(e.data)) fail('SOURCE_INVALID');
        if (e.sourceEventSeqs !== undefined && (!Array.isArray(e.sourceEventSeqs) || e.sourceEventSeqs.length > 10_000 || !Array.from(e.sourceEventSeqs).every(n => uint(n) && n < e.seq))) fail('SOURCE_INVALID');
        const json = canonical(e); bytes += Buffer.byteLength(json, 'utf8'); if (bytes > MAX_BYTES) fail('CAPACITY');
        hashes.push(hash(json)); snapshot.push(JSON.parse(json));
      }
      events = snapshot;
      const at = s.nextSeq - s.activationSeq;
      if (at > events.length) fail('SOURCE_CHANGED');
      let prefix = ZERO;
      for (let i = 0; i < at; i++) prefix = chain(prefix, hashes[i]);
      if (prefix !== s.prefixHash) fail('SOURCE_CHANGED');
      let i = at;
      while (i < events.length) {
        checkSignal(signal);
        if (events[i].type !== 'turn/start') {
          if (s.active || s.pending) fail('SOURCE_CHANGED');
          // Activation may be in the middle of an old turn. Its remaining raw
          // events are hashed, never folded or emitted. Post-turn compaction and
          // ordinary appended references likewise advance without replaying text.
          let j = i;
          while (j < events.length && events[j].type !== 'turn/start') prefix = chain(prefix, hashes[j++]);
          s.nextSeq = s.activationSeq + j; s.prefixHash = prefix; save(handle.db, s); i = j; continue;
        }
        s.aligned = true;
        let end = i + 1;
        while (end < events.length && events[end].type !== 'turn/end') { if (events[end].type === 'turn/start') fail('SOURCE_INVALID'); end++; }
        if (end === events.length) { if (s.active || s.pending) fail('SOURCE_CHANGED'); return result('incomplete'); }
        const parsed = parseTurn(events, i, end, s, this.#modelPolicy);
        const th = hash(hashes.slice(i, end + 1).join(':'));
        const count = parsed.fragments.length;
        if (s.active && (s.active.start !== events[i].seq || s.active.end !== events[end].seq || s.active.hash !== th || s.active.count !== count)) fail('SOURCE_CHANGED');
        let endPrefix = prefix;
        for (let j = i; j <= end; j++) endPrefix = chain(endPrefix, hashes[j]);
        const finish = () => {
          s.nextSeq = events[end].seq + 1; s.prefixHash = endPrefix; s.lastTurn = parsed.turn;
          s.blockedMessages += parsed.blocked; s.skippedTurns += parsed.skipped; s.active = null;
        };
        if (!count) { if (s.active || s.pending) fail('SOURCE_CHANGED'); finish(); save(handle.db, s); }
        else {
          if (!s.active) s.active = { start: events[i].seq, end: events[end].seq, hash: th, index: 0, count };
          while (s.active) {
            checkSignal(signal);
            if (s.confirmed >= MAX_CONFIRMED) fail('CAPACITY');
            const f = parsed.fragments[s.active.index];
            const record = { sessionId: bucketId(s, s.confirmed), marker: 'gpt-memory-v1:' + digest([binding(s), f.id]), fragment: f };
            if (Buffer.byteLength(JSON.stringify(record), 'utf8') > 8192) fail('CAPACITY');
            const rd = digest(record);
            if (s.pending) {
              const p = s.pending;
              if (p.digest !== rd || p.seq !== f.seq || p.part !== f.part || p.role !== f.role || p.id !== f.id || p.ordinal !== s.confirmed || p.bucket !== record.sessionId) fail('SOURCE_CHANGED');
            } else {
              s.pending = { digest: rd, seq: f.seq, part: f.part, role: f.role, id: f.id, ordinal: s.confirmed, bucket: record.sessionId };
              // FULL/WAL commit precedes create. A process death at ANY later
              // instruction leaves a lookup-only pending record on restart.
              save(handle.db, s);
              await invoke(memory.create, memory, record, signal);
            }
            const rows = await invoke(memory.lookup, memory, record, signal);
            checkSignal(signal);
            if (!Array.isArray(rows) || rows.length === 0) return result('unknown', 'UNKNOWN');
            if (rows.length !== 1) fail('CONFLICT');
            let matches = false;
            try { matches = canonical(rows[0], 16_384) === canonical({ marker: record.marker, fragment: record.fragment }, 16_384); } catch { fail('CONFLICT'); }
            if (!matches) fail('CONFLICT');
            s.confirmed++; s.active.index++; s.pending = null;
            if (s.active.index === count) finish();
            // Atomic confirmation + cursor, once per fragment. No re-fold or
            // whole-prefix re-hash occurs inside this loop.
            save(handle.db, s);
          }
        }
        i = end + 1; prefix = endPrefix;
      }
      if (s.active || s.pending) fail('SOURCE_CHANGED');
      return result('idle');
    } catch (e) { const code = busy(e) ? 'BUSY' : safeError(e).code; return result(code === 'UNKNOWN' ? 'unknown' : 'paused', code); }
    finally { handle?.release(); }
  }
}
