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
import re
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Set
import time

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from media.captions import transcribe_for_captions
from media.ffmpeg_engine import (
    RENDER_QUEUE,
    EditPlan,
    VALID_EFFECTS,
    VALID_TRANSITIONS,
    generate_viral_ass_subtitles,
)
from adapter_generator import generate_and_register_adapter
from adapter_manager import AdapterManager, SkillDisabledError
from skill_evolution import (
    analyze_repo,
    approve_evolution_candidate,
    cherry_pick_skill,
    has_skill_backup,
    precheck_github_repo,
    prepare_evolution_candidate,
    rollback_evolution_skill,
)
from skill_manager import load_registry, record_plugin_audit
from skills.browser_automator import adapter as browser_automator
from skills.os_app_browser_router import adapter as os_app_browser_router
from skills.universal_file_finder import adapter as universal_file_finder

BASE_DIR = Path(__file__).resolve().parent
ADAPTER_MANAGER = AdapterManager(base_dir=BASE_DIR)
WEB_DIST_DIR = BASE_DIR.parent / "web" / "dist"
OVERLAY_SCRIPT = BASE_DIR / "circle_overlay.py"
PHOTO_WORKER_SCRIPT = BASE_DIR / "media" / "photo_worker.py"
EXPORTS_DIR = BASE_DIR / "exports"
ALLOWLISTED_PROJECT_DIR = Path(os.getenv("NOVA_PROJECT_DIR", str(BASE_DIR.parent))).resolve()
PAIRING_TOKEN = os.getenv("NOVA_PAIRING_TOKEN") or secrets.token_urlsafe(24)

UPSTREAM_PROVIDERS = {
    "freeai": "https://www.freeai.com/api",
    "nvidia": "https://integrate.api.nvidia.com",
    "groq": "https://api.groq.com/openai",
    "openrouter": "https://openrouter.ai/api",
}

app = FastAPI(title="NOVA OS Companion Bridge", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:8765",
        "http://localhost:8765",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Nova-Token", "X-Groq-Key"],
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


class EdgeTtsRequest(BaseModel):
    text: str
    voice: str = "en-IN-NeerjaNeural"
    rate: str = "+4%"


@app.api_route("/proxy/{provider}/{subpath:path}", methods=["GET", "POST", "OPTIONS"])
async def proxy_llm(provider: str, subpath: str, request: Request):
    """CORS-free unbuffered SSE proxy for FreeAI, NVIDIA NIM, Groq, and OpenRouter."""
    base = UPSTREAM_PROVIDERS.get(provider.lower())
    if not base:
        raise HTTPException(status_code=404, detail=f"Unknown provider: {provider}")

    import httpx  # type: ignore

    url = f"{base}/{subpath.lstrip('/')}"
    fwd_headers = {"Accept-Encoding": "identity"}
    auth = request.headers.get("authorization")
    if auth:
        fwd_headers["Authorization"] = auth
    ctype = request.headers.get("content-type")
    if ctype:
        fwd_headers["Content-Type"] = ctype

    body = await request.body() if request.method == "POST" else None
    client = httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=120.0))
    req_obj = client.build_request(request.method, url, headers=fwd_headers, content=body)
    resp = await client.send(req_obj, stream=True)

    async def stream_body():
        try:
            async for chunk in resp.aiter_raw():
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    out_headers = {}
    if "text/event-stream" in resp.headers.get("content-type", ""):
        out_headers["Cache-Control"] = "no-cache, no-transform"
        out_headers["X-Accel-Buffering"] = "no"

    return StreamingResponse(
        stream_body(),
        status_code=resp.status_code,
        media_type=resp.headers.get("content-type", "application/json"),
        headers=out_headers,
    )


@app.post("/tts/edge")
async def tts_edge(req: EdgeTtsRequest, x_nova_token: str | None = Header(default=None)):
    """Free Microsoft Neural TTS stream via edge-tts (graceful 501 if not installed)."""
    _verify_token(x_nova_token)
    try:
        import edge_tts  # type: ignore
    except ImportError:
        raise HTTPException(
            status_code=501,
            detail="edge-tts not installed. Run: pip install edge-tts",
        )

    communicate = edge_tts.Communicate(req.text.strip(), req.voice, rate=req.rate)

    async def audio_stream():
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                yield chunk["data"]

    return StreamingResponse(audio_stream(), media_type="audio/mpeg")


@app.get("/plugins/registry")
async def plugins_registry(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    return load_registry()


@app.post("/plugins/registry/record")
async def record_plugin_entry(
    entry: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Saves a read-only GitHub/.ZIP audit summary into plugins/skills_registry.json (Recorded Only)."""
    _verify_token(x_nova_token)
    try:
        saved = record_plugin_audit(entry)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "skill": saved}


# --- Modular Adapter Layer (On-Demand Lightweight Skills) ---
class SkillToggleRequest(BaseModel):
    name: str
    enabled: bool | None = None


class SkillRunRequest(BaseModel):
    name: str
    params: dict = {}


@app.get("/skills")
async def list_adapter_skills(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    items = []
    for s in ADAPTER_MANAGER.list_skills():
        entry = dict(s)
        entry["has_backup"] = has_skill_backup(BASE_DIR, str(entry.get("name") or ""))
        items.append(entry)
    return {"ok": True, "skills": items}


@app.post("/skills/toggle")
async def toggle_adapter_skill(
    req: SkillToggleRequest,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    try:
        updated = ADAPTER_MANAGER.toggle_skill(req.name, req.enabled)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"ok": True, "skill": updated}


@app.post("/skills/run")
async def run_adapter_skill(
    req: SkillRunRequest,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    try:
        result = await asyncio.to_thread(ADAPTER_MANAGER.run_skill, req.name, **req.params)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except SkillDisabledError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except TypeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid skill params: {exc}") from exc
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc
    return {"ok": True, "name": req.name, "result": result}


@app.post("/skills/generate-adapter")
async def generate_adapter_endpoint(
    spec: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Generates a safe lightweight skills/<slug>/adapter.py for a LOW-risk Recorded Only repo."""
    _verify_token(x_nova_token)
    try:
        res = await asyncio.to_thread(generate_and_register_adapter, ADAPTER_MANAGER, spec)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc
    return res


# --- Sprint A: Skill Evolution Engine (zero-exec scan + 10s sandbox + human approve + rollback) ---
def _extract_multipart_zip(body: bytes, content_type: str) -> tuple[bytes, str]:
    """Parses multipart/form-data upload via stdlib email parser (no python-multipart dep required)."""
    from email.parser import BytesParser

    raw_msg = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1") + body
    msg = BytesParser().parsebytes(raw_msg)
    for part in msg.walk():
        if part.get_content_maintype() == "multipart":
            continue
        filename = part.get_filename()
        if filename:
            return part.get_payload(decode=True) or b"", filename
    raise ValueError("No .zip file found in multipart upload.")


@app.post("/skills/evolution/precheck")
async def evolution_precheck(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """1-second lightweight GitHub REST metadata check (zero archive download)."""
    _verify_token(x_nova_token)
    github_url = str(payload.get("github_url") or "").strip()
    try:
        return await asyncio.to_thread(precheck_github_repo, github_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:200]) from exc


@app.post("/skills/evolution/cherry-pick")
async def evolution_cherry_pick(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Fetches a single target file, validates deps, generates adapter, and runs 10s sandbox test."""
    _verify_token(x_nova_token)
    github_url = str(payload.get("github_url") or "").strip()
    skill_name = str(payload.get("skill_name") or "").strip()
    target_file = str(payload.get("target_file") or "").strip()
    try:
        return await asyncio.to_thread(
            cherry_pick_skill,
            ADAPTER_MANAGER,
            github_url=github_url,
            skill_name=skill_name,
            target_file=target_file,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc


@app.post("/skills/evolution/analyze")
async def evolution_analyze(
    request: Request,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    ctype = (request.headers.get("content-type") or "").lower()
    try:
        if "multipart/form-data" in ctype:
            raw_body = await request.body()
            zip_bytes, filename = _extract_multipart_zip(raw_body, request.headers.get("content-type") or "")
            report = await asyncio.to_thread(
                analyze_repo,
                ADAPTER_MANAGER,
                zip_bytes=zip_bytes,
                zip_filename=filename,
            )
        else:
            payload = await request.json()
            github_url = str(payload.get("github_url") or "").strip()
            report = await asyncio.to_thread(analyze_repo, ADAPTER_MANAGER, github_url=github_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc
    return {"ok": True, "report": report}


@app.post("/skills/evolution/prepare")
async def evolution_prepare(
    spec: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    try:
        return await asyncio.to_thread(prepare_evolution_candidate, ADAPTER_MANAGER, spec)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc


@app.post("/skills/evolution/approve")
async def evolution_approve(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    slug = str(payload.get("slug") or payload.get("name") or "").strip()
    if not slug:
        raise HTTPException(status_code=400, detail="Missing skill slug.")
    try:
        return await asyncio.to_thread(approve_evolution_candidate, ADAPTER_MANAGER, slug)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc


@app.post("/skills/evolution/rollback")
async def evolution_rollback(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    _verify_token(x_nova_token)
    name = str(payload.get("name") or payload.get("slug") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Missing skill name.")
    try:
        return await asyncio.to_thread(rollback_evolution_skill, ADAPTER_MANAGER, name)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc


# --- Sprint B: Universal App, Multi-Browser Automation & All-Files Engine ---
_FILE_INTENT_RE = re.compile(
    r"\b(?:find(?:\s+and\s+open)?|locate|where\s+is|search\s+(?:my\s+)?(?:files?|folders?|pc|laptop|drives?)|book|pdf|clip|video|doc|docx|ppt|pptx|presentation|screenshot|file|folder)\b",
    re.I,
)
_APP_OPEN_RE = re.compile(
    r"\b(?:open|launch|start|go\s+to|visit|pannu|panni|pannunga)\b|\b(?:in|on|with|using)\s+(?:the\s+)?(?:google\s+chrome|opera\s+gx|microsoft\s+edge|mozilla\s+firefox|chrome|opera|edge|firefox|brave)\b",
    re.I,
)


def _is_skill_enabled(name: str) -> bool:
    entry = ADAPTER_MANAGER.get_skill(name)
    return bool(entry and entry.get("enabled", False))


@app.post("/skills/os/route")
async def os_route(
    payload: dict,
    request: Request,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Natural command router dispatching to Sprint B modular skills (respects ON/OFF toggles)."""
    _verify_token(x_nova_token)
    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="prompt is required.")
    dry_run = bool(payload.get("dry_run", False))
    ua = str(payload.get("user_agent") or request.headers.get("user-agent") or "")
    client_platform = str(payload.get("client_platform") or "").strip().lower()
    if not client_platform:
        client_platform = "android" if "android" in ua.lower() else "windows"

    outbound = browser_automator.parse_outbound_intent(prompt)
    if outbound is not None or re.search(r"\b(summarize\s+page|read\s+page|check\s+notifications)\b", prompt, re.I):
        if not _is_skill_enabled("browser_automator"):
            raise HTTPException(status_code=409, detail="Skill 'browser_automator' is disabled.")
        result = await asyncio.to_thread(browser_automator.run, prompt, "", dry_run)
        return {"ok": True, "handled": True, "routed_to": "browser_automator", "result": result}

    if _FILE_INTENT_RE.search(prompt) and not re.search(r"\b(youtube|instagram|google|github|reddit|spotify|whatsapp|chrome|opera|edge|firefox|brave)\b", prompt, re.I):
        if not _is_skill_enabled("universal_file_finder"):
            raise HTTPException(status_code=409, detail="Skill 'universal_file_finder' is disabled.")
        result = await asyncio.to_thread(universal_file_finder.run, prompt, dry_run)
        return {"ok": True, "handled": bool(result.get("ok") or result.get("status") in ("awaiting_confirmation", "multiple_matches")), "routed_to": "universal_file_finder", "result": result}

    if _APP_OPEN_RE.search(prompt):
        if not _is_skill_enabled("os_app_browser_router"):
            raise HTTPException(status_code=409, detail="Skill 'os_app_browser_router' is disabled.")
        result = await asyncio.to_thread(os_app_browser_router.run, prompt, client_platform, dry_run)
        return {"ok": True, "handled": bool(result.get("ok")), "routed_to": "os_app_browser_router", "result": result}

    return {"ok": False, "handled": False, "routed_to": None, "result": {"status": "unmatched", "message": "No Sprint B OS command matched."}}


@app.post("/skills/action/confirm")
async def confirm_pending_action(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Confirms a pending 2-step browser action or executable file launch."""
    _verify_token(x_nova_token)
    action_id = str(payload.get("action_id") or "").strip()
    if not action_id:
        raise HTTPException(status_code=400, detail="action_id is required.")
    dry_run = bool(payload.get("dry_run", False))
    try:
        if action_id.startswith("exec_"):
            return await asyncio.to_thread(universal_file_finder.confirm_executable_open, action_id, dry_run)
        return await asyncio.to_thread(browser_automator.confirm_action, action_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)[:240]) from exc


@app.post("/skills/action/cancel")
async def cancel_pending_action(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Cancels a pending 2-step browser action or executable file launch safely."""
    _verify_token(x_nova_token)
    action_id = str(payload.get("action_id") or "").strip()
    if not action_id:
        raise HTTPException(status_code=400, detail="action_id is required.")
    try:
        if action_id.startswith("exec_"):
            return await asyncio.to_thread(universal_file_finder.cancel_executable_open, action_id)
        return await asyncio.to_thread(browser_automator.cancel_action, action_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/skills/files/reindex")
async def reindex_apps_and_files(
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Triggers lightweight non-blocking background refresh of apps_cache.json and file_index.db."""
    _verify_token(x_nova_token)
    file_status = universal_file_finder.start_background_reindex()
    import threading

    threading.Thread(target=os_app_browser_router.refresh_apps_cache, daemon=True).start()
    return {"ok": True, "files": file_status, "apps": "refresh_started"}


@app.post("/skills/files/open")
async def open_selected_file(
    payload: dict,
    x_nova_token: str | None = Header(default=None),
) -> dict:
    """Opens a user-selected match from universal_file_finder (still gates executables)."""
    _verify_token(x_nova_token)
    path_str = str(payload.get("path") or "").strip()
    if not path_str:
        raise HTTPException(status_code=400, detail="path is required.")
    dry_run = bool(payload.get("dry_run", False))
    return await asyncio.to_thread(universal_file_finder.open_file_safely, path_str, dry_run)


# --- Sprint 5: Long-Term Memory JSON Sync & 60s One-Time Encrypted Sync ---
MEMORY_FILE = BASE_DIR / "memory.json"
_SYNC_SLOTS: dict[str, dict] = {}


class MemorySyncBody(BaseModel):
    items: list[dict]


class SyncStageBody(BaseModel):
    envelope: dict
    ttl_seconds: int = 60


@app.get("/memory")
async def get_memory(x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    if not MEMORY_FILE.exists():
        return {"items": []}
    try:
        return json.loads(MEMORY_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {"items": []}


@app.post("/memory")
async def save_memory(body: MemorySyncBody, x_nova_token: str | None = Header(default=None)) -> dict:
    _verify_token(x_nova_token)
    MEMORY_FILE.write_text(json.dumps({"items": body.items}, indent=2), encoding="utf-8")
    return {"ok": True, "count": len(body.items)}


@app.post("/sync/stage")
async def sync_stage(body: SyncStageBody, x_nova_token: str | None = Header(default=None)) -> dict:
    """Stages an AES-GCM encrypted .nova-sync envelope in RAM for 60s, protected by a 6-digit PIN."""
    _verify_token(x_nova_token)
    now = time.time()
    for k in [k for k, v in _SYNC_SLOTS.items() if v["expires_at"] < now]:
        _SYNC_SLOTS.pop(k, None)

    token = secrets.token_urlsafe(12)
    pin = f"{secrets.randbelow(900000) + 100000}"
    ttl = max(15, min(120, int(body.ttl_seconds)))
    _SYNC_SLOTS[token] = {"pin": pin, "envelope": body.envelope, "expires_at": now + ttl}
    return {
        "ok": True,
        "token": token,
        "pin": pin,
        "expires_in_sec": ttl,
        "pull_path": f"/sync/pull?token={token}&pin={pin}",
    }


@app.get("/sync/pull")
async def sync_pull(token: str, pin: str) -> dict:
    """One-time pull: wipes the staged encrypted envelope immediately upon successful read."""
    slot = _SYNC_SLOTS.get(token)
    if not slot or slot["expires_at"] < time.time():
        _SYNC_SLOTS.pop(token, None)
        raise HTTPException(status_code=404, detail="Sync link expired or already used.")
    if not secrets.compare_digest(pin.strip(), slot["pin"]):
        raise HTTPException(status_code=401, detail="Invalid sync PIN.")
    _SYNC_SLOTS.pop(token, None)
    return {"ok": True, "envelope": slot["envelope"]}


# Mount built production PWA bundle (`web/dist`) directly so laptop users never need `npm run dev`.
if WEB_DIST_DIR.exists():
    assets_dir = WEB_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="nova-assets")
    icons_dir = WEB_DIST_DIR / "icons"
    if icons_dir.exists():
        app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="nova-icons")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith(("proxy/", "tts/", "plugins/", "skills/", "vision/", "git/", "media/", "memory", "sync/", "ws", "health")) or full_path == "skills":
            raise HTTPException(status_code=404, detail="API route not found")
        candidate = (WEB_DIST_DIR / full_path).resolve()
        if full_path and str(candidate).startswith(str(WEB_DIST_DIR.resolve())) and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(WEB_DIST_DIR / "index.html"))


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
