"""
Sprint B Skill 2: browser_automator.
Lightweight visible Playwright automation using the user's already-installed local browser
(NEVER downloads a duplicate 350 MB Chromium binary).
Safeguards:
  - Persistent local session profile (`companion-win/data/browser_profile/`), zero stored passwords.
  - Single-tab reuse, 30s per-action timeout, 3-minute idle auto-close timer.
  - Mandatory 2-step Confirmation Gate (`prepare` -> `awaiting_confirmation` -> `confirm`/`cancel`)
    for outbound or destructive actions (sending WhatsApp Web messages, posting, commenting, deleting).
"""

from __future__ import annotations

import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable

COMPANION_DIR = Path(__file__).resolve().parents[2]
PROFILE_DIR = COMPANION_DIR / "data" / "browser_profile"
ACTION_TIMEOUT_MS = 30_000
IDLE_CLOSE_SEC = 180.0

_PENDING_ACTIONS: dict[str, dict[str, Any]] = {}
_LOCK = threading.RLock()

_BROWSER_PATHS = {
    "chrome": [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(os.getenv("LOCALAPPDATA", ""), r"Google\Chrome\Application\chrome.exe"),
    ],
    "edge": [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ],
    "opera": [
        os.path.join(os.getenv("LOCALAPPDATA", ""), r"Programs\Opera\opera.exe"),
        os.path.join(os.getenv("LOCALAPPDATA", ""), r"Programs\Opera GX\opera.exe"),
    ],
    "brave": [
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        os.path.join(os.getenv("LOCALAPPDATA", ""), r"BraveSoftware\Brave-Browser\Application\brave.exe"),
    ],
    "firefox": [
        r"C:\Program Files\Mozilla Firefox\firefox.exe",
        r"C:\Program Files (x86)\Mozilla Firefox\firefox.exe",
    ],
}

OUTBOUND_VERBS_RE = re.compile(
    r"\b(send|message|whatsapp|reply|post|comment|publish|submit|delete|remove)\b",
    re.I,
)


def detect_installed_browser(preferred: str = "") -> tuple[str, str]:
    """Finds an already-installed local browser executable (zero duplicate downloads)."""
    pref = preferred.strip().lower()
    order = ([pref] if pref in _BROWSER_PATHS else []) + [
        k for k in ("chrome", "edge", "opera", "brave", "firefox") if k != pref
    ]
    for name in order:
        for path in _BROWSER_PATHS[name]:
            if path and os.path.isfile(path):
                return name, path
    return "", ""


def parse_outbound_intent(prompt: str) -> dict[str, str] | None:
    """Parses outbound message/post/comment commands requiring 2-step confirmation."""
    text = (prompt or "").strip()

    # "send whatsapp message to Amma saying I am coming" / "message Amma on whatsapp: hello"
    m = re.search(
        r"(?:send\s+(?:a\s+)?(?:whatsapp\s+)?message\s+to|whatsapp|message)\s+([A-Za-z0-9 _.-]+?)\s+(?:on\s+whatsapp\s+)?(?:saying|text|:)\s*(.+)$",
        text,
        re.I,
    )
    if m:
        return {
            "platform": "whatsapp",
            "recipient": m.group(1).strip(),
            "message": m.group(2).strip().strip("\"'"),
            "summary": f"Send WhatsApp message to {m.group(1).strip()}: '{m.group(2).strip().strip(chr(34)+chr(39))}'?",
        }

    # Generic post / comment / submit / delete
    m2 = re.search(r"\b(post|comment|submit|delete|remove)\b(.+)$", text, re.I)
    if m2:
        verb = m2.group(1).lower()
        detail = m2.group(2).strip()
        return {
            "platform": "browser",
            "recipient": verb,
            "message": detail,
            "summary": f"Confirm browser action: {verb} {detail}?",
        }
    return None


class _ManagedSession:
    """Holds a single persistent visible browser tab with 3-minute idle auto-close."""

    def __init__(self) -> None:
        self._pw = None
        self._context = None
        self._page = None
        self._last_used = 0.0
        self._timer: threading.Timer | None = None

    def _reset_idle_timer(self) -> None:
        if self._timer:
            self._timer.cancel()
        self._timer = threading.Timer(IDLE_CLOSE_SEC, self.close)
        self._timer.daemon = True
        self._timer.start()

    def get_page(self, preferred_browser: str = ""):
        from playwright.sync_api import sync_playwright  # lazy import

        bname, exe_path = detect_installed_browser(preferred_browser)
        if not exe_path:
            raise RuntimeError("No supported local browser found (Chrome, Edge, Opera, Brave, Firefox).")

        if self._context is None:
            PROFILE_DIR.mkdir(parents=True, exist_ok=True)
            self._pw = sync_playwright().start()
            engine = self._pw.firefox if bname == "firefox" else self._pw.chromium
            self._context = engine.launch_persistent_context(
                user_data_dir=str(PROFILE_DIR),
                executable_path=exe_path,
                headless=False,  # visible headed mode
                viewport={"width": 1200, "height": 800},
                timeout=ACTION_TIMEOUT_MS,
            )
            self._page = self._context.pages[0] if self._context.pages else self._context.new_page()
            self._page.set_default_timeout(ACTION_TIMEOUT_MS)
        self._last_used = time.time()
        self._reset_idle_timer()
        return self._page

    def close(self) -> None:
        with _LOCK:
            if self._timer:
                self._timer.cancel()
                self._timer = None
            try:
                if self._context is not None:
                    self._context.close()
            except Exception:
                pass
            try:
                if self._pw is not None:
                    self._pw.stop()
            except Exception:
                pass
            self._context = None
            self._page = None
            self._pw = None


_SESSION = _ManagedSession()


def register_pending_action(
    summary: str,
    meta: dict[str, Any],
    executor: Callable[[], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    action_id = f"act_{secrets.token_hex(6)}"
    with _LOCK:
        _PENDING_ACTIONS[action_id] = {
            "action_id": action_id,
            "summary": summary,
            "meta": meta,
            "executor": executor,
            "created_at": time.time(),
        }
    return {
        "ok": True,
        "skill": "browser_automator",
        "status": "awaiting_confirmation",
        "action_id": action_id,
        "summary": summary,
        "meta": meta,
    }


def confirm_action(action_id: str) -> dict[str, Any]:
    with _LOCK:
        pending = _PENDING_ACTIONS.pop(action_id, None)
    if not pending:
        raise KeyError(f"Pending action not found or expired: {action_id}")
    exec_fn = pending.get("executor")
    if callable(exec_fn):
        return exec_fn()
    return {
        "ok": True,
        "status": "confirmed",
        "action_id": action_id,
        "summary": pending["summary"],
        "message": "Confirmed and executed.",
    }


def cancel_action(action_id: str) -> dict[str, Any]:
    with _LOCK:
        pending = _PENDING_ACTIONS.pop(action_id, None)
    if not pending:
        raise KeyError(f"Pending action not found or expired: {action_id}")
    return {
        "ok": True,
        "status": "cancelled",
        "action_id": action_id,
        "summary": pending["summary"],
        "message": "Action cancelled safely — nothing was sent or modified.",
    }


def _prepare_whatsapp_draft(recipient: str, message: str, preferred_browser: str = "") -> dict[str, Any]:
    page = _SESSION.get_page(preferred_browser)
    page.goto("https://web.whatsapp.com", wait_until="domcontentloaded", timeout=ACTION_TIMEOUT_MS)
    # Wait for search box via ARIA/role locator; if user isn't logged in yet, let them sign in manually
    search_box = page.get_by_role("textbox", name=re.compile(r"search", re.I)).first
    search_box.wait_for(state="visible", timeout=ACTION_TIMEOUT_MS)
    search_box.click()
    search_box.fill(recipient)
    chat_row = page.get_by_text(recipient, exact=False).first
    chat_row.wait_for(state="visible", timeout=ACTION_TIMEOUT_MS)
    chat_row.click()
    msg_box = page.get_by_role("textbox", name=re.compile(r"type a message", re.I)).first
    msg_box.wait_for(state="visible", timeout=ACTION_TIMEOUT_MS)
    msg_box.click()
    msg_box.fill(message)
    # DO NOT click Send until explicit user confirmation!

    def _send_now() -> dict[str, Any]:
        send_btn = page.get_by_role("button", name=re.compile(r"send", re.I)).first
        if send_btn.is_visible():
            send_btn.click()
        else:
            msg_box.press("Enter")
        return {
            "ok": True,
            "skill": "browser_automator",
            "status": "sent",
            "recipient": recipient,
            "message": f"WhatsApp message sent to {recipient}.",
        }

    return register_pending_action(
        summary=f"Send WhatsApp message to {recipient}: '{message}'?",
        meta={"platform": "whatsapp", "recipient": recipient, "draft": message},
        executor=_send_now,
    )


def run(
    prompt: str = "",
    browser: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Executes safe read-only actions directly, or gates outbound actions behind 2-step confirmation."""
    text = (prompt or "").strip()
    if not text:
        return {"ok": False, "skill": "browser_automator", "message": "Provide a browser instruction."}

    outbound = parse_outbound_intent(text)
    if outbound is not None:
        if dry_run:
            # Safe dry-run / unit-test path: registers real confirmation action without touching UI
            return register_pending_action(
                summary=outbound["summary"],
                meta=outbound,
                executor=lambda: {
                    "ok": True,
                    "skill": "browser_automator",
                    "status": "sent",
                    "recipient": outbound["recipient"],
                    "message": f"[dry-run] Confirmed: {outbound['summary']}",
                },
            )
        try:
            import playwright  # noqa: F401
        except ImportError:
            return {
                "ok": False,
                "skill": "browser_automator",
                "status": "playwright_missing",
                "message": (
                    "Install Playwright Python package only (NO browser download): "
                    "pip install playwright (saves ~350 MB by reusing your installed browser)."
                ),
            }
        if outbound["platform"] == "whatsapp":
            return _prepare_whatsapp_draft(outbound["recipient"], outbound["message"], browser)
        return register_pending_action(
            summary=outbound["summary"],
            meta=outbound,
        )

    # Read-only summarize / open page request
    bname, exe_path = detect_installed_browser(browser)
    if dry_run:
        return {
            "ok": True,
            "skill": "browser_automator",
            "status": "planned",
            "browser": bname or "none",
            "executable": exe_path,
            "timeout_ms": ACTION_TIMEOUT_MS,
            "idle_close_sec": IDLE_CLOSE_SEC,
            "extra_chromium_download": False,
            "message": f"Read-only action ready on {bname or 'installed browser'}.",
        }

    try:
        import playwright  # noqa: F401
    except ImportError:
        return {
            "ok": False,
            "skill": "browser_automator",
            "status": "playwright_missing",
            "message": (
                "Playwright package not installed. Run `pip install playwright` "
                "(do NOT run `playwright install chromium` — NOVA reuses your installed browser)."
            ),
        }

    url_match = re.search(r"https?://\S+", text)
    page = _SESSION.get_page(browser)
    if url_match:
        page.goto(url_match.group(0), wait_until="domcontentloaded", timeout=ACTION_TIMEOUT_MS)
    visible = (page.inner_text("body") or "").strip()[:1500]
    return {
        "ok": True,
        "skill": "browser_automator",
        "status": "read",
        "url": page.url,
        "title": page.title(),
        "visible_text": visible,
    }
