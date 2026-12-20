"""
NOVA OS — Windows Desktop Global Circle-to-Explain Overlay.
Captures the current screen via mss, opens a borderless full-screen translucent
lasso overlay (tkinter / customtkinter), crops the circled bounding box with 24px
surrounding context padding, compresses to <=1024px JPEG (quality 0.82), and exits
cleanly on mouse release or Esc cancel.
"""

from __future__ import annotations

import base64
import io
import json
import sys
from typing import Iterable, Tuple


def compute_padded_crop(
    points: Iterable[Tuple[float, float]],
    image_width: int,
    image_height: int,
    padding: int = 24,
) -> Tuple[int, int, int, int]:
    """Returns clamped (left, top, right, bottom) bounding box with context padding."""
    pts = list(points)
    if not pts:
        return (0, 0, max(1, image_width), max(1, image_height))
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    left = max(0, int(min(xs) - padding))
    top = max(0, int(min(ys) - padding))
    right = min(image_width, int(max(xs) + padding))
    bottom = min(image_height, int(max(ys) + padding))
    if right <= left:
        right = min(image_width, left + 1)
    if bottom <= top:
        bottom = min(image_height, top + 1)
    return (left, top, right, bottom)


def capture_and_lasso(padding: int = 24, max_edge: int = 1024, quality: int = 82) -> dict:
    """Runs interactive desktop lasso capture; returns base64 JPEG data URL or cancelled."""
    import mss
    from PIL import Image, ImageTk
    import tkinter as tk

    with mss.mss() as sct:
        monitor = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
        raw = sct.grab(monitor)
        screenshot = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")

    root = tk.Tk()
    root.title("NOVA Circle-to-Explain")
    root.attributes("-fullscreen", True)
    root.attributes("-topmost", True)
    root.overrideredirect(True)
    root.configure(bg="#03060c", cursor="crosshair")

    sw, sh = screenshot.size
    canvas = tk.Canvas(root, width=sw, height=sh, highlightthickness=0, bg="#03060c")
    canvas.pack(fill="both", expand=True)

    # Slight dark tint for glowing cyan lasso readability
    dim = Image.new("RGBA", screenshot.size, (3, 6, 12, 92))
    tinted = Image.alpha_composite(screenshot.convert("RGBA"), dim).convert("RGB")
    bg_photo = ImageTk.PhotoImage(tinted)
    canvas.create_image(0, 0, anchor="nw", image=bg_photo)
    canvas.create_text(
        sw // 2,
        36,
        text="Draw a circle around anything  •  Esc to cancel",
        fill="#48e8ff",
        font=("Segoe UI", 14, "bold"),
    )

    points: list[tuple[float, float]] = []
    result: dict = {"cancelled": True}

    def on_cancel(_event=None):
        result["cancelled"] = True
        root.destroy()

    def on_down(event):
        points.clear()
        points.append((event.x, event.y))

    def on_move(event):
        if not points:
            return
        prev = points[-1]
        points.append((event.x, event.y))
        canvas.create_line(
            prev[0], prev[1], event.x, event.y,
            fill="#48e8ff", width=3, capstyle=tk.ROUND, smooth=True,
        )

    def on_up(_event):
        if len(points) < 3:
            points.clear()
            return
        box = compute_padded_crop(points, sw, sh, padding=padding)
        cropped = screenshot.crop(box)
        longest = max(cropped.size)
        if longest > max_edge:
            scale = max_edge / longest
            cropped = cropped.resize(
                (max(1, int(cropped.width * scale)), max(1, int(cropped.height * scale))),
                Image.Resampling.LANCZOS,
            )
        buf = io.BytesIO()
        cropped.save(buf, format="JPEG", quality=quality)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        result.clear()
        result.update({
            "cancelled": False,
            "data_url": f"data:image/jpeg;base64,{b64}",
            "crop_box": {"left": box[0], "top": box[1], "right": box[2], "bottom": box[3]},
            "width": cropped.width,
            "height": cropped.height,
            "bytes": len(buf.getvalue()),
        })
        root.destroy()

    root.bind("<Escape>", on_cancel)
    canvas.bind("<ButtonPress-1>", on_down)
    canvas.bind("<B1-Motion>", on_move)
    canvas.bind("<ButtonRelease-1>", on_up)
    root.mainloop()
    return result


def _selftest() -> int:
    # Verify padded crop math and boundary clamping without launching blocking GUI
    box = compute_padded_crop([(10, 15), (200, 180)], 1920, 1080, padding=24)
    assert box == (0, 0, 224, 204), f"Unexpected crop box: {box}"
    box2 = compute_padded_crop([(1910, 1070), (1918, 1078)], 1920, 1080, padding=24)
    assert box2 == (1886, 1046, 1920, 1080), f"Unexpected clamped box: {box2}"
    print(json.dumps({"ok": True, "selftest": "passed", "sample_box": box}))
    return 0


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        raise SystemExit(_selftest())
    if "--test-cancel" in sys.argv:
        print(json.dumps({"cancelled": True, "reason": "test_cancel_path"}))
        raise SystemExit(0)
    print(json.dumps(capture_and_lasso()))
