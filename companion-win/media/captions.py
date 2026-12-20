"""
Caption Transcription Helper:
- Prefers FREE Groq Whisper API (`whisper-large-v3-turbo`, zero local RAM) when key is set.
- Optional local `faster-whisper` fallback strictly when requested & installed.
- Never logs or prints API keys.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import List

from .ffmpeg_engine import CaptionSegment


def transcribe_for_captions(
    media_path: Path,
    groq_api_key: str | None = None,
    prefer_local: bool = False,
) -> tuple[List[CaptionSegment], str]:
    """Returns (segments, backend_used)."""
    key = (groq_api_key or os.getenv("GROQ_API_KEY") or "").strip()

    if key and not prefer_local:
        import httpx  # type: ignore

        with media_path.open("rb") as fh:
            res = httpx.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {key}"},
                files={"file": (media_path.name, fh, "application/octet-stream")},
                data={"model": "whisper-large-v3-turbo", "response_format": "verbose_json"},
                timeout=60.0,
            )
        res.raise_for_status()
        payload = res.json()
        raw_segments = payload.get("segments") or []
        segments = [
            CaptionSegment(
                start_sec=float(s.get("start", 0.0)),
                end_sec=float(s.get("end", 1.5)),
                text=str(s.get("text", "")).strip(),
            )
            for s in raw_segments
            if str(s.get("text", "")).strip()
        ]
        return segments, "groq-whisper"

    try:
        from faster_whisper import WhisperModel  # type: ignore

        model = WhisperModel("tiny", device="cpu", compute_type="int8")
        raw_segs, _info = model.transcribe(str(media_path))
        segments = [
            CaptionSegment(start_sec=float(s.start), end_sec=float(s.end), text=s.text.strip())
            for s in raw_segs
            if s.text.strip()
        ]
        return segments, "faster-whisper-local"
    except ImportError as exc:
        raise RuntimeError(
            "No Groq API key configured and optional faster-whisper is not installed."
        ) from exc
