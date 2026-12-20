import {
  buildMistakeFixPrompt,
  computeLineDiff,
  parseFixProposal,
  renderDiffCardHtml,
  type FixProposal,
} from './diffCard';

interface FileHandleLike {
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
}

export interface CodeStudioState {
  mode: 'code' | 'writing';
  storyMode: boolean;
  filename: string;
  originalText: string;
  proposal: FixProposal | null;
  status: string;
  localHandle: FileHandleLike | null;
  gitDiffText: string;
  busy: boolean;
}

export function createCodeStudioState(): CodeStudioState {
  return {
    mode: 'code',
    storyMode: false,
    filename: 'snippet.js',
    originalText: '',
    proposal: null,
    status: '',
    localHandle: null,
    gitDiffText: '',
    busy: false,
  };
}

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CodeStudioCallbacks {
  onRunFixPrompt: (prompt: string, originalText: string) => Promise<string>;
  onRequestConfirm: (summary: string, onConfirm: () => Promise<void>) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  companionUrl: string;
}

export function renderCodeStudioPanel(
  container: HTMLElement,
  state: CodeStudioState,
  cb: CodeStudioCallbacks,
  rerender: () => void,
): void {
  const diffHtml =
    state.proposal
      ? `
        <div class="card">
          <div class="row-between">
            <span class="card-title">Before / After Diff Card</span>
            <span class="muted-note">${state.proposal.hasChanges ? 'Fix ready' : 'No diff'}</span>
          </div>
          <div class="muted-note" style="color:var(--text)">${esc(state.proposal.explanation)}</div>
          <div class="diff-box">${renderDiffCardHtml(computeLineDiff(state.originalText, state.proposal.fixedText))}</div>
          <div class="row">
            <button class="btn primary" id="cs-copy-fix">Copy Fix</button>
            <button class="btn" id="cs-download-fix">Download</button>
            <button class="btn amber" id="cs-apply-fix" ${state.proposal.hasChanges ? '' : 'disabled'}>Apply Fix (.bak)</button>
          </div>
        </div>
      `
      : '';

  const gitHtml = state.gitDiffText
    ? `
      <div class="card">
        <div class="card-title">Read-Only Local Git Diff</div>
        <div class="diff-box" style="max-height:180px">${esc(state.gitDiffText.slice(0, 6000))}</div>
      </div>
    `
    : '';

  container.innerHTML = `
    <div class="card">
      <div class="row-between">
        <span class="card-title">Code &amp; Writing Studio</span>
        <span class="muted-note">DEEP_CODING</span>
      </div>
      <div class="row">
        <button class="btn ${state.mode === 'code' ? 'primary' : ''}" id="cs-mode-code">Code Bug Fixer</button>
        <button class="btn ${state.mode === 'writing' ? 'primary' : ''}" id="cs-mode-writing">Writing / Grammar</button>
      </div>
      <div class="toggle-line">
        <span>Story Mode (simple explanation if "puriyala")</span>
        <input id="cs-story-mode" type="checkbox" ${state.storyMode ? 'checked' : ''} />
      </div>
      <div class="row">
        <label class="btn" style="cursor:pointer">Upload File
          <input id="cs-file" type="file" accept=".html,.js,.ts,.py,.css,.json,.cpp,.c,.md,.txt" style="display:none" />
        </label>
        <button class="btn" id="cs-open-local">Open Local File</button>
        <button class="btn" id="cs-git-diff">Review Git Diff</button>
      </div>
      <label class="field">Filename
        <input id="cs-filename" type="text" value="${esc(state.filename)}" />
      </label>
      <label class="field">${state.mode === 'code' ? 'Paste Code or Buggy Snippet' : 'Paste Writing / Paragraph'}
        <textarea id="cs-input" rows="7" style="font-family:var(--font-mono);font-size:11.5px" placeholder="${state.mode === 'code' ? 'function add(a, b) {\n  return a - b;\n}' : 'Paste your paragraph to check grammar and clarity…'}">${esc(state.originalText)}</textarea>
      </label>
      <button class="btn primary" id="cs-run-fix" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Analyzing…' : 'Analyze &amp; Generate Diff Card'}</button>
      ${state.status ? `<div class="muted-note">${esc(state.status)}</div>` : ''}
    </div>
    ${diffHtml}
    ${gitHtml}
  `;

  const syncText = () => {
    const inp = container.querySelector<HTMLTextAreaElement>('#cs-input');
    const fn = container.querySelector<HTMLInputElement>('#cs-filename');
    if (inp) state.originalText = inp.value;
    if (fn && fn.value.trim()) state.filename = fn.value.trim();
  };

  container.querySelector('#cs-mode-code')?.addEventListener('click', () => {
    syncText();
    state.mode = 'code';
    rerender();
  });
  container.querySelector('#cs-mode-writing')?.addEventListener('click', () => {
    syncText();
    state.mode = 'writing';
    rerender();
  });
  container.querySelector<HTMLInputElement>('#cs-story-mode')?.addEventListener('change', (e) => {
    state.storyMode = (e.target as HTMLInputElement).checked;
  });

  container.querySelector<HTMLInputElement>('#cs-file')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    state.originalText = await file.text();
    state.filename = file.name;
    state.localHandle = null;
    state.proposal = null;
    state.status = `Loaded ${file.name} (${state.originalText.length} chars).`;
    rerender();
  });

  container.querySelector('#cs-open-local')?.addEventListener('click', async () => {
    const picker = (window as unknown as {
      showOpenFilePicker?: () => Promise<FileHandleLike[]>;
    }).showOpenFilePicker;
    if (!picker) {
      state.status = 'File System Access API not supported in this browser; use Upload File instead.';
      rerender();
      return;
    }
    try {
      const [handle] = await picker();
      const file = await handle.getFile();
      state.localHandle = handle;
      state.filename = file.name;
      state.originalText = await file.text();
      state.proposal = null;
      state.status = `Opened local file: ${file.name} (read-only until Apply Fix confirmation).`;
    } catch {
      // User cancelled picker
    }
    rerender();
  });

  container.querySelector('#cs-git-diff')?.addEventListener('click', async () => {
    state.status = 'Fetching read-only git diff from companion-win…';
    rerender();
    try {
      const res = await fetch(`${cb.companionUrl}/git/diff`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { has_changes: boolean; diff: string; repo_name?: string };
      state.gitDiffText = json.has_changes ? json.diff : 'Working tree clean — no uncommitted changes.';
      state.status = json.has_changes
        ? `Loaded git diff for ${json.repo_name ?? 'project'}.`
        : 'No uncommitted changes found.';
    } catch (err) {
      state.status = `companion-win offline or unreachable (${err instanceof Error ? err.message : String(err)}).`;
    }
    rerender();
  });

  container.querySelector('#cs-run-fix')?.addEventListener('click', async () => {
    syncText();
    if (!state.originalText.trim()) {
      state.status = 'Paste or upload code/text first.';
      rerender();
      return;
    }
    state.busy = true;
    state.status = 'Analyzing via DEEP_CODING model…';
    rerender();
    try {
      const prompt = buildMistakeFixPrompt(state.originalText, state.mode, state.storyMode);
      const reply = await cb.onRunFixPrompt(prompt, state.originalText);
      state.proposal = parseFixProposal(reply, state.originalText);
      state.status = state.proposal.hasChanges
        ? 'Diff card ready. Review before applying.'
        : 'No changes suggested.';
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'Analysis failed';
      cb.onNotify(state.status, true);
    } finally {
      state.busy = false;
      rerender();
    }
  });

  container.querySelector('#cs-copy-fix')?.addEventListener('click', async () => {
    if (!state.proposal) return;
    try {
      await navigator.clipboard.writeText(state.proposal.fixedText);
      cb.onNotify('Fixed code copied to clipboard.', false);
    } catch {
      cb.onNotify('Clipboard copy blocked by browser.', true);
    }
  });

  container.querySelector('#cs-download-fix')?.addEventListener('click', () => {
    if (!state.proposal) return;
    const blob = new Blob([state.proposal.fixedText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = state.filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  });

  container.querySelector('#cs-apply-fix')?.addEventListener('click', () => {
    if (!state.proposal || !state.proposal.hasChanges) return;
    const fixed = state.proposal.fixedText;
    const backup = state.originalText;
    const filename = state.filename;

    cb.onRequestConfirm(
      `Apply fix to "${filename}"? A .bak backup copy will be created before overwriting.`,
      async () => {
        // Trigger safe .bak backup download before modifying
        const bakBlob = new Blob([backup], { type: 'text/plain' });
        const bakUrl = URL.createObjectURL(bakBlob);
        const a = document.createElement('a');
        a.href = bakUrl;
        a.download = `${filename}.bak`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(bakUrl), 3000);

        if (state.localHandle) {
          const writable = await state.localHandle.createWritable();
          await writable.write(fixed);
          await writable.close();
          state.status = `Applied fix to ${filename} (saved ${filename}.bak backup).`;
        } else {
          state.status = `Updated editor buffer & downloaded ${filename}.bak backup.`;
        }
        state.originalText = fixed;
        state.proposal = null;
        cb.onNotify(state.status, false);
        rerender();
      },
    );
  });
}
