import type { AudioAnalyser } from '../audio/analyser';
import { MOOD_PROSODY, sanitizeForTTS } from '../brain/formParser';
import type { NovaMood } from '../brain/fastPath';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type WakeEngineState =
  | 'stopped'
  | 'armed'
  | 'paused_speaking'
  | 'paused_listening'
  | 'error';

export const WAKE_PHRASES: readonly string[] = [
  'hey nova',
  'hi nova',
  'ok nova',
  'hey noha',
  'hey noah',
  'a nova',
  'hey noba',
  'nova',
] as const;

/**
 * Broad fuzzy wake-word matcher tuned for Indian-English / Tanglish accents.
 * Matches both interim and final transcripts.
 */
export function matchWakePhrase(rawTranscript: string): boolean {
  const cleaned = rawTranscript
    .toLowerCase()
    .replace(/[.!?,;:'"()\[\]-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return false;
  return WAKE_PHRASES.some((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(cleaned);
  });
}

export interface SpeechCallbacks {
  onInterim?: (text: string) => void;
  onFinal?: (text: string, speechEndAtMs: number) => void;
  onWakePhrase?: (heard: string) => void;
  onWakeHeard?: (transcript: string) => void;
  onWakeStateChange?: (state: WakeEngineState, detail?: string) => void;
  onFirstAudio?: (atMs: number) => void;
  onError?: (err: string) => void;
  onSpeakingChange?: (speaking: boolean) => void;
}

/**
 * Single-instance WebSpeechWakeEngine + Command STT + sanitized Mood-Prosody TTS.
 * Guarantees two SpeechRecognition instances never run concurrently.
 */
export class SpeechService {
  private recognition: SpeechRecognitionLike | null = null;
  private activeMode: 'none' | 'wake' | 'command' = 'none';
  private wakeDesired = false;
  private wakeState: WakeEngineState = 'stopped';
  private wakeLang = 'en-IN';
  private wakeRestartTimer: number | null = null;

  private queue: Array<{ text: string; lang: string; mood: NovaMood }> = [];
  private speaking = false;
  private preferredVoice = '';
  private speechRate = 1.04;
  private silenceDebounceMs = 850;
  private silenceTimer: number | null = null;
  private currentMood: NovaMood = 'calm';
  private firstAudioReported = false;
  private readonly analyser: AudioAnalyser;
  private readonly callbacks: SpeechCallbacks;

  constructor(analyser: AudioAnalyser, callbacks: SpeechCallbacks) {
    this.analyser = analyser;
    this.callbacks = callbacks;
  }

  get sttSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  get ttsSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  get listening(): boolean {
    return this.activeMode === 'command';
  }

  get currentWakeState(): WakeEngineState {
    return this.wakeState;
  }

  get isWakeDesired(): boolean {
    return this.wakeDesired;
  }

  private setWakeState(state: WakeEngineState, detail?: string): void {
    this.wakeState = state;
    this.callbacks.onWakeStateChange?.(state, detail);
  }

  private clearRestartTimer(): void {
    if (this.wakeRestartTimer !== null) {
      window.clearTimeout(this.wakeRestartTimer);
      this.wakeRestartTimer = null;
    }
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer !== null) {
      window.clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private destroyActiveRecognition(): void {
    this.clearRestartTimer();
    this.clearSilenceTimer();
    const rec = this.recognition;
    this.recognition = null;
    this.activeMode = 'none';
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore already-stopped instance
      }
    }
  }

  listVoices(): SpeechSynthesisVoice[] {
    if (!this.ttsSupported) return [];
    return window.speechSynthesis.getVoices();
  }

  setVoiceConfig(voiceName: string, speechRate: number, silenceDebounceMs?: number): void {
    this.preferredVoice = voiceName;
    this.speechRate = Math.min(1.5, Math.max(0.75, speechRate));
    if (silenceDebounceMs !== undefined && Number.isFinite(silenceDebounceMs)) {
      this.silenceDebounceMs = Math.max(400, Math.min(2500, Math.round(silenceDebounceMs)));
    }
  }

  resetTurnAudioTrace(): void {
    this.firstAudioReported = false;
  }

  setMood(mood: NovaMood): void {
    this.currentMood = mood;
  }

  private pickVoice(lang: string): SpeechSynthesisVoice | null {
    const voices = this.listVoices();
    if (voices.length === 0) return null;

    if (this.preferredVoice) {
      const exact = voices.find((v) => v.name === this.preferredVoice);
      if (exact && lang.toLowerCase().startsWith(exact.lang.toLowerCase().slice(0, 2))) {
        return exact;
      }
    }

    const prefix = lang.toLowerCase().slice(0, 2);
    const matches = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    if (matches.length > 0) {
      const natural = matches.find((v) =>
        /(natural|neural|google|samantha|ava|neerja|pallavi|online)/i.test(v.name),
      );
      return natural ?? matches[0];
    }

    return voices[0];
  }

  armWake(lang = 'en-IN'): boolean {
    this.wakeLang = lang;
    this.wakeDesired = true;
    if (this.speaking) {
      this.setWakeState('paused_speaking');
      return true;
    }
    if (this.activeMode === 'command') {
      this.setWakeState('paused_listening');
      return true;
    }
    return this.startWakeInternal();
  }

  disarmWake(): void {
    this.wakeDesired = false;
    this.clearRestartTimer();
    if (this.activeMode === 'wake') {
      this.destroyActiveRecognition();
    }
    this.setWakeState('stopped');
  }

  resumeWakeIfDesired(delayMs = 350): void {
    if (!this.wakeDesired) return;
    this.clearRestartTimer();
    this.wakeRestartTimer = window.setTimeout(() => {
      this.wakeRestartTimer = null;
      if (this.wakeDesired && !this.speaking && this.activeMode === 'none') {
        this.startWakeInternal();
      }
    }, delayMs);
  }

  private startWakeInternal(): boolean {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.setWakeState('error', 'not-supported');
      return false;
    }

    this.destroyActiveRecognition();
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = this.wakeLang;

    let fatalError = false;
    const scheduleRestart = (ms = 300) => {
      if (fatalError || !this.wakeDesired || this.speaking || this.activeMode !== 'none') return;
      this.clearRestartTimer();
      this.wakeRestartTimer = window.setTimeout(() => {
        this.wakeRestartTimer = null;
        if (this.wakeDesired && !this.speaking && this.activeMode === 'none') {
          this.startWakeInternal();
        }
      }, ms);
    };

    rec.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript ?? '';
        if (res.isFinal) finalText += txt;
        else interim += txt;
      }

      const combined = `${interim} ${finalText}`.trim();
      if (!combined) return;
      this.callbacks.onWakeHeard?.(combined);

      if (matchWakePhrase(combined)) {
        this.destroyActiveRecognition();
        this.setWakeState('paused_listening');
        this.callbacks.onWakePhrase?.(combined);
      }
    };

    rec.onerror = (event) => {
      const code = event.error || 'unknown';
      if (code === 'no-speech' || code === 'aborted') {
        // Recoverable silence/abort: let onend auto-restart with 300ms backoff
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        fatalError = true;
        this.destroyActiveRecognition();
        this.setWakeState('error', code);
        this.callbacks.onError?.(`Wake mic error: ${code}`);
        return;
      }
      this.setWakeState('error', code);
    };

    rec.onend = () => {
      if (this.recognition === rec) {
        this.recognition = null;
        this.activeMode = 'none';
      }
      scheduleRestart(300);
    };

    try {
      this.recognition = rec;
      this.activeMode = 'wake';
      rec.start();
      this.setWakeState('armed');
      return true;
    } catch (err) {
      this.recognition = null;
      this.activeMode = 'none';
      const detail = err instanceof Error ? err.message : 'start-failed';
      this.setWakeState('error', detail);
      scheduleRestart(600);
      return false;
    }
  }

  startListening(options?: { lang?: string; wakePhraseOnly?: boolean }): boolean {
    if (options?.wakePhraseOnly) {
      return this.armWake(options.lang ?? 'en-IN');
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.callbacks.onError?.('Speech recognition is not supported in this browser.');
      return false;
    }

    // Pre-warm/resume AudioContext immediately on mic activation for zero playback lag
    this.analyser.ensureContext();

    // Pause wake recognition cleanly before opening command mic (never two instances)
    this.destroyActiveRecognition();
    if (this.wakeDesired) {
      this.setWakeState('paused_listening');
    }

    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = options?.lang ?? 'en-IN';

    let committed = false;
    let lastTranscript = '';
    let lastResultAtMs = performance.now();

    const commit = (text: string, speechEndAtMs: number) => {
      const cleaned = text.trim();
      if (committed || !cleaned) return;
      committed = true;
      this.clearSilenceTimer();
      this.destroyActiveRecognition();
      this.callbacks.onFinal?.(cleaned, speechEndAtMs);
    };

    rec.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript ?? '';
        if (res.isFinal) finalText += txt;
        else interim += txt;
      }

      const combined = `${finalText} ${interim}`.trim();
      if (!combined) return;
      lastTranscript = combined;
      lastResultAtMs = performance.now();

      if (interim.trim() || finalText.trim()) {
        this.callbacks.onInterim?.(combined);
      }

      if (finalText.trim() && !interim.trim()) {
        // Browser already marked utterance final: commit immediately!
        commit(finalText.trim(), lastResultAtMs);
        return;
      }

      // Fast silence debounce (~850ms default): avoid waiting 3-5s for Chrome's slow onend
      this.clearSilenceTimer();
      this.silenceTimer = window.setTimeout(() => {
        if (!committed && lastTranscript.trim()) {
          commit(lastTranscript, lastResultAtMs);
        }
      }, this.silenceDebounceMs);
    };

    rec.onerror = (event) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        this.callbacks.onError?.(`STT: ${event.error}`);
      }
    };

    rec.onend = () => {
      const hadPending = !committed && lastTranscript.trim().length > 0;
      if (this.recognition === rec) {
        this.recognition = null;
        this.activeMode = 'none';
      }
      this.clearSilenceTimer();
      if (hadPending) {
        commit(lastTranscript, lastResultAtMs);
        return;
      }
      this.resumeWakeIfDesired(350);
    };

    try {
      this.recognition = rec;
      this.activeMode = 'command';
      rec.start();
      return true;
    } catch {
      this.recognition = null;
      this.activeMode = 'none';
      this.resumeWakeIfDesired(400);
      return false;
    }
  }

  stopListening(): void {
    if (this.activeMode === 'command') {
      this.destroyActiveRecognition();
      this.resumeWakeIfDesired(350);
    }
  }

  speakQueue(text: string, lang = 'en-IN', mood?: NovaMood): void {
    const cleaned = sanitizeForTTS(text);
    if (!cleaned || !this.ttsSupported) return;
    const effectiveMood = mood ?? this.currentMood;
    this.queue.push({ text: cleaned, lang, mood: effectiveMood });
    if (!this.speaking) {
      // Pause wake recognition while NOVA speaks so she never self-triggers
      if (this.activeMode === 'wake') {
        this.destroyActiveRecognition();
      }
      if (this.wakeDesired) {
        this.setWakeState('paused_speaking');
      }
      this.drainQueue();
    }
  }

  private drainQueue(): void {
    const next = this.queue.shift();
    if (!next) {
      this.speaking = false;
      this.analyser.setSpeechPulse(false);
      this.callbacks.onSpeakingChange?.(false);
      this.resumeWakeIfDesired(380);
      return;
    }

    this.speaking = true;
    this.analyser.setSpeechPulse(true, 0.72);
    this.callbacks.onSpeakingChange?.(true);

    const prosody = MOOD_PROSODY[next.mood];
    const utter = new SpeechSynthesisUtterance(next.text);
    utter.lang = next.lang;
    utter.pitch = prosody.pitch;
    utter.rate = Math.min(1.5, Math.max(0.75, prosody.rate * (this.speechRate / 1.04)));
    const voice = this.pickVoice(next.lang);
    if (voice) utter.voice = voice;

    utter.onstart = () => {
      if (!this.firstAudioReported) {
        this.firstAudioReported = true;
        this.callbacks.onFirstAudio?.(performance.now());
      }
    };
    utter.onend = () => this.drainQueue();
    utter.onerror = () => this.drainQueue();

    try {
      window.speechSynthesis.speak(utter);
    } catch {
      this.drainQueue();
    }
  }

  stopSpeaking(): void {
    this.queue = [];
    if (this.ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synth cancellation issues
      }
    }
    if (this.speaking) {
      this.speaking = false;
      this.analyser.setSpeechPulse(false);
      this.callbacks.onSpeakingChange?.(false);
      this.resumeWakeIfDesired(380);
    }
  }
}
