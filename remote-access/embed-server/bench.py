"""Smoke-test the embedding server in-process (no HTTP), and print real numbers.

Used to justify the CPU-vs-iGPU decision with a measurement rather than an opinion.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import server  # noqa: E402

SAMPLES = [
    "猪体估重模型训练与验证集划分",
    "V11 第33轮权重的 MAE 是 5.088 kg",
    "扩数据实验需要按物理猪闭包隔离",
    "Multica Android 增量交付与完整性核验",
    "EasyTier 组网与异地设备复用",
]


def bench(label: str, texts: list[str], rounds: int = 3) -> None:
    warm = server.encode(texts[:1])  # ensure the session is warm
    assert warm.shape[0] == 1
    started = time.time()
    for _ in range(rounds):
        vectors = server.encode(texts)
    elapsed = (time.time() - started) / rounds
    dims = vectors.shape[1]
    print(f"{label:<28} batch={len(texts):>3}  dims={dims}  {elapsed * 1000:7.1f} ms/batch  "
          f"{elapsed / len(texts) * 1000:6.1f} ms/item")


def main() -> int:
    started = time.time()
    server.load()
    print(f"model load: {time.time() - started:.2f}s")
    health = server.health()
    print(f"health: {health}")

    bench("single query", SAMPLES[:1])
    bench("5 short texts", SAMPLES)
    bench("32 short texts", SAMPLES * 7)

    # Realistic skill descriptions are longer than these samples; measure that too.
    long_text = "用户要求按体重过滤训练池并逐档缩减数据量时，先核实可用记录与分组规模，再请 GPT 制定固定评估的阶梯方案供用户确认。" * 2
    bench("32 long texts", [long_text] * 32)

    # Project the full re-index: 536 skills + 1393 L1 memories.
    total = 536 + 1393
    started = time.time()
    batch = 32
    for i in range(0, total, batch):
        server.encode([long_text] * min(batch, total - i))
    print(f"full re-index ({total} items, batch {batch}): {time.time() - started:.1f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
