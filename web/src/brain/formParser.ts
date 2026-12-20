import { HOLOGRAM_FORMS, type HologramForm } from '../types/nova';
import type { NovaMood } from './fastPath';

const FORM_TAG_RE = /\[FORM:\s*([a-z_]+)\s*\]/gi;
const MOOD_TAG_RE = /\[MOOD:\s*([a-z_]+)\s*\]/gi;
const ALL_CONTROL_TAGS_RE = /\[(?:FORM|MOOD|STATE|INTENT)(?::[^\]]*)?\]/gi;
const EMOJI_RE = /\p{Extended_Pictographic}|\uFE0F|\u200D/gu;
const MARKDOWN_SYMBOLS_RE = /[*_#`~]+/g;

const VALID_FORMS = new Set<string>(HOLOGRAM_FORMS);
const VALID_MOODS = new Set<string>(['playful', 'calm', 'serious', 'excited']);

export const MOOD_PROSODY: Record<NovaMood, { pitch: number; rate: number }> = {
  playful: { pitch: 1.08, rate: 1.06 },
  calm: { pitch: 0.98, rate: 0.96 },
  serious: { pitch: 0.95, rate: 1.02 },
  excited: { pitch: 1.12, rate: 1.1 },
};

export interface ParsedFormResult {
  form: HologramForm | null;
  cleanText: string;
}

export interface ParsedTagsResult {
  form: HologramForm | null;
  mood: NovaMood | null;
  cleanText: string;
}

/**
 * Extracts [FORM: ...] and [MOOD: ...] tags and removes all control tags cleanly.
 */
export function parseResponseTags(text: string): ParsedTagsResult {
  let detectedForm: HologramForm | null = null;
  let detectedMood: NovaMood | null = null;

  const cleanText = text
    .replace(FORM_TAG_RE, (_m, rawForm: string) => {
      const candidate = rawForm.toLowerCase();
      if (VALID_FORMS.has(candidate)) detectedForm = candidate as HologramForm;
      return '';
    })
    .replace(MOOD_TAG_RE, (_m, rawMood: string) => {
      const candidate = rawMood.toLowerCase();
      if (VALID_MOODS.has(candidate)) detectedMood = candidate as NovaMood;
      return '';
    })
    .replace(ALL_CONTROL_TAGS_RE, '')
    .replace(/^\s+/, '');

  return { form: detectedForm, mood: detectedMood, cleanText };
}

/**
 * Backward-compatible helper extracting [FORM: ...] tags.
 */
export function parseFormTags(text: string): ParsedFormResult {
  const { form, cleanText } = parseResponseTags(text);
  return { form, cleanText };
}

/**
 * Strips partial trailing `[FORM:`, `[MOOD:`, `[STATE:`, or `[INTENT:` prefixes
 * during SSE streaming so raw control tags never flicker on screen or hit TTS.
 */
export function stripIncompleteFormTag(streamText: string): string {
  const { cleanText } = parseResponseTags(streamText);
  const partialMatch = cleanText.match(/\[(?:F|FO|FOR|FORM|M|MO|MOO|MOOD|S|ST|STA|STAT|STATE|I|IN|INT|INTE|INTEN|INTENT)(?::[^\]]*)?$/i);
  if (partialMatch && partialMatch.index !== undefined) {
    return cleanText.slice(0, partialMatch.index);
  }
  return cleanText;
}

/**
 * Strict TTS sanitizer applied before ANY speech engine (BrowserEngine, edge-tts, etc.) runs.
 * Strips emojis/pictographs, control tags ([STATE], [MOOD], [FORM], [INTENT]), and markdown symbols.
 */
export function sanitizeForTTS(text: string): string {
  return text
    .replace(ALL_CONTROL_TAGS_RE, ' ')
    .replace(EMOJI_RE, '')
    .replace(MARKDOWN_SYMBOLS_RE, '')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits completed sentences from a streaming buffer so TTS speaks Sentence 1 immediately.
 */
export function extractCompletedSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let remaining = buffer;

  while (remaining.length > 0) {
    const match = remaining.match(/^([\s\S]*?[.!?。！？](?:\s+|\n+|$))/);
    if (!match) break;
    const raw = match[1];
    const sentence = raw.trim();
    if (sentence.length >= 2) {
      sentences.push(sentence);
    }
    remaining = remaining.slice(raw.length);
  }

  return { sentences, remainder: remaining };
}
