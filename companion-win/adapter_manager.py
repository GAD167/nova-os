"""
Lightweight, zero-daemon Modular Adapter Layer for NOVA OS companion-win.
Dynamically loads and executes only enabled skills from `skills_registry.json` on demand.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any


class SkillDisabledError(RuntimeError):
    """Raised when attempting to execute a skill whose `enabled` flag is false."""


class AdapterManager:
    """Manages on-demand loading, registration, toggling, and execution of local skill adapters."""

    def __init__(
        self,
        base_dir: Path | None = None,
        registry_path: Path | None = None,
    ) -> None:
        self.base_dir = (base_dir or Path(__file__).resolve().parent).resolve()
        self.registry_path = (registry_path or (self.base_dir / "skills_registry.json")).resolve()
        self._lock = threading.RLock()
        self._ensure_registry()

    def _ensure_registry(self) -> None:
        if not self.registry_path.exists():
            self._save_registry({"schemaVersion": "1.0.0", "skills": []})

    def _load_registry(self) -> dict[str, Any]:
        """Reads `skills_registry.json` safely, creating an empty registry if missing."""
        with self._lock:
            self._ensure_registry()
            try:
                raw = json.loads(self.registry_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise RuntimeError(f"Failed to read {self.registry_path.name}: {exc}") from exc

            if isinstance(raw, list):
                return {"schemaVersion": "1.0.0", "skills": raw}
            if isinstance(raw, dict):
                skills = raw.get("skills")
                if isinstance(skills, list):
                    return {"schemaVersion": str(raw.get("schemaVersion", "1.0.0")), "skills": skills}
                if isinstance(skills, dict):
                    return {"schemaVersion": str(raw.get("schemaVersion", "1.0.0")), "skills": list(skills.values())}
            return {"schemaVersion": "1.0.0", "skills": []}

    def _save_registry(self, data: dict[str, Any]) -> None:
        """Writes the registry atomically so concurrent requests cannot corrupt JSON."""
        with self._lock:
            self.registry_path.parent.mkdir(parents=True, exist_ok=True)
            serialized = json.dumps(data, indent=2) + "\n"
            fd, tmp_name = tempfile.mkstemp(
                prefix=".skills_registry_",
                suffix=".tmp",
                dir=str(self.registry_path.parent),
            )
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    fh.write(serialized)
                os.replace(tmp_name, self.registry_path)
            except Exception:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
                raise

    def _resolve_entry_point(self, entry_point: str) -> Path:
        candidate = (self.base_dir / entry_point).resolve()
        try:
            candidate.relative_to(self.base_dir)
        except ValueError as exc:
            raise ValueError(f"Skill entry_point escapes companion-win directory: {entry_point}") from exc
        return candidate

    def list_skills(self) -> list[dict[str, Any]]:
        return list(self._load_registry()["skills"])

    def get_skill(self, name: str) -> dict[str, Any] | None:
        target = name.strip()
        for entry in self._load_registry()["skills"]:
            if entry.get("name") == target:
                return dict(entry)
        return None

    def register_skill(
        self,
        name: str,
        description: str,
        entry_point: str,
        function: str = "run",
        parameters: dict[str, Any] | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        """Safely adds or updates a skill entry in `skills_registry.json`."""
        clean_name = name.strip()
        clean_entry = entry_point.strip().replace("\\", "/")
        clean_fn = function.strip()
        if not clean_name:
            raise ValueError("Skill name cannot be empty.")
        if not clean_entry:
            raise ValueError("Skill entry_point cannot be empty.")
        if not clean_fn:
            raise ValueError("Skill function name cannot be empty.")

        # Validate path stays inside companion-win root (no traversal).
        self._resolve_entry_point(clean_entry)

        record: dict[str, Any] = {
            "name": clean_name,
            "description": description.strip(),
            "entry_point": clean_entry,
            "function": clean_fn,
            "parameters": dict(parameters or {}),
            "enabled": bool(enabled),
        }

        with self._lock:
            registry = self._load_registry()
            skills: list[dict[str, Any]] = registry["skills"]
            for idx, existing in enumerate(skills):
                if existing.get("name") == clean_name:
                    skills[idx] = record
                    self._save_registry(registry)
                    return dict(record)
            skills.append(record)
            self._save_registry(registry)
        return dict(record)

    def toggle_skill(self, name: str, enabled: bool | None = None) -> dict[str, Any]:
        """Enables or disables a registered skill by name (flips current state if `enabled` is None)."""
        clean_name = name.strip()
        with self._lock:
            registry = self._load_registry()
            for entry in registry["skills"]:
                if entry.get("name") == clean_name:
                    entry["enabled"] = (not bool(entry.get("enabled", False))) if enabled is None else bool(enabled)
                    self._save_registry(registry)
                    return dict(entry)
        raise KeyError(f"Skill not found: {clean_name}")

    def run_skill(self, name: str, **kwargs: Any) -> Any:
        """
        Dynamically imports and executes an enabled skill on-demand.
        Drops the temporary module reference immediately after execution to keep memory low.
        """
        clean_name = name.strip()
        entry = self.get_skill(clean_name)
        if not entry:
            raise KeyError(f"Skill not found: {clean_name}")
        if not bool(entry.get("enabled", False)):
            raise SkillDisabledError(f"Skill '{clean_name}' is currently disabled.")

        entry_path = self._resolve_entry_point(str(entry["entry_point"]))
        if not entry_path.is_file():
            raise FileNotFoundError(f"Skill adapter file not found: {entry['entry_point']}")

        fn_name = str(entry.get("function") or "run")
        mod_name = f"_nova_adapter_{clean_name}_{uuid.uuid4().hex[:8]}"
        spec = importlib.util.spec_from_file_location(mod_name, str(entry_path))
        if spec is None or spec.loader is None:
            raise ImportError(f"Unable to load adapter spec for: {entry['entry_point']}")

        module = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = module
        try:
            spec.loader.exec_module(module)
            target_fn = getattr(module, fn_name, None)
            if not callable(target_fn):
                raise AttributeError(f"Adapter '{entry['entry_point']}' has no callable '{fn_name}'")
            return target_fn(**kwargs)
        finally:
            sys.modules.pop(mod_name, None)
