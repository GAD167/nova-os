"""
Sample on-demand skill adapter: screen_summarize.
Summarizes screen text or selected content using existing free OpenAI-compatible LLM env config.
Never hardcodes API keys or paid endpoints.
"""

from __future__ import annotations

import os
from typing import Any

MAX_INPUT_CHARS = 8_000

_FREE_PROVIDER_CANDIDATES = (
    ("freeai", "FREEAI_API_KEY", "FREEAI_BASE_URL", "https://www.freeai.com/api/v1", "FREEAI_MODEL", "auto/chat:free"),
    ("groq", "GROQ_API_KEY", "GROQ_BASE_URL", "https://api.groq.com/openai/v1", "GROQ_MODEL", "llama-3.1-8b-instant"),
    ("openrouter", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1", "OPENROUTER_MODEL", "openrouter/free"),
    ("nvidia", "NVIDIA_API_KEY", "NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1", "NVIDIA_MODEL", "meta/llama-3.3-70b-instruct"),
)


def _clean_key(raw: str | None) -> str:
    val = (raw or "").strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    if val.lower().startswith("bearer "):
        val = val[7:].strip()
    return val


def _resolve_free_llm_config() -> tuple[str, str, str, str] | None:
    """Returns (provider, base_url, api_key, model) from env vars, or None if unconfigured."""
    override_key = _clean_key(os.getenv("NOVA_LLM_API_KEY"))
    override_base = (os.getenv("NOVA_LLM_BASE_URL") or "").strip().rstrip("/")
    override_model = (os.getenv("NOVA_LLM_MODEL") or "").strip()
    if override_key and override_base and override_model:
        return (os.getenv("NOVA_LLM_PROVIDER", "custom").strip() or "custom", override_base, override_key, override_model)

    for provider, key_env, base_env, default_base, model_env, default_model in _FREE_PROVIDER_CANDIDATES:
        api_key = _clean_key(os.getenv(key_env))
        if api_key:
            base_url = (os.getenv(base_env) or default_base).strip().rstrip("/")
            model = (os.getenv(model_env) or default_model).strip()
            return (provider, base_url, api_key, model)
    return None


def _short_fallback_excerpt(text: str, limit: int = 240) -> str:
    compact = " ".join(text.split())
    if len(compact) <= limit:
        return compact
    return compact[: limit - 1].rstrip() + "…"


def run(text_or_prompt: str = "") -> dict[str, Any]:
    """Summarizes screen text or selected content via the first configured free LLM API."""
    content = (text_or_prompt or "").strip()
    if not content:
        return {
            "ok": False,
            "skill": "screen_summarize",
            "used_llm": False,
            "summary": "No screen text or prompt provided.",
        }

    clipped = content[:MAX_INPUT_CHARS]
    cfg = _resolve_free_llm_config()
    if cfg is None:
        return {
            "ok": False,
            "skill": "screen_summarize",
            "used_llm": False,
            "error": (
                "No free LLM API key found in environment. Set one of: "
                "FREEAI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, or NVIDIA_API_KEY."
            ),
            "fallback_excerpt": _short_fallback_excerpt(clipped),
        }

    provider, base_url, api_key, model = cfg
    import httpx  # lazy import so adapter module stays tiny when idle

    payload = {
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": (
                    "Summarize the user's screen text clearly in 2-4 concise bullet points or sentences. "
                    "Use plain text with no emojis or filler."
                ),
            },
            {"role": "user", "content": clipped},
        ],
        "temperature": 0.25,
        "max_tokens": 320,
        "stream": False,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    with httpx.Client(timeout=25.0) as client:
        resp = client.post(f"{base_url}/chat/completions", headers=headers, json=payload)

    if resp.status_code >= 400:
        return {
            "ok": False,
            "skill": "screen_summarize",
            "used_llm": True,
            "provider": provider,
            "model": model,
            "error": f"{provider.upper()} HTTP {resp.status_code}: {resp.text[:180]}",
        }

    data = resp.json()
    choices = data.get("choices") or []
    message = (choices[0].get("message") or {}) if choices else {}
    summary = str(message.get("content") or "").strip()
    return {
        "ok": True,
        "skill": "screen_summarize",
        "used_llm": True,
        "provider": provider,
        "model": model,
        "truncated": len(content) > MAX_INPUT_CHARS,
        "summary": summary,
    }
