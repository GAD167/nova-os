import { AudioAnalyser } from '../audio/analyser';
import { ClapEngine } from '../audio/clapEngine';
import { NovaStateMachine } from '../audio/stateMachine';
import { ProviderCircuitBreaker } from '../brain/circuitBreaker';
import { matchLocalFastPath } from '../brain/fastPath';
import {
  extractCompletedSentences,
  parseResponseTags,
  stripIncompleteFormTag,
} from '../brain/formParser';
import {
  buildNovaSystemPrompt,
  buildTranslatorSystemPrompt,
  classifyRoutingTier,
  inferFormFromPrompt,
  type RoutingTier,
} from '../brain/prompts';
import {
  INVALID_HEADER_MESSAGE,
  fetchAvailableModels,
  pickFastestGroqModel,
  pickPreferredModel,
  resolveFreeAiBaseUrl,
  resolveNvidiaBaseUrl,
  resolveSelectableModels,
  streamChatCompletion,
} from '../brain/providers';
import { detectPlatform } from '../config/platform';
import {
  isValidHeaderValue,
  loadSettings,
  redactKeyStatus,
  resolveSecretUpdate,
  saveSettings,
} from '../config/settings';
import { GestureEngine } from '../gestures/gestureEngine';
import { AetherFluxHologram, type HologramTelemetry } from '../hologram/aetherFlux';
import { FORM_CONFIGS } from '../hologram/forms';
import {
  HOLOGRAM_FORMS,
  type ActionEnvelope,
  type ActiveBrainBadge,
  type ChatMessage,
  type GestureEvent,
  type HologramForm,
  type ModelInfo,
  type ModelSlot,
  type NovaSettings,
  type NovaState,
  type ProviderId,
} from '../types/nova';
import { SpeechService, type WakeEngineState } from '../voice/speechService';
import {
  TRANSLATOR_LANGUAGES,
  TranslatorSession,
  languageLabel,
} from '../voice/translator';
import {
  HologramWorkbench,
  type WorkbenchTelemetry,
} from '../workbench/hologramWorkbench';
import { renderWorkbenchPanel } from '../workbench/workbenchPanel';
import {
  auditReportToEvolutionReport,
  createSkillPanelState,
  renderSkillsPanel,
} from '../skills/skillPanel';
import { analyzeLocalZip } from '../skills/skillAnalyzer';
import {
  createCodeStudioState,
  renderCodeStudioPanel,
} from '../coder/codeStudio';
import {
  createMediaStudioState,
  renderMediaStudioPanel,
} from '../media/mediaStudio';
import {
  MemoryStore,
  matchMemoryCommand,
} from '../memory/memoryStore';
import {
  createMemoryPanelState,
  renderMemoryPanel,
} from '../memory/memoryPanel';
import {
  buildSyncPayload,
  decryptSyncBundle,
  encryptSyncBundle,
  type NovaSyncEnvelope,
} from '../sync/encryptedSync';
import {
  captureDisplayFrame,
  openCircleLassoOverlay,
} from '../vision/circleLasso';
import {
  buildVisionPayload,
  compressBlobOrFile,
  compressImageSource,
} from '../vision/imageCompressor';
import { matchVisionVoiceTrigger } from '../vision/visionTriggers';
import { ICONS } from './icons';

type DrawerTab = 'chat' | 'code' | 'media' | 'workbench' | 'memory' | 'skills' | 'translator' | 'vision' | 'debug' | 'settings';

interface LatencyTrace {
  id: number;
  source: 'voice' | 'typed' | 'fast_path';
  prompt: string;
  tier: RoutingTier;
  tierReason: string;
  provider?: string;
  speechEndAt?: number;
  transcriptCommittedAt: number;
  llmRequestSentAt?: number;
  firstTokenAt?: number;
  firstAudioAt?: number;
}

interface ChatLogItem {
  role: 'user' | 'assistant' | 'error';
  text: string;
}

export class NovaApp {
  private readonly hudRoot: HTMLElement;
  private readonly analyser = new AudioAnalyser();
  private readonly fsm = new NovaStateMachine('IDLE_ARMED', { echoCooldownMs: 350 });
  private settings: NovaSettings = loadSettings();
  private readonly breaker = new ProviderCircuitBreaker({
    timeoutMs: this.settings.firstByteTimeoutMs,
  });
  private readonly translator = new TranslatorSession();
  private readonly aetherCanvas: HTMLCanvasElement;
  private readonly workbenchCanvas: HTMLCanvasElement;
  private readonly hologram: AetherFluxHologram;
  private workbench: HologramWorkbench | null = null;
  private workbenchActive = false;
  private wbTelemetry: WorkbenchTelemetry | null = null;
  private wbExportStatus = '';
  private readonly speech: SpeechService;
  private readonly clap: ClapEngine;
  private readonly gestures: GestureEngine;

  private activeDrawerTab: DrawerTab = 'settings';
  private drawerOpen = false;
  private inputOpen = false;
  private activeAbort: AbortController | null = null;
  private activeConfirm: ActionEnvelope | null = null;

  private activeBadge: ActiveBrainBadge | null = null;
  private telemetry: HologramTelemetry = {
    fps: 60,
    tier: 'high',
    form: 'ambient',
    particles: 1200,
  };
  private clapStatusText = 'Clap Off';
  private gestureStatusText = 'Gestures Off';
  private transcriptFadeTimer: number | null = null;

  private readonly history: ChatMessage[] = [];
  private readonly chatLog: ChatLogItem[] = [];
  private readonly traces: LatencyTrace[] = [];
  private traceCounter = 0;
  private activeTrace: LatencyTrace | null = null;
  private readonly skillState = createSkillPanelState();
  private readonly codeState = createCodeStudioState();
  private readonly mediaState = createMediaStudioState();
  private readonly memoryStore = new MemoryStore();
  private readonly memoryState = createMemoryPanelState();
  private syncStatus = '';
  private syncIncludeKeys = false;
  private visionFacingMode: 'environment' | 'user' = 'environment';
  private visionMeta = '';
  private visionSlotFetchStatus = '';
  private deferredInstallPrompt: { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } | null = null;
  private fetchedModels: Partial<Record<ProviderId, ModelInfo[]>> = {};
  private calibrationStatus = '';
  private calibrationPct = 0;
  private freeAiFetchStatus = '';
  private groqFetchStatus = '';
  private modelFetchStatus = '';
  private wakeBadgeText = 'Wake: Stopped';
  private wakeState: WakeEngineState = 'stopped';
  private wakeDetail = '';
  private heardTimer: number | null = null;
  private pipVisible = true;
  private visionStream: MediaStream | null = null;
  private visionPreviewUrl: string | null = null;

  // Cached HUD DOM refs
  private clockEl!: HTMLElement;
  private statusDotEl!: HTMLElement;
  private wakeStatusEl!: HTMLElement;
  private armWakeBtn!: HTMLButtonElement;
  private heardEl!: HTMLElement;
  private brainBadgeEl!: HTMLElement;
  private fpsEl!: HTMLElement;
  private camChipEl!: HTMLElement;
  private pipEl!: HTMLElement;
  private pipCanvasEl!: HTMLCanvasElement;
  private pipLabelEl!: HTMLElement;
  private formChipEl!: HTMLElement;
  private transcriptEl!: HTMLElement;
  private quickInputBar!: HTMLElement;
  private quickInputEl!: HTMLInputElement;
  private micBtn!: HTMLButtonElement;
  private workbenchBtn!: HTMLButtonElement;
  private dropBannerEl!: HTMLElement;
  private translatorBtn!: HTMLButtonElement;
  private gestureBtn!: HTMLButtonElement;
  private drawerBackdrop!: HTMLElement;
  private drawerEl!: HTMLElement;
  private drawerBodyEl!: HTMLElement;

  constructor(
    canvas: HTMLCanvasElement,
    workbenchCanvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
  ) {
    this.aetherCanvas = canvas;
    this.workbenchCanvas = workbenchCanvas;
    this.hudRoot = hudRoot;
    this.translator.sourceLang = this.settings.translatorSourceLang;
    this.translator.targetLang = this.settings.translatorTargetLang;

    this.hologram = new AetherFluxHologram(canvas, {
      sampleBands: (dt) => this.analyser.sample(dt),
      initialTier: this.settings.qualityTier,
      onTelemetry: (t) => {
        this.telemetry = t;
        this.updateTopPill();
      },
    });

    this.speech = new SpeechService(this.analyser, {
      onInterim: (text) => this.showTranscript(`“${text}…”`, false, false),
      onFinal: (text, speechEndAtMs) => {
        this.showTranscript(text, false, true);
        void this.handleUserPrompt(text, undefined, { source: 'voice', speechEndAtMs });
      },
      onWakePhrase: (heard) => {
        this.showHeard(`Wake! "${heard}"`);
        this.triggerWake('voice_wake');
      },
      onWakeHeard: (transcript) => {
        this.showHeard(transcript);
      },
      onWakeStateChange: (state, detail) => {
        this.wakeState = state;
        this.wakeDetail = detail ?? '';
        this.updateWakePill();
      },
      onFirstAudio: (atMs) => {
        if (this.activeTrace && !this.activeTrace.firstAudioAt) {
          this.activeTrace.firstAudioAt = atMs;
          if (this.drawerOpen && this.activeDrawerTab === 'debug') {
            this.renderDrawer();
          }
        }
      },
      onError: (err) => this.showTranscript(err, true, true),
      onSpeakingChange: (speaking) => {
        if (!speaking && this.fsm.state === 'SPEAKING') {
          this.fsm.transition('IDLE_ARMED', 'speech_complete');
          this.clap.syncArmedState();
        }
      },
    });
    this.speech.setVoiceConfig(
      this.settings.voiceName,
      this.settings.speechRate,
      this.settings.voiceSilenceMs,
    );

    this.clap = new ClapEngine(this.fsm, {
      onDoubleClap: ({ gapMs }) => {
        this.triggerWake(`double_clap_${gapMs}ms`);
      },
      onStatusChange: (active, error) => {
        this.clapStatusText = error ? 'Clap Error' : active ? 'Clap Armed' : 'Clap Off';
        if (error) this.showTranscript(`Clap mic: ${error}`, true, true);
        this.updateTopPill();
      },
      onMeter: ({ peak }) => {
        const meterFill = this.drawerEl?.querySelector<HTMLElement>('#clap-meter-fill');
        if (meterFill) {
          const pct = Math.min(100, Math.round(peak * 320));
          meterFill.style.width = `${pct}%`;
        }
      },
    });

    this.gestures = new GestureEngine({
      onGesture: (ev) => this.handleGesture(ev),
      onStatus: (active, label, error) => {
        this.gestureStatusText = label;
        this.gestureBtn?.classList.toggle('active', active);
        this.camChipEl.style.display = active ? 'inline-flex' : 'none';
        this.pipEl?.classList.toggle('visible', active && this.pipVisible);
        if (active) {
          this.gestures.attachPreviewCanvas(this.pipCanvasEl);
        } else {
          this.gestures.attachPreviewCanvas(null);
        }
        if (error) this.showTranscript(`Gestures: ${error}`, true, true);
        this.updateTopPill();
      },
      onDetectedLabel: (label) => {
        if (this.pipLabelEl) this.pipLabelEl.textContent = label;
      },
    });

    this.fsm.subscribe(({ to }) => this.onStateChange(to));

    this.renderShell();
    this.updateClock();
    window.setInterval(() => this.updateClock(), 1000);
    this.updateTopPill();
    this.updateWakePill();
    this.renderFormChip();
    this.renderDrawer();

    // Chrome blocks mic/AudioContext before a user gesture: auto-arm wake on first click/tap
    const autoArmOnFirstGesture = () => {
      this.analyser.ensureContext();
      if (this.settings.voiceWakeEnabled && !this.speech.isWakeDesired) {
        this.speech.armWake('en-IN');
      }
      window.removeEventListener('pointerdown', autoArmOnFirstGesture);
    };
    window.addEventListener('pointerdown', autoArmOnFirstGesture, { once: true });

    // Capture PWA install prompt (Windows Chrome/Edge & Android Chrome)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e as unknown as {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string }>;
      };
      if (this.drawerOpen && this.activeDrawerTab === 'settings') {
        this.renderDrawer();
      }
    });

    // Register subtle keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.drawerOpen) this.closeDrawer();
        else if (this.fsm.isInterruptible()) this.stopAllOutput('escape_key');
      }
    });
  }

  private onStateChange(state: NovaState): void {
    this.statusDotEl.className = 'status-dot';
    if (state === 'LISTENING' || state === 'WAKE_TRIGGERED') {
      this.statusDotEl.classList.add('listening');
    } else if (state === 'THINKING' || state === 'EXECUTING') {
      this.statusDotEl.classList.add('thinking');
    } else if (state === 'AWAITING_CONFIRM') {
      this.statusDotEl.classList.add('confirm');
      this.hologram.setForm('confirm');
      this.renderFormChip();
    } else if (state === 'MUTED') {
      this.statusDotEl.classList.add('muted');
    }

    const activeSpeech = state === 'SPEAKING' || state === 'LISTENING' || state === 'THINKING';
    this.micBtn.classList.toggle('stop-active', state === 'SPEAKING' || state === 'THINKING');
    this.micBtn.classList.toggle('active', state === 'LISTENING');
    this.micBtn.innerHTML =
      state === 'SPEAKING' || state === 'THINKING' ? ICONS.stop() : activeSpeech ? ICONS.mic() : ICONS.mic();

    this.clap.syncArmedState();
    this.updateTopPill();
  }

  private triggerWake(reason: string): void {
    if (!this.fsm.isClapArmed() && reason.startsWith('double_clap')) return;
    this.analyser.playCueTone('wake');
    this.fsm.transition('WAKE_TRIGGERED', reason);
    this.showTranscript('Listening…', false, false);
    this.fsm.transition('LISTENING', 'mic_open');
    const lang = this.translator.active ? this.translator.sourceLang : 'en-IN';
    const ok = this.speech.startListening({ lang });
    if (!ok) {
      this.fsm.transition('IDLE_ARMED', 'stt_unavailable');
    }
  }

  private stopAllOutput(reason: string): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.speech.stopListening();
    this.speech.stopSpeaking();
    this.analyser.playCueTone('stop');
    this.fsm.interrupt(reason);
    this.showTranscript('Stopped.', false, true);
  }

  private ensureWorkbench(): HologramWorkbench {
    if (!this.workbench) {
      this.workbench = new HologramWorkbench(this.workbenchCanvas, {
        onPartsChange: (_parts, telemetry) => {
          this.wbTelemetry = telemetry;
          this.updateTopPill();
        },
        onTelemetry: (telemetry) => {
          this.wbTelemetry = telemetry;
          this.updateTopPill();
        },
        onError: (msg) => this.showTranscript(msg, true, true),
      });
    }
    return this.workbench;
  }

  private setWorkbenchMode(active: boolean): void {
    this.workbenchActive = active;
    this.workbenchBtn?.classList.toggle('active', active);
    if (active) {
      const wb = this.ensureWorkbench();
      this.aetherCanvas.style.display = 'none';
      this.workbenchCanvas.style.display = 'block';
      wb.start();
      this.openDrawer('workbench');
      this.showTranscript('3D Hologram Workbench ready. Click or drag any part.', false, true);
    } else {
      this.workbench?.stop();
      this.workbenchCanvas.style.display = 'none';
      this.aetherCanvas.style.display = 'block';
      this.updateTopPill();
    }
  }

  private handleGesture(event: GestureEvent): void {
    if (this.workbenchActive && this.workbench) {
      switch (event.type) {
        case 'orbit':
          this.workbench.orbitByGesture(event.dx * 0.7, event.dy * 0.55);
          return;
        case 'zoom':
          this.workbench.zoomByGesture(event.delta);
          return;
        case 'explode':
          this.workbench.adjustExplode(event.delta);
          return;
        case 'point': {
          const hitName = this.workbench.pointAtNormalized(event.x, event.y);
          if (hitName) this.pipLabelEl.textContent = `Point: ${hitName}`;
          return;
        }
        case 'fist_reset':
          this.workbench.resetAll();
          this.showTranscript('Workbench reset (fist gesture).', false, true);
          return;
        case 'stop':
          if (this.fsm.isInterruptible()) this.stopAllOutput('palm_stop_gesture');
          return;
      }
      return;
    }

    switch (event.type) {
      case 'orbit':
        this.hologram.orbitBy(event.dx, event.dy, true);
        break;
      case 'zoom':
        this.hologram.zoomBy(event.delta, true);
        break;
      case 'stop':
        if (this.fsm.isInterruptible()) {
          this.stopAllOutput('palm_stop_gesture');
        }
        break;
      case 'swipe': {
        const idx = HOLOGRAM_FORMS.indexOf(this.hologram.getForm());
        const nextIdx =
          event.direction === 'right'
            ? (idx + 1) % HOLOGRAM_FORMS.length
            : (idx - 1 + HOLOGRAM_FORMS.length) % HOLOGRAM_FORMS.length;
        this.hologram.setForm(HOLOGRAM_FORMS[nextIdx]);
        this.renderFormChip();
        break;
      }
      case 'grab':
        this.hologram.setGrabTarget(event.active, event.x, event.y, true);
        break;
      case 'wave':
        if (this.fsm.isClapArmed()) {
          this.triggerWake('hand_wave');
        }
        break;
    }
  }

  private renderShell(): void {
    this.hudRoot.innerHTML = `
      <header class="top-pill" role="status">
        <span class="pill-brand">
          <span class="status-dot" id="nova-dot"></span>
          NOVA
        </span>
        <span class="pill-sep"></span>
        <span class="pill-clock" id="nova-clock">--:--</span>
        <span class="pill-sep"></span>
        <span class="pill-item" id="nova-wake">Standby</span>
        <span class="pill-sep"></span>
        <button class="pill-badge wake-btn" id="nova-arm-wake" title="Toggle Hey Nova wake listener">Arm Wake</button>
        <span class="pill-sep hide-sm"></span>
        <span class="pill-badge" id="nova-brain">No Key</span>
        <button class="pill-badge cam-live" id="nova-cam-chip" style="display:none" title="Toggle or stop camera gestures">
          CAM ON ✕
        </button>
        <span class="pill-item hide-sm" id="nova-fps">-- FPS</span>
      </header>

      <button class="form-chip" id="nova-form-chip" title="Click to cycle AETHER-FLUX form">
        ${ICONS.sparkles()}
        <span id="nova-form-label">Aether Pearl</span>
      </button>

      <div class="heard-line" id="nova-heard" aria-live="polite"></div>

      <div class="gesture-pip" id="nova-gesture-pip" title="Click to hide mini camera overlay">
        <canvas id="nova-pip-canvas" width="120" height="90"></canvas>
        <div class="gesture-pip-label" id="nova-pip-label">No hand</div>
      </div>

      <div class="bottom-zone">
        <div class="transcript-bar empty" id="nova-transcript"></div>

        <form class="quick-input-bar hidden" id="nova-input-form">
          <input id="nova-input" type="text" placeholder="Ask NOVA anything in English, Tamil, or Tanglish…" autocomplete="off" />
          <button class="dock-btn" type="submit" aria-label="Send message">${ICONS.send()}</button>
        </form>

        <nav class="dock" aria-label="NOVA Dock">
          <button class="dock-btn primary" id="btn-mic" title="Voice / Stop">${ICONS.mic()}</button>
          <button class="dock-btn" id="btn-workbench" title="3D Hologram Workbench">${ICONS.box()}</button>
          <button class="dock-btn" id="btn-vision" title="Camera Vision AI">${ICONS.camera()}</button>
          <button class="dock-btn" id="btn-circle" title="Circle-to-Explain (Phase 3)">${ICONS.circle()}</button>
          <button class="dock-btn" id="btn-translator" title="Real-Time Translator">${ICONS.translator()}</button>
          <button class="dock-btn" id="btn-gestures" title="Hand Gestures">${ICONS.hand()}</button>
          <button class="dock-btn" id="btn-keyboard" title="Type Message">${ICONS.keyboard()}</button>
          <button class="dock-btn" id="btn-settings" title="Settings & Calibration">${ICONS.settings()}</button>
        </nav>
      </div>

      <div class="drop-banner" id="drop-banner">Drop .GLB / .GLTF / .OBJ / .STL to open in 3D Workbench</div>

      <div class="drawer-backdrop" id="drawer-backdrop"></div>
      <aside class="drawer" id="nova-drawer" aria-label="NOVA Side Drawer">
        <div class="drawer-header">
          <h2>NOVA Console</h2>
          <button class="dock-btn" id="btn-close-drawer" aria-label="Close drawer">${ICONS.close()}</button>
        </div>
        <div class="drawer-tabs" role="tablist">
          <button class="tab-btn" data-tab="chat">Chat</button>
          <button class="tab-btn" data-tab="code">Code</button>
          <button class="tab-btn" data-tab="media">Media</button>
          <button class="tab-btn" data-tab="workbench">3D Lab</button>
          <button class="tab-btn" data-tab="memory">Memory</button>
          <button class="tab-btn" data-tab="skills">Skill Lab</button>
          <button class="tab-btn" data-tab="translator">Translator</button>
          <button class="tab-btn" data-tab="vision">Vision</button>
          <button class="tab-btn" data-tab="debug">Debug</button>
          <button class="tab-btn" data-tab="settings">Settings</button>
        </div>
        <div class="drawer-body" id="drawer-body"></div>
      </aside>
    `;

    this.clockEl = this.hudRoot.querySelector('#nova-clock')!;
    this.statusDotEl = this.hudRoot.querySelector('#nova-dot')!;
    this.wakeStatusEl = this.hudRoot.querySelector('#nova-wake')!;
    this.armWakeBtn = this.hudRoot.querySelector('#nova-arm-wake')!;
    this.heardEl = this.hudRoot.querySelector('#nova-heard')!;
    this.brainBadgeEl = this.hudRoot.querySelector('#nova-brain')!;
    this.fpsEl = this.hudRoot.querySelector('#nova-fps')!;
    this.camChipEl = this.hudRoot.querySelector('#nova-cam-chip')!;
    this.pipEl = this.hudRoot.querySelector('#nova-gesture-pip')!;
    this.pipCanvasEl = this.hudRoot.querySelector('#nova-pip-canvas')!;
    this.pipLabelEl = this.hudRoot.querySelector('#nova-pip-label')!;
    this.formChipEl = this.hudRoot.querySelector('#nova-form-chip')!;
    this.transcriptEl = this.hudRoot.querySelector('#nova-transcript')!;
    this.quickInputBar = this.hudRoot.querySelector('#nova-input-form')!;
    this.quickInputEl = this.hudRoot.querySelector('#nova-input')!;
    this.micBtn = this.hudRoot.querySelector('#btn-mic')!;
    this.workbenchBtn = this.hudRoot.querySelector('#btn-workbench')!;
    this.dropBannerEl = this.hudRoot.querySelector('#drop-banner')!;
    this.translatorBtn = this.hudRoot.querySelector('#btn-translator')!;
    this.gestureBtn = this.hudRoot.querySelector('#btn-gestures')!;
    this.drawerBackdrop = this.hudRoot.querySelector('#drawer-backdrop')!;
    this.drawerEl = this.hudRoot.querySelector('#nova-drawer')!;
    this.drawerBodyEl = this.hudRoot.querySelector('#drawer-body')!;

    this.bindHudEvents();
  }

  private bindHudEvents(): void {
    this.micBtn.addEventListener('click', () => {
      if (this.fsm.state === 'SPEAKING' || this.fsm.state === 'THINKING') {
        this.stopAllOutput('stop_button');
        return;
      }
      if (this.fsm.state === 'LISTENING') {
        this.speech.stopListening();
        this.fsm.transition('IDLE_ARMED', 'mic_toggle_off');
        this.showTranscript('', false, false);
        return;
      }
      this.triggerWake('mic_tap');
    });

    this.workbenchBtn.addEventListener('click', () => {
      this.setWorkbenchMode(!this.workbenchActive);
    });

    // Global drag-and-drop for .glb / .gltf / .obj / .stl models
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        this.dropBannerEl.classList.add('visible');
      }
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) {
        this.dropBannerEl.classList.remove('visible');
      }
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.dropBannerEl.classList.remove('visible');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const ext = file.name.toLowerCase().split('.').pop() ?? '';
      if (ext === 'zip') {
        this.openDrawer('skills');
        this.skillState.status = `Auditing ${file.name} locally (JSZip, read-only)…`;
        this.renderDrawer();
        try {
          const rep = await analyzeLocalZip(file);
          this.skillState.evoReport = auditReportToEvolutionReport(rep);
          this.skillState.evoPrepare = null;
          this.skillState.showBlueprint = false;
          this.skillState.status = `Audited ${file.name} (${rep.fileCount} files, ${rep.redFlags.length} flag(s)).`;
          this.showTranscript(this.skillState.status, false, true);
        } catch (err) {
          this.skillState.status = err instanceof Error ? err.message : 'ZIP audit failed';
          this.showTranscript(this.skillState.status, true, true);
        }
        this.renderDrawer();
      } else if (['glb', 'gltf', 'obj', 'stl'].includes(ext)) {
        if (!this.workbenchActive) this.setWorkbenchMode(true);
        try {
          await this.ensureWorkbench().loadModelFromFile(file, false);
          this.showTranscript(`Loaded 3D model: ${file.name}`, false, true);
          if (this.drawerOpen && this.activeDrawerTab === 'workbench') this.renderDrawer();
        } catch (err) {
          this.showTranscript(err instanceof Error ? err.message : '3D load failed', true, true);
        }
      }
    });

    this.hudRoot.querySelector('#btn-vision')!.addEventListener('click', () => {
      this.hologram.setForm('vision');
      this.renderFormChip();
      this.openDrawer('vision');
    });

    this.hudRoot.querySelector('#btn-circle')!.addEventListener('click', () => {
      void this.triggerCircleToExplain();
    });

    // Ctrl+V clipboard screenshot paste -> immediate HTML5 Circle-to-Explain lasso
    window.addEventListener('paste', async (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          e.preventDefault();
          try {
            const compressed = await compressBlobOrFile(blob, { maxEdge: 1400, quality: 0.9 });
            await this.runLassoOnDataUrl(compressed.dataUrl);
          } catch (err) {
            this.showTranscript(err instanceof Error ? err.message : 'Paste failed', true, true);
          }
          break;
        }
      }
    });

    this.translatorBtn.addEventListener('click', () => {
      this.translator.active = !this.translator.active;
      this.translatorBtn.classList.toggle('active', this.translator.active);
      this.hologram.setForm(this.translator.active ? 'translator' : 'ambient');
      this.renderFormChip();
      if (this.translator.active) {
        this.openDrawer('translator');
        this.showTranscript(
          `Translator live: ${languageLabel(this.translator.sourceLang)} → ${languageLabel(this.translator.targetLang)}`,
          false,
          true,
        );
      } else {
        this.showTranscript('Translator off.', false, true);
      }
    });

    this.gestureBtn.addEventListener('click', () => {
      if (this.gestures.isRunning) {
        this.gestures.stop();
        this.settings.gestureEnabled = false;
        saveSettings(this.settings);
      } else {
        this.settings.gestureEnabled = true;
        saveSettings(this.settings);
        void this.gestures.start();
      }
    });

    this.camChipEl.addEventListener('click', () => {
      this.gestures.stop();
      this.settings.gestureEnabled = false;
      saveSettings(this.settings);
    });

    this.pipEl.addEventListener('click', () => {
      this.pipVisible = !this.pipVisible;
      this.pipEl.classList.toggle('visible', this.gestures.isRunning && this.pipVisible);
    });

    this.armWakeBtn.addEventListener('click', () => {
      this.analyser.ensureContext();
      if (this.speech.isWakeDesired) {
        this.settings.voiceWakeEnabled = false;
        saveSettings(this.settings);
        this.speech.disarmWake();
      } else {
        this.settings.voiceWakeEnabled = true;
        saveSettings(this.settings);
        this.speech.armWake('en-IN');
      }
    });

    this.hudRoot.querySelector('#btn-keyboard')!.addEventListener('click', () => {
      this.inputOpen = !this.inputOpen;
      this.quickInputBar.classList.toggle('hidden', !this.inputOpen);
      if (this.inputOpen) this.quickInputEl.focus();
    });

    this.hudRoot.querySelector('#btn-settings')!.addEventListener('click', () => {
      this.openDrawer('settings');
    });

    this.hudRoot.querySelector('#btn-close-drawer')!.addEventListener('click', () => this.closeDrawer());
    this.drawerBackdrop.addEventListener('click', () => this.closeDrawer());

    this.formChipEl.addEventListener('click', () => {
      const idx = HOLOGRAM_FORMS.indexOf(this.hologram.getForm());
      this.hologram.setForm(HOLOGRAM_FORMS[(idx + 1) % HOLOGRAM_FORMS.length]);
      this.renderFormChip();
    });

    this.quickInputBar.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.quickInputEl.value.trim();
      if (!text) return;
      this.quickInputEl.value = '';
      void this.handleUserPrompt(text);
    });

    this.drawerEl.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as DrawerTab;
        this.activeDrawerTab = tab;
        this.renderDrawer();
      });
    });
  }

  private requestConfirmDemo(envelope: Omit<ActionEnvelope, 'id'>): void {
    this.activeConfirm = { ...envelope, id: String(Date.now()) };
    this.analyser.playCueTone('confirm');
    this.fsm.transition('AWAITING_CONFIRM', envelope.action);
    this.openDrawer('chat');
  }

  private updateClock(): void {
    const now = new Date();
    this.clockEl.textContent = now.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  private updateWakePill(): void {
    if (!this.armWakeBtn) return;
    this.armWakeBtn.classList.remove('armed', 'paused', 'error');
    if (this.wakeState === 'armed') {
      this.wakeBadgeText = 'Armed';
      this.armWakeBtn.classList.add('armed');
    } else if (this.wakeState === 'paused_speaking') {
      this.wakeBadgeText = 'Paused (Speaking)';
      this.armWakeBtn.classList.add('paused');
    } else if (this.wakeState === 'paused_listening') {
      this.wakeBadgeText = 'Paused (Listening)';
      this.armWakeBtn.classList.add('paused');
    } else if (this.wakeState === 'error') {
      this.wakeBadgeText = this.wakeDetail ? `Wake: ${this.wakeDetail}` : 'Wake Error';
      this.armWakeBtn.classList.add('error');
    } else {
      this.wakeBadgeText = 'Arm Wake';
    }
    this.armWakeBtn.textContent = this.wakeBadgeText;
  }

  private showHeard(text: string): void {
    if (!this.heardEl) return;
    this.heardEl.textContent = `Heard: ${text}`;
    this.heardEl.classList.add('visible');
    if (this.heardTimer !== null) clearTimeout(this.heardTimer);
    this.heardTimer = window.setTimeout(() => {
      this.heardEl.classList.remove('visible');
    }, 3200);
  }

  private updateTopPill(): void {
    const st = this.fsm.state;
    if (st === 'LISTENING' || st === 'WAKE_TRIGGERED') {
      this.wakeStatusEl.textContent = 'Listening';
    } else if (st === 'THINKING') {
      this.wakeStatusEl.textContent = 'Thinking';
    } else if (st === 'SPEAKING') {
      this.wakeStatusEl.textContent = 'Speaking';
    } else if (st === 'AWAITING_CONFIRM') {
      this.wakeStatusEl.textContent = 'Confirm?';
    } else if (this.gestures.isRunning) {
      this.wakeStatusEl.textContent = this.gestureStatusText;
    } else if (this.clap.isRunning) {
      this.wakeStatusEl.textContent = this.clapStatusText;
    } else {
      this.wakeStatusEl.textContent = 'Standby';
    }

    if (this.activeBadge) {
      const shortModel = this.activeBadge.model.split('/').pop() ?? this.activeBadge.model;
      this.brainBadgeEl.textContent = `${this.activeBadge.provider.toUpperCase()} · ${shortModel.slice(0, 18)}`;
      this.brainBadgeEl.classList.toggle('fallback', this.activeBadge.fallbackUsed);
    } else if (this.settings.groqApiKey.trim()) {
      this.brainBadgeEl.textContent = 'GROQ · Fast';
      this.brainBadgeEl.classList.remove('fallback');
    } else if (this.settings.freeAiApiKey.trim()) {
      this.brainBadgeEl.textContent = `FREEAI · ${this.settings.freeAiRouteMode}`;
      this.brainBadgeEl.classList.remove('fallback');
    } else if (this.settings.openRouterApiKey.trim()) {
      this.brainBadgeEl.textContent = 'OR Ready';
      this.brainBadgeEl.classList.remove('fallback');
    } else if (this.settings.nvidiaApiKey.trim()) {
      this.brainBadgeEl.textContent = `NIM · ${this.settings.nvidiaRouteMode}`;
      this.brainBadgeEl.classList.remove('fallback');
      this.brainBadgeEl.classList.remove('fallback');
    } else {
      this.brainBadgeEl.textContent = 'No Key';
      this.brainBadgeEl.classList.remove('fallback');
    }

    if (this.workbenchActive && this.wbTelemetry) {
      this.fpsEl.textContent = `${this.wbTelemetry.fps} FPS · 3D LAB`;
    } else {
      this.fpsEl.textContent = `${this.telemetry.fps} FPS · ${this.telemetry.tier.toUpperCase()}`;
    }
  }

  private renderFormChip(): void {
    const form = this.hologram.getForm();
    const labelEl = this.formChipEl.querySelector('#nova-form-label');
    if (labelEl) labelEl.textContent = FORM_CONFIGS[form].label;
  }

  private showTranscript(text: string, isError = false, autoFade = true): void {
    if (this.transcriptFadeTimer !== null) {
      clearTimeout(this.transcriptFadeTimer);
      this.transcriptFadeTimer = null;
    }

    if (!text) {
      this.transcriptEl.classList.add('empty');
      this.transcriptEl.textContent = '';
      return;
    }

    this.transcriptEl.textContent = text;
    this.transcriptEl.classList.remove('empty');
    this.transcriptEl.classList.toggle('error', isError);

    if (autoFade) {
      this.transcriptFadeTimer = window.setTimeout(() => {
        this.transcriptEl.classList.add('empty');
      }, isError ? 9000 : 6500);
    }
  }

  private openDrawer(tab?: DrawerTab): void {
    if (tab) this.activeDrawerTab = tab;
    this.drawerOpen = true;
    this.drawerBackdrop.classList.add('open');
    this.drawerEl.classList.add('open');
    this.renderDrawer();
  }

  private closeDrawer(): void {
    this.drawerOpen = false;
    this.drawerBackdrop.classList.remove('open');
    this.drawerEl.classList.remove('open');
    this.stopVisionPreview();
  }

  private async handleUserPrompt(
    prompt: string,
    imageDataUrl?: string,
    meta?: { source?: 'voice' | 'typed'; speechEndAtMs?: number },
  ): Promise<void> {
    this.speech.stopListening();
    this.speech.stopSpeaking();
    this.speech.resetTurnAudioTrace();
    this.activeAbort?.abort();

    const committedAt = performance.now();
    const source = meta?.source ?? 'typed';
    const routing = classifyRoutingTier(prompt);
    const trace: LatencyTrace = {
      id: ++this.traceCounter,
      source,
      prompt: prompt.slice(0, 80),
      tier: routing.tier,
      tierReason: routing.reason,
      speechEndAt: meta?.speechEndAtMs,
      transcriptCommittedAt: committedAt,
    };
    this.activeTrace = trace;
    this.traces.unshift(trace);
    if (this.traces.length > 20) this.traces.pop();

    const translatorMode = this.translator.active;

    // -1. Natural Long-Term Memory commands ("Remember that...", "What do you remember...?", "Forget...", "Clear memory")
    if (!translatorMode && !imageDataUrl) {
      const memCmd = matchMemoryCommand(prompt);
      if (memCmd) {
        if (memCmd.type === 'remember') {
          const res = await this.memoryStore.add(memCmd.text);
          if (!res.ok) {
            this.showTranscript(res.error ?? 'Blocked by Local Privacy Guard.', true, true);
            this.chatLog.push({ role: 'error', text: res.error ?? 'Blocked by Local Privacy Guard.' });
            this.speech.speakQueue(res.error ?? 'Blocked by privacy guard.', 'en-IN', 'serious');
          } else {
            this.memoryState.items = await this.memoryStore.list();
            void this.memoryStore.syncToCompanion();
            const reply = `Got it, remembered: ${memCmd.text}.`;
            this.chatLog.push({ role: 'user', text: prompt }, { role: 'assistant', text: reply });
            this.showTranscript(reply, false, true);
            this.fsm.transition('SPEAKING', 'memory_saved');
            this.speech.speakQueue(reply, 'en-IN', 'calm');
          }
          if (this.drawerOpen && (this.activeDrawerTab === 'chat' || this.activeDrawerTab === 'memory')) this.renderDrawer();
          return;
        }
        if (memCmd.type === 'recall') {
          const matches = await this.memoryStore.search(memCmd.query);
          const reply =
            matches.length === 0
              ? memCmd.query
                ? `I do not have any saved memory about ${memCmd.query}.`
                : 'No memories saved yet.'
              : matches.slice(0, 5).map((m) => m.text).join('; ') + '.';
          this.chatLog.push({ role: 'user', text: prompt }, { role: 'assistant', text: reply });
          this.showTranscript(reply, false, true);
          this.fsm.transition('SPEAKING', 'memory_recall');
          this.speech.speakQueue(reply, 'en-IN', 'calm');
          if (this.drawerOpen && this.activeDrawerTab === 'chat') this.renderDrawer();
          return;
        }
        if (memCmd.type === 'forget') {
          const removed = await this.memoryStore.forgetMatching(memCmd.query);
          this.memoryState.items = await this.memoryStore.list();
          void this.memoryStore.syncToCompanion();
          const reply = removed > 0 ? `Forgot ${removed} matching memory item(s).` : `No memory matched "${memCmd.query}".`;
          this.chatLog.push({ role: 'user', text: prompt }, { role: 'assistant', text: reply });
          this.showTranscript(reply, false, true);
          this.fsm.transition('SPEAKING', 'memory_forget');
          this.speech.speakQueue(reply, 'en-IN', 'calm');
          if (this.drawerOpen && (this.activeDrawerTab === 'chat' || this.activeDrawerTab === 'memory')) this.renderDrawer();
          return;
        }
        if (memCmd.type === 'clear') {
          this.requestConfirmDemo({
            action: 'clear_all_memories',
            params: {},
            risk: 'HIGH',
            summary: 'Clear ALL saved Long-Term Memories? This removes preferences, project facts, and notes.',
            onConfirm: async () => {
              await this.memoryStore.clear();
              this.memoryState.items = [];
              void this.memoryStore.syncToCompanion();
              this.showTranscript('All memories cleared.', false, true);
            },
          });
          return;
        }
      }
    }

    // 0. Sprint B Natural OS / Multi-Browser / File / Tanglish / Confirmation-Gated routing
    // Send casual, polite, multi-clause, and Tanglish action commands to /skills/os/route FIRST
    // before falling back to the general LLM.
    const looksLikeOsCommand =
      !translatorMode &&
      !imageDataUrl &&
      /\b(?:open|launch|start|go\s+to|visit|find|locate|where\s+is|pannu|panni|pannunga|send\s+(?:a\s+)?(?:whatsapp\s+)?message|whatsapp|search\s+.+\s+(?:in|on))\b/i.test(
        prompt.trim(),
      );
    if (looksLikeOsCommand) {
      const base =
        (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
        window.location.port === '8765'
          ? ''
          : 'http://127.0.0.1:8765';
      const pairingToken = (() => {
        try {
          return (localStorage.getItem('nova_os_pairing_token') ?? '').trim();
        } catch {
          return '';
        }
      })();
      const routeHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
      if (pairingToken) routeHeaders['X-Nova-Token'] = pairingToken;

      try {
        const osRes = await fetch(`${base}/skills/os/route`, {
          method: 'POST',
          headers: routeHeaders,
          body: JSON.stringify({
            prompt,
            client_platform: /android/i.test(navigator.userAgent) ? 'android' : 'windows',
          }),
        });
        if (osRes.status === 401) {
          const authMsg = 'OS bridge rejected request (401). Check your companion pairing token.';
          this.chatLog.push({ role: 'user', text: prompt }, { role: 'error', text: authMsg });
          this.showTranscript(authMsg, true, true);
          if (this.drawerOpen && this.activeDrawerTab === 'chat') this.renderDrawer();
          return;
        }
        if (osRes.ok) {
          const osJson = (await osRes.json()) as {
            ok?: boolean;
            handled?: boolean;
            routed_to?: string | null;
            result?: {
              status?: string;
              action_id?: string;
              summary?: string;
              message?: string;
              url?: string;
              risk?: 'LOW' | 'MEDIUM' | 'HIGH';
              matches?: Array<{ name: string; path: string; size_mb: number }>;
            };
          };
          const r = osJson.result;
          const isHandled =
            osJson.handled === true ||
            (osJson.ok && r && r.status && r.status !== 'unmatched' && r.status !== 'not_found');
          if (isHandled && r) {
            if (r.status === 'deep_link' && r.url) {
              window.open(r.url, '_blank', 'noopener');
            }
            if (r.status === 'awaiting_confirmation' && r.action_id && r.summary) {
              const actionId = r.action_id;
              this.requestConfirmDemo({
                action: osJson.routed_to ?? 'os_action',
                params: { action_id: actionId },
                risk: r.risk ?? 'HIGH',
                summary: r.summary,
                onConfirm: async () => {
                  const cr = await fetch(`${base}/skills/action/confirm`, {
                    method: 'POST',
                    headers: routeHeaders,
                    body: JSON.stringify({ action_id: actionId }),
                  });
                  const cj = (await cr.json().catch(() => ({}))) as { message?: string };
                  const doneMsg = cj.message ?? 'Confirmed and executed.';
                  this.chatLog.push({ role: 'assistant', text: doneMsg });
                  this.showTranscript(doneMsg, !cr.ok, true);
                  this.speech.speakQueue(doneMsg, 'en-IN', 'calm');
                  this.renderDrawer();
                },
              });
              return;
            }
            if (r.status === 'multiple_matches' && r.matches?.length) {
              const lines = r.matches.map((m, i) => `${i + 1}. ${m.name} (${m.size_mb} MB) — ${m.path}`).join('\n');
              const reply = `${r.message}\n${lines}`;
              this.chatLog.push({ role: 'user', text: prompt }, { role: 'assistant', text: reply });
              this.showTranscript(r.message ?? 'Multiple files matched.', false, true);
              this.openDrawer('chat');
              return;
            }
            if (r.message) {
              this.chatLog.push({ role: 'user', text: prompt }, { role: 'assistant', text: r.message });
              this.showTranscript(r.message, false, true);
              this.fsm.transition('SPEAKING', 'os_routed');
              this.speech.speakQueue(r.message, 'en-IN', 'calm');
              if (this.drawerOpen && this.activeDrawerTab === 'chat') this.renderDrawer();
              return;
            }
          }
        }
      } catch {
        // Surface a clear subtle status hint when companion bridge is offline for explicit app/browser actions
        if (/\b(?:open|launch)\s+(?:the\s+)?(?:chrome|opera|edge|firefox|brave|vs\s?code|whatsapp|spotify)\b/i.test(prompt)) {
          const hint = 'Local companion bridge (127.0.0.1:8765) is unreachable — start server.py to launch desktop apps.';
          this.showTranscript(hint, true, true);
          this.chatLog.push({ role: 'user', text: prompt }, { role: 'error', text: hint });
          if (this.drawerOpen && this.activeDrawerTab === 'chat') this.renderDrawer();
          return;
        }
      }
    }

    // 0. Sprint 2 voice triggers: Circle-to-Explain, Camera Vision, Git Diff, Story Mode
    if (!translatorMode && !imageDataUrl) {
      const visionIntent = matchVisionVoiceTrigger(prompt);
      if (visionIntent === 'circle') {
        void this.triggerCircleToExplain();
        return;
      }
      if (visionIntent === 'camera_snap') {
        void this.quickCameraSnapAndAsk(prompt);
        return;
      }
      if (visionIntent === 'git_diff') {
        this.openDrawer('code');
        this.drawerBodyEl.querySelector<HTMLButtonElement>('#cs-git-diff')?.click();
        return;
      }
      if (visionIntent === 'story_mode') {
        this.codeState.storyMode = true;
        this.showTranscript('Story Mode enabled — explaining simply.', false, true);
      }
    }

    // 1. Instant Local Fast-Path (<100ms, zero API call) for short greetings & reflexes
    if (!translatorMode && !imageDataUrl) {
      const hit = matchLocalFastPath(prompt);
      if (hit) {
        trace.source = 'fast_path';
        trace.tier = 'FAST_CHAT';
        trace.tierReason = `local_reflex_${hit.action}`;
        trace.provider = 'local';
        trace.firstTokenAt = performance.now();
        this.hologram.setForm(hit.form);
        this.renderFormChip();
        this.speech.setMood(hit.mood);

        if (hit.action === 'stop') {
          this.stopAllOutput('voice_stop_reflex');
          return;
        }
        if (hit.action === 'mute') {
          this.fsm.transition('MUTED', 'voice_mute_reflex');
          this.showTranscript(hit.reply, false, true);
          return;
        }
        if (hit.action === 'unmute') {
          this.fsm.transition('IDLE_ARMED', 'voice_unmute_reflex');
        } else if (hit.action === 'zoom_in') {
          this.hologram.zoomBy(0.95, true);
        } else if (hit.action === 'zoom_out') {
          this.hologram.zoomBy(-0.95, true);
        } else if (hit.action === 'wake') {
          this.analyser.playCueTone('wake');
        }

        this.chatLog.push({ role: 'user', text: prompt });
        this.chatLog.push({ role: 'assistant', text: hit.reply });
        this.showTranscript(hit.reply, false, true);
        this.fsm.transition('SPEAKING', `fast_path_${hit.action}`);
        this.speech.speakQueue(hit.reply, 'en-IN', hit.mood);
        if (this.drawerOpen && (this.activeDrawerTab === 'chat' || this.activeDrawerTab === 'debug')) {
          this.renderDrawer();
        }
        return;
      }
    }

    const abort = new AbortController();
    this.activeAbort = abort;

    const inferredForm = inferFormFromPrompt(prompt);
    const slot: ModelSlot = imageDataUrl
      ? 'vision'
      : routing.tier === 'DEEP_CODING'
        ? 'coding'
        : 'fast';
    const isCasual = !translatorMode && !imageDataUrl && routing.tier === 'FAST_CHAT' && inferredForm === 'ambient' && prompt.length < 90;

    if (!translatorMode && !imageDataUrl) {
      this.hologram.setForm(inferredForm);
      this.renderFormChip();
    }

    this.chatLog.push({ role: 'user', text: imageDataUrl ? `[Image] ${prompt}` : prompt });
    this.fsm.transition('THINKING', 'llm_request');
    this.showTranscript('Thinking…', false, false);

    const systemPrompt = translatorMode
      ? buildTranslatorSystemPrompt(
          languageLabel(this.translator.sourceLang),
          languageLabel(this.translator.targetLang),
        )
      : buildNovaSystemPrompt(this.settings.replyLanguage, isCasual);

    const userMessage: ChatMessage = imageDataUrl
      ? buildVisionPayload(prompt, imageDataUrl)
      : { role: 'user', content: prompt };

    const historyLimit = isCasual ? 4 : 8;
    const contextMessages: ChatMessage[] = translatorMode
      ? [{ role: 'system', content: systemPrompt }, userMessage]
      : [{ role: 'system', content: systemPrompt }, ...this.history.slice(-historyLimit), userMessage];

    let rawAccum = '';
    let spokenRemainder = '';
    let formLocked = false;
    let moodLocked = false;
    let activeMood: 'playful' | 'calm' | 'serious' | 'excited' = 'calm';
    let firstSentenceSpoken = false;
    const speakLang = translatorMode ? this.translator.targetLang : 'en-IN';

    try {
      trace.llmRequestSentAt = performance.now();
      const result = await streamChatCompletion({
        messages: contextMessages,
        slot,
        settings: this.settings,
        breaker: this.breaker,
        signal: abort.signal,
        onBrainChange: (badge) => {
          this.activeBadge = badge;
          trace.provider = `${badge.provider}:${badge.model}`;
          this.updateTopPill();
        },
        onToken: (delta) => {
          if (!trace.firstTokenAt) {
            trace.firstTokenAt = performance.now();
          }
          rawAccum += delta;
          if (!formLocked || !moodLocked) {
            const parsed = parseResponseTags(rawAccum);
            if (!formLocked && parsed.form) {
              formLocked = true;
              this.hologram.setForm(parsed.form);
              this.renderFormChip();
            }
            if (!moodLocked && parsed.mood) {
              moodLocked = true;
              activeMood = parsed.mood;
              this.speech.setMood(parsed.mood);
            }
          }

          const visible = stripIncompleteFormTag(rawAccum);
          if (visible.trim()) {
            this.showTranscript(visible.trim().slice(-240), false, false);
          }

          // Stream Sentence 1 immediately to TTS as soon as punctuation completes
          spokenRemainder += delta;
          const cleanSpoken = stripIncompleteFormTag(spokenRemainder);
          const { sentences, remainder } = extractCompletedSentences(cleanSpoken);
          if (sentences.length > 0) {
            if (!firstSentenceSpoken) {
              firstSentenceSpoken = true;
              this.fsm.transition('SPEAKING', 'tts_first_sentence');
            }
            for (const s of sentences) {
              this.speech.speakQueue(s, speakLang, activeMood);
            }
            spokenRemainder = remainder;
          }
        },
      });

      const finalParsed = parseResponseTags(result.fullText);
      if (finalParsed.mood) {
        activeMood = finalParsed.mood;
        this.speech.setMood(finalParsed.mood);
      }
      const reply = finalParsed.cleanText.trim();

      const tail = stripIncompleteFormTag(spokenRemainder).trim();
      if (tail) {
        this.fsm.transition('SPEAKING', 'tts_tail');
        this.speech.speakQueue(tail, speakLang, activeMood);
      } else if (!firstSentenceSpoken) {
        this.fsm.transition('IDLE_ARMED', 'no_tts_output');
      }

      if (reply) {
        this.chatLog.push({ role: 'assistant', text: reply });
        this.showTranscript(reply.slice(0, 260), false, true);
        if (translatorMode) {
          this.translator.addEntry(prompt, reply);
        } else {
          this.history.push(userMessage, { role: 'assistant', content: reply });
          if (this.history.length > 16) this.history.splice(0, this.history.length - 16);
        }
      }

      if (this.drawerOpen && (this.activeDrawerTab === 'chat' || this.activeDrawerTab === 'translator')) {
        this.renderDrawer();
      }
    } catch (err) {
      if (abort.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.chatLog.push({ role: 'error', text: msg });
      this.showTranscript(msg, true, true);
      this.fsm.transition('IDLE_ARMED', 'llm_error');
      if (this.drawerOpen && this.activeDrawerTab === 'chat') {
        this.renderDrawer();
      }
    } finally {
      if (this.activeAbort === abort) this.activeAbort = null;
    }
  }

  private renderDrawer(): void {
    this.drawerEl.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === this.activeDrawerTab);
    });

    if (this.activeDrawerTab === 'chat') this.renderChatTab();
    else if (this.activeDrawerTab === 'code') {
      renderCodeStudioPanel(
        this.drawerBodyEl,
        this.codeState,
        {
          companionUrl: 'http://127.0.0.1:8765',
          onRunFixPrompt: async (fixPrompt) => {
            this.hologram.setForm('coding');
            this.renderFormChip();
            const res = await streamChatCompletion({
              messages: [
                {
                  role: 'system',
                  content:
                    'You are NOVA Code & Writing Fixer. Spot bugs or grammar mistakes clearly, avoid emojis, and return the full fixed version inside a single fenced code block.',
                },
                { role: 'user', content: fixPrompt },
              ],
              slot: 'coding',
              settings: this.settings,
              breaker: this.breaker,
              onBrainChange: (badge) => {
                this.activeBadge = badge;
                this.updateTopPill();
              },
              onToken: () => {},
            });
            return res.fullText;
          },
          onRequestConfirm: (summary, onConfirm) => {
            this.requestConfirmDemo({
              action: 'apply_code_fix_with_bak',
              params: { filename: this.codeState.filename },
              risk: 'MEDIUM',
              summary,
              onConfirm,
            });
          },
          onNotify: (msg, isError) => this.showTranscript(msg, Boolean(isError), true),
        },
        () => {
          if (this.drawerOpen && this.activeDrawerTab === 'code') this.renderDrawer();
        },
      );
    } else if (this.activeDrawerTab === 'media') {
      this.hologram.setForm('creative');
      this.renderFormChip();
      renderMediaStudioPanel(
        this.drawerBodyEl,
        this.mediaState,
        {
          companionUrl: 'http://127.0.0.1:8765',
          groqApiKey: this.settings.groqApiKey,
          onRequestConfirm: (summary, onConfirm) => {
            this.requestConfirmDemo({
              action: 'media_ffmpeg_render',
              params: {
                output: this.mediaState.outputName,
                draft_480p: this.mediaState.draft480p,
                transition: this.mediaState.transition,
              },
              risk: 'MEDIUM',
              summary,
              onConfirm,
            });
          },
          onNotify: (msg, isError) => this.showTranscript(msg, Boolean(isError), true),
        },
        () => {
          if (this.drawerOpen && this.activeDrawerTab === 'media') this.renderDrawer();
        },
      );
    } else if (this.activeDrawerTab === 'workbench') {
      if (!this.workbenchActive) this.setWorkbenchMode(true);
      const wb = this.ensureWorkbench();
      renderWorkbenchPanel(
        this.drawerBodyEl,
        wb,
        wb.getParts(),
        wb.getTelemetry(),
        this.wbExportStatus,
        {
          onAskNovaAboutPart: (partName, note, snapshotUrl, mode) => {
            const q =
              mode === 'improve'
                ? `Inspect the selected 3D part "${partName}"${note ? ` (note: ${note})` : ''} in this model and suggest practical engineering improvements.`
                : `What is the selected 3D part "${partName}"${note ? ` (note: ${note})` : ''} in this assembly, and what role does it play?`;
            this.activeDrawerTab = 'chat';
            this.renderDrawer();
            void this.handleUserPrompt(q, snapshotUrl);
          },
          onStatus: (msg, isError) => this.showTranscript(msg, Boolean(isError), true),
        },
        () => {
          if (this.drawerOpen && this.activeDrawerTab === 'workbench') this.renderDrawer();
        },
        (msg) => {
          this.wbExportStatus = msg;
        },
      );
    } else if (this.activeDrawerTab === 'memory') {
      void this.memoryStore.list().then((items) => {
        this.memoryState.items = items;
        if (this.drawerOpen && this.activeDrawerTab === 'memory') {
          renderMemoryPanel(
            this.drawerBodyEl,
            this.memoryStore,
            this.memoryState,
            (runClear) => {
              this.requestConfirmDemo({
                action: 'clear_all_memories',
                params: {},
                risk: 'HIGH',
                summary: 'Clear ALL saved Long-Term Memories?',
                onConfirm: runClear,
              });
            },
            (msg, isError) => this.showTranscript(msg, Boolean(isError), true),
            () => {
              if (this.drawerOpen && this.activeDrawerTab === 'memory') this.renderDrawer();
            },
          );
        }
      });
    } else if (this.activeDrawerTab === 'skills') {
      renderSkillsPanel(
        this.drawerBodyEl,
        this.skillState,
        () => {
          if (this.drawerOpen && this.activeDrawerTab === 'skills') this.renderDrawer();
        },
        (msg, isError) => this.showTranscript(msg, Boolean(isError), true),
      );
    } else if (this.activeDrawerTab === 'debug') {
      this.renderDebugTab();
    } else if (this.activeDrawerTab === 'translator') this.renderTranslatorTab();
    else if (this.activeDrawerTab === 'vision') this.renderVisionTab();
    else this.renderSettingsTab();
  }

  private renderDebugTab(): void {
    const fmt = (ms: number | undefined) => (ms !== undefined ? `${Math.round(ms)} ms` : '—');
    const rows =
      this.traces.length === 0
        ? `<div class="muted-note">Send a typed or voice message to inspect exact latency stages and routing tier (<code>FAST_CHAT</code> vs <code>DEEP_CODING</code>).</div>`
        : this.traces
            .map((t) => {
              const speechToCommit =
                t.speechEndAt !== undefined ? t.transcriptCommittedAt - t.speechEndAt : undefined;
              const commitToReq =
                t.llmRequestSentAt !== undefined
                  ? t.llmRequestSentAt - t.transcriptCommittedAt
                  : undefined;
              const reqToToken =
                t.firstTokenAt !== undefined && t.llmRequestSentAt !== undefined
                  ? t.firstTokenAt - t.llmRequestSentAt
                  : undefined;
              const commitToAudio =
                t.firstAudioAt !== undefined ? t.firstAudioAt - t.transcriptCommittedAt : undefined;
              const tierColor = t.tier === 'DEEP_CODING' ? 'var(--amber)' : 'var(--emerald)';
              return `
                <div class="card">
                  <div class="row-between">
                    <span class="pill-badge" style="color:${tierColor};border-color:${tierColor}">${t.tier}</span>
                    <span class="muted-note">${t.source.toUpperCase()} · ${escapeHtml(t.tierReason)}</span>
                  </div>
                  <div style="font-size:12px">“${escapeHtml(t.prompt)}”</div>
                  <div class="muted-note" style="font-family:var(--font-mono);font-size:11px;line-height:1.6">
                    provider: ${escapeHtml(t.provider ?? 'pending')}<br/>
                    speech_end→commit: ${fmt(speechToCommit)} | commit→req: ${fmt(commitToReq)}<br/>
                    req→first_token: ${fmt(reqToToken)} | commit→first_audio: ${fmt(commitToAudio)}
                  </div>
                </div>
              `;
            })
            .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="card">
        <div class="row-between">
          <span class="card-title">Latency &amp; Router Trace</span>
          <button class="btn" id="btn-clear-traces">Clear</button>
        </div>
        <div class="muted-note">Voice silence commit: <strong>${this.settings.voiceSilenceMs} ms</strong> · First-byte timeout: <strong>${this.settings.firstByteTimeoutMs} ms</strong></div>
      </div>
      ${rows}
    `;
    this.drawerBodyEl.querySelector('#btn-clear-traces')?.addEventListener('click', () => {
      this.traces.length = 0;
      this.renderDrawer();
    });
  }

  private renderChatTab(): void {
    const confirmHtml = this.activeConfirm
      ? `
        <div class="card confirm-card">
          <div class="card-title">${ICONS.shield()} Action Confirmation (${this.activeConfirm.risk})</div>
          <div class="muted-note" style="color:var(--text)">${escapeHtml(this.activeConfirm.summary)}</div>
          <div class="row">
            <button class="btn amber" id="confirm-yes">Confirm</button>
            <button class="btn danger" id="confirm-no">Cancel</button>
          </div>
        </div>
      `
      : '';

    const logHtml =
      this.chatLog.length === 0
        ? `<div class="muted-note">No messages yet. Tap the mic, press the keyboard icon, or configure your NVIDIA NIM key in Settings.</div>`
        : this.chatLog
            .map((m) => `<div class="chat-msg ${m.role}">${escapeHtml(m.text)}</div>`)
            .join('');

    this.drawerBodyEl.innerHTML = `
      ${confirmHtml}
      <div class="card" style="flex:1;gap:8px">${logHtml}</div>
      <form id="drawer-chat-form" class="row" style="flex-wrap:nowrap">
        <input id="drawer-chat-input" type="text" placeholder="Message NOVA…" style="flex:1;padding:9px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:rgba(3,6,12,0.75);color:var(--text)" />
        <button class="btn primary" type="submit">${ICONS.send()}</button>
      </form>
    `;

    this.drawerBodyEl.querySelector('#confirm-yes')?.addEventListener('click', async () => {
      const act = this.activeConfirm;
      this.activeConfirm = null;
      this.fsm.transition('EXECUTING', 'user_confirmed');
      await act?.onConfirm();
      this.fsm.transition('IDLE_ARMED', 'action_done');
      this.hologram.setForm('ambient');
      this.renderFormChip();
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#confirm-no')?.addEventListener('click', () => {
      this.activeConfirm?.onCancel?.();
      this.activeConfirm = null;
      this.fsm.transition('IDLE_ARMED', 'user_cancelled');
      this.hologram.setForm('ambient');
      this.renderFormChip();
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#drawer-chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.drawerBodyEl.querySelector<HTMLInputElement>('#drawer-chat-input')!;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      void this.handleUserPrompt(text);
    });
  }

  private renderTranslatorTab(): void {
    const options = (selected: string) =>
      TRANSLATOR_LANGUAGES.map(
        (l) => `<option value="${l.code}" ${l.code === selected ? 'selected' : ''}>${l.label}</option>`,
      ).join('');

    const entriesHtml =
      this.translator.entries.length === 0
        ? `<div class="muted-note">Turn Translator ON and speak or type below to translate live with twin-wave hologram visuals.</div>`
        : this.translator.entries
            .map(
              (en) => `
              <div class="card">
                <div class="muted-note">${escapeHtml(languageLabel(en.sourceLang))} → ${escapeHtml(languageLabel(en.targetLang))}</div>
                <div style="font-size:12.5px;color:var(--text-dim)">${escapeHtml(en.sourceText)}</div>
                <div style="font-size:14px;color:var(--cyan);font-weight:600">${escapeHtml(en.translatedText)}</div>
              </div>
            `,
            )
            .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="card">
        <div class="row-between">
          <span class="card-title">Real-Time Translator</span>
          <button class="btn ${this.translator.active ? 'primary' : ''}" id="tr-toggle">
            ${this.translator.active ? 'Active' : 'Enable'}
          </button>
        </div>
        <div class="row" style="flex-wrap:nowrap">
          <label class="field" style="flex:1">From
            <select id="tr-src">${options(this.translator.sourceLang)}</select>
          </label>
          <label class="field" style="flex:1">To
            <select id="tr-dst">${options(this.translator.targetLang)}</select>
          </label>
        </div>
        <form id="tr-form" class="row" style="flex-wrap:nowrap">
          <input id="tr-input" type="text" placeholder="Type phrase to translate…" style="flex:1;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:rgba(3,6,12,0.75);color:var(--text)" />
          <button class="btn primary" type="submit">Translate</button>
        </form>
      </div>
      ${entriesHtml}
    `;

    this.drawerBodyEl.querySelector('#tr-toggle')?.addEventListener('click', () => {
      this.translator.active = !this.translator.active;
      this.translatorBtn.classList.toggle('active', this.translator.active);
      this.hologram.setForm(this.translator.active ? 'translator' : 'ambient');
      this.renderFormChip();
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLSelectElement>('#tr-src')?.addEventListener('change', (e) => {
      this.translator.sourceLang = (e.target as HTMLSelectElement).value;
      this.settings.translatorSourceLang = this.translator.sourceLang;
      saveSettings(this.settings);
    });

    this.drawerBodyEl.querySelector<HTMLSelectElement>('#tr-dst')?.addEventListener('change', (e) => {
      this.translator.targetLang = (e.target as HTMLSelectElement).value;
      this.settings.translatorTargetLang = this.translator.targetLang;
      saveSettings(this.settings);
    });

    this.drawerBodyEl.querySelector('#tr-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.drawerBodyEl.querySelector<HTMLInputElement>('#tr-input')!;
      const txt = input.value.trim();
      if (!txt) return;
      input.value = '';
      if (!this.translator.active) {
        this.translator.active = true;
        this.translatorBtn.classList.add('active');
        this.hologram.setForm('translator');
        this.renderFormChip();
      }
      void this.handleUserPrompt(txt);
    });
  }

  private async runLassoOnDataUrl(sourceDataUrl: string): Promise<void> {
    this.hologram.setForm('vision');
    this.renderFormChip();
    const cropped = await openCircleLassoOverlay(sourceDataUrl);
    if (!cropped) {
      this.showTranscript('Circle-to-Explain cancelled.', false, true);
      return;
    }
    this.visionPreviewUrl = cropped.dataUrl;
    this.visionMeta = `${cropped.width}×${cropped.height}px · ${(cropped.approxBytes / 1024).toFixed(1)} KB`;
    this.activeDrawerTab = 'chat';
    this.openDrawer('chat');
    void this.handleUserPrompt(
      'Explain clearly what is inside this circled screen area. If it shows code, an error, or written text, point out the mistake and suggest a fix.',
      cropped.dataUrl,
    );
  }

  private async triggerCircleToExplain(): Promise<void> {
    this.hologram.setForm('vision');
    this.renderFormChip();
    // 1. Try Windows Desktop companion global overlay first (Ctrl+Shift+N / mss + tkinter)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      const health = await fetch('http://127.0.0.1:8765/health', { signal: controller.signal });
      clearTimeout(timer);
      if (health.ok) {
        this.showTranscript('Opening desktop Circle-to-Explain overlay (Esc cancels)…', false, false);
        const capRes = await fetch('http://127.0.0.1:8765/vision/circle-capture', { method: 'POST' });
        if (capRes.ok) {
          const data = (await capRes.json()) as { cancelled?: boolean; data_url?: string; width?: number; height?: number; bytes?: number };
          if (data.cancelled || !data.data_url) {
            this.showTranscript('Desktop lasso cancelled.', false, true);
            return;
          }
          this.visionPreviewUrl = data.data_url;
          this.visionMeta = `${data.width ?? 0}×${data.height ?? 0}px · ${((data.bytes ?? 0) / 1024).toFixed(1)} KB`;
          this.openDrawer('chat');
          void this.handleUserPrompt(
            'Explain clearly what is inside this circled screen capture. If it shows code or an error, explain the mistake and suggest a fix.',
            data.data_url,
          );
          return;
        }
      }
    } catch {
      // companion-win offline -> fall through cleanly to Web HTML5 lasso fallback
    }

    // 2. Web / Desktop browser fallback via getDisplayMedia -> HTML5 Canvas lasso
    try {
      const frame = await captureDisplayFrame();
      await this.runLassoOnDataUrl(frame);
    } catch (err) {
      this.openDrawer('vision');
      this.showTranscript(
        `Paste a screenshot (Ctrl+V) or upload an image to circle it (${err instanceof Error ? err.message : 'screen capture unavailable'}).`,
        false,
        true,
      );
    }
  }

  private async quickCameraSnapAndAsk(prompt: string): Promise<void> {
    this.hologram.setForm('vision');
    this.renderFormChip();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.visionFacingMode, width: { ideal: 1024 }, height: { ideal: 768 } },
        audio: false,
      });
      try {
        const video = document.createElement('video');
        video.srcObject = stream;
        video.muted = true;
        video.playsInline = true;
        await video.play();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const compressed = compressImageSource(video, { maxEdge: 1024, quality: 0.82 });
        this.visionPreviewUrl = compressed.dataUrl;
        this.visionMeta = `${compressed.width}×${compressed.height}px · ${(compressed.approxBytes / 1024).toFixed(1)} KB`;
        this.openDrawer('chat');
        void this.handleUserPrompt(prompt, compressed.dataUrl);
      } finally {
        stream.getTracks().forEach((t) => t.stop());
      }
    } catch (err) {
      this.openDrawer('vision');
      this.showTranscript(`Camera snap error: ${err instanceof Error ? err.message : String(err)}`, true, true);
    }
  }

  private renderVisionTab(): void {
    const activeVisionModel =
      this.settings.visionModel.trim() ||
      (this.settings.freeAiApiKey.trim()
        ? this.settings.freeAiModels.vision
        : this.settings.nvidiaApiKey.trim()
          ? this.settings.nvidiaModels.vision
          : this.settings.freeAiModels.vision);
    const activeProvider = this.settings.visionProvider === 'auto' ? 'Auto' : this.settings.visionProvider.toUpperCase();
    this.drawerBodyEl.innerHTML = `
      <div class="card">
        <div class="row-between">
          <span class="card-title">Camera Vision &amp; Circle-to-Explain</span>
          <span class="muted-note">${escapeHtml(activeProvider)}</span>
        </div>
        <div class="muted-note">Images auto-compress to <strong>≤1024 px · 0.82</strong> before sending to <code>${escapeHtml(activeVisionModel || 'active vision slot')}</code>. Tip: press <strong>Ctrl+V</strong> anywhere to circle a pasted screenshot!</div>
        <video class="vision-video" id="vision-video" autoplay muted playsinline style="display:${this.visionStream ? 'block' : 'none'}"></video>
        ${this.visionPreviewUrl ? `<img src="${this.visionPreviewUrl}" alt="Vision capture preview" style="width:100%;border-radius:12px;max-height:220px;object-fit:contain;background:#000" />` : ''}
        ${this.visionMeta ? `<div class="muted-note">Compressed: <strong>${escapeHtml(this.visionMeta)}</strong></div>` : ''}
        <div class="row">
          <button class="btn" id="btn-cam-start">${this.visionStream ? 'Stop Camera' : 'Open Camera'}</button>
          <button class="btn" id="btn-cam-flip">${this.visionFacingMode === 'environment' ? 'Rear Cam' : 'Front Cam'}</button>
          <button class="btn primary" id="btn-cam-capture" ${this.visionStream ? '' : 'disabled'}>Snap Frame</button>
          <label class="btn" style="cursor:pointer">Upload
            <input id="vision-file" type="file" accept="image/*" style="display:none" />
          </label>
        </div>
        <div class="row">
          <button class="btn" id="btn-screen-circle">Circle Screen</button>
          <button class="btn" id="btn-lasso-preview" ${this.visionPreviewUrl ? '' : 'disabled'}>Circle This Image</button>
        </div>
        <label class="field">Question about image
          <input id="vision-prompt" type="text" value="Explain clearly what is in this image." />
        </label>
        <button class="btn primary" id="btn-vision-ask" ${this.visionPreviewUrl ? '' : 'disabled'}>Ask Vision Model</button>
      </div>
    `;

    const videoEl = this.drawerBodyEl.querySelector<HTMLVideoElement>('#vision-video');
    if (videoEl && this.visionStream) {
      videoEl.srcObject = this.visionStream;
    }

    this.drawerBodyEl.querySelector('#btn-cam-flip')?.addEventListener('click', () => {
      this.visionFacingMode = this.visionFacingMode === 'environment' ? 'user' : 'environment';
      if (this.visionStream) {
        this.stopVisionPreview();
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-cam-start')?.addEventListener('click', async () => {
      if (this.visionStream) {
        this.stopVisionPreview();
        this.renderDrawer();
        return;
      }
      try {
        this.visionStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: this.visionFacingMode, width: { ideal: 1024 }, height: { ideal: 768 } },
          audio: false,
        });
        this.renderDrawer();
      } catch (err) {
        this.showTranscript(`Camera error: ${err instanceof Error ? err.message : String(err)}`, true, true);
      }
    });

    this.drawerBodyEl.querySelector('#btn-cam-capture')?.addEventListener('click', () => {
      if (!videoEl || videoEl.readyState < 2) return;
      const compressed = compressImageSource(videoEl, { maxEdge: 1024, quality: 0.82 });
      this.visionPreviewUrl = compressed.dataUrl;
      this.visionMeta = `${compressed.width}×${compressed.height}px · ${(compressed.approxBytes / 1024).toFixed(1)} KB`;
      this.stopVisionPreview();
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLInputElement>('#vision-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const compressed = await compressBlobOrFile(file, { maxEdge: 1024, quality: 0.82 });
        this.visionPreviewUrl = compressed.dataUrl;
        this.visionMeta = `${compressed.width}×${compressed.height}px · ${(compressed.approxBytes / 1024).toFixed(1)} KB`;
        this.renderDrawer();
      } catch (err) {
        this.showTranscript(err instanceof Error ? err.message : 'Image load failed', true, true);
      }
    });

    this.drawerBodyEl.querySelector('#btn-screen-circle')?.addEventListener('click', () => {
      void this.triggerCircleToExplain();
    });

    this.drawerBodyEl.querySelector('#btn-lasso-preview')?.addEventListener('click', () => {
      if (!this.visionPreviewUrl) return;
      void this.runLassoOnDataUrl(this.visionPreviewUrl);
    });

    this.drawerBodyEl.querySelector('#btn-vision-ask')?.addEventListener('click', () => {
      if (!this.visionPreviewUrl) return;
      const prompt =
        this.drawerBodyEl.querySelector<HTMLInputElement>('#vision-prompt')?.value.trim() ||
        'Explain what you see.';
      this.hologram.setForm('vision');
      this.renderFormChip();
      this.activeDrawerTab = 'chat';
      this.renderDrawer();
      void this.handleUserPrompt(prompt, this.visionPreviewUrl);
    });
  }

  private stopVisionPreview(): void {
    this.visionStream?.getTracks().forEach((t) => t.stop());
    this.visionStream = null;
  }

  private renderSettingsTab(): void {
    const optStyle = 'style="background-color:#0f172a;color:#f8fafc;"';
    const makeModelOptions = (models: ModelInfo[], selectedId: string): string => {
      if (models.length === 0) {
        const current = selectedId.trim();
        return current
          ? `<option ${optStyle} value="${escapeHtml(current)}" selected>${escapeHtml(current)} (manual — fetch to load all)</option>`
          : `<option ${optStyle} value="">Fetch available models first…</option>`;
      }
      const inList = models.some((m) => m.id === selectedId);
      const customOpt =
        selectedId.trim() && !inList
          ? `<option ${optStyle} value="${escapeHtml(selectedId)}" selected>${escapeHtml(selectedId)} (custom / default)</option>`
          : '';
      return (
        customOpt +
        models
          .map(
            (m) =>
              `<option ${optStyle} value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.id)}</option>`,
          )
          .join('')
      );
    };

    const freeAiModels = resolveSelectableModels(this.fetchedModels.freeai ?? []);
    const freeAiCountLabel = freeAiModels.length > 0 ? ` (${freeAiModels.length} fetched)` : '';
    const nimModels = resolveSelectableModels(this.fetchedModels.nvidia ?? []);
    const modelCountLabel = nimModels.length > 0 ? ` (${nimModels.length} fetched)` : '';
    const voices = this.speech.listVoices();
    const voiceOpts = [
      `<option ${optStyle} value="">Auto (Best Natural)</option>`,
      ...voices.map(
        (v) =>
          `<option ${optStyle} value="${escapeHtml(v.name)}" ${v.name === this.settings.voiceName ? 'selected' : ''}>${escapeHtml(v.name)} (${v.lang})</option>`,
      ),
    ].join('');

    const formsHtml = HOLOGRAM_FORMS.map(
      (f) => `<button class="form-pill ${this.hologram.getForm() === f ? 'active' : ''}" data-form="${f}">${FORM_CONFIGS[f].label}</button>`,
    ).join('');

    this.drawerBodyEl.innerHTML = `
      <div class="card">
        <div class="row-between">
          <span class="card-title">App &amp; Platform Packaging</span>
          <span class="pill-badge">${detectPlatform().toUpperCase()}</span>
        </div>
        <div class="muted-note">Auto-routing uses local <code>127.0.0.1:8765</code> on Windows Laptop and falls back to your Cloudflare Worker Relay URL on Android.</div>
        <div class="row">
          <button class="btn primary" id="btn-install-pwa" ${this.deferredInstallPrompt ? '' : 'disabled'}>
            ${this.deferredInstallPrompt ? 'Install NOVA App' : 'Install via Browser Menu'}
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">AES-GCM Encrypted Sync (.nova-sync)</div>
        <div class="muted-note">PBKDF2-SHA256 + AES-GCM 256-bit backup of Settings, Memory, Contacts &amp; App Allowlist.</div>
        <label class="field">Encryption Passphrase (min 6 chars)
          <input id="sync-passphrase" type="password" value="" autocomplete="off" placeholder="Enter sync passphrase…" />
        </label>
        <label class="toggle-line">
          <span>Include API Keys (unchecked by default)</span>
          <input id="sync-include-keys" type="checkbox" ${this.syncIncludeKeys ? 'checked' : ''} />
        </label>
        <div class="row">
          <button class="btn primary" id="btn-sync-export">Export .nova-sync</button>
          <label class="btn" style="cursor:pointer">Import .nova-sync
            <input id="sync-import-file" type="file" accept=".nova-sync,.json" style="display:none" />
          </label>
          <button class="btn" id="btn-sync-stage">Stage 60s Wi-Fi PIN</button>
        </div>
        ${this.syncStatus ? `<div class="muted-note" id="sync-status">${escapeHtml(this.syncStatus)}</div>` : ''}
      </div>

      <div class="card">
        <div class="row-between">
          <span class="card-title">Primary Brain — FreeAI</span>
          <span class="muted-note">${escapeHtml(redactKeyStatus(this.settings.freeAiApiKey))}</span>
        </div>
        <label class="field">FreeAI API Key (stored locally only)
          <div class="row" style="flex-wrap:nowrap">
            <input id="cfg-freeai-key" type="password" value="" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" data-lpignore="true" placeholder="${this.settings.freeAiApiKey ? 'Saved — leave blank to keep or paste new key' : 'Enter FreeAI API key…'}" style="flex:1" />
            ${this.settings.freeAiApiKey ? `<button class="btn danger" type="button" id="btn-clear-freeai-key">Clear</button>` : ''}
          </div>
        </label>
        <label class="field">Route Mode
          <select id="cfg-freeai-route-mode" style="background-color:#0f172a;color:#f8fafc;">
            <option ${optStyle} value="proxy" ${this.settings.freeAiRouteMode === 'proxy' ? 'selected' : ''}>Proxy (/api/freeai/v1 dev or companion-win)</option>
            <option ${optStyle} value="direct" ${this.settings.freeAiRouteMode === 'direct' ? 'selected' : ''}>Direct (https://www.freeai.com/api/v1 — may hit CORS)</option>
          </select>
        </label>
        <label class="field">FreeAI Proxy URL (editable, supports relative paths)
          <input id="cfg-freeai-proxy-url" type="text" value="${escapeHtml(this.settings.freeAiProxyUrl)}" placeholder="/api/freeai/v1 or http://127.0.0.1:8765/proxy/freeai" />
        </label>
        <label class="field">First-Byte Timeout (ms)
          <input id="cfg-timeout-ms" type="number" min="2000" max="120000" step="1000" value="${this.settings.firstByteTimeoutMs}" />
          <span class="muted-note">Default 25000 ms (25 s) for free auto-routed providers.</span>
        </label>
        <div class="muted-note">Active endpoint: <code>${escapeHtml(resolveFreeAiBaseUrl(this.settings))}</code></div>
        <div class="row">
          <button class="btn primary" id="btn-fetch-freeai-models">Fetch FreeAI Models</button>
          <span class="muted-note" id="freeai-models-status">${escapeHtml(this.freeAiFetchStatus)}</span>
        </div>
        <label class="field">Fast Chat Model${escapeHtml(freeAiCountLabel)}
          <div class="model-picker">
            <select id="cfg-freeai-fast-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(freeAiModels, this.settings.freeAiModels.fast)}</select>
            <input id="cfg-freeai-fast" type="text" value="${escapeHtml(this.settings.freeAiModels.fast)}" placeholder="auto/chat:free" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Coding Model${escapeHtml(freeAiCountLabel)}
          <div class="model-picker">
            <select id="cfg-freeai-coding-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(freeAiModels, this.settings.freeAiModels.coding)}</select>
            <input id="cfg-freeai-coding" type="text" value="${escapeHtml(this.settings.freeAiModels.coding)}" placeholder="auto/coding:free" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Reasoning Model${escapeHtml(freeAiCountLabel)}
          <div class="model-picker">
            <select id="cfg-freeai-reasoning-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(freeAiModels, this.settings.freeAiModels.reasoning)}</select>
            <input id="cfg-freeai-reasoning" type="text" value="${escapeHtml(this.settings.freeAiModels.reasoning)}" placeholder="auto/reasoning:free" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Vision Model (image_url)${escapeHtml(freeAiCountLabel)}
          <div class="model-picker">
            <select id="cfg-freeai-vision-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(freeAiModels, this.settings.freeAiModels.vision)}</select>
            <input id="cfg-freeai-vision" type="text" value="${escapeHtml(this.settings.freeAiModels.vision)}" placeholder="auto/chat:free" autocomplete="off" spellcheck="false" />
          </div>
        </label>
      </div>

      <div class="card">
        <div class="card-title">Fast Voice (Groq) & OpenRouter Fallbacks</div>
        <label class="field">Groq API Key — top default for Fast Voice when set (${escapeHtml(redactKeyStatus(this.settings.groqApiKey))})
          <div class="row" style="flex-wrap:nowrap">
            <input id="cfg-groq-key" type="password" value="" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" data-lpignore="true" placeholder="${this.settings.groqApiKey ? 'Saved — leave blank to keep or paste new key' : 'gsk_...'}" style="flex:1" />
            ${this.settings.groqApiKey ? `<button class="btn danger" type="button" id="btn-clear-groq-key">Clear</button>` : ''}
          </div>
        </label>
        <div class="row">
          <button class="btn" id="btn-fetch-groq-models">Fetch Groq Models</button>
          <span class="muted-note">${escapeHtml(this.groqFetchStatus)}</span>
        </div>
        <label class="field">Groq Model (fastest instruct model auto-picked)
          <div class="model-picker">
            <select id="cfg-groq-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(resolveSelectableModels(this.fetchedModels.groq ?? []), this.settings.groqModel)}</select>
            <input id="cfg-groq-model" value="${escapeHtml(this.settings.groqModel)}" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Backup 2 — OpenRouter API Key (${escapeHtml(redactKeyStatus(this.settings.openRouterApiKey))})
          <div class="row" style="flex-wrap:nowrap">
            <input id="cfg-or-key" type="password" value="" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" data-lpignore="true" placeholder="${this.settings.openRouterApiKey ? 'Saved — leave blank to keep or paste new key' : 'sk-or-...'}" style="flex:1" />
            ${this.settings.openRouterApiKey ? `<button class="btn danger" type="button" id="btn-clear-or-key">Clear</button>` : ''}
          </div>
        </label>
        <label class="field">OpenRouter Free Model
          <input id="cfg-or-model" value="${escapeHtml(this.settings.openRouterModel)}" />
        </label>
      </div>

      <div class="card">
        <div class="card-title">Dedicated Vision Model Router</div>
        <label class="field">Vision Provider
          <select id="cfg-vision-provider" style="background-color:#0f172a;color:#f8fafc;">
            <option ${optStyle} value="auto" ${this.settings.visionProvider === 'auto' ? 'selected' : ''}>Auto (follow active priority order)</option>
            <option ${optStyle} value="freeai" ${this.settings.visionProvider === 'freeai' ? 'selected' : ''}>FreeAI</option>
            <option ${optStyle} value="groq" ${this.settings.visionProvider === 'groq' ? 'selected' : ''}>Groq</option>
            <option ${optStyle} value="openrouter" ${this.settings.visionProvider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
            <option ${optStyle} value="nvidia" ${this.settings.visionProvider === 'nvidia' ? 'selected' : ''}>NVIDIA NIM</option>
          </select>
        </label>
        <div class="row">
          <button class="btn" id="btn-fetch-vision-models">Fetch Available Models</button>
          <span class="muted-note">${escapeHtml(this.visionSlotFetchStatus)}</span>
        </div>
        <label class="field">Vision Model Override
          <div class="model-picker">
            <select id="cfg-vision-model-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(
              this.settings.visionProvider === 'auto'
                ? []
                : resolveSelectableModels(this.fetchedModels[this.settings.visionProvider] ?? []),
              this.settings.visionModel,
            )}</select>
            <input id="cfg-vision-model" type="text" value="${escapeHtml(this.settings.visionModel)}" placeholder="Leave blank to use provider slot default" autocomplete="off" spellcheck="false" />
          </div>
        </label>
      </div>

      <details class="card" ${this.settings.nvidiaApiKey ? 'open' : ''}>
        <summary class="row-between" style="cursor:pointer;list-style:none">
          <span class="card-title">Optional Provider — NVIDIA NIM</span>
          <span class="muted-note">${escapeHtml(redactKeyStatus(this.settings.nvidiaApiKey))}</span>
        </summary>
        <label class="field" style="margin-top:8px">NVIDIA NIM API Key (stored locally only)
          <div class="row" style="flex-wrap:nowrap">
            <input id="cfg-nv-key" type="password" value="" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" data-lpignore="true" placeholder="${this.settings.nvidiaApiKey ? 'Saved — leave blank to keep or paste new key' : 'nvapi-...'}" style="flex:1" />
            ${this.settings.nvidiaApiKey ? `<button class="btn danger" type="button" id="btn-clear-nv-key">Clear</button>` : ''}
          </div>
        </label>
        <label class="field">CORS Route Mode
          <select id="cfg-route-mode" style="background-color:#0f172a;color:#f8fafc;">
            <option ${optStyle} value="companion" ${this.settings.nvidiaRouteMode === 'companion' ? 'selected' : ''}>Laptop Companion / Vite Dev Proxy</option>
            <option ${optStyle} value="relay" ${this.settings.nvidiaRouteMode === 'relay' ? 'selected' : ''}>Cloudflare Worker Relay URL (Mobile PWA — Phase 6)</option>
            <option ${optStyle} value="direct" ${this.settings.nvidiaRouteMode === 'direct' ? 'selected' : ''}>Direct Browser Endpoint (may hit CORS)</option>
          </select>
        </label>
        <label class="field">Companion Proxy URL (supports relative paths like /api/nvidia/v1)
          <input id="cfg-proxy-url" type="text" value="${escapeHtml(this.settings.companionProxyUrl)}" placeholder="/api/nvidia/v1 or http://127.0.0.1:8765/proxy/nvidia" />
        </label>
        <label class="field">Relay Worker URL (Optional)
          <input id="cfg-relay-url" type="url" value="${escapeHtml(this.settings.relayWorkerUrl)}" placeholder="https://nova-relay.yourname.workers.dev" />
        </label>
        <div class="muted-note">Active endpoint: <code>${escapeHtml(resolveNvidiaBaseUrl(this.settings))}</code></div>
        <div class="row">
          <button class="btn" id="btn-fetch-models">Fetch NVIDIA Models</button>
          <span class="muted-note" id="models-status">${escapeHtml(this.modelFetchStatus)}</span>
        </div>
        <label class="field">Fast Voice / Chat Model${escapeHtml(modelCountLabel)}
          <div class="model-picker">
            <select id="cfg-nv-fast-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(nimModels, this.settings.nvidiaModels.fast)}</select>
            <input id="cfg-nv-fast" type="text" value="${escapeHtml(this.settings.nvidiaModels.fast)}" placeholder="Or type model ID manually…" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Deep Coding / Reasoning Model${escapeHtml(modelCountLabel)}
          <div class="model-picker">
            <select id="cfg-nv-coding-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(nimModels, this.settings.nvidiaModels.coding)}</select>
            <input id="cfg-nv-coding" type="text" value="${escapeHtml(this.settings.nvidiaModels.coding)}" placeholder="Or type model ID manually…" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">Vision Model (VLM)${escapeHtml(modelCountLabel)}
          <div class="model-picker">
            <select id="cfg-nv-vision-select" class="model-select" style="background-color:#0f172a;color:#f8fafc;">${makeModelOptions(nimModels, this.settings.nvidiaModels.vision)}</select>
            <input id="cfg-nv-vision" type="text" value="${escapeHtml(this.settings.nvidiaModels.vision)}" placeholder="Or type model ID manually…" autocomplete="off" spellcheck="false" />
          </div>
        </label>
      </details>

      <div class="card">
        <div class="card-title">Clap-to-Wake & Room Calibration</div>
        <div class="toggle-line">
          <span>Double-Clap Wake (AudioWorklet DSP)</span>
          <input id="cfg-clap-enabled" type="checkbox" ${this.clap.isRunning ? 'checked' : ''} />
        </div>
        <div class="meter-track"><div class="meter-fill" id="clap-meter-fill"></div></div>
        <div class="row-between muted-note">
          <span>SNR: <strong>${this.settings.clapSnrThreshold}×</strong></span>
          <span>Floor: <strong>${this.settings.clapAmbientFloor}</strong></span>
          <span>ZCR: <strong>${this.settings.clapZcrThreshold}</strong></span>
        </div>
        <div class="row">
          <button class="btn" id="btn-calibrate">Run 5s Room Calibration</button>
          <span class="muted-note" id="calib-status">${escapeHtml(this.calibrationStatus || (this.calibrationPct > 0 ? `${this.calibrationPct}%` : ''))}</span>
        </div>
        <div class="toggle-line">
          <span>Voice Wake ("Hey Nova")</span>
          <input id="cfg-voice-wake" type="checkbox" ${this.settings.voiceWakeEnabled ? 'checked' : ''} />
        </div>
      </div>

      <div class="card">
        <div class="card-title">Voice, Language & Hologram</div>
        <label class="field">Reply Style
          <select id="cfg-lang">
            <option value="english" ${this.settings.replyLanguage === 'english' ? 'selected' : ''}>Simple English (understands Tanglish/Tamil)</option>
            <option value="tanglish" ${this.settings.replyLanguage === 'tanglish' ? 'selected' : ''}>Natural Tanglish</option>
          </select>
        </label>
        <label class="field">Browser Voice (Phase 2 upgrades to Edge-TTS Neural)
          <select id="cfg-voice">${voiceOpts}</select>
        </label>
        <label class="field">Voice Silence Commit Delay (ms)
          <input id="cfg-silence-ms" type="number" min="400" max="2500" step="50" value="${this.settings.voiceSilenceMs}" />
          <span class="muted-note">Commits voice command after silence (default 850 ms — avoids 3–5 s Chrome hang).</span>
        </label>
        <label class="field">Quality Tier
          <select id="cfg-quality">
            <option value="auto" ${this.settings.qualityTier === 'auto' ? 'selected' : ''}>Auto (scales down below 40 FPS)</option>
            <option value="high" ${this.settings.qualityTier === 'high' ? 'selected' : ''}>High (1,200 particles)</option>
            <option value="balanced" ${this.settings.qualityTier === 'balanced' ? 'selected' : ''}>Balanced (850 particles)</option>
            <option value="low" ${this.settings.qualityTier === 'low' ? 'selected' : ''}>Low / Battery Saver (600 particles)</option>
          </select>
        </label>
        <div class="form-grid">${formsHtml}</div>
      </div>

      <div class="row">
        <button class="btn primary" id="btn-save-settings" style="flex:1">Save Settings</button>
      </div>
    `;

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-form]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.form as HologramForm;
        this.hologram.setForm(f);
        this.renderFormChip();
        this.renderDrawer();
      });
    });

    this.drawerBodyEl.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      if (!this.deferredInstallPrompt) return;
      await this.deferredInstallPrompt.prompt();
      const choice = await this.deferredInstallPrompt.userChoice;
      this.deferredInstallPrompt = null;
      this.showTranscript(
        choice.outcome === 'accepted' ? 'NOVA App installed!' : 'Install dismissed.',
        false,
        true,
      );
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLInputElement>('#sync-include-keys')?.addEventListener('change', (e) => {
      this.syncIncludeKeys = (e.target as HTMLInputElement).checked;
    });

    this.drawerBodyEl.querySelector('#btn-sync-export')?.addEventListener('click', async () => {
      const pass = this.val('#sync-passphrase');
      try {
        const memories = await this.memoryStore.list();
        const payload = buildSyncPayload({
          settings: this.settings,
          memories,
          includeApiKeys: this.syncIncludeKeys,
        });
        const envelope = await encryptSyncBundle(payload, pass);
        const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'nova-profile.nova-sync';
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        this.syncStatus = `Exported nova-profile.nova-sync (${memories.length} memories, keys ${this.syncIncludeKeys ? 'included' : 'excluded'}).`;
        this.showTranscript(this.syncStatus, false, true);
      } catch (err) {
        this.syncStatus = err instanceof Error ? err.message : 'Export failed';
        this.showTranscript(this.syncStatus, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLInputElement>('#sync-import-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      const pass = this.val('#sync-passphrase');
      if (!file) return;
      try {
        const raw = JSON.parse(await file.text()) as NovaSyncEnvelope;
        const decoded = await decryptSyncBundle(raw, pass);
        this.settings = {
          ...this.settings,
          ...decoded.settings,
          nvidiaModels: { ...this.settings.nvidiaModels, ...(decoded.settings.nvidiaModels ?? {}) },
          freeAiModels: { ...this.settings.freeAiModels, ...(decoded.settings.freeAiModels ?? {}) },
        };
        saveSettings(this.settings);
        await this.memoryStore.replaceAll(decoded.memories ?? []);
        this.memoryState.items = await this.memoryStore.list();
        this.syncStatus = `Imported ${this.memoryState.items.length} memories & settings (${decoded.includesApiKeys ? 'with API keys' : 'no API keys'}).`;
        this.updateTopPill();
        this.showTranscript(this.syncStatus, false, true);
      } catch (err) {
        this.syncStatus = err instanceof Error ? err.message : 'Import failed';
        this.showTranscript(this.syncStatus, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-sync-stage')?.addEventListener('click', async () => {
      const pass = this.val('#sync-passphrase');
      try {
        const memories = await this.memoryStore.list();
        const payload = buildSyncPayload({
          settings: this.settings,
          memories,
          includeApiKeys: this.syncIncludeKeys,
        });
        const envelope = await encryptSyncBundle(payload, pass);
        const res = await fetch('http://127.0.0.1:8765/sync/stage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ envelope, ttl_seconds: 60 }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { pin: string; pull_path: string; expires_in_sec: number };
        this.syncStatus = `60s Sync PIN: ${json.pin} · Pull: ${json.pull_path}`;
        this.showTranscript(`Staged 60s encrypted sync — PIN: ${json.pin}`, false, true);
      } catch (err) {
        this.syncStatus = `companion-win offline or error (${err instanceof Error ? err.message : 'failed'}).`;
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-clear-freeai-key')?.addEventListener('click', () => {
      this.settings.freeAiApiKey = '';
      saveSettings(this.settings);
      this.updateTopPill();
      this.showTranscript('FreeAI key cleared.', false, true);
      this.renderDrawer();
    });
    this.drawerBodyEl.querySelector('#btn-clear-nv-key')?.addEventListener('click', () => {
      this.settings.nvidiaApiKey = '';
      saveSettings(this.settings);
      this.updateTopPill();
      this.showTranscript('NVIDIA NIM key cleared.', false, true);
      this.renderDrawer();
    });
    this.drawerBodyEl.querySelector('#btn-clear-groq-key')?.addEventListener('click', () => {
      this.settings.groqApiKey = '';
      saveSettings(this.settings);
      this.updateTopPill();
      this.showTranscript('Groq key cleared.', false, true);
      this.renderDrawer();
    });
    this.drawerBodyEl.querySelector('#btn-clear-or-key')?.addEventListener('click', () => {
      this.settings.openRouterApiKey = '';
      saveSettings(this.settings);
      this.updateTopPill();
      this.showTranscript('OpenRouter key cleared.', false, true);
      this.renderDrawer();
    });

    const readInputs = (): { ok: boolean; error?: string } => {
      const keyFields: Array<{
        selector: string;
        field: 'freeAiApiKey' | 'nvidiaApiKey' | 'groqApiKey' | 'openRouterApiKey';
        headerName: string;
      }> = [
        { selector: '#cfg-freeai-key', field: 'freeAiApiKey', headerName: 'Authorization' },
        { selector: '#cfg-nv-key', field: 'nvidiaApiKey', headerName: 'Authorization' },
        { selector: '#cfg-groq-key', field: 'groqApiKey', headerName: 'Authorization' },
        { selector: '#cfg-or-key', field: 'openRouterApiKey', headerName: 'Authorization' },
      ];

      let maskedIgnored = false;
      for (const kf of keyFields) {
        const raw = this.val(kf.selector);
        const resolved = resolveSecretUpdate(raw, this.settings[kf.field]);
        if (resolved.ignoredMasked) {
          maskedIgnored = true;
          console.error(`[NOVA] Rejected masked placeholder for header key: "${kf.headerName}"`);
          continue;
        }
        if (resolved.value && !isValidHeaderValue(resolved.value)) {
          console.error(`[NOVA] Header validation failed for header key: "${kf.headerName}"`);
          return { ok: false, error: INVALID_HEADER_MESSAGE };
        }
        this.settings[kf.field] = resolved.value;
      }

      this.settings.freeAiRouteMode = this.val('#cfg-freeai-route-mode') as NovaSettings['freeAiRouteMode'];
      this.settings.freeAiProxyUrl = this.val('#cfg-freeai-proxy-url').trim();
      this.settings.freeAiModels.fast = this.val('#cfg-freeai-fast').trim();
      this.settings.freeAiModels.coding = this.val('#cfg-freeai-coding').trim();
      this.settings.freeAiModels.reasoning = this.val('#cfg-freeai-reasoning').trim();
      this.settings.freeAiModels.vision = this.val('#cfg-freeai-vision').trim();

      this.settings.nvidiaRouteMode = this.val('#cfg-route-mode') as NovaSettings['nvidiaRouteMode'];
      this.settings.companionProxyUrl = this.val('#cfg-proxy-url').trim();
      this.settings.relayWorkerUrl = this.val('#cfg-relay-url').trim();
      this.settings.nvidiaModels.fast = this.val('#cfg-nv-fast').trim();
      this.settings.nvidiaModels.coding = this.val('#cfg-nv-coding').trim();
      this.settings.nvidiaModels.vision = this.val('#cfg-nv-vision').trim();
      this.settings.groqModel = this.val('#cfg-groq-model').trim();
      this.settings.openRouterModel = this.val('#cfg-or-model').trim();
      this.settings.visionProvider = this.val('#cfg-vision-provider') as NovaSettings['visionProvider'];
      this.settings.visionModel = this.val('#cfg-vision-model').trim();
      const rawTimeout = Number(this.val('#cfg-timeout-ms'));
      if (Number.isFinite(rawTimeout) && rawTimeout >= 2000) {
        this.settings.firstByteTimeoutMs = Math.min(120_000, Math.round(rawTimeout));
        this.breaker.setTimeoutMs(this.settings.firstByteTimeoutMs);
      }
      const rawSilence = Number(this.val('#cfg-silence-ms'));
      if (Number.isFinite(rawSilence) && rawSilence >= 400) {
        this.settings.voiceSilenceMs = Math.min(2500, Math.round(rawSilence));
      }
      this.settings.replyLanguage = this.val('#cfg-lang') as NovaSettings['replyLanguage'];
      this.settings.voiceName = this.val('#cfg-voice');
      this.settings.qualityTier = this.val('#cfg-quality') as NovaSettings['qualityTier'];

      if (maskedIgnored) {
        return {
          ok: false,
          error: INVALID_HEADER_MESSAGE,
        };
      }
      return { ok: true };
    };

    // Two-way sync between dark-mode <select> dropdowns and manual text inputs
    const saveBtn = this.drawerBodyEl.querySelector<HTMLButtonElement>('#btn-save-settings');
    const syncedPickers: Array<{
      group: 'freeAiModels' | 'nvidiaModels';
      slot: ModelSlot;
      selectId: string;
      inputId: string;
    }> = [
      { group: 'freeAiModels', slot: 'fast', selectId: '#cfg-freeai-fast-select', inputId: '#cfg-freeai-fast' },
      { group: 'freeAiModels', slot: 'coding', selectId: '#cfg-freeai-coding-select', inputId: '#cfg-freeai-coding' },
      { group: 'freeAiModels', slot: 'reasoning', selectId: '#cfg-freeai-reasoning-select', inputId: '#cfg-freeai-reasoning' },
      { group: 'freeAiModels', slot: 'vision', selectId: '#cfg-freeai-vision-select', inputId: '#cfg-freeai-vision' },
      { group: 'nvidiaModels', slot: 'fast', selectId: '#cfg-nv-fast-select', inputId: '#cfg-nv-fast' },
      { group: 'nvidiaModels', slot: 'coding', selectId: '#cfg-nv-coding-select', inputId: '#cfg-nv-coding' },
      { group: 'nvidiaModels', slot: 'vision', selectId: '#cfg-nv-vision-select', inputId: '#cfg-nv-vision' },
    ];
    for (const { group, slot, selectId, inputId } of syncedPickers) {
      const sel = this.drawerBodyEl.querySelector<HTMLSelectElement>(selectId);
      const inp = this.drawerBodyEl.querySelector<HTMLInputElement>(inputId);
      if (sel && inp) {
        sel.addEventListener('change', () => {
          inp.value = sel.value;
          this.settings[group][slot] = sel.value.trim();
          if (saveBtn) saveBtn.disabled = false;
        });
        inp.addEventListener('input', () => {
          const typed = inp.value.trim();
          this.settings[group][slot] = typed;
          if (Array.from(sel.options).some((opt) => opt.value === typed)) {
            sel.value = typed;
          }
          if (saveBtn) saveBtn.disabled = false;
        });
      }
    }

    this.drawerBodyEl.querySelector('#btn-save-settings')?.addEventListener('click', () => {
      const check = readInputs();
      if (!check.ok) {
        this.showTranscript(check.error ?? INVALID_HEADER_MESSAGE, true, true);
        return;
      }
      saveSettings(this.settings);
      this.speech.setVoiceConfig(
        this.settings.voiceName,
        this.settings.speechRate,
        this.settings.voiceSilenceMs,
      );
      this.hologram.setQualityTier(this.settings.qualityTier);
      this.updateTopPill();
      this.showTranscript('Settings saved locally.', false, true);
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-fetch-freeai-models')?.addEventListener('click', async () => {
      const check = readInputs();
      if (!check.ok) {
        const msg = check.error ?? INVALID_HEADER_MESSAGE;
        this.freeAiFetchStatus = msg;
        this.showTranscript(msg, true, true);
        this.renderDrawer();
        return;
      }
      saveSettings(this.settings);
      this.freeAiFetchStatus = 'Fetching…';
      this.renderDrawer();
      try {
        const list = await fetchAvailableModels('freeai', this.settings);
        this.fetchedModels.freeai = list;
        const autoSelected: string[] = [];
        const slots: ModelSlot[] = ['fast', 'coding', 'reasoning', 'vision'];
        for (const slot of slots) {
          const prev = this.settings.freeAiModels[slot];
          // Keep FreeAI virtual routers like auto/*:free intact when valid
          if (prev.startsWith('auto/') && prev.endsWith(':free')) continue;
          const picked = pickPreferredModel(list, slot, prev);
          if (picked && picked !== prev) {
            this.settings.freeAiModels[slot] = picked;
            autoSelected.push(`${slot} → ${picked}`);
          }
        }
        if (autoSelected.length > 0) {
          saveSettings(this.settings);
          this.freeAiFetchStatus = `Loaded ${list.length} models · Auto-selected ${autoSelected.length}`;
        } else {
          this.freeAiFetchStatus = `Loaded ${list.length} models`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fetch failed';
        this.freeAiFetchStatus = msg;
        this.showTranscript(msg, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-fetch-models')?.addEventListener('click', async () => {
      const check = readInputs();
      if (!check.ok) {
        const msg = check.error ?? INVALID_HEADER_MESSAGE;
        this.modelFetchStatus = msg;
        this.showTranscript(msg, true, true);
        this.renderDrawer();
        return;
      }
      saveSettings(this.settings);
      this.modelFetchStatus = 'Fetching…';
      this.renderDrawer();
      try {
        const list = await fetchAvailableModels('nvidia', this.settings);
        this.fetchedModels.nvidia = list;

        const autoSelected: string[] = [];
        const slots: ModelSlot[] = ['fast', 'coding', 'vision'];
        for (const slot of slots) {
          const prev = this.settings.nvidiaModels[slot];
          const picked = pickPreferredModel(list, slot, prev);
          if (picked && picked !== prev) {
            this.settings.nvidiaModels[slot] = picked;
            autoSelected.push(`${slot} → ${picked}`);
          }
        }

        if (autoSelected.length > 0) {
          saveSettings(this.settings);
          this.modelFetchStatus = `Loaded ${list.length} models · Auto-selected ${autoSelected.length} active slot(s)`;
          this.showTranscript(
            `Loaded ${list.length} models. Auto-selected: ${autoSelected.join(', ')}`,
            false,
            true,
          );
        } else {
          this.modelFetchStatus = `Loaded ${list.length} models`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fetch failed';
        this.modelFetchStatus = msg;
        this.showTranscript(msg, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLInputElement>('#cfg-clap-enabled')?.addEventListener('change', async (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.settings.clapEnabled = checked;
      saveSettings(this.settings);
      if (checked) {
        await this.clap.start({
          snrThreshold: this.settings.clapSnrThreshold,
          ambientFloor: this.settings.clapAmbientFloor,
          minZcr: this.settings.clapZcrThreshold,
        });
      } else {
        this.clap.stop();
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector('#btn-calibrate')?.addEventListener('click', async () => {
      if (!this.clap.isRunning) {
        this.calibrationStatus = 'Enable Double-Clap Wake first.';
        this.renderDrawer();
        return;
      }
      this.calibrationStatus = 'Stay quiet for 5 seconds…';
      this.renderDrawer();
      try {
        const res = await this.clap.runCalibration(5000, (ratio) => {
          const el = this.drawerBodyEl.querySelector('#calib-status');
          if (el) el.textContent = `Calibrating… ${Math.round(ratio * 100)}%`;
        });
        this.settings.clapAmbientFloor = res.ambientFloor;
        this.settings.clapSnrThreshold = res.recommendedSnr;
        saveSettings(this.settings);
        this.clap.configure({
          snrThreshold: res.recommendedSnr,
          ambientFloor: res.ambientFloor,
          minZcr: this.settings.clapZcrThreshold,
        });
        this.calibrationStatus = `Calibrated! Floor=${res.ambientFloor}, SNR=${res.recommendedSnr}×`;
      } catch (err) {
        this.calibrationStatus = err instanceof Error ? err.message : 'Calibration failed';
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLSelectElement>('#cfg-vision-provider')?.addEventListener('change', (e) => {
      this.settings.visionProvider = (e.target as HTMLSelectElement).value as NovaSettings['visionProvider'];
      saveSettings(this.settings);
      this.renderDrawer();
    });
    this.drawerBodyEl.querySelector<HTMLSelectElement>('#cfg-vision-model-select')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value.trim();
      const inp = this.drawerBodyEl.querySelector<HTMLInputElement>('#cfg-vision-model');
      if (inp) inp.value = val;
      this.settings.visionModel = val;
    });
    this.drawerBodyEl.querySelector('#btn-fetch-vision-models')?.addEventListener('click', async () => {
      const check = readInputs();
      if (!check.ok) {
        this.visionSlotFetchStatus = check.error ?? INVALID_HEADER_MESSAGE;
        this.showTranscript(this.visionSlotFetchStatus, true, true);
        this.renderDrawer();
        return;
      }
      saveSettings(this.settings);
      const targetProvider: ProviderId =
        this.settings.visionProvider !== 'auto'
          ? this.settings.visionProvider
          : this.settings.freeAiApiKey.trim()
            ? 'freeai'
            : this.settings.groqApiKey.trim()
              ? 'groq'
              : this.settings.openRouterApiKey.trim()
                ? 'openrouter'
                : 'nvidia';
      this.settings.visionProvider = targetProvider;
      this.visionSlotFetchStatus = `Fetching ${targetProvider.toUpperCase()}…`;
      this.renderDrawer();
      try {
        const list = await fetchAvailableModels(targetProvider, this.settings);
        this.fetchedModels[targetProvider] = list;
        const picked = pickPreferredModel(list, 'vision', this.settings.visionModel);
        if (picked) this.settings.visionModel = picked;
        saveSettings(this.settings);
        this.visionSlotFetchStatus = `Loaded ${list.length} (${targetProvider.toUpperCase()})`;
      } catch (err) {
        this.visionSlotFetchStatus = err instanceof Error ? err.message : 'Fetch failed';
        this.showTranscript(this.visionSlotFetchStatus, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLSelectElement>('#cfg-groq-select')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value.trim();
      const inp = this.drawerBodyEl.querySelector<HTMLInputElement>('#cfg-groq-model');
      if (inp) inp.value = val;
      this.settings.groqModel = val;
    });

    this.drawerBodyEl.querySelector('#btn-fetch-groq-models')?.addEventListener('click', async () => {
      const check = readInputs();
      if (!check.ok) {
        this.groqFetchStatus = check.error ?? INVALID_HEADER_MESSAGE;
        this.showTranscript(this.groqFetchStatus, true, true);
        this.renderDrawer();
        return;
      }
      saveSettings(this.settings);
      this.groqFetchStatus = 'Fetching…';
      this.renderDrawer();
      try {
        const list = await fetchAvailableModels('groq', this.settings);
        this.fetchedModels.groq = list;
        const fastest = pickFastestGroqModel(list, this.settings.groqModel);
        this.settings.groqModel = fastest;
        saveSettings(this.settings);
        this.groqFetchStatus = `Loaded ${list.length} · Fastest: ${fastest}`;
      } catch (err) {
        this.groqFetchStatus = err instanceof Error ? err.message : 'Fetch failed';
        this.showTranscript(this.groqFetchStatus, true, true);
      }
      this.renderDrawer();
    });

    this.drawerBodyEl.querySelector<HTMLInputElement>('#cfg-voice-wake')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.settings.voiceWakeEnabled = checked;
      saveSettings(this.settings);
      if (checked) {
        this.speech.armWake('en-IN');
      } else {
        this.speech.disarmWake();
      }
    });
  }

  private val(selector: string): string {
    return (
      this.drawerBodyEl.querySelector<HTMLInputElement | HTMLSelectElement>(selector)?.value ?? ''
    );
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
