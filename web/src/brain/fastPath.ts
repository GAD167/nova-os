import type { HologramForm } from '../types/nova';

export type NovaMood = 'playful' | 'calm' | 'serious' | 'excited';

export type FastPathAction =
  | 'reply'
  | 'wake'
  | 'stop'
  | 'mute'
  | 'unmute'
  | 'zoom_in'
  | 'zoom_out';

export interface FastPathHit {
  action: FastPathAction;
  reply: string;
  mood: NovaMood;
  form: HologramForm;
}

/**
 * Instant (<1ms) local reflex matcher for short greetings and UI commands.
 * Bypasses LLM network latency completely so NOVA reacts immediately.
 */
export function matchLocalFastPath(rawInput: string): FastPathHit | null {
  const normalized = rawInput
    .toLowerCase()
    .replace(/[.!?,;:'"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return null;

  if (/^(stop|halt|quiet|silence|shut up|pause speaking|cancel)$/i.test(normalized)) {
    return { action: 'stop', reply: 'Stopped.', mood: 'calm', form: 'ambient' };
  }
  if (/^(mute|mute mic|go mute)$/i.test(normalized)) {
    return { action: 'mute', reply: 'Muted.', mood: 'calm', form: 'ambient' };
  }
  if (/^(unmute|unmute mic)$/i.test(normalized)) {
    return { action: 'unmute', reply: 'Unmuted and ready.', mood: 'calm', form: 'ambient' };
  }
  if (/^(zoom in|closer|bigger|come closer)$/i.test(normalized)) {
    return { action: 'zoom_in', reply: 'Zooming in.', mood: 'playful', form: 'ambient' };
  }
  if (/^(zoom out|farther|smaller|step back)$/i.test(normalized)) {
    return { action: 'zoom_out', reply: 'Zooming out.', mood: 'calm', form: 'ambient' };
  }
  if (/^(hey nova|hi nova|ok nova|okay nova|wake up nova|nova)$/i.test(normalized)) {
    return { action: 'wake', reply: 'Hey Dudu, listening.', mood: 'playful', form: 'ambient' };
  }
  if (/^(hi|hello|hey|yo|vanakkam|sup|hi there|hello nova)$/i.test(normalized)) {
    return {
      action: 'reply',
      reply: 'Hey Dudu. Ready when you are.',
      mood: 'playful',
      form: 'ambient',
    };
  }
  if (/^(good morning|morning nova|good evening|good afternoon)$/i.test(normalized)) {
    return {
      action: 'reply',
      reply: 'Hey Dudu, good to see you. What are we building?',
      mood: 'excited',
      form: 'ambient',
    };
  }

  return null;
}
