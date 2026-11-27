"""Download the ONNX embedding model and tokenizer from the HuggingFace mirror.

`Xenova/bge-small-zh-v1.5` ships ready-made ONNX exports, so no torch/optimum is
needed: only tokenizers + onnxruntime, which are already installed. Files land next
to this script so the server never needs network access again.

Notes learned the hard way on this machine:
  * the default HF cache under %USERPROFILE%\\.cache is not writable here, so every
    HF_HOME-style path is redirected into the server directory;
  * hf-xet (the Rust transfer backend) also writes logs there and aborts the whole
    download on a permission error, so it is disabled and plain HTTP is used.
"""

from __future__ import annotations

import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE / ".hf-cache"
CACHE.mkdir(parents=True, exist_ok=True)

os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"
os.environ["HF_HOME"] = str(CACHE)
os.environ["HF_HUB_CACHE"] = str(CACHE / "hub")
os.environ["HUGGINGFACE_HUB_CACHE"] = str(CACHE / "hub")
os.environ["HF_XET_CACHE"] = str(CACHE / "xet")
os.environ["HF_HUB_DISABLE_XET"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

from huggingface_hub import hf_hub_download  # noqa: E402

MODEL = "Xenova/bge-small-zh-v1.5"
TARGET = HERE / "model"

FILES = [
    "onnx/model_quantized.onnx",
    "tokenizer.json",
    "tokenizer_config.json",
    "config.json",
    "special_tokens_map.json",
]


def main() -> int:
    TARGET.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        try:
            path = hf_hub_download(repo_id=MODEL, filename=name, local_dir=str(TARGET))
            size = Path(path).stat().st_size
            print(f"ok   {name}  {size:,} bytes")
        except Exception as exc:
            print(f"FAIL {name}: {type(exc).__name__}: {exc}")
            if name.endswith(".onnx"):
                return 1
    print("done")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
