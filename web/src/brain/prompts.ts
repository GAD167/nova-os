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

export type RoutingTier = 'FAST_CHAT' | 'DEEP_CODING';

export interface RoutingDecision {
  tier: RoutingTier;
  reason: string;
}

/**
 * Fix B: Strict Coding Model Router.
 * Casual mentions like "coding theriyuma?", "do you know coding?", or "what is python?"
 * MUST stay on FAST_CHAT (Groq / fast instruct). Routes to DEEP_CODING ONLY when:
 *  1) Sent from Code Studio Drawer or has attached code/diff
 *  2) Contains actual code syntax / fenced blocks / stack traces / error logs
 *  3) Explicit generation, debugging, refactoring, or code-review request
 */
export function classifyRoutingTier(
  prompt: string,
  options?: { fromCodeStudio?: boolean; hasAttachedCode?: boolean },
): RoutingDecision {
  if (options?.fromCodeStudio) {
    return { tier: 'DEEP_CODING', reason: 'code_studio_drawer' };
  }
  if (options?.hasAttachedCode) {
    return { tier: 'DEEP_CODING', reason: 'attached_code_or_diff' };
  }

  // Actual fenced code blocks, stack traces, or strong code syntax indicators
  const hasCodeBlock = /```[\s\S]*```|```[a-z]+/i.test(prompt);
  const hasStackTrace =
    /(traceback \(most recent call last\)|typeerror:|syntaxerror:|referenceerror:|exception:|nullpointerexception|at\s+[\w.]+\s*\([^)]*:\d+:\d+\))/i.test(
      prompt,
    );
  const hasCodeSyntax =
    /(^\s*(?:const|let|var|def|function|class|import|export|return)\s+\w+|=>\s*\{|;\s*\n|\{\s*\n[\s\S]*\}|console\.log\(|print\(|#include\s*<)/m.test(
      prompt,
    );
  if (hasCodeBlock || hasStackTrace || hasCodeSyntax) {
    return {
      tier: 'DEEP_CODING',
      reason: hasCodeBlock ? 'fenced_code_block' : hasStackTrace ? 'stack_trace' : 'code_syntax',
    };
  }

  // Explicit code generation / debugging / refactoring / review commands
  const explicitCodingIntent =
    /\b(write\s+(?:a\s+|the\s+|some\s+)?(?:code|script|function|class|component|query|regex)|generate\s+(?:code|script|function)|fix\s+(?:this\s+|the\s+|my\s+)?(?:bug|error|code|issue)|debug\s+(?:this|my|the)|refactor|review\s+(?:this|my|the)\s+code|build\s+(?:a\s+|an\s+)?(?:script|api|endpoint|app|component|parser)|implement\s+(?:a\s+|an\s+|the\s+)?\w+|create\s+(?:a\s+|an\s+)?(?:python|js|ts|react|html|css|sql)\s+(?:script|file|function|component)|optimize\s+(?:this\s+|my\s+)?(?:code|function|query))\b/i;
  if (explicitCodingIntent.test(prompt)) {
    return { tier: 'DEEP_CODING', reason: 'explicit_coding_task' };
  }

  return { tier: 'FAST_CHAT', reason: 'casual_or_general' };
}

export function inferFormFromPrompt(
  prompt: string,
  options?: { fromCodeStudio?: boolean; hasAttachedCode?: boolean },
): 'coding' | 'vision' | 'creative' | 'translator' | 'schedule' | 'ambient' {
  const p = prompt.toLowerCase();
  if (classifyRoutingTier(prompt, options).tier === 'DEEP_CODING') {
    return 'coding';
  }
  if (/(translat|in japanese|in tamil|in hindi|in french|in spanish|to english)/.test(p)) {
    return 'translator';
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
