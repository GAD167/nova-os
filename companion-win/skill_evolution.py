"""
NOVA OS — Sprint A: Skill Evolution Engine (companion-win).

Safeguards:
  - Zero code execution during analysis (AST + tomllib + JSON + safe text scan).
  - 150 MB download/upload cap; temporary extraction dirs always cleaned up in `finally:`.
  - Heavy / unsafe dependency blocklist (torch, tensorflow, cuda, nvidia-, diffusers, transformers, docker, or >300 MB).
  - 3-Tier smart triage: Tier 1 (simple_tool), Tier 2 (multi_file_extract), Tier 3 (standalone_app -> Feature Blueprint).
  - 10-second isolated subprocess sandbox test before any adapter can be approved.
  - Core Lock: ONLY writes `skills/<slug>/adapter.py`, `skills/_backups/<slug>/v_prev/`, `skills_registry.json`,
    and read-only audit records in `plugins/skills_registry.json`. Never modifies `server.py` or `adapter_manager.py`.
  - Human approval gate + max 1 `v_prev` backup per skill + 1-click rollback.
"""

from __future__ import annotations

import ast
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import tomllib
import zipfile
from pathlib import Path
from typing import Any

from adapter_generator import (
    _is_safe_adapter_code,
    _resolve_free_llm,
    _try_llm_generate,
    build_fallback_adapter_code,
)
from adapter_manager import AdapterManager
from skill_manager import RISK_RULES, load_registry, save_registry

MAX_ARCHIVE_BYTES = 150 * 1024 * 1024  # 150 MB cap
MAX_INSTALL_MB_AUTO = 300.0
SANDBOX_TIMEOUT_SEC = 10.0
MAX_SCANNED_CODE_FILES = 40

HEAVY_DEP_BLOCKLIST = (
    "torch",
    "tensorflow",
    "cuda",
    "nvidia-",
    "diffusers",
    "transformers",
    "docker",
    "vllm",
    "tensorrt",
    "jax",
    "onnxruntime-gpu",
)

_SKIP_DIRS = {
    ".git",
    "node_modules",
    "__pycache__",
    "venv",
    ".venv",
    "dist",
    "build",
    "target",
    ".next",
    ".nuxt",
    "coverage",
    ".pytest_cache",
}

_CODE_EXTS = {".py", ".js", ".ts", ".jsx", ".tsx", ".mjs", ".cjs", ".go", ".rs", ".java", ".cs"}
_TEST_FILE_RE = re.compile(r"(^|/)(test_|.*_test\.|.*\.test\.|.*\.spec\.)", re.I)

# Weighted category signals (prevents agent/voice repos from being mislabeled as video_edit).
_CATEGORY_SIGNALS: dict[str, tuple[tuple[str, int], ...]] = {
    "agent": (
        ("ai agent", 5), ("autonomous agent", 5), ("agentic", 4), ("multi-agent", 5),
        ("openultron", 5), ("ultron", 4), ("assistant", 3), ("mcp", 4), ("tool calling", 4),
        ("langgraph", 4), ("crewai", 4), ("autogpt", 4), ("desktop agent", 5), ("computer use", 4),
    ),
    "voice": (
        ("edge-tts", 5), ("faster-whisper", 5), ("whisper", 4), ("speech-to-text", 5),
        ("text-to-speech", 5), ("voice assistant", 5), ("wake word", 5), ("kokoro", 4),
        ("piper", 4), ("coqui", 4), ("stt", 3), ("tts", 3), ("microphone", 3),
    ),
    "coding": (
        ("code review", 5), ("linter", 4), ("formatter", 4), ("refactor", 4),
        ("pytest", 3), ("eslint", 3), ("compiler", 4), ("ast ", 3), ("ide ", 3),
    ),
    "vision": (
        ("opencv", 5), ("rembg", 5), ("yolo", 5), ("mediapipe", 5),
        ("computer vision", 5), ("object detection", 5), ("ocr", 4), ("segmentation", 4),
    ),
    "3d_tool": (
        ("three.js", 5), ("blender", 5), ("gltf", 5), ("glb", 4), ("3d model", 5), ("cad", 4),
    ),
    "data_tool": (
        ("pandas", 4), ("polars", 4), ("matplotlib", 4), ("sqlite", 3), ("analytics", 3), ("dataframe", 4),
    ),
    "automation": (
        ("playwright", 5), ("selenium", 5), ("pyautogui", 5), ("workflow", 3), ("scheduler", 3), ("scraper", 4),
    ),
    "video_edit": (
        ("ffmpeg", 5), ("moviepy", 5), ("video editor", 6), ("video editing", 6),
        ("remotion", 5), ("timeline edit", 5), ("reels editor", 5),
    ),
}

_GITHUB_URL_RE = re.compile(
    r"^https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git|/|$)",
    re.I,
)


def _sanitize_readme_summary(readme_text: str) -> str:
    """Strips HTML comments, raw tags (<img ...>, etc.), markdown badges/images, and link URLs."""
    text = re.sub(r"<!--[\s\S]*?-->", " ", readme_text)
    # Remove markdown linked images [![alt](img)](link) and standalone images ![alt](img)
    text = re.sub(r"\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)", " ", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    # Remove raw HTML tags (including multiline tags like <img ...>)
    text = re.sub(r"<[^>]+>", " ", text)
    # Convert markdown links [label](url) -> label
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    for para in re.split(r"\r?\n\s*\r?\n", text):
        cleaned = re.sub(r"^#+\s*", "", para, flags=re.M)
        cleaned = re.sub(r"[`*_]", "", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if len(cleaned) > 24 and not re.match(r"^(?:https?://|[-=]{3,})", cleaned):
            return cleaned[:240]
    return ""


_BOILERPLATE_ROUTE_RE = re.compile(
    r"(?:^|/)(?:health|healthz|ready|readyz|live|livez|metrics|config|settings|stats|statistics|"
    r"identity|status|ping|pong|version|info|docs|redoc|openapi|policy|policies|runs|energy|"
    r"debug|logs|admin|auth|login|logout|token|refresh|tts/health)(?:/|$|\?)",
    re.I,
)


def _extract_imports_from_source(text: str, suffix: str) -> list[str]:
    """Extracts top-level imported package names from a Python or JS/TS file."""
    imports: set[str] = set()
    if suffix == ".py":
        try:
            tree = ast.parse(text)
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        imports.add(alias.name.split(".")[0].lower())
                elif isinstance(node, ast.ImportFrom) and node.module:
                    imports.add(node.module.split(".")[0].lower())
        except SyntaxError:
            for m in re.finditer(r"^\s*(?:from|import)\s+([A-Za-z0-9_]+)", text, re.M):
                imports.add(m.group(1).lower())
    else:
        for m in re.finditer(r"(?:import\s+[^'\"]*from\s+|require\()\s*['\"]([^'\"]+)['\"]", text):
            pkg = m.group(1).split("/")[0].lower()
            if not pkg.startswith("."):
                imports.add(pkg)
    return sorted(imports)


def _check_heavy_imports(imports: list[str]) -> list[str]:
    hits: list[str] = []
    extra_block = ("nvidia_ml", "pynvml", "nvidia-ml-py", *HEAVY_DEP_BLOCKLIST)
    for imp in imports:
        low = imp.lower()
        for pat in extra_block:
            if pat in low and imp not in hits:
                hits.append(imp)
    return hits


def precheck_github_repo(github_url: str) -> dict[str, Any]:
    """1-second lightweight GitHub REST metadata pre-check (zero .zip download)."""
    m = _GITHUB_URL_RE.match(github_url.strip())
    if not m:
        raise ValueError("Enter a valid GitHub repo URL (e.g. https://github.com/owner/repo).")
    owner, repo = m.group(1), m.group(2)

    import httpx

    headers = {"Accept": "application/vnd.github+json", "User-Agent": "NOVA-OS-SkillEvolution/1.0"}
    try:
        with httpx.Client(timeout=10.0, follow_redirects=True) as client:
            resp = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
    except httpx.TimeoutException:
        return {
            "ok": False,
            "repo_name": repo,
            "error": "GitHub metadata pre-check timed out.",
        }
    except Exception as exc:
        return {
            "ok": False,
            "repo_name": repo,
            "error": f"GitHub pre-check unavailable: {str(exc)[:140]}",
        }

    if resp.status_code == 403:
        return {
            "ok": False,
            "repo_name": repo,
            "error": "GitHub API rate limit reached (HTTP 403). Try again later or upload a .ZIP.",
        }
    if resp.status_code == 404:
        return {
            "ok": False,
            "repo_name": repo,
            "error": f"Repository '{owner}/{repo}' not found or private (HTTP 404).",
        }
    if resp.status_code >= 400:
        return {
            "ok": False,
            "repo_name": repo,
            "error": f"GitHub API HTTP {resp.status_code}.",
        }

    meta = resp.json()
    size_kb = float(meta.get("size") or 0)
    size_mb = round(size_kb / 1024.0, 2)
    if size_mb < 15.0:
        weight_class = "lightweight"
        recommended_mode = "Full Auto-Learn"
    elif size_mb <= 100.0:
        weight_class = "medium"
        recommended_mode = "Full Auto-Learn"
    else:
        weight_class = "heavy"
        recommended_mode = "Selective Cherry-Pick"

    return {
        "ok": True,
        "repo_name": str(meta.get("name") or repo),
        "full_name": str(meta.get("full_name") or f"{owner}/{repo}"),
        "default_branch": str(meta.get("default_branch") or "main"),
        "size_mb": size_mb,
        "primary_language": str(meta.get("language") or "Unknown"),
        "weight_class": weight_class,
        "recommended_mode": recommended_mode,
        "description": _sanitize_readme_summary(str(meta.get("description") or "")),
    }


def _slugify(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9_]+", "_", raw.lower()).strip("_")[:40]
    return slug or "custom_skill"


def _plugin_id(raw: str) -> str:
    pid = re.sub(r"[^a-z0-9-]+", "-", raw.lower()).strip("-")[:48]
    return pid or "custom-skill"


def _staging_dir(base_dir: Path, slug: str) -> Path:
    return (base_dir / "plugins" / ".evolution_staging" / slug).resolve()


def _backup_dir(base_dir: Path, slug: str) -> Path:
    return (base_dir / "skills" / "_backups" / slug / "v_prev").resolve()


def has_skill_backup(base_dir: Path, name: str) -> bool:
    slug = _slugify(name)
    bdir = _backup_dir(base_dir, slug)
    return (bdir / "adapter.py").is_file()


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    resolved_dest = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        total_uncompressed = 0
        for member in zf.infolist():
            total_uncompressed += member.file_size
            if total_uncompressed > MAX_ARCHIVE_BYTES * 2:
                raise ValueError("Archive uncompressed size exceeds safety limit (300 MB).")
            target = (resolved_dest / member.filename).resolve()
            try:
                target.relative_to(resolved_dest)
            except ValueError as exc:
                raise ValueError(f"Blocked unsafe zip entry path: {member.filename}") from exc
            zf.extract(member, resolved_dest)


def _download_github_zip(github_url: str, dest_zip: Path) -> tuple[str, str]:
    """Downloads a shallow GitHub branch archive with a strict 150 MB streaming cap."""
    m = _GITHUB_URL_RE.match(github_url.strip())
    if not m:
        raise ValueError("Enter a valid GitHub repo URL (e.g. https://github.com/owner/repo).")
    owner, repo = m.group(1), m.group(2)

    import httpx  # lazy import

    headers = {"Accept": "application/vnd.github+json", "User-Agent": "NOVA-OS-SkillEvolution/1.0"}
    branches = ["main", "master"]
    try:
        with httpx.Client(timeout=15.0, follow_redirects=True) as client:
            meta = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
            if meta.status_code == 200:
                default_br = str(meta.json().get("default_branch") or "").strip()
                if default_br:
                    branches = [default_br] + [b for b in branches if b != default_br]
    except Exception:
        pass

    last_err = "Could not download GitHub archive."
    with httpx.Client(timeout=httpx.Timeout(30.0, read=60.0), follow_redirects=True) as client:
        for branch in branches:
            url = f"https://codeload.github.com/{owner}/{repo}/zip/refs/heads/{branch}"
            try:
                with client.stream("GET", url, headers={"User-Agent": "NOVA-OS-SkillEvolution/1.0"}) as resp:
                    if resp.status_code != 200:
                        last_err = f"GitHub archive HTTP {resp.status_code} ({owner}/{repo}@{branch})"
                        continue
                    content_len = resp.headers.get("content-length")
                    if content_len and content_len.isdigit() and int(content_len) > MAX_ARCHIVE_BYTES:
                        raise ValueError("Repository archive exceeds 150 MB limit.")
                    written = 0
                    with open(dest_zip, "wb") as out:
                        for chunk in resp.iter_bytes(chunk_size=65536):
                            written += len(chunk)
                            if written > MAX_ARCHIVE_BYTES:
                                raise ValueError("Repository download exceeded 150 MB safety cap.")
                            out.write(chunk)
                    return repo, f"https://github.com/{owner}/{repo}"
            except ValueError:
                raise
            except Exception as exc:
                last_err = str(exc)
    raise RuntimeError(last_err)


def _classify_category(name: str, readme: str, deps: list[str], rel_paths: list[str]) -> str:
    title_blob = f"{name} {' '.join(deps)}".lower()
    body_blob = f"{readme[:2000]} {' '.join(rel_paths[:60])}".lower()
    scores: dict[str, int] = {}
    for cat, signals in _CATEGORY_SIGNALS.items():
        score = 0
        for phrase, weight in signals:
            if phrase in title_blob:
                score += weight * 2
            elif phrase in body_blob:
                score += weight
        if score > 0:
            scores[cat] = score
    if not scores:
        return "general"
    return max(scores.items(), key=lambda kv: kv[1])[0]


def _estimate_install_mb(deps: list[str], raw_kb: float) -> tuple[float, list[str]]:
    lower_deps = [d.lower() for d in deps]
    blocked_hits: list[str] = []
    for dep in lower_deps:
        for pat in HEAVY_DEP_BLOCKLIST:
            if pat in dep and dep not in blocked_hits:
                blocked_hits.append(dep)
    mb = max(0.5, raw_kb / 1024.0 + len(deps) * 2.2)
    if any(p in " ".join(lower_deps) for p in ("torch", "tensorflow", "cuda", "nvidia-", "diffusers", "transformers")):
        mb += 650.0
    elif any(p in " ".join(lower_deps) for p in ("opencv", "rembg", "moviepy", "playwright", "selenium", "scipy", "pandas")):
        mb += 140.0
    elif deps:
        mb += 20.0
    return round(mb, 1), blocked_hits


def _parse_python_file_ast(text: str, rel_path: str, functions: set[str], tools: set[str], commands: set[str], env_keys: set[str]) -> None:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if not node.name.startswith("_"):
                functions.add(f"{node.name}()")
            for dec in node.decorator_list:
                dec_src = ast.unparse(dec) if hasattr(ast, "unparse") else ""
                m_route = re.search(r"\.(get|post|put|delete|patch)\(\s*['\"]([^'\"]+)['\"]", dec_src, re.I)
                if m_route:
                    tools.add(f"{m_route.group(1).upper()} {m_route.group(2)}")
                elif re.search(r"\b(tool|function_tool)\b", dec_src):
                    tools.add(f"tool:{node.name}")
                elif re.search(r"\bcommand\b", dec_src):
                    commands.add(node.name)
        elif isinstance(node, ast.ClassDef):
            if not node.name.startswith("_"):
                tools.add(f"class:{node.name}")
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)) and not sub.name.startswith("_"):
                    functions.add(f"{node.name}.{sub.name}()")

    for m in re.finditer(r"add_parser\(\s*['\"]([^'\"]+)['\"]", text):
        commands.add(m.group(1))
    for m in re.finditer(r"os\.(?:getenv|environ\.get)\(\s*['\"]([A-Z0-9_]{4,})['\"]", text):
        env_keys.add(m.group(1))


def _parse_js_file(text: str, functions: set[str], tools: set[str], env_keys: set[str]) -> None:
    for m in re.finditer(r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(", text, re.M):
        functions.add(f"{m.group(1)}()")
    for m in re.finditer(r"^\s*export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>", text, re.M):
        functions.add(f"{m.group(1)}()")
    for m in re.finditer(r"^\s*export\s+(?:default\s+)?class\s+([A-Z][A-Za-z0-9_]*)\b", text, re.M):
        tools.add(f"class:{m.group(1)}")
    for m in re.finditer(r"process\.env\.([A-Z0-9_]{4,})", text):
        env_keys.add(m.group(1))


def _stage1_static_scan(root_dir: Path, repo_name: str, source: str, source_ref: str) -> dict[str, Any]:
    """Stage 1: Pure local static analysis (0 LLM API calls, 0 code execution)."""
    # Unwrap single top-level GitHub archive wrapper directory (e.g., "OpenUltron-main/")
    children = [p for p in root_dir.iterdir() if p.name != "__MACOSX"]
    scan_root = children[0] if len(children) == 1 and children[0].is_dir() else root_dir

    all_files: list[Path] = []
    code_files: list[Path] = []
    package_jsons: list[Path] = []
    pyproject_files: list[Path] = []
    req_files: list[Path] = []
    readme_file: Path | None = None
    has_docker_compose = False
    has_nested_frontend_pkg = False
    raw_bytes = 0

    for dirpath, dirnames, filenames in os.walk(scan_root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for fn in filenames:
            fp = Path(dirpath) / fn
            rel = fp.relative_to(scan_root).as_posix()
            try:
                sz = fp.stat().st_size
            except OSError:
                continue
            raw_bytes += sz
            all_files.append(fp)
            lower = fn.lower()
            rel_lower = rel.lower()

            if lower == "readme.md" and readme_file is None and rel.count("/") <= 1:
                readme_file = fp
            elif lower == "package.json":
                package_jsons.append(fp)
                if rel.count("/") >= 1 and any(seg in rel_lower for seg in ("frontend/", "web/", "ui/", "client/")):
                    has_nested_frontend_pkg = True
            elif lower == "pyproject.toml":
                pyproject_files.append(fp)
            elif lower.startswith("requirements") and lower.endswith(".txt"):
                req_files.append(fp)
            elif lower.startswith("docker-compose") and lower.endswith((".yml", ".yaml")):
                has_docker_compose = True

            if fp.suffix.lower() in _CODE_EXTS and not _TEST_FILE_RE.search(rel):
                code_files.append(fp)

    readme_text = ""
    if readme_file is not None:
        readme_text = readme_file.read_text(encoding="utf-8", errors="ignore")[:30_000]

    deps: set[str] = set()
    functions: set[str] = set()
    tools: set[str] = set()
    commands: set[str] = set()
    env_keys: set[str] = set()
    red_flags: list[dict[str, str]] = []
    seen_flags: set[str] = set()

    # Parse pyproject.toml via Python 3.11 stdlib tomllib
    for pp in pyproject_files[:6]:
        try:
            data = tomllib.loads(pp.read_text(encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        proj = data.get("project") or {}
        for dep in proj.get("dependencies") or []:
            clean = re.split(r"[<>=!~;\[\s]", str(dep), maxsplit=1)[0].strip()
            if clean:
                deps.add(clean)
        for cmd_name in (proj.get("scripts") or {}).keys():
            commands.add(str(cmd_name))
            tools.add(f"cli:{cmd_name}")
        poetry = (data.get("tool") or {}).get("poetry") or {}
        for dep_name in (poetry.get("dependencies") or {}).keys():
            if dep_name.lower() != "python":
                deps.add(str(dep_name))
        for cmd_name in (poetry.get("scripts") or {}).keys():
            commands.add(str(cmd_name))
            tools.add(f"cli:{cmd_name}")

    # Parse requirements*.txt
    for rf in req_files[:6]:
        for line in rf.read_text(encoding="utf-8", errors="ignore").splitlines():
            clean = line.split("#", 1)[0].strip()
            if not clean or clean.startswith("-"):
                continue
            pkg = re.split(r"[<>=!~;\[\s]", clean, maxsplit=1)[0].strip()
            if pkg:
                deps.add(pkg)

    # Parse ALL package.json files (including nested frontend/package.json!)
    for pj in package_jsons[:8]:
        rel = pj.relative_to(scan_root).as_posix()
        try:
            pkg = json.loads(pj.read_text(encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        for sec in ("dependencies", "devDependencies"):
            for dep_name in (pkg.get(sec) or {}).keys():
                deps.add(str(dep_name))
        for s_name in (pkg.get("scripts") or {}).keys():
            prefix = f"({pj.parent.name}) " if rel.count("/") >= 1 else ""
            commands.add(f"{prefix}npm run {s_name}")
        bin_val = pkg.get("bin")
        if isinstance(bin_val, dict):
            for b_name in bin_val.keys():
                tools.add(f"cli:{b_name}")
        elif isinstance(bin_val, str) and bin_val.strip():
            commands.add(bin_val.strip())

    # README CLI commands extraction
    for fm in re.finditer(r"```(?:bash|sh|shell|powershell|ps1|cmd|console|zsh)?\r?\n([\s\S]*?)```", readme_text, re.I):
        for raw_line in fm.group(1).splitlines():
            line = re.sub(r"^[$>]\s*", "", raw_line).strip()
            if not line or line.startswith("#") or len(line) > 90:
                continue
            if re.match(r"^(?:python3?|py|node|npm|npx|pnpm|yarn|bun|pip3?|poetry|uv|docker|uvicorn|streamlit|gradio|ollama|make)\s+\S+", line, re.I):
                commands.add(line)

    # Prioritize top-level/main/entry Python & JS files for AST & risk scanning
    def _file_priority(p: Path) -> tuple[int, int, str]:
        rel = p.relative_to(scan_root).as_posix()
        depth = rel.count("/")
        is_entry = 0 if re.search(r"(main|app|server|cli|agent|assistant|index|tools?|skills?|routes?|api|core|run)\.(py|js|ts|mjs)$", p.name, re.I) else 1
        return (is_entry, depth, rel)

    prioritized_code = sorted(
        [p for p in code_files if p.suffix.lower() in {".py", ".js", ".ts", ".mjs", ".cjs"}],
        key=_file_priority,
    )[:MAX_SCANNED_CODE_FILES]

    entry_files: list[str] = []
    tool_candidates: list[dict[str, Any]] = []
    seen_candidates: set[str] = set()
    for cf in prioritized_code:
        rel = cf.relative_to(scan_root).as_posix()
        if cf.name.lower() in {"main.py", "app.py", "server.py", "cli.py", "run.py", "index.js", "index.ts", "index.mjs"}:
            entry_files.append(rel)
        try:
            if cf.stat().st_size > 200_000:
                continue
            text = cf.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue

        for sev, pat, regex, detail in RISK_RULES:
            if regex.search(text):
                dk = f"{pat}:{rel}"
                if dk not in seen_flags:
                    seen_flags.add(dk)
                    red_flags.append({"severity": sev, "pattern": pat, "file": rel, "detail": detail})

        file_imports = _extract_imports_from_source(text, cf.suffix.lower())
        heavy_hits = _check_heavy_imports(file_imports)
        cand_status = "heavy_skip" if heavy_hits else "extractable"
        cand_reason = f"Imports heavy dep(s): {', '.join(heavy_hits[:4])}" if heavy_hits else "Lightweight standalone candidate"

        if cf.suffix.lower() == ".py":
            f_tools_before = set(tools)
            _parse_python_file_ast(text, rel, functions, tools, commands, env_keys)
            # Capture real *Tool classes, @tool functions, and non-boilerplate routes with exact target_file
            for t in sorted(tools - f_tools_before):
                if t.startswith("class:"):
                    cname = t.split(":", 1)[1]
                    if cname not in seen_candidates and (cname.endswith("Tool") or cname.endswith("Skill") or cname.endswith("Helper") or cname.endswith("Client")):
                        seen_candidates.add(cname)
                        tool_candidates.append({
                            "name": cname,
                            "kind": "tool_class",
                            "target_file": rel,
                            "status": cand_status,
                            "reason": cand_reason,
                            "heavy_deps": heavy_hits,
                        })
                elif t.startswith("tool:"):
                    tname = t.split(":", 1)[1]
                    if tname not in seen_candidates:
                        seen_candidates.add(tname)
                        tool_candidates.append({
                            "name": tname,
                            "kind": "tool_func",
                            "target_file": rel,
                            "status": cand_status,
                            "reason": cand_reason,
                            "heavy_deps": heavy_hits,
                        })
                elif " /" in t:
                    route_path = t.split(" ", 1)[1]
                    if not _BOILERPLATE_ROUTE_RE.search(route_path) and t not in seen_candidates:
                        seen_candidates.add(t)
                        tool_candidates.append({
                            "name": t,
                            "kind": "endpoint",
                            "target_file": rel,
                            "status": cand_status,
                            "reason": cand_reason,
                            "heavy_deps": heavy_hits,
                        })
        else:
            f_tools_before = set(tools)
            _parse_js_file(text, functions, tools, env_keys)
            for t in sorted(tools - f_tools_before):
                if t.startswith("class:"):
                    cname = t.split(":", 1)[1]
                    if cname not in seen_candidates and (cname.endswith("Tool") or cname.endswith("Skill")):
                        seen_candidates.add(cname)
                        tool_candidates.append({
                            "name": cname,
                            "kind": "tool_class",
                            "target_file": rel,
                            "status": cand_status,
                            "reason": cand_reason,
                            "heavy_deps": heavy_hits,
                        })

    dep_list = sorted(deps)[:60]
    rel_paths = [p.relative_to(scan_root).as_posix() for p in all_files[:120]]
    category = _classify_category(repo_name, readme_text, dep_list, rel_paths)
    raw_kb = round(raw_bytes / 1024.0, 1)
    est_install_mb, blocked_deps = _estimate_install_mb(dep_list, raw_kb)
    has_high = any(f["severity"] == "HIGH" for f in red_flags)
    has_med = any(f["severity"] == "MEDIUM" for f in red_flags)
    risk_level = "HIGH" if has_high else ("MEDIUM" if has_med else "LOW")

    blocked_auto_install = bool(blocked_deps) or est_install_mb > MAX_INSTALL_MB_AUTO or risk_level == "HIGH"
    block_reasons: list[str] = []
    if blocked_deps:
        block_reasons.append(f"Heavy/system deps blocked: {', '.join(blocked_deps[:6])}")
    if est_install_mb > MAX_INSTALL_MB_AUTO:
        block_reasons.append(f"Estimated install size {est_install_mb:.1f} MB exceeds {MAX_INSTALL_MB_AUTO:.0f} MB cap")
    if risk_level == "HIGH":
        block_reasons.append("HIGH security risk flags detected")

    # Check Dockerfile / docker dependency even outside Python deps
    has_dockerfile = any(p.name.lower() == "dockerfile" for p in all_files)
    if (has_dockerfile or has_docker_compose) and "docker" not in [d.lower() for d in blocked_deps]:
        # Note architecture info; only block auto-install if docker package itself or multi-service app
        pass

    # 3-Tier Smart Repo Triage
    has_multi_service = has_docker_compose or (bool(pyproject_files or req_files) and has_nested_frontend_pkg)
    if len(code_files) > 50 or has_multi_service:
        tier = "standalone_app"
        tier_label = "Tier 3"
        tier_reason = (
            f"Large standalone/multi-service architecture ({len(code_files)} code files"
            f"{', multi-service' if has_multi_service else ''}). Do not force-merge — review the Feature Blueprint."
        )
    elif len(code_files) >= 10:
        tier = "multi_file_extract"
        tier_label = "Tier 2"
        tier_reason = f"Medium repo ({len(code_files)} code files). Cherry-pick 1–2 lightweight utilities into an isolated adapter."
    else:
        tier = "simple_tool"
        tier_label = "Tier 1"
        tier_reason = f"Lightweight single-purpose tool ({len(code_files)} code files). Eligible for direct adapter generation."

    summary = _sanitize_readme_summary(readme_text)
    if not summary:
        summary = f"{tier_label} repo with {len(code_files)} code files, {len(dep_list)} dependencies, category '{category}'."

    # Sort extractable *Tool classes first
    tool_candidates.sort(
        key=lambda c: (0 if c["status"] == "extractable" else 1, 0 if c["kind"] in ("tool_class", "tool_func") else 1, c["name"].lower())
    )

    return {
        "id": _plugin_id(repo_name),
        "slug": _slugify(repo_name),
        "name": repo_name,
        "source": source,
        "source_ref": source_ref,
        "summary": summary,
        "category": category,
        "tier": tier,
        "tier_label": tier_label,
        "tier_reason": tier_reason,
        "file_count": len(all_files),
        "code_file_count": len(code_files),
        "raw_size_kb": raw_kb,
        "estimated_install_mb": est_install_mb,
        "has_multi_service": has_multi_service,
        "dependencies": dep_list,
        "blocked_deps": blocked_deps,
        "blocked_auto_install": blocked_auto_install,
        "block_reasons": block_reasons,
        "required_env_keys": sorted(env_keys)[:12],
        "entry_files": entry_files[:8],
        "extracted_tools": sorted(tools)[:16],
        "extracted_functions": sorted(functions)[:16],
        "extracted_commands": sorted(commands)[:12],
        "tool_candidates": tool_candidates[:16],
        "red_flags": red_flags[:15],
        "risk_level": risk_level,
        "runnable_status": "Recorded Only",
    }


def _heuristic_stage2_compare(stage1: dict[str, Any], adapter_skills: list[dict[str, Any]], plugin_skills: list[dict[str, Any]]) -> dict[str, Any]:
    """Deterministic offline comparison against current NOVA skills (ignores self Recorded Only entries)."""
    self_id = stage1["id"].lower()
    self_slug = stage1["slug"].lower()

    # Ignore the repo's own previous "Recorded Only" / non-installed entry so it never self-matches.
    installed_plugins = [
        s for s in plugin_skills
        if not (
            (str(s.get("id", "")).lower() == self_id or _slugify(str(s.get("name", ""))) == self_slug)
            and (not s.get("installed") or str(s.get("runnable_status", "")).lower() == "recorded only")
        )
    ]
    existing_names = {str(s.get("name", "")).lower() for s in adapter_skills} | {
        str(s.get("name", "")).lower() for s in installed_plugins if s.get("installed")
    }
    existing_ids = {
        str(s.get("id", "")).lower() for s in installed_plugins if s.get("installed")
    }
    existing_cats = {
        str(s.get("category", "")).lower() for s in installed_plugins if s.get("installed")
    }
    existing_caps = {
        str(c).lower()
        for s in installed_plugins
        if s.get("installed")
        for c in (s.get("capabilities") or [])
    }

    already_have: list[str] = []
    upgrade_candidate: list[str] = []
    new_skill: list[str] = []

    repo_cat = stage1["category"].lower()
    if repo_cat in existing_cats:
        already_have.append(f"Category '{repo_cat}' already has an installed NOVA module.")
    if self_slug in existing_names or self_id in existing_ids:
        upgrade_candidate.append(f"Existing installed skill matching '{stage1['name']}' can be upgraded with backup.")

    for t in stage1["extracted_tools"][:8]:
        if " /" in t and _BOILERPLATE_ROUTE_RE.search(t.split(" ", 1)[1]):
            continue
        tl = t.lower()
        if any(c in tl for c in existing_caps if len(c) > 3):
            already_have.append(t)
        elif repo_cat in existing_cats:
            upgrade_candidate.append(t)
        else:
            new_skill.append(t)

    if not new_skill and not upgrade_candidate:
        for fn in stage1["extracted_functions"][:5]:
            new_skill.append(fn)
    if not already_have and repo_cat in ("voice", "coding", "vision", "3d_tool"):
        already_have.append(f"NOVA already includes core {repo_cat} primitives.")

    # Build filtered Feature Blueprint for Tier 3 standalone apps (no boilerplate admin routes!)
    feature_blueprint: list[dict[str, Any]] = []
    if stage1["tier"] == "standalone_app":
        for cand in (stage1.get("tool_candidates") or [])[:12]:
            clean_mod = _slugify(cand["name"])
            feature_blueprint.append({
                "module": clean_mod,
                "capability": cand["name"],
                "kind": cand["kind"],
                "target_file": cand["target_file"],
                "status": cand["status"],
                "reason": cand["reason"],
                "heavy_deps": cand.get("heavy_deps") or [],
                "approach": (
                    f"Selective cherry-pick from {cand['target_file']} into skills/{clean_mod}/adapter.py."
                    if cand["status"] == "extractable"
                    else f"Skipped: {cand['reason']}."
                ),
            })
        if not feature_blueprint:
            # Fallback to non-boilerplate extracted tools/functions
            filtered_items = [
                x for x in (stage1["extracted_tools"] + stage1["extracted_functions"])
                if not (" /" in x and _BOILERPLATE_ROUTE_RE.search(x.split(" ", 1)[1]))
            ][:8]
            for idx, item in enumerate(filtered_items, start=1):
                clean_mod = _slugify(f"{stage1['slug']}_{item.replace('()', '')}")
                feature_blueprint.append({
                    "module": clean_mod,
                    "capability": item,
                    "kind": "utility",
                    "target_file": (stage1["entry_files"][0] if stage1["entry_files"] else ""),
                    "status": "extractable",
                    "reason": "Lightweight candidate",
                    "heavy_deps": [],
                    "approach": f"Extract as a lightweight standalone adapter in skills/{clean_mod}/adapter.py.",
                })

    return {
        "used_llm": False,
        "engine": "deterministic_heuristic",
        "already_have": already_have[:8],
        "upgrade_candidate": upgrade_candidate[:8],
        "new_skill": new_skill[:8],
        "feature_blueprint": feature_blueprint,
    }


def _try_llm_stage2_compare(stage1: dict[str, Any], heuristic: dict[str, Any]) -> dict[str, Any]:
    """Optional Stage-2 refinement using only the compact Stage-1 JSON summary."""
    cfg = _resolve_free_llm()
    if cfg is None:
        return heuristic
    provider, base_url, api_key, model = cfg
    compact = {
        "name": stage1["name"],
        "category": stage1["category"],
        "tier": stage1["tier"],
        "summary": stage1["summary"][:200],
        "tools": stage1["extracted_tools"][:10],
        "functions": stage1["extracted_functions"][:10],
        "commands": stage1["extracted_commands"][:8],
        "heuristic_new": heuristic["new_skill"][:6],
        "heuristic_upgrade": heuristic["upgrade_candidate"][:6],
        "heuristic_have": heuristic["already_have"][:6],
    }
    import httpx

    prompt = (
        "Compare this compact repo summary against NOVA OS (has hologram, clap wake, voice chat, vision, code fixer, "
        "screen_summarize, and GitHub/ZIP analyzer). Return STRICT JSON with keys: "
        "`already_have` (string[]), `upgrade_candidate` (string[]), `new_skill` (string[]). Max 5 short items each.\n"
        f"{json.dumps(compact)}"
    )
    try:
        with httpx.Client(timeout=18.0) as client:
            resp = client.post(
                f"{base_url}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.1,
                    "max_tokens": 350,
                    "stream": False,
                },
            )
        if resp.status_code >= 400:
            return heuristic
        raw = (((resp.json().get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
        m = re.search(r"\{[\s\S]*\}", str(raw))
        if not m:
            return heuristic
        parsed = json.loads(m.group(0))
        return {
            "used_llm": True,
            "engine": f"{provider} ({model})",
            "already_have": [str(x) for x in (parsed.get("already_have") or heuristic["already_have"])][:8],
            "upgrade_candidate": [str(x) for x in (parsed.get("upgrade_candidate") or heuristic["upgrade_candidate"])][:8],
            "new_skill": [str(x) for x in (parsed.get("new_skill") or heuristic["new_skill"])][:8],
            "feature_blueprint": heuristic["feature_blueprint"],
        }
    except Exception:
        return heuristic


def _record_in_plugins_registry(report: dict[str, Any]) -> None:
    """Updates plugins/skills_registry.json cleanly without overwriting protected core modules."""
    reg = load_registry()
    skills = list(reg.get("skills") or [])
    pid = report["id"]
    for existing in skills:
        if existing.get("id") == pid and existing.get("protected"):
            return

    record = {
        "id": pid,
        "name": report["name"],
        "description": report["summary"][:280],
        "category": report["category"],
        "source": report["source"],
        "repoUrl": report["source_ref"] if report["source"] == "github" else None,
        "version": "0.1.0",
        "protected": False,
        "installed": False,
        "disk_size_mb": report["estimated_install_mb"],
        "ram_tier": "HIGH" if report["estimated_install_mb"] > 300 else ("MEDIUM" if report["estimated_install_mb"] > 80 else "LOW"),
        "requires_gpu": any(d in " ".join(report["blocked_deps"]).lower() for d in ("cuda", "nvidia-", "torch")),
        "offline_capable": not bool(report["required_env_keys"]),
        "venv_path": None,
        "entry_point": (report["entry_files"][0] if report["entry_files"] else "README.md"),
        "capabilities": sorted(set([report["category"], report["tier"], *report["extracted_tools"][:4]]))[:10],
        "health_status": "recorded_only",
        "risk_level": report["risk_level"],
        "tier": report["tier"],
        "tier_label": report["tier_label"],
        "blocked_auto_install": report["blocked_auto_install"],
        "extracted_tools": report["extracted_tools"],
        "extracted_functions": report["extracted_functions"],
        "extracted_commands": report["extracted_commands"],
        "comparison": report["comparison"],
        "feature_blueprint": report["comparison"]["feature_blueprint"],
        "runnable_status": "Recorded Only",
    }
    skills = [s for s in skills if s.get("id") != pid]
    skills.append(record)
    reg["skills"] = skills
    save_registry(reg)


def analyze_repo(
    adapter_manager: AdapterManager,
    *,
    github_url: str | None = None,
    zip_bytes: bytes | None = None,
    zip_filename: str = "upload.zip",
) -> dict[str, Any]:
    """Full Stage 1 + Stage 2 Evolution Analysis with guaranteed temp-dir cleanup."""
    if not github_url and zip_bytes is None:
        raise ValueError("Provide either github_url or a .zip upload.")
    if zip_bytes is not None and len(zip_bytes) > MAX_ARCHIVE_BYTES:
        raise ValueError("Uploaded .zip exceeds 150 MB safety limit.")

    tmp_root = Path(tempfile.mkdtemp(prefix="nova_evo_"))
    try:
        archive_path = tmp_root / "repo.zip"
        extract_dir = tmp_root / "extracted"
        extract_dir.mkdir(parents=True, exist_ok=True)

        if github_url:
            repo_name, source_ref = _download_github_zip(github_url, archive_path)
            source = "github"
        else:
            archive_path.write_bytes(zip_bytes or b"")
            repo_name = re.sub(r"\.zip$", "", Path(zip_filename).name, flags=re.I)
            repo_name = re.sub(r"-(main|master)$", "", repo_name, flags=re.I) or "uploaded-repo"
            source_ref = Path(zip_filename).name
            source = "zip"

        _safe_extract_zip(archive_path, extract_dir)
        stage1 = _stage1_static_scan(extract_dir, repo_name, source, source_ref)
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)

    adapter_skills = adapter_manager.list_skills()
    plugin_skills = list(load_registry().get("skills") or [])
    heuristic = _heuristic_stage2_compare(stage1, adapter_skills, plugin_skills)
    comparison = _try_llm_stage2_compare(stage1, heuristic)
    report = {**stage1, "comparison": comparison, "feature_blueprint": comparison["feature_blueprint"]}
    _record_in_plugins_registry(report)
    return report


def run_sandbox_check(adapter_path: Path, timeout_sec: float = SANDBOX_TIMEOUT_SEC) -> dict[str, Any]:
    """Runs an isolated Python subprocess smoke test with a strict 10-second timeout."""
    script = (
        "import importlib.util, json, sys\n"
        "p = sys.argv[1]\n"
        "spec = importlib.util.spec_from_file_location('_nova_sbx', p)\n"
        "mod = importlib.util.module_from_spec(spec)\n"
        "spec.loader.exec_module(mod)\n"
        "fn = getattr(mod, 'run', None)\n"
        "if not callable(fn):\n"
        "    raise RuntimeError('Missing callable run()')\n"
        "out = fn(text_or_prompt='nova sandbox dry-run')\n"
        "print(json.dumps(out, default=str)[:400])\n"
    )
    t0 = time.perf_counter()
    try:
        proc = subprocess.run(
            [sys.executable, "-I", "-c", script, str(adapter_path)],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        duration_ms = int((time.perf_counter() - t0) * 1000)
        if proc.returncode == 0:
            return {
                "passed": True,
                "timed_out": False,
                "duration_ms": duration_ms,
                "stdout_preview": (proc.stdout or "").strip()[:300],
                "error": None,
            }
        return {
            "passed": False,
            "timed_out": False,
            "duration_ms": duration_ms,
            "stdout_preview": (proc.stdout or "").strip()[:200],
            "error": ((proc.stderr or "") or f"Exit code {proc.returncode}").strip()[:300],
        }
    except subprocess.TimeoutExpired:
        duration_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "passed": False,
            "timed_out": True,
            "duration_ms": duration_ms,
            "stdout_preview": "",
            "error": f"Sandbox killed after {timeout_sec:.0f}s timeout.",
        }


def prepare_evolution_candidate(adapter_manager: AdapterManager, spec: dict[str, Any]) -> dict[str, Any]:
    """Stages candidate adapter.py for Tier 1/2 and runs the 10-second isolated subprocess test."""
    tier = str(spec.get("tier") or "simple_tool")
    if tier == "standalone_app":
        raise ValueError("Tier 3 standalone apps cannot be auto-merged. Review the Feature Blueprint instead.")
    if bool(spec.get("blocked_auto_install")):
        raise ValueError("Blocked by heavy/unsafe dependency safeguard.")
    if str(spec.get("risk_level") or "LOW").upper() == "HIGH":
        raise ValueError("HIGH risk repositories cannot be auto-generated or sandboxed.")

    raw_id = str(spec.get("slug") or spec.get("id") or spec.get("name") or "").strip()
    if not raw_id:
        raise ValueError("Skill id or name is required.")
    slug = _slugify(raw_id)
    plugin_id = _plugin_id(str(spec.get("id") or raw_id))

    # Core Lock: never overwrite protected modules
    for existing in load_registry().get("skills") or []:
        if existing.get("id") == plugin_id and existing.get("protected"):
            raise ValueError(f"Core Lock: cannot modify protected module '{plugin_id}'.")

    llm_code, provider_label = _try_llm_generate(spec, slug)
    used_llm = llm_code is not None
    code = llm_code if llm_code is not None and _is_safe_adapter_code(llm_code) else build_fallback_adapter_code(spec, slug)

    sdir = _staging_dir(adapter_manager.base_dir, slug)
    sdir.mkdir(parents=True, exist_ok=True)
    staged_file = sdir / "adapter.py"
    staged_file.write_text(code, encoding="utf-8")

    sandbox = run_sandbox_check(staged_file, timeout_sec=SANDBOX_TIMEOUT_SEC)

    live_path = adapter_manager.base_dir / "skills" / slug / "adapter.py"
    is_upgrade = live_path.is_file()
    old_text = live_path.read_text(encoding="utf-8", errors="ignore") if is_upgrade else ""
    diff_lines = list(
        difflib.unified_diff(
            old_text.splitlines(),
            code.splitlines(),
            fromfile=f"skills/{slug}/adapter.py (current)" if is_upgrade else "/dev/null",
            tofile=f"skills/{slug}/adapter.py (candidate)",
            lineterm="",
        )
    )
    diff_preview = "\n".join(diff_lines[:80])

    meta = {
        "slug": slug,
        "plugin_id": plugin_id,
        "name": str(spec.get("name") or slug),
        "description": str(spec.get("description") or spec.get("summary") or f"Learned adapter for {slug}.")[:240],
        "sandbox_passed": bool(sandbox["passed"]),
        "duration_ms": sandbox["duration_ms"],
        "used_llm": used_llm,
        "generator": provider_label or "safe_fallback_template",
        "is_upgrade": is_upgrade,
    }
    (sdir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    return {
        "ok": True,
        "slug": slug,
        "plugin_id": plugin_id,
        "staged_path": str(staged_file.relative_to(adapter_manager.base_dir).as_posix()),
        "sandbox_passed": sandbox["passed"],
        "timed_out": sandbox["timed_out"],
        "duration_ms": sandbox["duration_ms"],
        "stdout_preview": sandbox["stdout_preview"],
        "error": sandbox["error"],
        "used_llm": used_llm,
        "generator": meta["generator"],
        "is_upgrade": is_upgrade,
        "diff_preview": diff_preview,
    }


def approve_evolution_candidate(adapter_manager: AdapterManager, slug: str) -> dict[str, Any]:
    """Commits a sandbox-verified staged adapter with max 1 `v_prev` backup and registers it Ready to Run."""
    clean_slug = _slugify(slug)
    sdir = _staging_dir(adapter_manager.base_dir, clean_slug)
    staged_file = sdir / "adapter.py"
    meta_file = sdir / "meta.json"
    if not staged_file.is_file() or not meta_file.is_file():
        raise FileNotFoundError(f"No staged candidate found for '{clean_slug}'. Run Sandbox Test first.")

    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    if not meta.get("sandbox_passed"):
        raise ValueError("Cannot approve candidate that has not passed the 10-second sandbox test.")

    plugin_id = str(meta.get("plugin_id") or _plugin_id(clean_slug))
    # Core Lock check
    for existing in load_registry().get("skills") or []:
        if existing.get("id") == plugin_id and existing.get("protected"):
            raise ValueError(f"Core Lock: cannot overwrite protected module '{plugin_id}'.")

    rel_entry = f"skills/{clean_slug}/adapter.py"
    live_path = (adapter_manager.base_dir / rel_entry).resolve()
    live_path.relative_to(adapter_manager.base_dir / "skills")

    backup_created = False
    if live_path.is_file():
        bdir = _backup_dir(adapter_manager.base_dir, clean_slug)
        if bdir.exists():
            shutil.rmtree(bdir)
        bdir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(live_path, bdir / "adapter.py")
        backup_created = True

    live_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(staged_file, live_path)

    skill_entry = adapter_manager.register_skill(
        name=clean_slug,
        description=str(meta.get("description") or f"Verified adapter for {clean_slug}"),
        entry_point=rel_entry,
        function="run",
        parameters={"text_or_prompt": {"type": "string", "default": ""}},
        enabled=True,
    )

    reg = load_registry()
    skills = list(reg.get("skills") or [])
    updated_plugin = None
    for idx, item in enumerate(skills):
        if item.get("id") == plugin_id or _slugify(str(item.get("name", ""))) == clean_slug:
            item["installed"] = True
            item["health_status"] = "healthy"
            item["runnable_status"] = "Ready to Run"
            item["entry_point"] = rel_entry
            skills[idx] = item
            updated_plugin = item
            break
    if updated_plugin is not None:
        reg["skills"] = skills
        save_registry(reg)

    shutil.rmtree(sdir, ignore_errors=True)
    return {
        "ok": True,
        "slug": clean_slug,
        "entry_point": rel_entry,
        "backup_created": backup_created,
        "has_backup": has_skill_backup(adapter_manager.base_dir, clean_slug),
        "skill": skill_entry,
        "plugin": updated_plugin,
        "runnable_status": "Ready to Run",
    }


def cherry_pick_skill(
    adapter_manager: AdapterManager,
    *,
    github_url: str,
    skill_name: str,
    target_file: str,
    source_override: str | None = None,
) -> dict[str, Any]:
    """
    Fetches ONLY the specific target file directly from GitHub raw (zero full archive download),
    checks imports against the heavy blocklist, generates a standalone lightweight adapter.py,
    and runs the existing 10-second isolated subprocess sandbox test, staging for human approval.
    """
    clean_name = skill_name.strip()
    clean_target = target_file.strip().replace("\\", "/").lstrip("/")
    if not clean_name:
        raise ValueError("skill_name is required.")
    if not clean_target or ".." in clean_target.split("/"):
        raise ValueError("Invalid target_file path.")

    slug = _slugify(clean_name)
    plugin_id = _plugin_id(clean_name)
    for existing in load_registry().get("skills") or []:
        if existing.get("id") == plugin_id and existing.get("protected"):
            raise ValueError(f"Core Lock: cannot overwrite protected module '{plugin_id}'.")

    source_text = source_override or ""
    repo_label = github_url.strip()
    if not source_text:
        m = _GITHUB_URL_RE.match(github_url.strip())
        if not m:
            raise ValueError("Provide a valid github_url for selective cherry-pick.")
        owner, repo = m.group(1), m.group(2)
        repo_label = f"{owner}/{repo}"
        import httpx

        branches = ["main", "master"]
        try:
            with httpx.Client(timeout=10.0, follow_redirects=True) as client:
                meta = client.get(
                    f"https://api.github.com/repos/{owner}/{repo}",
                    headers={"Accept": "application/vnd.github+json", "User-Agent": "NOVA-OS-SkillEvolution/1.0"},
                )
                if meta.status_code == 200:
                    br = str(meta.json().get("default_branch") or "").strip()
                    if br:
                        branches = [br] + [b for b in branches if b != br]
                for branch in branches:
                    raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{clean_target}"
                    resp = client.get(raw_url, headers={"User-Agent": "NOVA-OS-SkillEvolution/1.0"})
                    if resp.status_code == 200:
                        source_text = resp.text[:150_000]
                        break
        except Exception as exc:
            raise RuntimeError(f"Failed to fetch target file '{clean_target}': {exc}") from exc
        if not source_text:
            raise FileNotFoundError(f"Target file '{clean_target}' not found on {owner}/{repo}.")

    suffix = Path(clean_target).suffix.lower() or ".py"
    imports = _extract_imports_from_source(source_text, suffix)
    heavy_hits = _check_heavy_imports(imports)
    if heavy_hits:
        raise ValueError(f"Skill '{clean_name}' skipped: imports heavy dep(s): {', '.join(heavy_hits[:5])}")

    for sev, _pat, regex, detail in RISK_RULES:
        if sev == "HIGH" and regex.search(source_text):
            raise ValueError(f"HIGH security risk in '{clean_target}': {detail}")

    extracted_fns: set[str] = set()
    extracted_tools: set[str] = set()
    extracted_cmds: set[str] = set()
    extracted_env: set[str] = set()
    if suffix == ".py":
        _parse_python_file_ast(source_text, clean_target, extracted_fns, extracted_tools, extracted_cmds, extracted_env)
    else:
        _parse_js_file(source_text, extracted_fns, extracted_tools, extracted_env)

    spec = {
        "id": plugin_id,
        "slug": slug,
        "name": clean_name,
        "description": f"Cherry-picked from {repo_label} ({clean_target}).",
        "repo_url": github_url.strip(),
        "extracted_tools": sorted(extracted_tools)[:12],
        "extracted_functions": sorted(extracted_fns)[:12],
        "extracted_commands": sorted(extracted_cmds)[:8],
        "risk_level": "LOW",
        "tier": "simple_tool",
    }

    llm_code, provider_label = _try_llm_generate(spec, slug)
    used_llm = llm_code is not None
    code = (
        llm_code
        if llm_code is not None and _is_safe_adapter_code(llm_code)
        else build_fallback_adapter_code(spec, slug)
    )

    sdir = _staging_dir(adapter_manager.base_dir, slug)
    sdir.mkdir(parents=True, exist_ok=True)
    staged_file = sdir / "adapter.py"
    staged_file.write_text(code, encoding="utf-8")

    sandbox = run_sandbox_check(staged_file, timeout_sec=SANDBOX_TIMEOUT_SEC)

    live_path = adapter_manager.base_dir / "skills" / slug / "adapter.py"
    is_upgrade = live_path.is_file()
    old_text = live_path.read_text(encoding="utf-8", errors="ignore") if is_upgrade else ""
    diff_lines = list(
        difflib.unified_diff(
            old_text.splitlines(),
            code.splitlines(),
            fromfile=f"skills/{slug}/adapter.py (current)" if is_upgrade else "/dev/null",
            tofile=f"skills/{slug}/adapter.py (cherry-picked)",
            lineterm="",
        )
    )

    meta = {
        "slug": slug,
        "plugin_id": plugin_id,
        "name": clean_name,
        "description": spec["description"],
        "sandbox_passed": bool(sandbox["passed"]),
        "duration_ms": sandbox["duration_ms"],
        "used_llm": used_llm,
        "generator": provider_label or "safe_fallback_template",
        "is_upgrade": is_upgrade,
    }
    (sdir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    return {
        "ok": True,
        "slug": slug,
        "plugin_id": plugin_id,
        "target_file": clean_target,
        "staged_path": str(staged_file.relative_to(adapter_manager.base_dir).as_posix()),
        "sandbox_passed": sandbox["passed"],
        "timed_out": sandbox["timed_out"],
        "duration_ms": sandbox["duration_ms"],
        "stdout_preview": sandbox["stdout_preview"],
        "error": sandbox["error"],
        "used_llm": used_llm,
        "generator": meta["generator"],
        "is_upgrade": is_upgrade,
        "diff_preview": "\n".join(diff_lines[:80]),
    }


def rollback_evolution_skill(adapter_manager: AdapterManager, name: str) -> dict[str, Any]:
    """Restores the single `v_prev` backup for a given skill."""
    clean_slug = _slugify(name)
    bdir = _backup_dir(adapter_manager.base_dir, clean_slug)
    backup_file = bdir / "adapter.py"
    if not backup_file.is_file():
        raise FileNotFoundError(f"No v_prev backup available for '{clean_slug}'.")

    rel_entry = f"skills/{clean_slug}/adapter.py"
    live_path = (adapter_manager.base_dir / rel_entry).resolve()
    live_path.relative_to(adapter_manager.base_dir / "skills")
    live_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(backup_file, live_path)
    shutil.rmtree(bdir, ignore_errors=True)

    return {
        "ok": True,
        "slug": clean_slug,
        "restored_to": rel_entry,
        "has_backup": False,
        "message": f"Rolled back '{clean_slug}' to v_prev successfully.",
    }
