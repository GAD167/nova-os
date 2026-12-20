import { describe, expect, it } from 'vitest';
import {
  CAPCUT_EFFECTS,
  XFADE_TRANSITIONS,
  buildPreviewFfmpegCommand,
  createMediaStudioState,
} from '../src/media/mediaStudio';

describe('Sprint 3 — Pure FFmpeg Media Studio presets & guardrails', () => {
  it('exposes all 7 CapCut-style xfade transitions and 6 effects', () => {
    expect(XFADE_TRANSITIONS).toEqual([
      'fade',
      'smoothleft',
      'zoomin',
      'dissolve',
      'wipeleft',
      'circleopen',
      'pixelize',
    ]);
    expect(CAPCUT_EFFECTS.map((e) => e.id)).toEqual([
      'dynamic_zoom',
      'rgb_glitch',
      'speed_ramp',
      'color_cinematic',
      'color_warm',
      'pillarbox_9_16',
    ]);
  });

  it('builds a draft 480p 9:16 FFmpeg filter_complex preview with xfade & ASS captions', () => {
    const state = createMediaStudioState();
    state.transition = 'circleopen';
    state.effects = ['dynamic_zoom', 'rgb_glitch', 'pillarbox_9_16'];
    state.draft480p = true;
    state.aspect916 = true;
    state.burnCaptions = true;
    state.wordHighlight = true;

    const cmd = buildPreviewFfmpegCommand(state);
    expect(cmd).toContain('-threads <half-cores>');
    expect(cmd).toContain('xfade=circleopen');
    expect(cmd).toContain('zoompan');
    expect(cmd).toContain('rgbashift');
    expect(cmd).toContain('boxblur=20:8');
    expect(cmd).toContain('reels_highlight.ass');
    expect(cmd).toContain('480x854');
  });

  it('switches cleanly to 1080p vertical Reels when draft preview is disabled', () => {
    const state = createMediaStudioState();
    state.draft480p = false;
    state.aspect916 = true;
    const cmd = buildPreviewFfmpegCommand(state);
    expect(cmd).toContain('1080x1920');
  });
});
