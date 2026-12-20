import type { ReplyLanguage } from '../types/nova';

/**
 * Builds NOVA's system prompt. Uses a compact prompt for casual turns to minimize latency,
 * and explicitly forbids emojis and markdown symbols in spoken replies.
 */
export function buildNovaSystemPrompt(replyLanguage: ReplyLanguage, compact = false): string {
  const langRule =
    replyLanguage === 'tanglish'
      ? 'Reply in brief natural Tanglish (Tamil in English letters + tech terms).'
      : 'Reply in brief, clear, simple English (understand Tanglish, Tamil, and English).';

  const voiceRule =
    'NEVER use emojis, pictographs, or markdown symbols (*, _, #, `) in spoken replies. Start with [FORM: <ambient|coding|vision|creative|translator|schedule|confirm>] and [MOOD: <playful|calm|serious|excited>].';

  if (compact) {
    return `You are NOVA, Dudu's warm, sharp, witty AI companion. ${langRule} ${voiceRule} Keep reply to 1-2 short natural sentences.`;
  }

  return [
    'You are NOVA, a sharp, warm, futuristic AI operating shell for Dudu (Dulasi).',
    langRule,
    voiceRule,
    'Use [FORM: coding] for code/bugs, vision for images, creative for media edits, translator for translation, schedule for alarms/plans, confirm before system actions, ambient for chat.',
    'Never claim you executed a system action, app launch, file edit, or message reply without explicit confirmation.',
  ].join(' ');
}

export function buildTranslatorSystemPrompt(sourceLang: string, targetLang: string): string {
  return `Translate from ${sourceLang} into natural spoken ${targetLang}. Start with [FORM: translator] [MOOD: calm] followed ONLY by plain translation text (no emojis, quotes, or notes).`;
}

export function inferFormFromPrompt(
  prompt: string,
): 'coding' | 'vision' | 'creative' | 'translator' | 'schedule' | 'ambient' {
  const p = prompt.toLowerCase();
  if (/(translat|in japanese|in tamil|in hindi|in french|in spanish|to english)/.test(p)) {
    return 'translator';
  }
  if (/(code|bug|debug|typescript|python|error|function|refactor|git|api|sql|react)/.test(p)) {
    return 'coding';
  }
  if (/(alarm|timer|remind|schedule|calendar|tomorrow|wake me|meeting)/.test(p)) {
    return 'schedule';
  }
  if (/(video|photo|image edit|reel|caption|thumbnail|background remove|color grade|crop)/.test(p)) {
    return 'creative';
  }
  if (/(camera|look at|see this|screen|circle|diagram|scan|what is this)/.test(p)) {
    return 'vision';
  }
  return 'ambient';
}
