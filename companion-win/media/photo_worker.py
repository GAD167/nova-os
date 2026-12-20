"""
Short-lived isolated photo worker subprocess for `rembg` background removal & Pillow enhancements.
Running in a dedicated child process guarantees 100% of rembg's RAM is freed back to Windows
the instant the photo finishes processing.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def process_photo(input_path: Path, output_path: Path, op: str) -> dict:
    from PIL import Image, ImageEnhance  # type: ignore

    if op == "remove_bg":
        from rembg import remove  # type: ignore

        data = input_path.read_bytes()
        result = remove(data)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(result)
        return {"ok": True, "op": op, "output_path": str(output_path), "bytes": len(result)}

    img = Image.open(input_path).convert("RGB")
    if op == "enhance":
        img = ImageEnhance.Contrast(img).enhance(1.12)
        img = ImageEnhance.Sharpness(img).enhance(1.18)
        img = ImageEnhance.Color(img).enhance(1.08)
    elif op == "reels_crop_9_16":
        w, h = img.size
        target_ratio = 9 / 16
        if w / h > target_ratio:
            new_w = int(h * target_ratio)
            left = (w - new_w) // 2
            img = img.crop((left, 0, left + new_w, h))
        else:
            new_h = int(w / target_ratio)
            top = (h - new_h) // 2
            img = img.crop((0, top, w, top + new_h))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(output_path, format="JPEG", quality=88)
    return {"ok": True, "op": op, "output_path": str(output_path), "bytes": output_path.stat().st_size}


if __name__ == "__main__":
    if len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "Usage: python photo_worker.py <input> <output> <remove_bg|enhance|reels_crop_9_16>"}))
        raise SystemExit(2)
    try:
        res = process_photo(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
        print(json.dumps(res))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        raise SystemExit(1)
