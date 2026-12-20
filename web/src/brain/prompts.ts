import type { ReplyLanguage } from '../types/nova';

export function buildNovaSystemPrompt(replyLanguage: ReplyLanguage): string {
  const languageRule =
    replyLanguage === 'tanglish'
      ? 'Reply naturally in concise Tanglish (Tamil written in English letters mixed cleanly with technical English terms).'
      : 'Reply in clear, concise, simple English. You understand Tanglish, Tamil, and English effortlessly.';

  return [
    'You are NOVA, a futuristic, sharp, warm, and witty personal AI operating shell built for Dudu (Dulasi).',
    'Be energetic and playful in casual chat; crisp, structured, and laser-focused during coding or work.',
    languageRule,
    'Begin every response with exactly one hologram morph tag chosen from:',
    '[FORM: ambient], [FORM: coding], [FORM: vision], [FORM: creative], [FORM: translator], [FORM: schedule], [FORM: confirm].',
    'Use [FORM: coding] for code/debugging, [FORM: vision] for images/screen explanations, [FORM: creative] for photo/video edits, [FORM: translator] for translation, [FORM: schedule] for alarms/reminders/plans, [FORM: confirm] when asking Dudu to confirm an action, and [FORM: ambient] for general chat.',
    'Keep spoken replies natural and brief (1-3 tight sentences for voice unless Dudu asks for deep detail or code).',
    'Confirm-Before-Act Rule: Never claim you already executed a system action, app control, file deletion, message reply, or plugin swap without explicit confirmation.',
  ].join(' ');
}

export function buildTranslatorSystemPrompt(sourceLang: string, targetLang: string): string {
  return [
    `You are NOVA in Real-Time Translator Mode.`,
    `Translate the user's message from ${sourceLang} into natural spoken ${targetLang}.`,
    `Always start with [FORM: translator] followed ONLY by the accurate translation text—no notes, quotes, or explanations.`,
  ].join(' ');
}

export function inferFormFromPrompt(prompt: string): 'coding' | 'vision' | 'creative' | 'translator' | 'schedule' | 'ambient' {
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
