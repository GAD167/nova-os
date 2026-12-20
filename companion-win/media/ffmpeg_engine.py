"""
Pure FFmpeg CapCut-style Video Pipeline with Strict Mid-Range Laptop Guardrails.
- ZERO MoviePy frame loops: builds direct ffmpeg filter_complex graphs.
- Windows BELOW_NORMAL_PRIORITY_CLASS (0x00004000) + capped -threads.
- One-time hardware encoder detection (h264_qsv, h264_nvenc, h264_amf -> libx264 veryfast).
- Single-job render lock (never runs parallel heavy renders).
- Immediate Cancel Render support terminating the active subprocess cleanly.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Literal

WINDOWS_BELOW_NORMAL_PRIORITY = 0x00004000

VALID_TRANSITIONS = (
    "fade",
    "smoothleft",
    "zoomin",
    "dissolve",
    "wipeleft",
    "circleopen",
    "pixelize",
)

VALID_EFFECTS = (
    "none",
    "dynamic_zoom",
    "rgb_glitch",
    "speed_ramp",
    "color_cinematic",
    "color_warm",
    "pillarbox_9_16",
)

EncoderName = Literal["h264_qsv", "h264_nvenc", "h264_amf", "libx264"]


@dataclass
class CaptionSegment:
    start_sec: float
    end_sec: float
    text: str


@dataclass
class EditPlan:
    inputs: list[str]
    output_path: str
    transition: str = "smoothleft"
    transition_duration: float = 0.45
    clip_duration: float = 3.0
    effects: list[str] = field(default_factory=list)
    draft_480p: bool = True
    aspect_9_16: bool = True
    ass_subtitle_path: str | None = None
    speed_factor: float = 1.25


def recommended_threads() -> int:
    """Caps FFmpeg threads to half CPU cores (minimum 2) so UI stays responsive."""
    return max(2, (os.cpu_count() or 4) // 2)


_CACHED_ENCODER: EncoderName | None = None


def detect_hardware_encoder(force_refresh: bool = False) -> EncoderName:
    """Probes FFmpeg encoders ONCE at startup; falls back cleanly to libx264."""
    global _CACHED_ENCODER
    if _CACHED_ENCODER is not None and not force_refresh:
        return _CACHED_ENCODER

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        _CACHED_ENCODER = "libx264"
        return _CACHED_ENCODER

    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        )
        out = proc.stdout or ""
        for candidate in ("h264_qsv", "h264_nvenc", "h264_amf"):
            if f" {candidate} " in out:
                _CACHED_ENCODER = candidate  # type: ignore[assignment]
                return _CACHED_ENCODER
    except Exception:
        pass

    _CACHED_ENCODER = "libx264"
    return _CACHED_ENCODER


def _encoder_args(encoder: EncoderName) -> list[str]:
    if encoder == "h264_qsv":
        return ["-c:v", "h264_qsv", "-global_quality", "23"]
    if encoder == "h264_nvenc":
        return ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "23"]
    if encoder == "h264_amf":
        return ["-c:v", "h264_amf", "-quality", "speed", "-qp_i", "23", "-qp_p", "23"]
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]


def _format_ass_time(seconds: float) -> str:
    s = max(0.0, seconds)
    hrs = int(s // 3600)
    mins = int((s % 3600) // 60)
    secs = int(s % 60)
    centis = int(round((s - int(s)) * 100)) % 100
    return f"{hrs}:{mins:02d}:{secs:02d}.{centis:02d}"


def generate_viral_ass_subtitles(
    segments: Iterable[CaptionSegment],
    output_path: Path,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    word_highlight: bool = True,
) -> Path:
    """
    Generates styled Viral Reels .ASS subtitles:
    - Bold clean sans font, crisp black outline, centered lower-third
    - Optional word-by-word highlight styling (\\k karaoke tags)
    """
    header = f"""[Script Info]
Title: NOVA OS Viral Reels Captions
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Reels,Arial,74,&H0000FFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,60,60,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = [header]
    for seg in segments:
        text = seg.text.replace("\n", " ").replace("{", "").replace("}", "").strip()
        if not text:
            continue
        start = _format_ass_time(seg.start_sec)
        end = _format_ass_time(seg.end_sec)
        if word_highlight:
            words = text.split()
            dur_cs = max(10, int(((seg.end_sec - seg.start_sec) * 100) / max(1, len(words))))
            styled = " ".join(f"{{\\k{dur_cs}}}{w}" for w in words)
        else:
            styled = text
        lines.append(f"Dialogue: 0,{start},{end},Reels,,0,0,0,,{styled}\n")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text("".join(lines), encoding="utf-8")
    return output_path


def _escape_ass_path_for_ffmpeg(path: str) -> str:
    return path.replace("\\", "/").replace(":", "\\:")


def build_ffmpeg_command(
    plan: EditPlan,
    encoder: EncoderName | None = None,
    threads: int | None = None,
) -> list[str]:
    """
    Constructs a pure direct ffmpeg filter_complex command (no MoviePy).
    Supports xfade transitions, dynamic zoompan, rgbashift glitch burst,
    speed ramp, cinematic/warm color grade, blurred 9:16 pillarbox, and ASS burn-in.
    """
    if not plan.inputs:
        raise ValueError("EditPlan requires at least one input media file.")

    enc = encoder or detect_hardware_encoder()
    cap_threads = threads if threads is not None else recommended_threads()
    transition = plan.transition if plan.transition in VALID_TRANSITIONS else "fade"
    trans_dur = max(0.15, min(1.5, float(plan.transition_duration)))

    if plan.aspect_9_16:
        out_w, out_h = (480, 854) if plan.draft_480p else (1080, 1920)
    else:
        out_w, out_h = (854, 480) if plan.draft_480p else (1920, 1080)

    cmd: list[str] = ["ffmpeg", "-y", "-hide_banner", "-threads", str(cap_threads)]
    for inp in plan.inputs:
        cmd.extend(["-i", inp])

    filters: list[str] = []
    effects = set(plan.effects)

    # Normalize each input stream cleanly before xfade
    for idx in range(len(plan.inputs)):
        if "pillarbox_9_16" in effects:
            filters.append(
                f"[{idx}:v]split=2[bg{idx}][fg{idx}];"
                f"[bg{idx}]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
                f"crop={out_w}:{out_h},boxblur=20:8[bblur{idx}];"
                f"[fg{idx}]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[fscale{idx}];"
                f"[bblur{idx}][fscale{idx}]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v{idx}]"
            )
        else:
            filters.append(
                f"[{idx}:v]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
                f"crop={out_w}:{out_h},setsar=1,fps=30,format=yuv420p[v{idx}]"
            )

    # Chain xfade transitions when multiple clips are supplied
    current_label = "v0"
    if len(plan.inputs) > 1:
        offset = max(0.2, plan.clip_duration - trans_dur)
        for idx in range(1, len(plan.inputs)):
            out_label = f"xf{idx}"
            filters.append(
                f"[{current_label}][v{idx}]xfade=transition={transition}:duration={trans_dur:.2f}:offset={offset:.2f}[{out_label}]"
            )
            current_label = out_label
            offset += max(0.2, plan.clip_duration - trans_dur)

    # Optional CapCut-style post effects chain
    fx_chain: list[str] = []
    if "dynamic_zoom" in effects:
        fx_chain.append(f"zoompan=z='min(zoom+0.0012,1.12)':d=1:s={out_w}x{out_h}:fps=30")
    if "rgb_glitch" in effects:
        fx_chain.append("rgbashift=rh=6:bh=-6:enable='between(mod(t,3.0),0,0.14)'")
    if "speed_ramp" in effects:
        spd = max(0.5, min(2.5, float(plan.speed_factor)))
        fx_chain.append(f"setpts={1.0 / spd:.3f}*PTS")
    if "color_cinematic" in effects:
        fx_chain.append("eq=contrast=1.10:saturation=1.18:brightness=-0.02,colorbalance=rs=-0.04:bs=0.06")
    elif "color_warm" in effects:
        fx_chain.append("eq=contrast=1.06:saturation=1.14,colorbalance=rs=0.07:gs=0.02:bs=-0.05")
    if plan.ass_subtitle_path:
        esc_ass = _escape_ass_path_for_ffmpeg(plan.ass_subtitle_path)
        fx_chain.append(f"ass='{esc_ass}'")

    if fx_chain:
        filters.append(f"[{current_label}]{','.join(fx_chain)}[vout]")
        current_label = "vout"

    cmd.extend(["-filter_complex", ";".join(filters), "-map", f"[{current_label}]"])
    cmd.extend(_encoder_args(enc))
    cmd.extend(["-threads", str(cap_threads), "-movflags", "+faststart", "-pix_fmt", "yuv420p", plan.output_path])
    return cmd


class SingleJobRenderQueue:
    """
    Guarantees strictly ONE heavy FFmpeg render runs at a time on mid-range laptops.
    Launches with Windows BELOW_NORMAL_PRIORITY_CLASS (0x00004000) and supports instant cancel.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active_proc: subprocess.Popen[str] | None = None
        self._active_job_id: str | None = None
        self._last_status: dict = {"busy": False, "state": "idle", "encoder": detect_hardware_encoder()}

    @property
    def status(self) -> dict:
        return {**self._last_status, "threads_cap": recommended_threads()}

    def cancel(self) -> dict:
        proc = self._active_proc
        if proc is None:
            return {"ok": True, "cancelled": False, "message": "No active render job."}
        try:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        except OSError:
            pass
        job_id = self._active_job_id
        self._active_proc = None
        self._active_job_id = None
        self._last_status = {"busy": False, "state": "cancelled", "job_id": job_id, "encoder": detect_hardware_encoder()}
        return {"ok": True, "cancelled": True, "job_id": job_id}

    def run_render(self, plan: EditPlan) -> dict:
        if not self._lock.acquire(blocking=False):
            return {
                "ok": False,
                "busy": True,
                "error": "Another render is already running. Wait or click Cancel Render first.",
            }

        job_id = f"job-{int(time.time() * 1000)}"
        try:
            if not shutil.which("ffmpeg"):
                self._last_status = {"busy": False, "state": "error", "error": "ffmpeg not found in PATH"}
                return {
                    "ok": False,
                    "error": "FFmpeg is not installed in PATH. Install via: winget install Gyan.FFmpeg",
                    "planned_command": build_ffmpeg_command(plan),
                }

            cmd = build_ffmpeg_command(plan)
            creationflags = WINDOWS_BELOW_NORMAL_PRIORITY if os.name == "nt" else 0
            self._active_job_id = job_id
            self._last_status = {
                "busy": True,
                "state": "rendering",
                "job_id": job_id,
                "draft_480p": plan.draft_480p,
                "encoder": detect_hardware_encoder(),
            }

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                creationflags=creationflags,
            )
            self._active_proc = proc
            _stdout, stderr = proc.communicate()

            if self._active_proc is None:
                return {"ok": False, "cancelled": True, "job_id": job_id}

            if proc.returncode != 0:
                self._last_status = {"busy": False, "state": "error", "job_id": job_id}
                return {"ok": False, "error": (stderr or "FFmpeg failed")[-320:], "job_id": job_id}

            size_mb = round(Path(plan.output_path).stat().st_size / (1024 * 1024), 2) if Path(plan.output_path).exists() else 0.0
            self._last_status = {"busy": False, "state": "done", "job_id": job_id, "output_path": plan.output_path, "size_mb": size_mb}
            return {
                "ok": True,
                "job_id": job_id,
                "output_path": plan.output_path,
                "size_mb": size_mb,
                "encoder": detect_hardware_encoder(),
                "threads": recommended_threads(),
                "priority": "BELOW_NORMAL_PRIORITY_CLASS" if os.name == "nt" else "normal",
            }
        finally:
            self._active_proc = None
            self._active_job_id = None
            self._lock.release()


RENDER_QUEUE = SingleJobRenderQueue()
