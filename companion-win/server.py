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

BASE_DIR = Path(__file__).resolve().parent
OVERLAY_SCRIPT = BASE_DIR / "circle_overlay.py"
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
