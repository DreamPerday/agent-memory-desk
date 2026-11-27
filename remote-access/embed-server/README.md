# Local embedding server for tdai-memory-core

`tdai-memory-core` needs an OpenAI-compatible embedding endpoint for semantic recall.
This directory holds a small CPU-only server that speaks exactly that protocol.

It exists because the core's built-in `local` provider is disabled in user config
(`embedding.provider: "local"` → forced to `"none"`), and the upstream model gateway
(`ztoken.app`) serves chat and image models only — no `/v1/embeddings`.

## What it is

| | |
|---|---|
| Model | `Xenova/bge-small-zh-v1.5` (ONNX quantized, 512 dims, Chinese) |
| Runtime | `onnxruntime` + `tokenizers` — no torch, no fastembed |
| Backend | `CPUExecutionProvider` (one line to switch to OpenVINO later) |
| Measured | 1.0 ms per query, 0.4 ms/item batch, 24 MB model, 0.06 s load |
| Port | 8780 |

Measured on the host CPU (Intel Ultra 7 270K): a full re-index of 6,230 L0 messages
plus 1,393 L1 memories takes 221 s total, so an iGPU brings no benefit at this size.

## Files

| File | Purpose |
|---|---|
| `server.py` | FastAPI server: `GET /health`, `GET /v1/models`, `POST /v1/embeddings` |
| `fetch_model.py` | Downloads the ONNX graph + tokenizer from `hf-mirror.com` |
| `bench.py` | In-process benchmark; prints real timings rather than estimates |

## Install (once per machine)

```powershell
$runtime = 'D:\养猪\软件编写调试\tdbam-runtime'
python -m venv "$runtime\embed-venv"
$py = "$runtime\embed-venv\Scripts\python.exe"

# fastembed is deliberately NOT used: its dependency resolver stalled for 13 minutes
# on this machine and installed nothing. These four packages are all that is needed.
& $py -m pip install onnxruntime tokenizers huggingface-hub fastapi uvicorn `
    -i https://pypi.tuna.tsinghua.edu.cn/simple --timeout 60

& $py "<repo>\remote-access\embed-server\fetch_model.py"
```

`fetch_model.py` sets `HF_HOME` inside the server directory and disables `hf-xet`.
Both are required on this machine: the default cache under `%USERPROFILE%\.cache` is
not writable, and the Rust transfer backend aborts the whole download on a write
error instead of falling back.

## Run

```powershell
& "$runtime\embed-venv\Scripts\python.exe" "$runtime\embed-server\server.py"
```

The server is started automatically by `remote-access/keep-alive.ps1` (section 4),
which runs at logon and every 3 minutes. Docker's restart policy does **not** cover
it, because it is a host process, not a container.

## Wire it into the core

`tdai-gateway.yaml` (see `remote-access/templates/tdai-gateway.minimal.yaml`):

```yaml
embedding:
  enabled: true
  provider: custom
  baseUrl: http://host.docker.internal:8780/v1   # inside the container, 127.0.0.1 is the container
  apiKey: local                                   # not validated by this server
  model: bge-small-zh-v1.5
  dimensions: 512
  sendDimensions: false                           # bge-* returns 400 if dimensions is sent
```

Verify with `curl http://127.0.0.1:8420/health` → `embeddingService: true`.

## Backfilling vectors

The core writes vectors for new records only; existing rows need a one-off pass.
`reindexAll()` exists in the store but has no caller in `src/` or `dist/`, and there is
no HTTP route for it, so the backfill writes through sqlite-vec directly in
transactions, using the DDL that already exists.

Two traps found while doing this:

* `l1_vec_rowids` is a shadow table and has **no `record_id` column** (it is `id`).
  `WHERE record_id NOT IN (SELECT record_id FROM l1_vec_rowids)` therefore resolves
  against the outer query and is silently always false — it reports "nothing to do"
  while 6,227 rows still lack vectors. Use `LEFT JOIN l0_vec ... WHERE v.record_id IS NULL`.
* `memory_search` reads **L0**, not L1. Backfilling `l1_vec` alone changes nothing the
  user can observe.

Verify with `POST /v3/memory/search` through the bridge: results carrying
`score = 0.016393` are pure RRF constant (1/61, keyword-only), while higher scores mean
the vector leg participated.
