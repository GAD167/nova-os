import type { NovaState } from '../types/nova';

export interface StateChangeEvent {
  from: NovaState;
  to: NovaState;
  reason: string;
  at: number;
}

type StateListener = (event: StateChangeEvent) => void;

const ALLOWED_TRANSITIONS: Record<NovaState, readonly NovaState[]> = {
  IDLE_ARMED: ['WAKE_TRIGGERED', 'LISTENING', 'THINKING', 'SPEAKING', 'AWAITING_CONFIRM', 'MUTED'],
  WAKE_TRIGGERED: ['LISTENING', 'IDLE_ARMED', 'MUTED'],
  LISTENING: ['THINKING', 'SPEAKING', 'AWAITING_CONFIRM', 'IDLE_ARMED', 'MUTED'],
  THINKING: ['SPEAKING', 'AWAITING_CONFIRM', 'IDLE_ARMED', 'LISTENING', 'MUTED'],
  SPEAKING: ['AWAITING_CONFIRM', 'IDLE_ARMED', 'LISTENING', 'THINKING', 'MUTED'],
  AWAITING_CONFIRM: ['EXECUTING', 'IDLE_ARMED', 'LISTENING', 'SPEAKING', 'MUTED'],
  EXECUTING: ['SPEAKING', 'IDLE_ARMED', 'AWAITING_CONFIRM', 'MUTED'],
  MUTED: ['IDLE_ARMED', 'LISTENING', 'THINKING'],
};

/**
 * Single source of truth for NOVA's audio/interaction lifecycle.
 * Prevents Clap DSP, STT, and TTS from fighting over the microphone or self-triggering.
 */
export class NovaStateMachine {
  private _state: NovaState;
  private _lastSpeechEndedAt = 0;
  private readonly echoCooldownMs: number;
  private readonly listeners = new Set<StateListener>();
  private readonly now: () => number;

  constructor(
    initialState: NovaState = 'IDLE_ARMED',
    options?: { echoCooldownMs?: number; now?: () => number },
  ) {
    this._state = initialState;
    this.echoCooldownMs = options?.echoCooldownMs ?? 350;
    this.now = options?.now ?? (() => Date.now());
  }

  get state(): NovaState {
    return this._state;
  }

  get lastSpeechEndedAt(): number {
    return this._lastSpeechEndedAt;
  }

  canTransition(to: NovaState): boolean {
    if (to === this._state) return true;
    return ALLOWED_TRANSITIONS[this._state].includes(to);
  }

  transition(to: NovaState, reason = ''): boolean {
    if (to === this._state) return false;
    if (!this.canTransition(to)) {
      return false;
    }

    const from = this._state;
    const at = this.now();
    if (from === 'SPEAKING') {
      this._lastSpeechEndedAt = at;
    }
    this._state = to;

    const event: StateChangeEvent = { from, to, reason, at };
    for (const listener of this.listeners) {
      listener(event);
    }
    return true;
  }

  /**
   * Hard gate for Clap-to-Wake DSP: only armed when idle AND outside echo cool-down.
   */
  isClapArmed(): boolean {
    if (this._state !== 'IDLE_ARMED') return false;
    return this.now() - this._lastSpeechEndedAt >= this.echoCooldownMs;
  }

  /**
   * Remaining echo cool-down window in milliseconds.
   */
  echoCooldownRemainingMs(): number {
    const elapsed = this.now() - this._lastSpeechEndedAt;
    return Math.max(0, this.echoCooldownMs - elapsed);
  }

  /**
   * True when STT mic recognition should be allowed to listen.
   */
  isMicCaptureActive(): boolean {
    return this._state === 'LISTENING';
  }

  /**
   * True when NOVA is actively outputting voice or processing a request that can be interrupted.
   */
  isInterruptible(): boolean {
    return (
      this._state === 'SPEAKING' ||
      this._state === 'THINKING' ||
      this._state === 'LISTENING' ||
      this._state === 'WAKE_TRIGGERED'
    );
  }

  /**
   * Instant stop (e.g., Raised Open Palm gesture or Stop button).
   */
  interrupt(reason = 'user_interrupt'): boolean {
    if (this._state === 'MUTED') return false;
    return this.transition('IDLE_ARMED', reason);
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
