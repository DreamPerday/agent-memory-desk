// Backfill l0_vec and l1_vec for records that predate the embedding service.
//
// Why a script and not a route: the store's `reindexAll()` has no caller in src/ or
// dist/, and no HTTP endpoint exposes it. This writes through sqlite-vec with the exact
// DDL that already exists, in transactions, so the index stays consistent.
//
// Why `LEFT JOIN` and not `NOT IN (SELECT record_id FROM l*_vec_rowids)`: the shadow
// tables do not have a `record_id` column (they use `id`), so that subquery silently
// resolves against the outer query and is always false. The first version of this
// script reported "pending: 0" while 6,227 messages still had no vector.
//
// Usage (inside the core container):
//   docker cp backfill-vectors.cjs tdai-memory-core:/tmp/
//   docker exec tdai-memory-core node /tmp/backfill-vectors.cjs            // dry run
//   docker exec tdai-memory-core node /tmp/backfill-vectors.cjs --apply

const APPLY = process.argv.includes('--apply');
const DB = '/data/tdai-memory/vectors.db';
const EMBED = 'http://host.docker.internal:8780/v1/embeddings';
const BATCH = 32;
const MAX_CHARS = 2000;   // matches embedding.maxInputChars

const {DatabaseSync} = require('node:sqlite');
const sqliteVec = require('/app/node_modules/sqlite-vec/index.cjs');

async function embed(texts) {
  const res = await fetch(EMBED, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({input: texts, model: 'bge-small-zh-v1.5'}),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error(`embed HTTP ${res.status}`);
  const body = await res.json();
  return body.data.map((d) => Float32Array.from(d.embedding));
}

const PLANS = [
  {
    label: 'L1 atomic memories',
    table: 'l1_records',
    vecTable: 'l1_vec',
    textCol: 'content',
    timeCol: 'updated_time',
  },
  {
    label: 'L0 messages (what memory_search reads)',
    table: 'l0_conversations',
    vecTable: 'l0_vec',
    textCol: 'message_text',
    timeCol: 'recorded_at',
  },
];

(async () => {
  const db = new DatabaseSync(DB, {allowExtension: true});
  db.enableLoadExtension(true);
  sqliteVec.load(db);

  let totalWritten = 0;
  let totalFailed = 0;

  for (const plan of PLANS) {
    // Dimension check: writing a wrong-width vector corrupts the index silently.
    const dims = Number(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(plan.vecTable)?.sql?.match(/float\[(\d+)\]/)?.[1]);
    if (dims !== 512) { console.log(`SKIP ${plan.label}: ${plan.vecTable} is float[${dims}]`); continue; }

    const have = db.prepare(`SELECT COUNT(*) AS n FROM ${plan.vecTable}`).get().n;
    const total = db.prepare(`SELECT COUNT(*) AS n FROM ${plan.table}`).get().n;

    // LEFT JOIN against the virtual table: the shadow table has no record_id column.
    const pending = db.prepare(`
      SELECT s.record_id, s.${plan.textCol} AS text, s.${plan.timeCol} AS ts
      FROM ${plan.table} s
      LEFT JOIN ${plan.vecTable} v ON v.record_id = s.record_id
      WHERE v.record_id IS NULL
        AND TRIM(COALESCE(s.${plan.textCol}, '')) <> ''
      ORDER BY s.${plan.timeCol}
    `).all();

    console.log(`\n${plan.label}: rows=${total} vectors=${have} pending=${pending.length}`);
    if (!pending.length || !APPLY) continue;

    const insert = db.prepare(`INSERT INTO ${plan.vecTable} (record_id, embedding, ${plan.timeCol}) VALUES (?, ?, ?)`);
    const started = Date.now();
    let done = 0;

    for (let i = 0; i < pending.length; i += BATCH) {
      const slice = pending.slice(i, i + BATCH);
      let vectors;
      try {
        vectors = await embed(slice.map((r) => String(r.text ?? '').slice(0, MAX_CHARS)));
      } catch (err) {
        totalFailed += slice.length;
        console.log(`  batch ${i}: embed failed — ${err.message}`);
        continue;
      }
      db.exec('BEGIN');
      try {
        for (let j = 0; j < slice.length; j++) {
          insert.run(slice[j].record_id, Buffer.from(vectors[j].buffer), slice[j].ts ?? '');
        }
        db.exec('COMMIT');
        done += slice.length;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        totalFailed += slice.length;
        console.log(`  batch ${i}: write failed — ${err.message}`);
      }
    }

    const after = db.prepare(`SELECT COUNT(*) AS n FROM ${plan.vecTable}`).get().n;
    console.log(`  written=${done} in ${((Date.now() - started) / 1000).toFixed(1)}s  ${plan.vecTable}: ${have} -> ${after}`);
    totalWritten += done;
  }

  console.log(`\n${APPLY ? 'done' : 'DRY RUN'}  written=${totalWritten} failed=${totalFailed}`);
  db.close();
})();
