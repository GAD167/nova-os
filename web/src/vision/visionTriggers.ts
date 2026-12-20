export type VisionVoiceIntent = 'circle' | 'camera_snap' | 'git_diff' | 'story_mode' | null;

/**
 * Matches Sprint 2 voice triggers cleanly without slowing down regular chat.
 */
export function matchVisionVoiceTrigger(rawPrompt: string): VisionVoiceIntent {
  const p = rawPrompt.toLowerCase().replace(/[.!?,;:'"]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!p) return null;

  if (/\b(circle my screen|explain my screen|circle to explain|lasso my screen)\b/.test(p)) {
    return 'circle';
  }
  if (/\b(look at this|what is this|read this|scan this|see this)\b/.test(p)) {
    return 'camera_snap';
  }
  if (/\b(review my current code changes|review my git diff|review git diff|check my git changes|review my changes)\b/.test(p)) {
    return 'git_diff';
  }
  if (/\b(puriyala|not clear|explain simpler|story mode|like a story)\b/.test(p)) {
    return 'story_mode';
  }
  return null;
}
