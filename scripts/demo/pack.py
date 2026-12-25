"""Packs the frames images.js took into WebP: pack.py <frames> <target> <name>..."""

import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from PIL import Image, ImageChops

# How long a recording stands on its last frame before it starts over.
LAST_FRAME_MS = 3000


def pack(frames: Path, target: Path, name: str) -> str:
    times = json.loads((frames / name / "times.json").read_text())
    out = target / f"{name}.webp"

    def load(index: int) -> Image.Image:
        return Image.open(frames / name / f"{index}.png").convert("RGB")

    if len(times) == 1:
        load(0).save(out, lossless=True, quality=90, method=5)
    else:
        kept, starts = [load(0)], [times[0]]
        for index in range(1, len(times)):
            frame = load(index)
            if ImageChops.difference(frame, kept[-1]).getbbox():
                kept.append(frame)
                starts.append(times[index])
        durations = [end - start for start, end in zip(starts, starts[1:])] + [LAST_FRAME_MS]
        kept[0].save(
            out, save_all=True, append_images=kept[1:], duration=durations, loop=0, quality=82, method=3, kmin=30, kmax=60
        )
    return f"{out.name}: {out.stat().st_size // 1024} KB"


if __name__ == "__main__":
    frames, target = Path(sys.argv[1]), Path(sys.argv[2])
    target.mkdir(parents=True, exist_ok=True)
    names = sys.argv[3:]
    with ProcessPoolExecutor(6) as pool:
        print("\n".join(pool.map(pack, [frames] * len(names), [target] * len(names), names)))
