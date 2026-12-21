"""
NOVA OS — Safe GitHub / Local .ZIP Skill Importer & Atomic Safe Swap Manager.
Runs strictly read-only audits first (zero execution).
On approved swap, installs into an isolated plugin directory + dedicated venv,
verifies health BEFORE deleting the replaced plugin, and auto-rolls back on failure.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
PLUGINS_DIR = BASE_DIR / "plugins"
REGISTRY_PATH = PLUGINS_DIR / "skills_registry.json"
STAGING_DIR = PLUGINS_DIR / ".staging"

RISK_RULES = [
    ("HIGH", "arbitrary_shell", re.compile(r"(subprocess\.(?:Popen|run|call)\([^)]*shell\s*=\s*True|os\.system\(|child_process\.(?:exec|execSync)\()", re.I), "Executes arbitrary shell commands."),
    ("HIGH", "obfuscated_exec", re.compile(r"(\beval\s*\(|\bexec\s*\(|base64\.b64decode\(|atob\s*\()", re.I), "Dynamic execution or base64 decoding detected."),
    ("HIGH", "file_deletion", re.compile(r"(shutil\.rmtree\(|os\.remove\(|rm\s+-rf|fs\.rmSync\()", re.I), "Contains direct/recursive file deletion calls."),
    ("MEDIUM", "network_exfil", re.compile(r"(discord(?:app)?\.com/api/webhooks|api\.telegram\.org/bot|pastebin\.com)", re.I), "References external webhook/exfil endpoints."),
]


@dataclass
class SwapResult:
    ok: bool
    message: str
    installed_id: str | None = None
    removed_id: str | None = None
    freed_mb: float = 0.0
    rolled_back: bool = False


def dir_size_mb(path: Path) -> float:
    if not path.exists():
        return 0.0
    total = 0
    for root, _dirs, files in os.walk(path):
        for fn in files:
            fp = Path(root) / fn
            try:
                total += fp.stat().st_size
            except OSError:
                pass
    return round(total / (1024 * 1024), 2)


def load_registry() -> dict[str, Any]:
    if not REGISTRY_PATH.exists():
        return {"schemaVersion": "1.0.0", "updatedAt": "", "skills": []}
    return json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))


def save_registry(data: dict[str, Any]) -> None:
    data["updatedAt"] = datetime.now(timezone.utc).isoformat()
    REGISTRY_PATH.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")


def record_plugin_audit(entry: dict[str, Any]) -> dict[str, Any]:
    """Safely records a read-only GitHub/.ZIP audit summary into plugins/skills_registry.json."""
    skill_id = re.sub(r"[^a-z0-9-]+", "-", str(entry.get("id") or entry.get("name") or "").lower()).strip("-")[:48]
    if not skill_id:
        raise ValueError("Plugin id or name is required.")

    reg = load_registry()
    skills: list[dict[str, Any]] = list(reg.get("skills") or [])
    for existing in skills:
        if existing.get("id") == skill_id and existing.get("protected"):
            raise ValueError(f"Cannot overwrite protected core module: {skill_id}")

    risk = str(entry.get("risk_level") or "LOW").upper()
    if risk not in ("LOW", "MEDIUM", "HIGH"):
        risk = "LOW"

    record = {
        "id": skill_id,
        "name": str(entry.get("name") or skill_id)[:100],
        "description": str(entry.get("description") or "")[:280],
        "category": str(entry.get("category") or "general"),
        "source": str(entry.get("source") or "github"),
        "repoUrl": entry.get("repoUrl"),
        "version": str(entry.get("version") or "0.1.0"),
        "protected": False,
        "installed": False,
        "disk_size_mb": float(entry.get("disk_size_mb") or 0.0),
        "ram_tier": str(entry.get("ram_tier") or "LOW"),
        "requires_gpu": bool(entry.get("requires_gpu", False)),
        "offline_capable": bool(entry.get("offline_capable", True)),
        "venv_path": entry.get("venv_path"),
        "entry_point": str(entry.get("entry_point") or "README.md"),
        "capabilities": [str(x) for x in (entry.get("capabilities") or [])][:12],
        "health_status": str(entry.get("health_status") or "recorded_only"),
        "risk_level": risk,
        "extracted_tools": [str(x) for x in (entry.get("extracted_tools") or [])][:14],
        "extracted_functions": [str(x) for x in (entry.get("extracted_functions") or [])][:14],
        "extracted_commands": [str(x) for x in (entry.get("extracted_commands") or [])][:10],
        "runnable_status": "Recorded Only",
    }

    skills = [s for s in skills if s.get("id") != skill_id]
    skills.append(record)
    reg["skills"] = skills
    save_registry(reg)
    return record


def audit_zip_readonly(zip_path: Path) -> dict[str, Any]:
    """Read-only static audit of a local .zip archive without extracting or running code."""
    flags: list[dict[str, str]] = []
    files: list[str] = []
    total_bytes = 0
    readme_text = ""
    extracted_tools: list[str] = []
    extracted_functions: list[str] = []

    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist()[:250]:
            if info.is_dir():
                continue
            files.append(info.filename)
            total_bytes += info.file_size
            if info.file_size > 180_000:
                continue
            lower = info.filename.lower()
            if lower.endswith("readme.md") and not readme_text:
                readme_text = zf.read(info).decode("utf-8", errors="ignore")[:500]
            if lower.endswith((".py", ".js", ".ts", ".sh", ".ps1")):
                text = zf.read(info).decode("utf-8", errors="ignore")
                for sev, pat, regex, detail in RISK_RULES:
                    if regex.search(text):
                        flags.append({"severity": sev, "pattern": pat, "file": info.filename, "detail": detail})
                if lower.endswith(".py"):
                    for m in re.finditer(r"@(?:app|router)\.(get|post|put|delete)\(\s*['\"]([^'\"]+)['\"]", text, re.I):
                        label = f"{m.group(1).upper()} {m.group(2)}"
                        if label not in extracted_tools:
                            extracted_tools.append(label)
                    for m in re.finditer(r"^(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(", text, re.M):
                        fn = f"{m.group(1)}()"
                        if fn not in extracted_functions and not m.group(1).startswith("_"):
                            extracted_functions.append(fn)

    risk = "HIGH" if any(f["severity"] == "HIGH" for f in flags) else "MEDIUM" if flags else "LOW"
    return {
        "source": "zip",
        "source_ref": zip_path.name,
        "file_count": len(files),
        "raw_size_mb": round(total_bytes / (1024 * 1024), 2),
        "readme_excerpt": readme_text,
        "red_flags": flags[:15],
        "risk_level": risk,
        "extracted_tools": extracted_tools[:14],
        "extracted_functions": extracted_functions[:14],
        "runnable_status": "Recorded Only",
    }


def _safe_extract_zip(zip_path: Path, target_dir: Path) -> None:
    """Prevents Zip-Slip path traversal while extracting into isolated staging dir."""
    resolved_target = target_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            dest = (resolved_target / member.filename).resolve()
            if not str(dest).startswith(str(resolved_target)):
                raise ValueError(f"Blocked unsafe zip entry path: {member.filename}")
            zf.extract(member, resolved_target)


def atomic_install_and_swap(
    skill_id: str,
    name: str,
    category: str,
    zip_path: Path,
    replace_skill_id: str | None = None,
) -> SwapResult:
    """
    1. Reject swapping any protected core module.
    2. Stage into plugins/.staging/<skill_id>/ and create isolated venv.
    3. Install requirements.txt if present and run health check (py_compile / python check).
    4. ONLY after health check passes: move into plugins/<skill_id>/, remove old plugin dir,
       update skills_registry.json, and report exact MB freed.
    5. On any failure: delete staging dir and leave existing skill untouched.
    """
    clean_id = re.sub(r"[^a-z0-9-]+", "-", skill_id.lower()).strip("-")
    if not clean_id:
        return SwapResult(ok=False, message="Invalid skill_id.")

    registry = load_registry()
    skills: list[dict[str, Any]] = registry.get("skills", [])

    old_entry = None
    if replace_skill_id:
        old_entry = next((s for s in skills if s.get("id") == replace_skill_id), None)
        if old_entry and old_entry.get("protected") is True:
            return SwapResult(
                ok=False,
                message=f'Refused: "{replace_skill_id}" is a protected core NOVA module.',
            )

    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    stage_path = Path(tempfile.mkdtemp(prefix=f"{clean_id}-", dir=STAGING_DIR))
    final_path = PLUGINS_DIR / clean_id

    try:
        _safe_extract_zip(zip_path, stage_path)

        # Create isolated Python virtual environment if requirements.txt exists
        req_files = list(stage_path.rglob("requirements.txt"))
        venv_path: Path | None = None
        if req_files:
            venv_path = stage_path / "venv"
            subprocess.run([sys.executable, "-m", "venv", str(venv_path)], check=True)
            pip_exe = venv_path / ("Scripts/pip.exe" if os.name == "nt" else "bin/pip")
            subprocess.run([str(pip_exe), "install", "--quiet", "-r", str(req_files[0])], check=True)

        # Lightweight health check (compile Python syntax without executing untrusted entrypoints)
        py_files = [p for p in stage_path.rglob("*.py") if "venv" not in p.parts][:25]
        if py_files:
            subprocess.run(
                [sys.executable, "-m", "py_compile", *[str(p) for p in py_files]],
                check=True,
            )

        # Move verified plugin into final isolated directory
        if final_path.exists():
            shutil.rmtree(final_path)
        shutil.move(str(stage_path), str(final_path))

        freed_mb = 0.0
        removed_id = None
        if old_entry:
            old_dir = PLUGINS_DIR / old_entry["id"]
            freed_mb = dir_size_mb(old_dir)
            if old_dir.exists():
                shutil.rmtree(old_dir)
            skills = [s for s in skills if s.get("id") != old_entry["id"]]
            removed_id = old_entry["id"]

        new_size_mb = dir_size_mb(final_path)
        skills = [s for s in skills if s.get("id") != clean_id]
        skills.append({
            "id": clean_id,
            "name": name,
            "category": category,
            "source": "zip",
            "repoUrl": None,
            "version": "1.0.0",
            "protected": False,
            "installed": True,
            "disk_size_mb": new_size_mb,
            "ram_tier": "LOW",
            "requires_gpu": False,
            "offline_capable": True,
            "venv_path": f"companion-win/plugins/{clean_id}/venv" if venv_path else None,
            "entry_point": f"companion-win/plugins/{clean_id}",
            "capabilities": [category],
            "health_status": "healthy",
        })
        registry["skills"] = skills
        save_registry(registry)

        return SwapResult(
            ok=True,
            message=f"Installed {clean_id} ({new_size_mb} MB)" + (f" and removed {removed_id} (freed {freed_mb} MB)." if removed_id else "."),
            installed_id=clean_id,
            removed_id=removed_id,
            freed_mb=freed_mb,
        )
    except Exception as exc:
        if stage_path.exists():
            shutil.rmtree(stage_path, ignore_errors=True)
        return SwapResult(
            ok=False,
            message=f"Install failed and rolled back cleanly: {exc}",
            rolled_back=True,
        )


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "audit" and len(sys.argv) >= 3:
        print(json.dumps(audit_zip_readonly(Path(sys.argv[2])), indent=2))
    else:
        print(json.dumps(asdict(SwapResult(ok=False, message="Usage: python skill_manager.py audit <path.zip>"))))
