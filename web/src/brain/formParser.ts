import { HOLOGRAM_FORMS, type HologramForm } from '../types/nova';

const FORM_TAG_RE = /\[FORM:\s*([a-z_]+)\s*\]/gi;

const VALID_FORMS = new Set<string>(HOLOGRAM_FORMS);

export interface ParsedFormResult {
  form: HologramForm | null;
  cleanText: string;
}

/**
 * Extracts [FORM: ...] tags emitted by NOVA's brain and strips them so TTS and UI stay clean.
 */
export function parseFormTags(text: string): ParsedFormResult {
  let detected: HologramForm | null = null;
  const cleanText = text
    .replace(FORM_TAG_RE, (_match, rawForm: string) => {
      const candidate = rawForm.toLowerCase();
      if (VALID_FORMS.has(candidate)) {
        detected = candidate as HologramForm;
      }
      return '';
    })
    .replace(/^\s+/, '');

  return { form: detected, cleanText };
}

/**
 * Strips partial trailing `[FORM:` prefix while streaming so raw control tags don't flicker.
 */
export function stripIncompleteFormTag(streamText: string): string {
  const { cleanText } = parseFormTags(streamText);
  const partialIdx = cleanText.lastIndexOf('[FORM');
  if (partialIdx !== -1 && !cleanText.includes(']', partialIdx)) {
    return cleanText.slice(0, partialIdx);
  }
  return cleanText;
}

/**
 * Splits completed sentences from a streaming buffer so TTS can speak the first sentence
 * before the full response finishes generating.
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
