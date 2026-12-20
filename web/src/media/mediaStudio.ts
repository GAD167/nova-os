export type XfadeTransition =
  | 'fade'
  | 'smoothleft'
  | 'zoomin'
  | 'dissolve'
  | 'wipeleft'
  | 'circleopen'
  | 'pixelize';

export type CapcutEffect =
  | 'dynamic_zoom'
  | 'rgb_glitch'
  | 'speed_ramp'
  | 'color_cinematic'
  | 'color_warm'
  | 'pillarbox_9_16';

export const XFADE_TRANSITIONS: readonly XfadeTransition[] = [
  'fade',
  'smoothleft',
  'zoomin',
  'dissolve',
  'wipeleft',
  'circleopen',
  'pixelize',
] as const;

export const CAPCUT_EFFECTS: ReadonlyArray<{ id: CapcutEffect; label: string }> = [
  { id: 'dynamic_zoom', label: 'Dynamic Zoom (zoompan)' },
  { id: 'rgb_glitch', label: 'RGB Glitch Burst' },
  { id: 'speed_ramp', label: 'Speed Ramp' },
  { id: 'color_cinematic', label: 'Cinematic Grade' },
  { id: 'color_warm', label: 'Warm Grade' },
  { id: 'pillarbox_9_16', label: 'Blurred 9:16 Pillarbox' },
] as const;

export interface MediaStudioState {
  inputsText: string;
  outputName: string;
  transition: XfadeTransition;
  transitionDuration: number;
  effects: CapcutEffect[];
  draft480p: boolean;
  aspect916: boolean;
  burnCaptions: boolean;
  wordHighlight: boolean;
  speedFactor: number;
  photoInputPath: string;
  photoOp: 'remove_bg' | 'enhance' | 'reels_crop_9_16';
  encoderInfo: string;
  rendering: boolean;
  status: string;
}

export function createMediaStudioState(): MediaStudioState {
  return {
    inputsText: 'clip1.mp4\nclip2.mp4',
    outputName: 'nova-reel.mp4',
    transition: 'smoothleft',
    transitionDuration: 0.45,
    effects: ['dynamic_zoom', 'pillarbox_9_16'],
    draft480p: true,
    aspect916: true,
    burnCaptions: true,
    wordHighlight: true,
    speedFactor: 1.25,
    photoInputPath: '',
    photoOp: 'remove_bg',
    encoderInfo: 'Auto (QSV/NVENC/AMF → libx264 veryfast)',
    rendering: false,
    status: '',
  };
}

/**
 * Pure preview generator mirroring companion-win/media/ffmpeg_engine.py
 * so Dudu can inspect the exact zero-MoviePy FFmpeg command before rendering.
 */
export function buildPreviewFfmpegCommand(state: MediaStudioState): string {
  const inputs = state.inputsText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const w = state.aspect916 ? (state.draft480p ? 480 : 1080) : state.draft480p ? 854 : 1920;
  const h = state.aspect916 ? (state.draft480p ? 854 : 1920) : state.draft480p ? 480 : 1080;
  const parts: string[] = ['ffmpeg -y -threads <half-cores>'];
  for (const inp of inputs.length ? inputs : ['input.mp4']) {
    parts.push(`-i "${inp}"`);
  }
  const fx: string[] = [];
  if (state.effects.includes('pillarbox_9_16')) fx.push(`boxblur=20:8+overlay(${w}x${h})`);
  if (state.effects.includes('dynamic_zoom')) fx.push('zoompan');
  if (state.effects.includes('rgb_glitch')) fx.push('rgbashift');
  if (state.effects.includes('speed_ramp')) fx.push(`setpts=${(1 / state.speedFactor).toFixed(2)}*PTS`);
  if (state.effects.includes('color_cinematic')) fx.push('eq+colorbalance(cinematic)');
  else if (state.effects.includes('color_warm')) fx.push('eq+colorbalance(warm)');
  if (state.burnCaptions) {
    fx.push(state.wordHighlight ? "ass='reels_highlight.ass'" : "ass='reels.ass'");
  }
  const xfade = inputs.length > 1 ? `xfade=${state.transition}(${state.transitionDuration}s)` : 'single-clip';
  parts.push(`-filter_complex "${xfade}${fx.length ? ' -> ' + fx.join(',') : ''}"`);
  parts.push(`-s ${w}x${h} -c:v <hw|libx264 veryfast> -crf 23 "${state.outputName}"`);
  return parts.join(' ');
}

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface MediaStudioCallbacks {
  companionUrl: string;
  groqApiKey: string;
  onRequestConfirm: (summary: string, onConfirm: () => Promise<void>) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function renderMediaStudioPanel(
  container: HTMLElement,
  state: MediaStudioState,
  cb: MediaStudioCallbacks,
  rerender: () => void,
): void {
  const optStyle = 'style="background-color:#0f172a;color:#f8fafc;"';
  const transOpts = XFADE_TRANSITIONS.map(
    (t) => `<option ${optStyle} value="${t}" ${state.transition === t ? 'selected' : ''}>${t}</option>`,
  ).join('');

  const fxChecks = CAPCUT_EFFECTS.map(
    (fx) => `
      <label class="toggle-line" style="font-size:11.5px;cursor:pointer">
        <span>${esc(fx.label)}</span>
        <input type="checkbox" data-fx="${fx.id}" ${state.effects.includes(fx.id) ? 'checked' : ''} />
      </label>
    `,
  ).join('');

  container.innerHTML = `
    <div class="card">
      <div class="row-between">
        <span class="card-title">Suggested Edit Plan (Pure FFmpeg)</span>
        <span class="muted-note">1 job max</span>
      </div>
      <div class="muted-note">Encoder: <strong>${esc(state.encoderInfo)}</strong> · Low CPU priority (<code>BELOW_NORMAL</code>) &amp; capped <code>-threads</code>.</div>
      <label class="field">Input Video Paths (one per line)
        <textarea id="ms-inputs" rows="2" style="font-family:var(--font-mono);font-size:11px">${esc(state.inputsText)}</textarea>
      </label>
      <div class="row" style="flex-wrap:nowrap">
        <label class="field" style="flex:1">Transition (<code>xfade</code>)
          <select id="ms-transition" style="background-color:#0f172a;color:#f8fafc;">${transOpts}</select>
        </label>
        <label class="field" style="flex:1">Output File
          <input id="ms-output" type="text" value="${esc(state.outputName)}" />
        </label>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px">${fxChecks}</div>
      <label class="toggle-line">
        <span>Fast 480p Draft Preview (recommended)</span>
        <input id="ms-draft" type="checkbox" ${state.draft480p ? 'checked' : ''} />
      </label>
      <label class="toggle-line">
        <span>9:16 Vertical Reels (1080×1920 / 480×854)</span>
        <input id="ms-916" type="checkbox" ${state.aspect916 ? 'checked' : ''} />
      </label>
      <label class="toggle-line">
        <span>Viral Reels .ASS Captions (${cb.groqApiKey.trim() ? 'Groq Whisper' : 'optional local'})</span>
        <input id="ms-captions" type="checkbox" ${state.burnCaptions ? 'checked' : ''} />
      </label>
      <label class="toggle-line">
        <span>Word-by-Word Highlight Style</span>
        <input id="ms-highlight" type="checkbox" ${state.wordHighlight ? 'checked' : ''} />
      </label>
      <div class="diff-box" id="ms-cmd-preview" style="max-height:90px;color:var(--cyan)">${esc(buildPreviewFfmpegCommand(state))}</div>
      <div class="row">
        <button class="btn primary" id="ms-render" ${state.rendering ? 'disabled' : ''}>Render Video</button>
        <button class="btn danger" id="ms-cancel">Cancel Render</button>
        <button class="btn" id="ms-refresh-status">Check Engine</button>
      </div>
      ${state.status ? `<div class="muted-note">${esc(state.status)}</div>` : ''}
    </div>

    <div class="card">
      <div class="card-title">Photo Studio (Isolated rembg Worker)</div>
      <div class="muted-note"><code>rembg</code> executes in a short-lived subprocess so RAM is released immediately after exit.</div>
      <label class="field">Local Photo Path
        <input id="ms-photo-path" type="text" value="${esc(state.photoInputPath)}" placeholder="C:\\Users\\you\\Pictures\\shot.jpg" />
      </label>
      <div class="row">
        <select id="ms-photo-op" style="flex:1;background-color:#0f172a;color:#f8fafc;padding:7px;border-radius:10px;border:1px solid rgba(255,255,255,0.14)">
          <option ${optStyle} value="remove_bg" ${state.photoOp === 'remove_bg' ? 'selected' : ''}>Remove Background (rembg)</option>
          <option ${optStyle} value="enhance" ${state.photoOp === 'enhance' ? 'selected' : ''}>Enhance Lighting &amp; Sharpness</option>
          <option ${optStyle} value="reels_crop_9_16" ${state.photoOp === 'reels_crop_9_16' ? 'selected' : ''}>Crop 9:16 Reels</option>
        </select>
        <button class="btn primary" id="ms-photo-run">Run Photo Op</button>
      </div>
    </div>
  `;

  const sync = () => {
    const inp = container.querySelector<HTMLTextAreaElement>('#ms-inputs');
    const out = container.querySelector<HTMLInputElement>('#ms-output');
    const tr = container.querySelector<HTMLSelectElement>('#ms-transition');
    const p = container.querySelector<HTMLInputElement>('#ms-photo-path');
    const pop = container.querySelector<HTMLSelectElement>('#ms-photo-op');
    if (inp) state.inputsText = inp.value;
    if (out) state.outputName = out.value.trim() || 'nova-reel.mp4';
    if (tr) state.transition = tr.value as XfadeTransition;
    if (p) state.photoInputPath = p.value.trim();
    if (pop) state.photoOp = pop.value as MediaStudioState['photoOp'];
    const preview = container.querySelector('#ms-cmd-preview');
    if (preview) preview.textContent = buildPreviewFfmpegCommand(state);
  };

  container.querySelector('#ms-inputs')?.addEventListener('input', sync);
  container.querySelector('#ms-output')?.addEventListener('input', sync);
  container.querySelector('#ms-transition')?.addEventListener('change', sync);
  container.querySelector('#ms-photo-path')?.addEventListener('input', sync);
  container.querySelector('#ms-photo-op')?.addEventListener('change', sync);

  container.querySelectorAll<HTMLInputElement>('[data-fx]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const fx = chk.dataset.fx as CapcutEffect;
      state.effects = chk.checked
        ? Array.from(new Set([...state.effects, fx]))
        : state.effects.filter((e) => e !== fx);
      sync();
    });
  });

  container.querySelector<HTMLInputElement>('#ms-draft')?.addEventListener('change', (e) => {
    state.draft480p = (e.target as HTMLInputElement).checked;
    sync();
  });
  container.querySelector<HTMLInputElement>('#ms-916')?.addEventListener('change', (e) => {
    state.aspect916 = (e.target as HTMLInputElement).checked;
    sync();
  });
  container.querySelector<HTMLInputElement>('#ms-captions')?.addEventListener('change', (e) => {
    state.burnCaptions = (e.target as HTMLInputElement).checked;
    sync();
  });
  container.querySelector<HTMLInputElement>('#ms-highlight')?.addEventListener('change', (e) => {
    state.wordHighlight = (e.target as HTMLInputElement).checked;
    sync();
  });

  container.querySelector('#ms-refresh-status')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`${cb.companionUrl}/media/status`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { encoder: string; threads_cap: number; busy: boolean };
      state.encoderInfo = `${json.encoder} (${json.threads_cap} threads max)`;
      state.status = json.busy ? 'Render currently in progress.' : 'Engine idle & ready.';
    } catch {
      state.status = 'companion-win offline (start companion-win/server.py for local FFmpeg renders).';
    }
    rerender();
  });

  container.querySelector('#ms-cancel')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`${cb.companionUrl}/media/cancel`, { method: 'POST' });
      const json = (await res.json()) as { cancelled?: boolean; message?: string };
      state.rendering = false;
      state.status = json.cancelled ? 'Render cancelled cleanly.' : json.message ?? 'Nothing to cancel.';
      cb.onNotify(state.status, false);
    } catch {
      state.status = 'companion-win offline.';
    }
    rerender();
  });

  container.querySelector('#ms-render')?.addEventListener('click', () => {
    sync();
    const inputs = state.inputsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (inputs.length === 0) {
      state.status = 'Add at least one input video path.';
      rerender();
      return;
    }
    const modeLabel = state.draft480p ? 'Fast 480p Draft' : 'Full 1080p';
    cb.onRequestConfirm(
      `Render ${modeLabel} "${state.outputName}" (${state.transition}, ${state.effects.join(', ') || 'no extra fx'}${state.burnCaptions ? ', Viral .ASS captions' : ''}) via pure FFmpeg at BELOW_NORMAL priority?`,
      async () => {
        state.rendering = true;
        state.status = 'Submitting render job…';
        rerender();
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (cb.groqApiKey.trim()) headers['X-Groq-Key'] = cb.groqApiKey.trim();
          const res = await fetch(`${cb.companionUrl}/media/render`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              inputs,
              output_name: state.outputName,
              transition: state.transition,
              transition_duration: state.transitionDuration,
              effects: state.effects,
              draft_480p: state.draft480p,
              aspect_9_16: state.aspect916,
              burn_captions: state.burnCaptions,
              word_highlight: state.wordHighlight,
              speed_factor: state.speedFactor,
            }),
          });
          const json = (await res.json()) as { ok?: boolean; error?: string; output_path?: string; size_mb?: number };
          if (!json.ok) throw new Error(json.error ?? 'Render failed');
          state.status = `Rendered ${json.output_path ?? state.outputName} (${json.size_mb ?? 0} MB).`;
          cb.onNotify(state.status, false);
        } catch (err) {
          state.status = err instanceof Error ? err.message : 'Render failed';
          cb.onNotify(state.status, true);
        } finally {
          state.rendering = false;
          rerender();
        }
      },
    );
  });

  container.querySelector('#ms-photo-run')?.addEventListener('click', async () => {
    sync();
    if (!state.photoInputPath) {
      state.status = 'Enter a local photo path first.';
      rerender();
      return;
    }
    state.status = `Running ${state.photoOp} in isolated subprocess…`;
    rerender();
    try {
      const res = await fetch(`${cb.companionUrl}/media/photo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input_path: state.photoInputPath,
          output_name: state.photoOp === 'remove_bg' ? 'nova-nobg.png' : 'nova-photo.jpg',
          op: state.photoOp,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; output_path?: string; detail?: string };
      if (!res.ok || !json.ok) throw new Error(json.detail ?? 'Photo edit failed');
      state.status = `Saved ${json.output_path} (worker exited, RAM freed).`;
      cb.onNotify(state.status, false);
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'Photo op failed';
      cb.onNotify(state.status, true);
    }
    rerender();
  });
}
