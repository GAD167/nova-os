import type { AudioAnalyser } from '../audio/analyser';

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
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface SpeechCallbacks {
  onInterim?: (text: string) => void;
  onFinal?: (text: string) => void;
  onWakePhrase?: () => void;
  onError?: (err: string) => void;
  onSpeakingChange?: (speaking: boolean) => void;
}

export class SpeechService {
  private recognition: SpeechRecognitionLike | null = null;
  private isListening = false;
  private wakeMode = false;
  private queue: Array<{ text: string; lang: string }> = [];
  private speaking = false;
  private preferredVoice = '';
  private speechRate = 1.04;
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

  listVoices(): SpeechSynthesisVoice[] {
    if (!this.ttsSupported) return [];
    return window.speechSynthesis.getVoices();
  }

  setVoiceConfig(voiceName: string, speechRate: number): void {
    this.preferredVoice = voiceName;
    this.speechRate = Math.min(1.5, Math.max(0.75, speechRate));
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

  startListening(options?: { lang?: string; wakePhraseOnly?: boolean }): boolean {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.callbacks.onError?.('Speech recognition is not supported in this browser.');
      return false;
    }

    this.stopListening();
    this.wakeMode = Boolean(options?.wakePhraseOnly);

    const rec = new Ctor();
    rec.continuous = this.wakeMode;
    rec.interimResults = true;
    rec.lang = options?.lang ?? 'en-IN';

    rec.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript ?? '';
        if (res.isFinal) finalText += txt;
        else interim += txt;
      }

      if (this.wakeMode) {
        const combined = `${interim} ${finalText}`.toLowerCase();
        if (/\b(hey\s+nova|ok\s+nova|wake\s+up\s+nova)\b/.test(combined)) {
          this.stopListening();
          this.callbacks.onWakePhrase?.();
        }
        return;
      }

      if (interim.trim()) this.callbacks.onInterim?.(interim.trim());
      if (finalText.trim()) {
        this.callbacks.onFinal?.(finalText.trim());
      }
    };

    rec.onerror = (event) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        this.callbacks.onError?.(`STT: ${event.error}`);
      }
    };

    rec.onend = () => {
      this.isListening = false;
      this.recognition = null;
      if (this.wakeMode) {
        // Restart passive wake recognition gently only if still requested
        window.setTimeout(() => {
          if (this.wakeMode && !this.speaking) {
            this.startListening({ lang: options?.lang ?? 'en-IN', wakePhraseOnly: true });
          }
        }, 450);
      }
    };

    try {
      this.recognition = rec;
      this.isListening = true;
      rec.start();
      return true;
    } catch {
      this.isListening = false;
      this.recognition = null;
      return false;
    }
  }

  stopListening(): void {
    this.wakeMode = false;
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // Ignore already-stopped recognition
      }
      this.recognition = null;
    }
    this.isListening = false;
  }

  get listening(): boolean {
    return this.isListening;
  }

  speakQueue(text: string, lang = 'en-IN'): void {
    const cleaned = text.replace(/[`*_#>-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned || !this.ttsSupported) return;
    this.queue.push({ text: cleaned, lang });
    if (!this.speaking) {
      this.drainQueue();
    }
  }

  private drainQueue(): void {
    const next = this.queue.shift();
    if (!next) {
      this.speaking = false;
      this.analyser.setSpeechPulse(false);
      this.callbacks.onSpeakingChange?.(false);
      return;
    }

    this.speaking = true;
    this.analyser.setSpeechPulse(true, 0.72);
    this.callbacks.onSpeakingChange?.(true);

    const utter = new SpeechSynthesisUtterance(next.text);
    utter.lang = next.lang;
    utter.rate = this.speechRate;
    const voice = this.pickVoice(next.lang);
    if (voice) utter.voice = voice;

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
    }
  }
}
