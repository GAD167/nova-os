"""
Sprint B Skill 3: universal_file_finder.
Compact SQLite FTS5 file index across all local fixed drives (C:\\, D:\\, E:\\, etc.) and user folders.
Safeguards:
  - Strictly excludes OS, system, and dev junk dirs (`Windows`, `Program Files`, `AppData`, `node_modules`, `.git`, etc.).
  - Caps indexed rows (`MAX_INDEX_FILES = 50_000`) so DB stays < 20 MB and never slows Windows.
  - Auto-opens single clear match for safe files/folders; returns top 5 if ambiguous.
  - NEVER auto-runs executable files (`.exe`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.msi`, etc.) — requires confirmation.
"""

from __future__ import annotations

import ctypes
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

COMPANION_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = COMPANION_DIR / "data"
DB_PATH = DATA_DIR / "file_index.db"
MAX_INDEX_FILES = 50_000

EXCLUDED_DIRS = {
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "appdata",
    "$recycle.bin",
    "system volume information",
    "node_modules",
    ".git",
    "__pycache__",
    ".venv",
    "venv",
    "temp",
    "cache",
    "recovery",
    "perflogs",
    "msocache",
}

EXECUTABLE_EXTS = {".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".scr", ".reg", ".hta", ".jar"}

MEDIA_TYPE_MAP = {
    "book": {".pdf", ".epub", ".mobi", ".djvu", ".azw3"},
    "pdf": {".pdf"},
    "doc": {".docx", ".doc", ".txt", ".md", ".rtf", ".odt"},
    "presentation": {".pptx", ".ppt", ".odp"},
    "sheet": {".xlsx", ".xls", ".csv"},
    "image": {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"},
    "video": {".mp4", ".mkv", ".mov", ".avi", ".webm", ".wmv"},
    "audio": {".mp3", ".wav", ".flac", ".m4a", ".ogg"},
}

_PENDING_OPENS: dict[str, str] = {}
_INDEX_LOCK = threading.Lock()
_INDEXING = False


def get_media_type(ext: str) -> str:
    low = ext.lower()
    for mtype, exts in MEDIA_TYPE_MAP.items():
        if low in exts:
            return mtype
    if low in EXECUTABLE_EXTS:
        return "executable"
    return "other"


def is_excluded_path(path_str: str) -> bool:
    parts = {p.lower() for p in Path(path_str).parts}
    return bool(parts & EXCLUDED_DIRS)


def _fixed_drives() -> list[Path]:
    if os.name != "nt":
        return [Path.home()]
    drives: list[Path] = []
    try:
        mask = ctypes.windll.kernel32.GetLogicalDrives()
        for idx in range(26):
            if mask & (1 << idx):
                letter = f"{chr(65 + idx)}:\\"
                dtype = ctypes.windll.kernel32.GetDriveTypeW(letter)
                if dtype == 3:  # DRIVE_FIXED
                    drives.append(Path(letter))
    except Exception:
        drives = [Path("C:\\")]
    return drives or [Path.home()]


def _index_roots() -> list[Path]:
    roots: list[Path] = []
    home = Path.home()
    for sub in ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music"):
        p = home / sub
        if p.exists():
            roots.append(p)
    for drv in _fixed_drives():
        # Include all non-system root folders on secondary drives (skip C:\ root to avoid huge system sweep)
        if str(drv).upper().startswith("C:"):
            continue
        try:
            for child in drv.iterdir():
                if child.is_dir() and child.name.lower() not in EXCLUDED_DIRS:
                    roots.append(child)
        except OSError:
            continue
    return roots


def _ensure_db(db_path: Path = DB_PATH) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY,
            path TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            stem TEXT NOT NULL,
            ext TEXT NOT NULL,
            parent TEXT NOT NULL,
            media_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            mtime REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
            name, parent, media_type, content='files', content_rowid='id'
        )
        """
    )
    conn.commit()
    return conn


def build_index(roots: list[Path] | None = None, db_path: Path = DB_PATH, max_files: int = MAX_INDEX_FILES) -> dict[str, Any]:
    """Scans safe roots into a compact SQLite FTS5 index, skipping OS/dev junk dirs."""
    global _INDEXING
    if not _INDEX_LOCK.acquire(blocking=False):
        return {"ok": True, "status": "already_indexing"}
    _INDEXING = True
    t0 = time.perf_counter()
    count = 0
    try:
        scan_roots = roots if roots is not None else _index_roots()
        conn = _ensure_db(db_path)
        conn.execute("DELETE FROM files")
        conn.execute("DELETE FROM files_fts")
        batch: list[tuple[Any, ...]] = []
        for root in scan_roots:
            if not root.exists():
                continue
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [d for d in dirnames if d.lower() not in EXCLUDED_DIRS]
                parent_name = Path(dirpath).name
                for fn in filenames:
                    if count >= max_files:
                        break
                    fp = Path(dirpath) / fn
                    if fp.resolve() == db_path.resolve() or fn.lower().endswith((".db-journal", ".db-wal", ".db-shm")):
                        continue
                    try:
                        st = fp.stat()
                    except OSError:
                        continue
                    ext = fp.suffix.lower()
                    batch.append((
                        str(fp),
                        fn,
                        fp.stem,
                        ext,
                        parent_name,
                        get_media_type(ext),
                        st.st_size,
                        st.st_mtime,
                    ))
                    count += 1
                    if len(batch) >= 1000:
                        conn.executemany(
                            "INSERT OR IGNORE INTO files (path, name, stem, ext, parent, media_type, size_bytes, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                            batch,
                        )
                        batch.clear()
                if count >= max_files:
                    break
        if batch:
            conn.executemany(
                "INSERT OR IGNORE INTO files (path, name, stem, ext, parent, media_type, size_bytes, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                batch,
            )
        conn.execute("INSERT INTO files_fts(files_fts) VALUES('rebuild')")
        conn.commit()
        conn.close()
        return {
            "ok": True,
            "indexed_files": count,
            "duration_ms": int((time.perf_counter() - t0) * 1000),
            "db_size_mb": round(db_path.stat().st_size / (1024 * 1024), 2) if db_path.exists() else 0.0,
        }
    finally:
        _INDEXING = False
        _INDEX_LOCK.release()


def start_background_reindex() -> dict[str, Any]:
    if _INDEXING:
        return {"ok": True, "status": "already_indexing"}
    t = threading.Thread(target=build_index, daemon=True)
    t.start()
    return {"ok": True, "status": "reindex_started"}


def _parse_search_query(raw: str) -> tuple[list[str], str | None]:
    q = (raw or "").strip().lower()
    q = re.sub(r"^(?:find(?:\s+and\s+open)?|search(?:\s+for)?|open|locate|where\s+is)\s+", "", q)
    q = re.sub(r"\b(the|that|my|file|please|on\s+my\s+laptop)\b", " ", q)
    media_hint: str | None = None
    if re.search(r"\b(book|pdf|textbook|ebook)\b", q):
        media_hint = "book"
    elif re.search(r"\b(video|clip|reel|movie)\b", q):
        media_hint = "video"
    elif re.search(r"\b(photo|image|pic|picture|screenshot)\b", q):
        media_hint = "image"
    elif re.search(r"\b(ppt|pptx|presentation|slides)\b", q):
        media_hint = "presentation"
    elif re.search(r"\b(doc|docx|notes|document)\b", q):
        media_hint = "doc"
    elif re.search(r"\b(audio|song|music|recording)\b", q):
        media_hint = "audio"

    stop = {"book", "pdf", "video", "clip", "photo", "image", "doc", "file", "and", "or", "in", "of", "for"}
    tokens = [t for t in re.findall(r"[a-z0-9]+", q) if len(t) >= 2 and t not in stop]
    return tokens, media_hint


def search_files(raw_query: str, db_path: Path = DB_PATH, limit: int = 5) -> list[dict[str, Any]]:
    if not db_path.exists():
        build_index(db_path=db_path)
    tokens, media_hint = _parse_search_query(raw_query)
    if not tokens and not media_hint:
        return []

    conn = _ensure_db(db_path)
    try:
        rows: list[tuple[Any, ...]] = []
        if tokens:
            fts_expr = " AND ".join(f"{tok}*" for tok in tokens[:6])
            try:
                sql = (
                    "SELECT f.path, f.name, f.ext, f.parent, f.media_type, f.size_bytes, f.mtime "
                    "FROM files_fts JOIN files f ON files_fts.rowid = f.id "
                    "WHERE files_fts MATCH ? "
                    + ("AND f.media_type = ? " if media_hint else "")
                    + "LIMIT 25"
                )
                params: list[Any] = [fts_expr] + ([media_hint] if media_hint else [])
                rows = conn.execute(sql, params).fetchall()
            except sqlite3.OperationalError:
                rows = []
            # Relaxed LIKE fallback if strict AND returned 0 hits
            if not rows:
                like_clauses = " AND ".join(["(lower(name) LIKE ? OR lower(parent) LIKE ?)"] * len(tokens[:4]))
                like_params: list[Any] = []
                for tok in tokens[:4]:
                    like_params.extend([f"%{tok}%", f"%{tok}%"])
                if media_hint:
                    like_clauses += " AND media_type = ?"
                    like_params.append(media_hint)
                rows = conn.execute(
                    f"SELECT path, name, ext, parent, media_type, size_bytes, mtime FROM files WHERE {like_clauses} LIMIT 25",
                    like_params,
                ).fetchall()
        elif media_hint:
            rows = conn.execute(
                "SELECT path, name, ext, parent, media_type, size_bytes, mtime FROM files WHERE media_type = ? ORDER BY mtime DESC LIMIT ?",
                (media_hint, limit),
            ).fetchall()

        results = []
        for path, name, ext, parent, mtype, sz, mtime in rows:
            score = sum(1 for tok in tokens if tok in name.lower()) * 3 + sum(1 for tok in tokens if tok in parent.lower())
            if media_hint and mtype == media_hint:
                score += 2
            results.append({
                "path": path,
                "name": name,
                "ext": ext,
                "parent": parent,
                "media_type": mtype,
                "size_mb": round(sz / (1024 * 1024), 2),
                "executable": ext.lower() in EXECUTABLE_EXTS,
                "score": score,
                "mtime": mtime,
            })
        results.sort(key=lambda r: (r["score"], r["mtime"]), reverse=True)
        return results[:limit]
    finally:
        conn.close()


def open_file_safely(path_str: str, dry_run: bool = False) -> dict[str, Any]:
    """Opens safe files directly; ALWAYS gates executable extensions behind confirmation."""
    fp = Path(path_str)
    if not fp.exists():
        return {"ok": False, "skill": "universal_file_finder", "status": "not_found", "message": f"File not found: {path_str}"}

    ext = fp.suffix.lower()
    if ext in EXECUTABLE_EXTS:
        action_id = f"exec_{secrets.token_hex(6)}"
        _PENDING_OPENS[action_id] = str(fp)
        return {
            "ok": True,
            "skill": "universal_file_finder",
            "status": "awaiting_confirmation",
            "risk": "HIGH",
            "action_id": action_id,
            "path": str(fp),
            "summary": f"Run executable file '{fp.name}' ({fp})?",
            "message": f"Blocked auto-launch of executable '{fp.name}'. Confirm to run.",
        }

    if not dry_run and hasattr(os, "startfile"):
        os.startfile(str(fp))
    return {
        "ok": True,
        "skill": "universal_file_finder",
        "status": "planned" if dry_run else "opened",
        "path": str(fp),
        "name": fp.name,
        "message": f"Opened {fp.name}.",
    }


def confirm_executable_open(action_id: str, dry_run: bool = False) -> dict[str, Any]:
    path_str = _PENDING_OPENS.pop(action_id, None)
    if not path_str:
        raise KeyError(f"Executable action not found or expired: {action_id}")
    if not dry_run and hasattr(os, "startfile"):
        os.startfile(path_str)
    return {
        "ok": True,
        "status": "opened",
        "path": path_str,
        "message": f"Confirmed and launched {Path(path_str).name}.",
    }


def cancel_executable_open(action_id: str) -> dict[str, Any]:
    path_str = _PENDING_OPENS.pop(action_id, None)
    if not path_str:
        raise KeyError(f"Executable action not found or expired: {action_id}")
    return {"ok": True, "status": "cancelled", "message": "Executable launch cancelled safely."}


def run(query: str = "", dry_run: bool = False, db_path: Path | None = None) -> dict[str, Any]:
    """Searches all indexed drives/folders; auto-opens 1 clear safe match or returns top 5."""
    matches = search_files(query, db_path=db_path or DB_PATH, limit=5)
    if not matches:
        return {
            "ok": False,
            "skill": "universal_file_finder",
            "status": "not_found",
            "matches": [],
            "message": f"No files matched '{query}'.",
        }
    if len(matches) == 1 or (matches[0]["score"] >= matches[1]["score"] + 3):
        return open_file_safely(matches[0]["path"], dry_run=dry_run)
    return {
        "ok": True,
        "skill": "universal_file_finder",
        "status": "multiple_matches",
        "matches": matches,
        "message": f"Found {len(matches)} matches for '{query}'. Pick one to open.",
    }
