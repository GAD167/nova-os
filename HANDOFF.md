# NOVA OS — Handoff & Release Notes (`nova-v1-stable`)

**Owner:** Dudu (Dulasi)  
**Repository:** `nova-os` (fresh ground-up build; zero legacy code or Jarvis rings)  
**Release Tag:** `nova-v1-stable`

---

## Completed Modules

| Area | Location | Highlights |
| :--- | :--- | :--- |
| **AETHER-FLUX Hologram** | `web/src/hologram/` | 3D Simplex-Noise GLSL ferrofluid/crystal sculpture, 7 morph forms, FFT audio reactivity, DPR `<= 1.5`, auto step-down below `40 FPS` |
| **Voice, Wake & Audio FSM** | `web/src/audio/`, `web/src/voice/` | Unified `NovaStateMachine`, `AudioWorklet` Double-Clap DSP + 5s Room Calibration, continuous fuzzy `"Hey Nova"` wake with `Heard:` line, `850ms` silence debounce, emoji-free `sanitizeForTTS()` + mood prosody, Translator mode |
| **Brain Layer & Routing** | `web/src/brain/` | Local `<1ms` fast-path reflexes, Groq-first `FAST_CHAT` routing, FreeAI primary for `DEEP_CODING`, OpenRouter fallback, optional NVIDIA NIM, `25s` configurable first-byte timeout, dedicated Vision provider router, `Debug` latency trace |
| **3D Hologram Workbench** | `web/src/workbench/` | `.glb`/`.gltf` (Draco), `.obj`, `.stl` loader, Cutaway Laptop (8 parts) & Cardiac Prototype (7 parts) demos, PBR / Cyan Hologram / Wireframe, Explode slider, X/Y/Z cutaway slicing, `TransformControls` (`T`/`R`/`S`), Parts Hierarchy, Ask NOVA snapshot, `Export Assembled .GLB` |
| **GitHub / `.zip` Skill Importer** | `web/src/skills/`, `companion-win/skill_manager.py` | Read-only JSZip / GitHub API audit, security red-flag scanner, category comparison card, protected core lock, isolated `venv` atomic swap with rollback |
| **Vision, Circle-to-Explain & Code Fixer** | `web/src/vision/`, `web/src/coder/`, `companion-win/circle_overlay.py` | `≤1024px / 0.82` compressor, HTML5 lasso (`Ctrl+V` / `getDisplayMedia` / upload), Desktop `mss` + `tkinter` overlay (`Ctrl+Shift+N`), front/rear camera snap, Code/Writing Studio with LCS Before/After Diff Cards & `.bak`-guarded apply, read-only `GET /git/diff` |
| **Media Studio (Pure FFmpeg Foundation)** | `companion-win/media/`, `web/src/media/` | Direct `ffmpeg` `filter_complex` (`xfade`, `zoompan`, `rgbashift`, speed ramp, color grade, blurred 9:16), `.ass` Viral Reels captions, Groq Whisper preference, isolated `rembg` worker, `BELOW_NORMAL_PRIORITY_CLASS` (`0x00004000`), single-job queue, Cancel Render |
| **Long-Term Memory & Privacy Guard** | `web/src/memory/`, `companion-win/server.py` | IndexedDB memory store (syncs to gitignored `companion-win/memory.json`), voice/text commands (`"Remember that..."`, `"What do you remember...?"`, `"Forget..."`, `"Clear memory"`), Privacy Guard blocking keys/OTPs/passwords/IDs |
| **Encrypted Sync & Packaging** | `web/src/sync/`, `relay-worker/`, `companion-android/` | PBKDF2 + AES-GCM 256-bit `.nova-sync` backup (API keys excluded by default), 60s one-time PIN Wi-Fi sync, PWA `manifest.json` + 192/512 PNG icons + Service Worker, Cloudflare Worker CORS relay, Kotlin Android companion starter + spec |

---

## Launch on Windows Laptop (Standalone — No `npm run dev` Needed)
1. One-time Python companion setup:
   ```powershell
   cd companion-win
   py -3.11 -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt
   # Optional extras:
   .\.venv\Scripts\pip install edge-tts pystray rembg
   ```
2. Optional FFmpeg install for local video rendering:
   ```powershell
   winget install Gyan.FFmpeg
   ```
3. Create Desktop shortcut once (optional):
   ```powershell
   .\create-desktop-shortcut.ps1
   ```
4. Launch anytime with **`start-nova.bat`** (starts `companion-win` serving `web/dist` at `http://127.0.0.1:8765`, then opens Edge/Chrome in frameless `--app` window).  
   Run **`build-laptop.bat`** after editing anything in `web/`.

## Launch on Android Phone (Standalone PWA)
1. Deploy free Cloudflare Worker CORS relay:
   ```powershell
   cd relay-worker
   npx wrangler login
   npx wrangler deploy
   ```
2. Host `web/dist` over HTTPS (e.g., Cloudflare Pages / GitHub Pages).
3. Open on Android Chrome → tap **Settings → Install NOVA App** → enter your **Relay Worker URL** (or import your encrypted `.nova-sync` backup!).
4. Optional native features (Alarms, Calendar, official `RemoteInput` WhatsApp voice reply, screen-off Clap service): open `companion-android/` in Android Studio.

---

## Queued Next
- **Sprint 6:** Anti-Hang FFmpeg Media Studio live end-to-end render validation (with `ffmpeg` installed) + CapCut GUI Pilot workflow handoff.
