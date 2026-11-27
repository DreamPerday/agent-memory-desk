"""OpenAI-compatible embedding server for memory-desk's tdai-memory-core.

The core posts {"input": [...], "model": "...", "dimensions": N?} to
`<baseUrl>/embeddings` and expects {"data": [{"embedding": [...], "index": i}]};
see tdai-memory-core `src/core/store/embedding.ts:531` for the exact contract.

Runs on CPU with onnxruntime only: no torch, no fastembed. The model is a local
ONNX export (fetch_model.py), so requests never touch the network.

Backend is a one-line switch: CPUExecutionProvider now, OpenVINO later if a
measurement justifies it. Both consume the same model files.

Run:  embed-venv\\Scripts\\python.exe server.py
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from tokenizers import Tokenizer

HERE = Path(__file__).resolve().parent
MODEL_DIR = HERE / "model"
ONNX_FILE = MODEL_DIR / "onnx" / "model_quantized.onnx"
TOKENIZER_FILE = MODEL_DIR / "tokenizer.json"

MODEL_NAME = os.environ.get("EMBED_MODEL", "bge-small-zh-v1.5")
PORT = int(os.environ.get("EMBED_PORT", "8780"))
MAX_TOKENS = 512
# bge-* models are trained with a query instruction for short queries. The core sends
# both documents and queries here and gives no signal about which is which, so the
# instruction is left off: it helps Chinese retrieval marginally and hurts nothing,
# but applying it to documents would.
PROVIDERS = ["CPUExecutionProvider"]

app = FastAPI(title="memory-desk embedding", version="1.0.0")

_session: ort.InferenceSession | None = None
_tokenizer: Tokenizer | None = None
_dimensions: int | None = None
_load_seconds: float | None = None
_load_error: str | None = None


def load() -> tuple[ort.InferenceSession, Tokenizer]:
    global _session, _tokenizer, _dimensions, _load_seconds, _load_error
    if _session is not None and _tokenizer is not None:
        return _session, _tokenizer
    started = time.time()
    try:
        if not ONNX_FILE.exists():
            raise FileNotFoundError(f"model missing: {ONNX_FILE} (run fetch_model.py)")
        _tokenizer = Tokenizer.from_file(str(TOKENIZER_FILE))
        _tokenizer.enable_truncation(max_length=MAX_TOKENS)
        _tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
        _session = ort.InferenceSession(str(ONNX_FILE), providers=PROVIDERS)
        _load_seconds = round(time.time() - started, 2)
        return _session, _tokenizer
    except Exception as exc:
        _load_error = f"{type(exc).__name__}: {exc}"
        raise


def encode(texts: list[str]) -> np.ndarray:
    """Mean-pooled, L2-normalised embeddings — what bge expects for cosine search."""
    session, tokenizer = load()
    encodings = tokenizer.encode_batch(texts)
    ids = np.array([e.ids for e in encodings], dtype=np.int64)
    mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)
    types = np.array([e.type_ids for e in encodings], dtype=np.int64)

    feeds: dict[str, np.ndarray] = {}
    names = {i.name for i in session.get_inputs()}
    if "input_ids" in names:
        feeds["input_ids"] = ids
    if "attention_mask" in names:
        feeds["attention_mask"] = mask
    if "token_type_ids" in names:
        feeds["token_type_ids"] = types

    hidden = session.run(None, feeds)[0]           # (batch, seq, dim)
    expanded = mask[..., None].astype(np.float32)  # (batch, seq, 1)
    summed = (hidden * expanded).sum(axis=1)
    counts = np.clip(expanded.sum(axis=1), 1e-9, None)
    pooled = summed / counts
    norms = np.linalg.norm(pooled, axis=1, keepdims=True)
    return pooled / np.clip(norms, 1e-12, None)


class EmbedRequest(BaseModel):
    input: list[str] | str
    model: str | None = None
    # OpenAI Matryoshka parameter. bge-* has a fixed width, so it is accepted and
    # ignored; the client must configure the matching `dimensions` value.
    dimensions: int | None = None


@app.get("/health")
def health() -> dict[str, Any]:
    """Report readiness and the true vector width, so the core config can be verified."""
    global _dimensions
    if _session is None and _load_error is None:
        try:
            load()
        except Exception:
            pass
    if _session is not None and _dimensions is None:
        _dimensions = int(_session.get_outputs()[0].shape[-1])
    return {
        "status": "ok" if _session is not None else ("error" if _load_error else "loading"),
        "model": MODEL_NAME,
        "dimensions": _dimensions,
        "providers": _session.get_providers() if _session is not None else PROVIDERS,
        "loadSeconds": _load_seconds,
        "error": _load_error,
    }


@app.get("/v1/models")
def models() -> dict[str, Any]:
    return {"object": "list", "data": [{"id": MODEL_NAME, "object": "model", "owned_by": "local"}]}


@app.post("/v1/embeddings")
def embeddings(body: EmbedRequest) -> dict[str, Any]:
    texts = [body.input] if isinstance(body.input, str) else body.input
    if not texts:
        raise HTTPException(status_code=400, detail="input must not be empty")
    if len(texts) > 256:
        raise HTTPException(status_code=400, detail="at most 256 inputs per request")
    try:
        started = time.time()
        vectors = encode(texts)
        elapsed_ms = round((time.time() - started) * 1000, 1)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"embedding failed: {exc}") from exc

    return {
        "object": "list",
        "model": MODEL_NAME,
        "data": [
            {"object": "embedding", "index": i, "embedding": vec.tolist()}
            for i, vec in enumerate(vectors)
        ],
        "usage": {"prompt_tokens": 0, "total_tokens": sum(len(t) for t in texts)},
        "elapsedMs": elapsed_ms,
    }


if __name__ == "__main__":
    try:
        load()
        encode(["warmup"])  # makes the first real request fast
    except Exception as exc:
        print(f"warmup failed: {exc}")
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
