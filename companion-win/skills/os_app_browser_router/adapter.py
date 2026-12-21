"""
Sprint B Skill 1: os_app_browser_router.
Discovers all installed Windows apps (Start Menu shortcuts + UWP Get-StartApps) and browsers
(Chrome, Opera, Opera GX, Edge, Firefox, Brave), caches to `companion-win/data/apps_cache.json`,
and launches apps/sites/searches in < 0.5s (zero Playwright RAM overhead).
Returns clean mobile deep links when called from Android.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import shutil
import subprocess
import time
import urllib.parse
import webbrowser
from pathlib import Path
from typing import Any

COMPANION_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = COMPANION_DIR / "data"
CACHE_PATH = DATA_DIR / "apps_cache.json"
CACHE_TTL_SEC = 6 * 3600  # 6 hours

SITE_URLS = {
    "youtube": "https://www.youtube.com",
    "yt": "https://www.youtube.com",
    "instagram": "https://www.instagram.com",
    "insta": "https://www.instagram.com",
    "whatsapp": "https://web.whatsapp.com",
    "google": "https://www.google.com",
    "github": "https://github.com",
    "gmail": "https://mail.google.com",
    "spotify": "https://open.spotify.com",
    "reddit": "https://www.reddit.com",
    "twitter": "https://x.com",
    "x": "https://x.com",
    "chatgpt": "https://chatgpt.com",
    "netflix": "https://www.netflix.com",
    "linkedin": "https://www.linkedin.com",
    "maps": "https://maps.google.com",
    "drive": "https://drive.google.com",
}

SITE_SEARCH_URLS = {
    "youtube": "https://www.youtube.com/results?search_query={q}",
    "yt": "https://www.youtube.com/results?search_query={q}",
    "google": "https://www.google.com/search?q={q}",
    "github": "https://github.com/search?q={q}",
    "spotify": "https://open.spotify.com/search/{q}",
    "reddit": "https://www.reddit.com/search/?q={q}",
    "maps": "https://www.google.com/maps/search/{q}",
    "wikipedia": "https://en.wikipedia.org/wiki/Special:Search?search={q}",
}

ANDROID_DEEP_LINKS = {
    "instagram": "instagram://app",
    "whatsapp": "https://wa.me/",
    "spotify": "spotify://",
}

BROWSER_ALIASES = {
    "chrome": "chrome",
    "google chrome": "chrome",
    "opera": "opera",
    "opera gx": "operagx",
    "operagx": "operagx",
    "edge": "edge",
    "microsoft edge": "edge",
    "msedge": "edge",
    "firefox": "firefox",
    "mozilla firefox": "firefox",
    "brave": "brave",
}


def _browser_candidate_paths() -> dict[str, list[str]]:
    local = os.getenv("LOCALAPPDATA", "")
    pf = os.getenv("PROGRAMFILES", r"C:\Program Files")
    pf86 = os.getenv("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
    return {
        "chrome": [
            os.path.join(pf, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(pf86, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
        ],
        "edge": [
            os.path.join(pf86, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(pf, r"Microsoft\Edge\Application\msedge.exe"),
        ],
        "opera": [
            os.path.join(local, r"Programs\Opera\opera.exe"),
            os.path.join(local, r"Programs\Opera\launcher.exe"),
            os.path.join(pf, r"Opera\opera.exe"),
        ],
        "operagx": [
            os.path.join(local, r"Programs\Opera GX\opera.exe"),
            os.path.join(local, r"Programs\Opera GX\launcher.exe"),
        ],
        "firefox": [
            os.path.join(pf, r"Mozilla Firefox\firefox.exe"),
            os.path.join(pf86, r"Mozilla Firefox\firefox.exe"),
        ],
        "brave": [
            os.path.join(pf, r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            os.path.join(local, r"BraveSoftware\Brave-Browser\Application\brave.exe"),
        ],
    }


def detect_browsers() -> dict[str, str]:
    """Detects installed Windows browsers and returns {canonical_name: exe_path}."""
    found: dict[str, str] = {}
    for name, paths in _browser_candidate_paths().items():
        for p in paths:
            if p and os.path.isfile(p):
                found[name] = p
                break
        if name not in found:
            which_hit = shutil.which(name) or (shutil.which("msedge") if name == "edge" else None)
            if which_hit:
                found[name] = which_hit
    return found


def _scan_start_menu_shortcuts() -> list[dict[str, str]]:
    apps: list[dict[str, str]] = []
    roots = [
        Path(os.getenv("APPDATA", "")) / r"Microsoft\Windows\Start Menu\Programs",
        Path(os.getenv("PROGRAMDATA", "")) / r"Microsoft\Windows\Start Menu\Programs",
    ]
    seen: set[str] = set()
    for root in roots:
        if not root.exists():
            continue
        for lnk in root.rglob("*.lnk"):
            clean_name = lnk.stem.strip()
            low = clean_name.lower()
            if not clean_name or low in seen or any(skip in low for skip in ("uninstall", "readme", "help", "documentation")):
                continue
            seen.add(low)
            apps.append({"name": clean_name, "type": "lnk", "target": str(lnk)})
    return apps


def _scan_uwp_apps() -> list[dict[str, str]]:
    """Queries UWP/Microsoft Store apps via lightweight PowerShell Get-StartApps."""
    if os.name != "nt":
        return []
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "Get-StartApps | ConvertTo-Json -Compress"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return []
        data = json.loads(proc.stdout.strip())
        rows = data if isinstance(data, list) else [data]
        out: list[dict[str, str]] = []
        for row in rows:
            name = str(row.get("Name") or "").strip()
            app_id = str(row.get("AppID") or "").strip()
            if name and app_id:
                out.append({"name": name, "type": "uwp", "target": app_id})
        return out
    except Exception:
        return []


def refresh_apps_cache() -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    browsers = detect_browsers()
    combined: dict[str, dict[str, str]] = {}
    for entry in _scan_start_menu_shortcuts() + _scan_uwp_apps():
        key = entry["name"].lower()
        if key not in combined:
            combined[key] = entry
    cache = {
        "updated_at": time.time(),
        "browsers": browsers,
        "apps": list(combined.values()),
    }
    CACHE_PATH.write_text(json.dumps(cache, indent=2), encoding="utf-8")
    return cache


def load_apps_cache(force_refresh: bool = False) -> dict[str, Any]:
    if not force_refresh and CACHE_PATH.is_file():
        try:
            cache = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
            if time.time() - float(cache.get("updated_at") or 0) < CACHE_TTL_SEC:
                return cache
        except Exception:
            pass
    return refresh_apps_cache()


def _match_app(query: str, apps: list[dict[str, str]]) -> dict[str, str] | None:
    q = query.strip().lower()
    if not q:
        return None
    alias_map = {
        "vs code": "visual studio code",
        "vscode": "visual studio code",
        "code": "visual studio code",
        "wa": "whatsapp",
        "calc": "calculator",
        "cmd": "command prompt",
    }
    q = alias_map.get(q, q)
    # 1. Exact or substring match
    for a in apps:
        if a["name"].lower() == q:
            return a
    substr_hits = [a for a in apps if q in a["name"].lower()]
    if substr_hits:
        return sorted(substr_hits, key=lambda x: len(x["name"]))[0]
    # 2. Fuzzy match
    names = [a["name"].lower() for a in apps]
    close = difflib.get_close_matches(q, names, n=1, cutoff=0.58)
    if close:
        for a in apps:
            if a["name"].lower() == close[0]:
                return a
    return None


def _build_url(site_or_url: str, search_query: str = "", android: bool = False) -> str | None:
    s = site_or_url.strip().lower()
    if re.match(r"^https?://", s):
        return site_or_url.strip()
    if re.match(r"^[a-z0-9-]+\.[a-z]{2,}(/.*)?$", s):
        return f"https://{site_or_url.strip()}"
    if search_query:
        tmpl = SITE_SEARCH_URLS.get(s) or SITE_SEARCH_URLS["google"]
        return tmpl.format(q=urllib.parse.quote_plus(search_query.strip()))
    if android and s in ANDROID_DEEP_LINKS:
        return ANDROID_DEEP_LINKS[s]
    return SITE_URLS.get(s)


def _clean_entity(raw: str) -> str:
    s = raw.strip().lower()
    s = re.sub(r"^(?:the|a|an|my)\s+", "", s)
    s = re.sub(r"\s+(?:please|pls|now|for\s+me|bro|machan|da|pa)$", "", s)
    return s.strip(" .,?!\"'")


def _normalize_browser_name(raw: str) -> str:
    return BROWSER_ALIASES.get(_clean_entity(raw), "")


def parse_route_intent(prompt: str) -> dict[str, str]:
    """
    Parses natural, casual, multi-clause, and Tanglish open/search requests into
    {browser, target, search_query}.
    Examples:
      - "can u open the chrome and open youtube"
      - "open chrome and go to youtube"
      - "chrome la youtube open pannu"
      - "opera la youtube open panni lofi beats search pannu"
      - "open youtube in opera and search lofi beats"
    """
    text = (prompt or "").strip()
    lower = text.lower().strip(" ?!.")
    # Strip polite/casual prefixes
    lower = re.sub(
        r"^(?:(?:hey|hi|ok|yo)\s+nova[,!\s]+|nova[,!\s]+)?(?:can|could|would|will)\s+(?:u|you)\s+(?:please\s+|pls\s+)?",
        "",
        lower,
    )
    lower = re.sub(r"^(?:please|pls|kindly|bro|machan|hey)\s+", "", lower)
    lower = re.sub(r"\s+(?:for\s+me|please|pls|right\s+now|now)$", "", lower).strip(" .,?!")

    browser_pat = r"(?:the\s+)?(google chrome|opera gx|microsoft edge|mozilla firefox|chrome|opera|operagx|edge|msedge|firefox|brave)"

    # Tanglish 1: "<browser> la <site> open panni <query> search pannu"
    mt1 = re.search(
        rf"{browser_pat}\s+(?:la|le|lo)\s+(.+?)\s+(?:open\s+panni|open\s+pannitu|poi|la)\s+(.+?)\s+search\s+pann(?:u|unga|a)?$",
        lower,
    )
    if mt1:
        return {
            "browser": _normalize_browser_name(mt1.group(1)),
            "target": _clean_entity(mt1.group(2)),
            "search_query": mt1.group(3).strip(),
        }

    # Tanglish 2: "<browser> la <site> open pannu"
    mt2 = re.search(rf"{browser_pat}\s+(?:la|le|lo)\s+(.+?)\s+open\s+pann(?:u|unga|a)?$", lower)
    if mt2:
        return {
            "browser": _normalize_browser_name(mt2.group(1)),
            "target": _clean_entity(mt2.group(2)),
            "search_query": "",
        }

    # Tanglish 3: "<site> la <query> search pannu"
    mt3 = re.search(r"(.+?)\s+(?:la|le|lo)\s+(.+?)\s+(?:search|thedu|play)\s+pann(?:u|unga|a)?$", lower)
    if mt3:
        return {
            "browser": "",
            "target": _clean_entity(mt3.group(1)),
            "search_query": mt3.group(2).strip(),
        }

    # Tanglish 4: "<app/site/browser> open pannu"
    mt4 = re.search(r"^(.+?)\s+open\s+pann(?:u|unga|a)?$", lower)
    if mt4:
        tgt = _clean_entity(mt4.group(1))
        b = _normalize_browser_name(tgt)
        return {"browser": b, "target": "" if b else tgt, "search_query": ""}

    # Multi-clause: "open (the) chrome and (open|go to|visit|launch) youtube [and search <q>]"
    mc = re.search(
        rf"(?:open|launch|start|use)\s+{browser_pat}\s*(?:,|and|then|&)\s*(?:open|launch|go\s+to|visit|load|browse)?\s*(.+?)(?:\s+(?:and\s+)?search(?:\s+for)?\s+(.+))?$",
        lower,
    )
    if mc:
        return {
            "browser": _normalize_browser_name(mc.group(1)),
            "target": _clean_entity(mc.group(2)),
            "search_query": (mc.group(3) or "").strip(),
        }

    # Standard: "open <site> in/on/with/using (the) <browser> [and search <query>]"
    m = re.search(
        rf"(?:open|launch|start|go\s+to|visit)\s+(.+?)\s+(?:in|on|with|using)\s+{browser_pat}(?:\s+(?:and\s+)?search(?:\s+for)?\s+(.+))?$",
        lower,
    )
    if m:
        return {
            "browser": _normalize_browser_name(m.group(2)),
            "target": _clean_entity(m.group(1)),
            "search_query": (m.group(3) or "").strip(),
        }

    # Pattern: "search <query> on/in <site> [in (the) <browser>]"
    m2 = re.search(
        rf"search(?:\s+for)?\s+(.+?)\s+(?:on|in)\s+([a-z0-9.-]+)(?:\s+(?:in|with|using)\s+{browser_pat})?$",
        lower,
    )
    if m2:
        return {
            "browser": _normalize_browser_name(m2.group(3) or ""),
            "target": _clean_entity(m2.group(2)),
            "search_query": m2.group(1).strip(),
        }

    # Pattern: "open <app/site> and search <query>"
    m3 = re.search(r"(?:open|launch|start)\s+(.+?)\s+(?:and\s+)?search(?:\s+for)?\s+(.+)$", lower)
    if m3:
        return {
            "browser": "",
            "target": _clean_entity(m3.group(1)),
            "search_query": m3.group(2).strip(),
        }

    # Simple pattern: "open (the) <app/site/browser>"
    m4 = re.search(r"(?:open|launch|start|run|go\s+to|visit)\s+(.+)$", lower)
    if m4:
        tgt = _clean_entity(m4.group(1))
        b = _normalize_browser_name(tgt)
        return {"browser": b, "target": "" if b else tgt, "search_query": ""}

    return {"browser": "", "target": _clean_entity(lower), "search_query": ""}


def _launch_browser(exe_path: str | None, url: str | None) -> str:
    if exe_path:
        args = [exe_path] + ([url] if url else [])
        subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return exe_path
    if url:
        webbrowser.open(url)
    return "default_system_browser"


def run(
    prompt: str = "",
    client_platform: str = "windows",
    dry_run: bool = False,
    refresh_cache: bool = False,
) -> dict[str, Any]:
    """Routes natural open/search requests to installed Windows apps, browsers, or Android deep links."""
    cache = load_apps_cache(force_refresh=refresh_cache)
    browsers: dict[str, str] = cache.get("browsers") or detect_browsers()
    apps: list[dict[str, str]] = cache.get("apps") or []

    parsed = parse_route_intent(prompt)
    req_browser = parsed["browser"]
    target = parsed["target"]
    search_query = parsed["search_query"]

    is_android = client_platform.strip().lower() == "android"
    url = _build_url(target, search_query=search_query, android=is_android) if target else None

    if is_android:
        deep_url = url or f"https://www.google.com/search?q={urllib.parse.quote_plus(prompt.strip())}"
        return {
            "ok": True,
            "skill": "os_app_browser_router",
            "platform": "android",
            "status": "deep_link",
            "url": deep_url,
            "browser": req_browser or "android_default",
            "message": f"Open on phone: {deep_url}",
        }

    # Case 1: Explicit browser requested (with or without site/search URL)
    if req_browser or (url and not _match_app(target, apps)):
        chosen_key = req_browser if req_browser in browsers else (req_browser or next(iter(browsers), ""))
        exe = browsers.get(req_browser) if req_browser else (browsers.get(chosen_key) if chosen_key else None)
        if not dry_run:
            used = _launch_browser(exe, url)
        else:
            used = exe or "default_system_browser"
        return {
            "ok": True,
            "skill": "os_app_browser_router",
            "status": "planned" if dry_run else "launched",
            "mode": "browser",
            "requested_browser": req_browser or "default",
            "resolved_browser": used,
            "available_browsers": sorted(browsers.keys()),
            "url": url,
            "message": f"Opening {url or req_browser} in {req_browser or 'default browser'}.",
        }

    # Case 2: Installed Windows desktop / UWP app
    app_match = _match_app(target, apps)
    if app_match:
        if not dry_run:
            if app_match["type"] == "uwp":
                subprocess.Popen(
                    ["explorer.exe", f"shell:AppsFolder\\{app_match['target']}"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            elif hasattr(os, "startfile"):
                os.startfile(app_match["target"])
        return {
            "ok": True,
            "skill": "os_app_browser_router",
            "status": "planned" if dry_run else "launched",
            "mode": "app",
            "app_name": app_match["name"],
            "app_type": app_match["type"],
            "target": app_match["target"],
            "message": f"Opening {app_match['name']}.",
        }

    # Fallback: search web URL if nothing matched
    if url:
        used = _launch_browser(None, url) if not dry_run else "default_system_browser"
        return {
            "ok": True,
            "skill": "os_app_browser_router",
            "status": "planned" if dry_run else "launched",
            "mode": "browser",
            "resolved_browser": used,
            "url": url,
            "message": f"Opening {url}.",
        }

    return {
        "ok": False,
        "skill": "os_app_browser_router",
        "status": "not_found",
        "message": f"Could not find an installed app or site matching '{target or prompt}'.",
        "available_browsers": sorted(browsers.keys()),
    }
