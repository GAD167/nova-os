# NOVA OS — System Architecture Blueprint

**Owner:** Dudu (Dulasi)  
**Repository:** `nova-os` (fresh ground-up build; zero legacy code or Jarvis UI)  
**Target Platforms:** Windows Laptop (Chrome/Edge + Python Companion) & Android Phone (Chrome PWA + Kotlin Companion)

---

## 1. Monorepo Structure

```text
nova-os/
├── ARCHITECTURE.md                  # This blueprint
├── .gitignore                       # Blocks .env, keys, venvs, build outputs
├── web/                             # Phase 1: Vite + TypeScript + Three.js + GLSL + MediaPipe PWA
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts               # Vite + vite-plugin-pwa + Vitest config
│   ├── public/
│   │   ├── icons/                   # PWA icons (SVG/PNG)
│   │   └── manifest-assets/
│   └── src/
│       ├── main.ts                  # Bootstrapper & module wiring
│       ├── styles/
│       │   └── main.css             # Void black (#03060c) full-bleed glass HUD styles
│       ├── types/
│       │   └── nova.ts              # Shared types (forms, FSM states, providers, actions)
│       ├── config/
│       │   └── settings.ts          # localStorage-backed settings (keys never logged)
│       ├── hologram/
│       │   ├── aetherFlux.ts        # Three.js scene, DPR cap, adaptive quality, pause-on-hidden
│       │   ├── shaders.ts           # 3D Simplex Noise GLSL vertex/fragment + Fresnel + FFT
│       │   └── forms.ts             # 7 morph targets & color palettes
│       ├── audio/
│       │   ├── stateMachine.ts      # Unified NovaStateMachine (strict transition guards)
│       │   ├── clapClassifier.ts    # Pure DSP double-clap classifier (testable in Node)
│       │   ├── clapWorklet.ts       # AudioWorkletProcessor code (off-main-thread DSP)
│       │   ├── clapEngine.ts        # Raw mic capture, calibration wizard, echo cool-down
│       │   └── analyser.ts          # Shared Web Audio AnalyserNode FFT bands (bass/mid/high)
│       ├── gestures/
│       │   ├── oneEuroFilter.ts     # One-Euro adaptive low-pass smoother
│       │   └── gestureEngine.ts     # MediaPipe Hand Landmarker (15-20 FPS, 320x240, 6 gestures)
│       ├── brain/
│       │   ├── formParser.ts        # Extracts [FORM: ...] tags & strips markup for TTS
│       │   ├── providers.ts         # NVIDIA NIM, Groq, OpenRouter adapters + model fetcher
│       │   ├── circuitBreaker.ts    # 429/5xx/8s timeout failover router
│       │   └── prompts.ts           # NOVA persona (English, Tanglish, Tamil, Translator)
│       ├── voice/
│       │   ├── speechService.ts     # Web Speech STT/TTS, sentence queue, cue chimes
│       │   └── translator.ts        # Dual-language translator session & log
│       └── ui/
│           ├── hud.ts               # Top glass pill, bottom dock, live transcript
│           ├── drawer.ts            # Slide-over drawer (Settings, Calibration, Translator, Vision, Confirm)
│           └── icons.ts             # Lucide SVG icon helpers
│   └── tests/
│       ├── clapClassifier.test.ts   # Unit tests for clap DSP transients, double-clap & quiet tail
│       ├── stateMachine.test.ts     # Unit tests for NovaStateMachine transitions & guards
│       ├── circuitBreaker.test.ts   # Unit tests for NVIDIA -> Groq -> OpenRouter failover
│       ├── oneEuroFilter.test.ts    # Unit tests for smoothing & lag characteristics
│       └── formParser.test.ts       # Unit tests for [FORM: ...] tag streaming parser
├── companion-win/                   # Phase 2–4: Python FastAPI + WebSocket Bridge (127.0.0.1:8765)
│   └── plugins/
│       └── skills_registry.json     # Registry of core protected modules & isolated plugins
├── relay-worker/                    # Phase 6: Optional Cloudflare Worker CORS relay (HTTPS -> NVIDIA NIM)
├── companion-android/               # Phase 5: Kotlin Android App (Alarms, NotificationListener, Overlay, Clap)
└── docs/                            # Phase 2–6 setup guides, security docs, Android spec
```

---

## 2. CORS-Safe Brain Routing & Failover Architecture

Direct browser `fetch()` calls to `https://integrate.api.nvidia.com/v1` are typically blocked by browser CORS headers. NOVA routes requests cleanly through a configurable priority pipeline:

```text
Browser / PWA (web/)
  │
  ├── [Slot Resolution: fast | coding | vision]
  │
  ├── Primary: NVIDIA NIM
  │     ├── Mode "companion" (default on laptop): http://127.0.0.1:8765/proxy/nvidia/v1/...
  │     ├── Mode "relay" (mobile PWA):           https://<worker>.workers.dev/nvidia/v1/...
  │     └── Mode "direct" (testing / CORS-free): https://integrate.api.nvidia.com/v1/...
  │
  │   ── Circuit Breaker triggers on HTTP 429, 5xx, network/CORS error, or 8s first-byte timeout ──
  │
  ├── Backup 1: Groq API (https://api.groq.com/openai/v1/...)
  │     └── Free tier fast streaming & Whisper STT
  │
  └── Backup 2: OpenRouter API (https://openrouter.ai/api/v1/...)
        └── Verified `:free` models or `openrouter/free` meta-router
```

- **Secret Protection:** API keys (`nvapi-...`, Groq, OpenRouter, optional relay token, optional GitHub PAT) are stored exclusively in browser `localStorage` (Phase 1) or local gitignored `.env` files (Phases 2–6). Keys are **never** hardcoded, logged to console, or sent to any third-party service other than the user-configured target endpoint.
- **No Fake Replies:** If all configured providers fail or no API key is entered, NOVA surfaces the real HTTP/CORS/auth error message and remains honest.
- **Verified Initial Model Defaults (user can override via live `GET /v1/models`):**
  - NVIDIA NIM Fast: `meta/llama-3.3-70b-instruct`
  - NVIDIA NIM Coding: `deepseek-ai/deepseek-v4.1-flash`
  - NVIDIA NIM Vision: `meta/llama-3.2-11b-vision-instruct`
  - Groq Backup: `openai/gpt-oss-120b` (fallback option: `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`)
  - OpenRouter Backup: `openrouter/free`

---

## 3. Unified Audio & Gesture Finite State Machine (`NovaStateMachine`)

All audio, wake, speech recognition, TTS playback, and confirmation actions flow through a **single deterministic FSM** so clap DSP, STT, and TTS never lock the microphone or self-trigger:

```text
  IDLE_ARMED ──(double-clap / wave / "Hey Nova" / mic tap)──► WAKE_TRIGGERED
       ▲                                                            │
       │                                              (cue chime / mic open)
       │                                                            ▼
       ├──────────────(silence / cancel / stop)──────────────► LISTENING
       │                                                            │
       │                                                 (final utterance)
       │                                                            ▼
       │                                                        THINKING
       │                                                            │
       │                                               (first sentence / error)
       │                                                            ▼
       ├────────────────(TTS finished + 350ms cooldown)──────── SPEAKING
       │                                                            │
       │                                          (action requires user OK)
       │                                                            ▼
       ├──────────(cancel / timeout)──────────────────── AWAITING_CONFIRM
       │                                                            │
       │                                                 (voice "Yes" / tap)
       │                                                            ▼
       └────────────────(action complete)────────────────────── EXECUTING

  Any active state ──(mute toggle / palm stop during speech)──► MUTED or IDLE_ARMED
```

### Clap-to-Wake DSP Pipeline (`AudioWorkletProcessor`, off-main-thread)
- Captures raw mic audio: `{ echoCancellation: true, noiseSuppression: false, autoGainControl: false }`.
- Cascaded biquad band-pass filter: **1000 Hz – 6500 Hz** (isolates clap energy from rumble and low speech).
- Rolling **2.0 s** adaptive ambient noise floor (median/smoothed RMS).
- Candidate clap transient requires:
  - Peak-to-floor SNR above calibrated threshold (default `6.5×`, tunable via 5 s Room Calibration Wizard).
  - Sharp attack & fast decay (**< 120 ms** back toward noise floor).
  - High Zero-Crossing Rate (ZCR ≥ `0.18` normalized) to reject dull knocks, desk bumps, and speech vowels.
- Double-clap confirmation:
  - Inter-clap gap: **180 ms – 650 ms**.
  - Quiet tail verification: **250 ms** post-second-clap without sustained energy (rejects applause & continuous noise).
- Hard-gated whenever FSM is `SPEAKING`, `MUTED`, or within **350 ms echo cool-down** after TTS ends.

### Decoupled Hand Gesture Pipeline (`@mediapipe/tasks-vision`)
- Runs locally on-device with cached model assets; zero video leaves the device.
- Inference throttled to **15–20 FPS** on an offscreen **320×240** canvas.
- **One-Euro Filter** smooths normalized coordinates to drive **60 FPS** Three.js hologram updates without jitter or lag.
- 6 Gestures (all have mouse/touch fallbacks):
  1. **1-Hand Open Move:** Orbit/rotate hologram.
  2. **2-Hand Spread / Pinch:** Zoom in/out.
  3. **Raised Open Palm (hold ≥ 300 ms):** Instant interrupt / Stop speaking.
  4. **Quick Horizontal Swipe (L/R):** Cycle hologram form or toggle drawer.
  5. **Index + Thumb Pinch:** Grab and translate hologram energy core.
  6. **Quick Wave:** Hands-free wake from `IDLE_ARMED`.

---

## 4. AETHER-FLUX Hologram Specification (Original, No Jarvis Rings)

- **Core:** Biomorphic iridescent ferrofluid & crystalline sculpture rendered on `#03060c` void black.
- **Shaders:** 3D Simplex Noise GLSL vertex displacement + Fresnel rim glow + live Web Audio FFT (`uBass`, `uMid`, `uHigh`).
- **Particles:** Instanced starlight micro-particles scaled by device tier (`1200` high / `800` balanced / `600` low).
- **7 Topic-Reactive Forms (`[FORM: <id>]`):**
  1. `ambient` — Liquid-plasma pearl (cyan / indigo)
  2. `coding` — Sharp wireframe cyber-lattice icosahedron (emerald / cyan)
  3. `vision` — Optical prism with sweeping scan plane (ice blue / cyan)
  4. `creative` — Flowing prismatic aurora ribbons (magenta / violet / amber)
  5. `translator` — Twin orbiting harmonic light-waves (teal / electric blue)
  6. `schedule` — Orbital chrono-core with rhythmic pulse ticks (sky / violet)
  7. `confirm` — Pulsing crystalline shield (amber / gold)
- **Performance Guardrails:** `devicePixelRatio <= 1.5`, pre-allocated typed arrays & matrices (zero per-frame allocations), pauses render loop on `document.hidden`, auto steps down quality tier if rolling FPS drops below `40`.

---

## 5. `companion-win/plugins/skills_registry.json` Schema (Phases 2–4)

Every core module (`protected: true`) and dynamically imported GitHub/MCP plugin is tracked cleanly:

```json
{
  "schemaVersion": "1.0.0",
  "updatedAt": "2026-12-20T00:00:00Z",
  "skills": [
    {
      "id": "core-clap-dsp",
      "name": "Clap-to-Wake DSP Engine",
      "category": "wake",
      "source": "core",
      "repoUrl": null,
      "version": "1.0.0",
      "protected": true,
      "installed": true,
      "disk_size_mb": 0.1,
      "ram_tier": "LOW",
      "requires_gpu": false,
      "offline_capable": true,
      "venv_path": null,
      "entry_point": "web/src/audio/clapWorklet.ts",
      "capabilities": ["double-clap-wake", "room-calibration"],
      "health_status": "healthy"
    }
  ]
}
```

Safe GitHub Skill Import flow (Phase 3):
1. Read-only audit into `.staging/` (zero execution) → static risk scan & footprint estimate.
2. Category duplicate detection against `skills_registry.json` → Head-to-Head Comparison Card.
3. Explicit user confirmation: `[Swap: Install New & Uninstall Old]` | `[Keep Both]` | `[Cancel]`.
4. Isolated `venv` install + health check → atomic delete of replaced plugin **only after verification passes**; auto-rollback on failure.

---

## 6. Verified Free Open-Source Package Versions

### Web (`web/` — Verified via `npm view` on 2026-12-20)
| Package | Version | Purpose |
| :--- | :--- | :--- |
| `three` | `0.187.0` | WebGL 3D engine & custom GLSL shader host |
| `@types/three` | `0.187.0` | TypeScript definitions for Three.js |
| `@mediapipe/tasks-vision` | `1.5.0` | On-device Hand Landmarker (local inference) |
| `lucide` | `1.94.0` | Clean vector HUD icons |
| `vite` | `8.4.4` | Dev server & bundler |
| `vite-plugin-pwa` | `2.0.0` | Service worker & installable PWA manifest |
| `typescript` | `7.1.2` | Strict static typing |
| `vitest` | `5.1.2` | Unit testing framework |

### Windows Companion (`companion-win/` — Phases 2–4, to verify on install)
- `fastapi`, `uvicorn`, `websockets`, `httpx`, `edge-tts`, `faster-whisper`, `ffmpeg-python` / `moviepy`, `rembg`, `pillow`, `opencv-python`, `mss`, `customtkinter`, optional `mcp`

### Android Companion (`companion-android/` — Phase 5)
- Kotlin, Android Jetpack, Coroutines, `AlarmClock`, `NotificationListenerService` + `RemoteInput`, `MediaProjection`, Foreground Service

---

## 7. Security & Confirm-Before-Act Rules

- `companion-win` binds strictly to `127.0.0.1:8765` with a random pairing token.
- No arbitrary shell execution, no silent file deletion, allowlisted folders/apps only.
- Every external/system action (app control, media edit, GitHub commit, plugin swap, WhatsApp reply) uses a strict JSON Action Envelope `{ action, params, risk: "LOW|MEDIUM|HIGH", summary }` and displays a voice + 1-tap Confirmation Card before execution.
