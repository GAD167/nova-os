"""
Safe, lightweight adapter generator for LOW-risk Recorded Only plugins.
Uses configured free LLM env vars (never hardcoded keys/paid APIs), validates Python AST
before writing, and falls back to a clean local template if no key is set or validation fails.
Never executes generated code during generation.
"""

from __future__ import annotations

import ast
import os
import re
from pathlib import Path
from typing import Any

from adapter_manager import AdapterManager
from skill_manager import load_registry, save_registry

_UNSAFE_PATTERNS = (
    re.compile(r"\bos\.system\s*\("),
    re.compile(r"subprocess\.(?:Popen|run|call)\([^)]*shell\s*=\s*True", re.I),
    re.compile(r"\beval\s*\("),
    re.compile(r"\bexec\s*\("),
    re.compile(r"\bshutil\.rmtree\s*\("),
)

_FREE_PROVIDER_CANDIDATES = (
    ("freeai", "FREEAI_API_KEY", "FREEAI_BASE_URL", "https://www.freeai.com/api/v1", "FREEAI_MODEL", "auto/chat:free"),
    ("groq", "GROQ_API_KEY", "GROQ_BASE_URL", "https://api.groq.com/openai/v1", "GROQ_MODEL", "llama-3.1-8b-instant"),
    ("openrouter", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1", "OPENROUTER_MODEL", "openrouter/free"),
    ("nvidia", "NVIDIA_API_KEY", "NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1", "NVIDIA_MODEL", "meta/llama-3.3-70b-instruct"),
)


def _slugify(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9_]+", "_", raw.lower()).strip("_")[:40]
    return slug or "custom_skill"


def _clean_key(raw: str | None) -> str:
    val = (raw or "").strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    if val.lower().startswith("bearer "):
        val = val[7:].strip()
    return val


def _resolve_free_llm() -> tuple[str, str, str, str] | None:
    override_key = _clean_key(os.getenv("NOVA_LLM_API_KEY"))
    override_base = (os.getenv("NOVA_LLM_BASE_URL") or "").strip().rstrip("/")
    override_model = (os.getenv("NOVA_LLM_MODEL") or "").strip()
    if override_key and override_base and override_model:
        return (os.getenv("NOVA_LLM_PROVIDER", "custom").strip() or "custom", override_base, override_key, override_model)
    for provider, key_env, base_env, default_base, model_env, default_model in _FREE_PROVIDER_CANDIDATES:
        api_key = _clean_key(os.getenv(key_env))
        if api_key:
            return (
                provider,
                (os.getenv(base_env) or default_base).strip().rstrip("/"),
                api_key,
                (os.getenv(model_env) or default_model).strip(),
            )
    return None


def _is_safe_adapter_code(code: str) -> bool:
    if "def run(" not in code:
        return False
    for pat in _UNSAFE_PATTERNS:
        if pat.search(code):
            return False
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return False
    return any(isinstance(node, ast.FunctionDef) and node.name == "run" for node in tree.body)


def _strip_code_fence(text: str) -> str:
    m = re.search(r"```(?:python|py)?\s*\r?\n([\s\S]*?)```", text, re.I)
    return m.group(1).strip() if m else text.strip()


def build_fallback_adapter_code(spec: dict[str, Any], slug: str) -> str:
    name = str(spec.get("name") or slug)
    description = str(spec.get("description") or f"Lightweight adapter generated from {name}.")
    repo_url = str(spec.get("repo_url") or spec.get("repoUrl") or "")
    tools = [str(x) for x in (spec.get("extracted_tools") or [])][:16]
    funcs = [str(x) for x in (spec.get("extracted_functions") or [])][:16]
    cmds = [str(x) for x in (spec.get("extracted_commands") or [])][:12]

    return f'''"""
Auto-generated NOVA OS lightweight adapter for: {name}
Mode: Safe offline template (no arbitrary shell execution).
"""

from __future__ import annotations

from typing import Any

SKILL_NAME = {slug!r}
REPO_NAME = {name!r}
REPO_URL = {repo_url!r}
DESCRIPTION = {description!r}
LEARNED_TOOLS = {tools!r}
LEARNED_FUNCTIONS = {funcs!r}
LEARNED_COMMANDS = {cmds!r}


def run(text_or_prompt: str = "") -> dict[str, Any]:
    """Returns matching learned tools/functions/commands for the user's prompt."""
    query = (text_or_prompt or "").strip().lower()
    if not query:
        return {{
            "ok": True,
            "skill": SKILL_NAME,
            "repo": REPO_NAME,
            "summary": DESCRIPTION,
            "tools": LEARNED_TOOLS,
            "functions": LEARNED_FUNCTIONS,
            "commands": LEARNED_COMMANDS,
        }}

    matches = [
        item
        for item in (LEARNED_TOOLS + LEARNED_FUNCTIONS + LEARNED_COMMANDS)
        if any(tok in item.lower() for tok in query.split())
    ]
    return {{
        "ok": True,
        "skill": SKILL_NAME,
        "repo": REPO_NAME,
        "query": text_or_prompt.strip(),
        "matches": matches or (LEARNED_TOOLS + LEARNED_COMMANDS)[:6],
        "note": "Generated from static repo inspection (safe template, no code executed).",
    }}
'''


def _try_llm_generate(spec: dict[str, Any], slug: str) -> tuple[str | None, str | None]:
    cfg = _resolve_free_llm()
    if cfg is None:
        return None, None
    provider, base_url, api_key, model = cfg
    import httpx  # lazy import

    prompt = (
        "Write a single minimal, safe Python 3.11 module for NOVA OS companion-win.\n"
        "Rules: ONLY stdlib imports, define `def run(text_or_prompt: str = '') -> dict:`, "
        "NO subprocess/os.system/eval/exec/shutil.rmtree, return concise JSON-serializable dict.\n"
        f"Skill slug: {slug}\n"
        f"Repo: {spec.get('name')}\n"
        f"Description: {spec.get('description', '')}\n"
        f"Tools: {spec.get('extracted_tools', [])}\n"
        f"Functions: {spec.get('extracted_functions', [])}\n"
        f"Commands: {spec.get('extracted_commands', [])}\n"
        "Output ONLY valid Python code."
    )
    try:
        with httpx.Client(timeout=25.0) as client:
            resp = client.post(
                f"{base_url}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.2,
                    "max_tokens": 700,
                    "stream": False,
                },
            )
        if resp.status_code >= 400:
            return None, None
        content = (((resp.json().get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
        candidate = _strip_code_fence(str(content))
        if _is_safe_adapter_code(candidate):
            return candidate + "\n", f"{provider} ({model})"
    except Exception:
        return None, None
    return None, None


def generate_and_register_adapter(
    adapter_manager: AdapterManager,
    spec: dict[str, Any],
) -> dict[str, Any]:
    """Generates `skills/<slug>/adapter.py`, registers it enabled, and marks plugin Ready to Run."""
    risk = str(spec.get("risk_level") or "LOW").upper()
    if risk == "HIGH":
        raise ValueError("Refusing to auto-generate adapter for a HIGH risk repository.")

    raw_id = str(spec.get("id") or spec.get("name") or "").strip()
    if not raw_id:
        raise ValueError("Plugin id or name is required.")
    slug = _slugify(raw_id)
    plugin_id = re.sub(r"[^a-z0-9-]+", "-", raw_id.lower()).strip("-")[:48] or slug.replace("_", "-")

    # Never overwrite protected core modules
    reg = load_registry()
    for existing in reg.get("skills") or []:
        if existing.get("id") == plugin_id and existing.get("protected"):
            raise ValueError(f"Cannot generate adapter over protected core module: {plugin_id}")

    llm_code, provider_label = _try_llm_generate(spec, slug)
    used_llm = llm_code is not None
    code = llm_code if llm_code is not None else build_fallback_adapter_code(spec, slug)

    rel_entry = f"skills/{slug}/adapter.py"
    target_path = (adapter_manager.base_dir / rel_entry).resolve()
    target_path.relative_to(adapter_manager.base_dir)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_text(code, encoding="utf-8")

    description = str(spec.get("description") or f"Learned adapter for {spec.get('name') or slug}.")[:240]
    adapter_entry = adapter_manager.register_skill(
        name=slug,
        description=description,
        entry_point=rel_entry,
        function="run",
        parameters={
            "text_or_prompt": {
                "type": "string",
                "description": "Optional query or text for this learned adapter.",
                "default": "",
            }
        },
        enabled=True,
    )

    # Update plugins/skills_registry.json entry -> Ready to Run
    updated_plugin: dict[str, Any] | None = None
    skills = list(reg.get("skills") or [])
    for idx, item in enumerate(skills):
        if item.get("id") == plugin_id:
            item["installed"] = True
            item["health_status"] = "healthy"
            item["runnable_status"] = "Ready to Run"
            item["entry_point"] = rel_entry
            if spec.get("extracted_tools"):
                item["extracted_tools"] = list(spec["extracted_tools"])[:16]
            if spec.get("extracted_functions"):
                item["extracted_functions"] = list(spec["extracted_functions"])[:16]
            if spec.get("extracted_commands"):
                item["extracted_commands"] = list(spec["extracted_commands"])[:12]
            skills[idx] = item
            updated_plugin = item
            break

    if updated_plugin is None:
        updated_plugin = {
            "id": plugin_id,
            "name": str(spec.get("name") or slug)[:100],
            "description": description,
            "category": str(spec.get("category") or "general"),
            "source": str(spec.get("source") or "github"),
            "repoUrl": spec.get("repo_url") or spec.get("repoUrl"),
            "version": "0.1.0",
            "protected": False,
            "installed": True,
            "disk_size_mb": float(spec.get("disk_size_mb") or 0.1),
            "ram_tier": str(spec.get("ram_tier") or "LOW"),
            "requires_gpu": False,
            "offline_capable": True,
            "venv_path": None,
            "entry_point": rel_entry,
            "capabilities": list(spec.get("capabilities") or [str(spec.get("category") or "general")])[:12],
            "health_status": "healthy",
            "risk_level": risk if risk in ("LOW", "MEDIUM") else "LOW",
            "extracted_tools": list(spec.get("extracted_tools") or [])[:16],
            "extracted_functions": list(spec.get("extracted_functions") or [])[:16],
            "extracted_commands": list(spec.get("extracted_commands") or [])[:12],
            "runnable_status": "Ready to Run",
        }
        skills.append(updated_plugin)

    reg["skills"] = skills
    save_registry(reg)

    return {
        "ok": True,
        "adapter_name": slug,
        "adapter_path": rel_entry,
        "used_llm": used_llm,
        "generator": provider_label or "safe_fallback_template",
        "skill": adapter_entry,
        "plugin": updated_plugin,
    }
