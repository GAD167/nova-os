"""
NOVA OS — Windows Companion Bridge (Sprint 2 Subset).
Binds strictly to 127.0.0.1:8765 with a random pairing token (never logged).
Provides:
  - POST /vision/circle-capture  (launches circle_overlay.py, pushes via WebSocket)
  - GET  /git/diff               (read-only git diff inside allowlisted project dir)
  - WS   /ws                     (real-time push channel to nova-os/web)
  - Global hotkey Ctrl+Shift+N   (optional, when keyboard package is installed)
"""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Set

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from media.captions import transcribe_for_captions
from media.ffmpeg_engine import (
    RENDER_QUEUE,
    EditPlan,
    VALID_EFFECTS,
    VALID_TRANSITIONS,
    generate_viral_ass_subtitles,
)

BASE_DIR = Path(__file__).resolve().parent
OVERLAY_SCRIPT = BASE_DIR / "circle_overlay.py"
PHOTO_WORKER_SCRIPT = BASE_DIR / "media" / "photo_worker.py"
EXPORTS_DIR = BASE_DIR / "exports"
ALLOWLISTED_PROJECT_DIR = Path(os.getenv("NOVA_PROJECT_DIR", str(BASE_DIR.parent))).resolve()
PAIRING_TOKEN = os.getenv("NOVA_PAIRING_TOKEN") or secrets.token_urlsafe(24)

app = FastAPI(title="NOVA OS Companion Bridge", version="0.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Nova-Token"],
)

ws_clients: Set[WebSocket] = set()


def _verify_token(x_nova_token: str | None) -> None:
    if os.getenv("NOVA_REQUIRE_TOKEN", "0") == "1":
        if not x_nova_token or not secrets.compare_digest(x_nova_token.strip(), PAIRING_TOKEN):
            raise HTTPException(status_code=401, detail="Invalid companion pairing token")


async def _broadcast(payload: dict) -> None:
    dead = []
    for ws in list(ws_clients):
        try:
            await ws.send_json(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        ws_clients.discard(ws)


@app.get("/health")
async def health() -> dict:
    return {
        "ok": True,
        "service": "nova-companion-win",
        "allowlisted_dir_set": ALLOWLISTED_PROJECT_DIR.exists(),
    }


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    ws_clients.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_clients.discard(websocket)


@app.post("/vision/circle-capture")
async def circle_capture(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    proc = await asyncio.to_thread(
        subprocess.run,
        [sys.executable, str(OVERLAY_SCRIPT)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise HTTPException(status_code=500, detail=proc.stderr.strip()[:240] or "Overlay exited with error")
    try:
        result = json.loads(proc.stdout.strip() or '{"cancelled": true}')
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=500, detail=f"Invalid overlay output: {exc}") from exc

    if not result.get("cancelled"):
        await _broadcast({"type": "circle_capture", **result})
    return result


@app.get("/git/diff")
async def read_git_diff(x_nova_token: str | None = Header(default=None)) -> dict:
    """Strictly read-only git diff inside the allowlisted project folder."""
    _verify_token(x_nova_token)
    if not ALLOWLISTED_PROJECT_DIR.exists():
        raise HTTPException(status_code=404, detail="Allowlisted project directory not found.")
    proc = await asyncio.to_thread(
        subprocess.run,
        ["git", "-C", str(ALLOWLISTED_PROJECT_DIR), "diff"],
        capture_output=True,
        text=True,
        check=False,
    )
    diff_text = proc.stdout or ""
    return {
        "ok": proc.returncode == 0,
        "repo_name": ALLOWLISTED_PROJECT_DIR.name,
        "has_changes": bool(diff_text.strip()),
        "diff": diff_text[:30_000],
    }


class MediaRenderRequest(BaseModel):
    inputs: list[str]
    output_name: str = "nova-reel.mp4"
    transition: str = "smoothleft"
    transition_duration: float = 0.45
    clip_duration: float = 3.0
    effects: list[str] = []
    draft_480p: bool = True
    aspect_9_16: bool = True
    burn_captions: bool = False
    word_highlight: bool = True
    speed_factor: float = 1.25


class PhotoEditRequest(BaseModel):
    input_path: str
    output_name: str = "nova-photo-out.png"
    op: str = "remove_bg"


@app.get("/media/status")
async def media_status(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    return {
        **RENDER_QUEUE.status,
        "transitions": list(VALID_TRANSITIONS),
        "effects": list(VALID_EFFECTS),
    }


@app.post("/media/cancel")
async def media_cancel(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    return RENDER_QUEUE.cancel()


@app.post("/media/render")
async def media_render(
    req: MediaRenderRequest,
    x_nova_token: str | None = Header(default=None),
    x_groq_key: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = Path(req.output_name).name or "nova-reel.mp4"
    out_path = str(EXPORTS_DIR / safe_name)

    ass_path: str | None = None
    caption_backend: str | None = None
    if req.burn_captions and req.inputs:
        try:
            segs, caption_backend = await asyncio.to_thread(
                transcribe_for_captions,
                Path(req.inputs[0]),
                x_groq_key,
            )
            ass_file = EXPORTS_DIR / f"{Path(safe_name).stem}.ass"
            generate_viral_ass_subtitles(
                segs,
                ass_file,
                play_res_x=480 if (req.draft_480p and req.aspect_9_16) else 1080 if req.aspect_9_16 else 1920,
                play_res_y=854 if (req.draft_480p and req.aspect_9_16) else 1920 if req.aspect_9_16 else 1080,
                word_highlight=req.word_highlight,
            )
            ass_path = str(ass_file)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Caption transcription failed: {exc}") from exc

    plan = EditPlan(
        inputs=req.inputs,
        output_path=out_path,
        transition=req.transition,
        transition_duration=req.transition_duration,
        clip_duration=req.clip_duration,
        effects=[e for e in req.effects if e in VALID_EFFECTS],
        draft_480p=req.draft_480p,
        aspect_9_16=req.aspect_9_16,
        ass_subtitle_path=ass_path,
        speed_factor=req.speed_factor,
    )
    res = await asyncio.to_thread(RENDER_QUEUE.run_render, plan)
    if caption_backend:
        res["caption_backend"] = caption_backend
    await _broadcast({"type": "media_render_done", **res})
    return res


@app.post("/media/photo")
async def media_photo(
    req: PhotoEditRequest,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Runs rembg/Pillow in a short-lived isolated subprocess so 100% of RAM is freed on exit."""
    _verify_token(x_nova_token)
    if req.op not in ("remove_bg", "enhance", "reels_crop_9_16"):
        raise HTTPException(status_code=400, detail="Unsupported photo op.")
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = Path(req.output_name).name or "nova-photo-out.png"
    out_path = str(EXPORTS_DIR / safe_name)

    proc = await asyncio.to_thread(
        subprocess.run,
        [sys.executable, str(PHOTO_WORKER_SCRIPT), req.input_path, out_path, req.op],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        payload = json.loads((proc.stdout or "").strip() or "{}")
    except json.JSONDecodeError:
        payload = {"ok": False, "error": (proc.stderr or "Photo worker failed")[-240:]}
    if proc.returncode != 0 or not payload.get("ok"):
        raise HTTPException(status_code=500, detail=payload.get("error", "Photo worker failed"))
    return payload


def _register_global_hotkey() -> None:
    """Optional Ctrl+Shift+N global hotkey registration (non-fatal if package missing)."""
    try:
        import keyboard  # type: ignore

        def on_hotkey():
            subprocess.Popen([sys.executable, str(OVERLAY_SCRIPT)])

        keyboard.add_hotkey("ctrl+shift+n", on_hotkey)
    except Exception:
        pass


if __name__ == "__main__":
    import uvicorn

    _register_global_hotkey()
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="warning")
