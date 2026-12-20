import { describe, expect, it } from 'vitest';
import { NovaStateMachine } from '../src/audio/stateMachine';

describe('NovaStateMachine', () => {
  it('follows the standard wake -> listen -> think -> speak -> idle flow', () => {
    let clock = 1000;
    const fsm = new NovaStateMachine('IDLE_ARMED', { echoCooldownMs: 350, now: () => clock });
    const seen: string[] = [];
    fsm.subscribe((e) => seen.push(`${e.from}->${e.to}`));

    expect(fsm.isClapArmed()).toBe(true);
    expect(fsm.transition('WAKE_TRIGGERED', 'clap')).toBe(true);
    expect(fsm.isClapArmed()).toBe(false);
    expect(fsm.transition('LISTENING', 'mic_open')).toBe(true);
    expect(fsm.isMicCaptureActive()).toBe(true);
    expect(fsm.transition('THINKING', 'final')).toBe(true);
    expect(fsm.transition('SPEAKING', 'tts')).toBe(true);

    clock = 2000;
    expect(fsm.transition('IDLE_ARMED', 'done')).toBe(true);
    expect(seen).toEqual([
      'IDLE_ARMED->WAKE_TRIGGERED',
      'WAKE_TRIGGERED->LISTENING',
      'LISTENING->THINKING',
      'THINKING->SPEAKING',
      'SPEAKING->IDLE_ARMED',
    ]);
  });

  it('enforces 350ms echo cool-down after speaking before re-arming clap', () => {
    let clock = 5000;
    const fsm = new NovaStateMachine('IDLE_ARMED', { echoCooldownMs: 350, now: () => clock });

    fsm.transition('THINKING');
    fsm.transition('SPEAKING');
    clock = 5200;
    fsm.transition('IDLE_ARMED');

    expect(fsm.isClapArmed()).toBe(false);
    expect(fsm.echoCooldownRemainingMs()).toBe(350);

    clock = 5400;
    expect(fsm.isClapArmed()).toBe(false);
    expect(fsm.echoCooldownRemainingMs()).toBe(150);

    clock = 5550;
    expect(fsm.isClapArmed()).toBe(true);
    expect(fsm.echoCooldownRemainingMs()).toBe(0);
  });

  it('blocks illegal direct transition from MUTED to SPEAKING', () => {
    const fsm = new NovaStateMachine('MUTED');
    expect(fsm.transition('SPEAKING')).toBe(false);
    expect(fsm.state).toBe('MUTED');
    expect(fsm.interrupt('palm_stop')).toBe(false);
  });

  it('allows instant interrupt from SPEAKING and THINKING', () => {
    const fsm = new NovaStateMachine('SPEAKING');
    expect(fsm.isInterruptible()).toBe(true);
    expect(fsm.interrupt('palm_stop')).toBe(true);
    expect(fsm.state).toBe('IDLE_ARMED');
  });
});
