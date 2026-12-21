import { analyzeGitHubRepo, analyzeLocalZip } from './skillAnalyzer';
import {
  applyRegistryDecision,
  compareSkillWithRegistry,
  loadSkillsRegistry,
} from './skillRegistry';
import type { RegisteredSkill, SkillAuditReport, SkillComparison } from './skillTypes';

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CompanionAdapterSkill {
  name: string;
  description: string;
  entry_point: string;
  function: string;
  parameters?: Record<string, unknown>;
  enabled: boolean;
}

export interface SkillPanelState {
  urlInput: string;
  status: string;
  report: SkillAuditReport | null;
  comparison: SkillComparison | null;
  registry: RegisteredSkill[];
  adapterSkills: CompanionAdapterSkill[];
  adapterLoaded: boolean;
  adapterLoading: boolean;
  adapterStatus: string;
  adapterError: string;
  summarizeInput: string;
  summarizeRunning: boolean;
  summarizeOutput: string;
  summarizeMeta: string;
  summarizeIsError: boolean;
}

export function getCompanionSkillsBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const { hostname, port } = window.location;
    if ((hostname === '127.0.0.1' || hostname === 'localhost') && port === '8765') {
      return '';
    }
  }
  return 'http://127.0.0.1:8765';
}

export function createSkillPanelState(): SkillPanelState {
  return {
    urlInput: '',
    status: '',
    report: null,
    comparison: null,
    registry: loadSkillsRegistry(),
    adapterSkills: [],
    adapterLoaded: false,
    adapterLoading: false,
    adapterStatus: '',
    adapterError: '',
    summarizeInput: '',
    summarizeRunning: false,
    summarizeOutput: '',
    summarizeMeta: '',
    summarizeIsError: false,
  };
}

async function fetchAdapterSkills(
  state: SkillPanelState,
  rerender: () => void,
  onNotify: (msg: string, isError?: boolean) => void,
): Promise<void> {
  if (state.adapterLoading) return;
  state.adapterLoading = true;
  state.adapterError = '';
  state.adapterStatus = 'Loading skills from companion-win…';
  rerender();
  try {
    const base = getCompanionSkillsBaseUrl();
    const res = await fetch(`${base}/skills`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => res.statusText)}`);
    }
    const json = (await res.json()) as { skills?: CompanionAdapterSkill[] };
    state.adapterSkills = Array.isArray(json.skills) ? json.skills : [];
    state.adapterLoaded = true;
    state.adapterStatus = `Connected · ${state.adapterSkills.length} skill(s)`;
  } catch (err) {
    state.adapterLoaded = true;
    state.adapterError =
      err instanceof Error
        ? `Could not reach companion-win /skills (${err.message}). Start start-nova.bat or server.py on 127.0.0.1:8765.`
        : 'Could not reach companion-win /skills.';
    state.adapterStatus = '';
    onNotify(state.adapterError, true);
  } finally {
    state.adapterLoading = false;
    rerender();
  }
}

export function renderSkillsPanel(
  container: HTMLElement,
  state: SkillPanelState,
  rerender: () => void,
  onNotify: (msg: string, isError?: boolean) => void,
): void {
  const report = state.report;
  const cmp = state.comparison;

  const riskBadgeColor = (risk: string) =>
    risk === 'HIGH'
      ? 'color:#ff99aa;border-color:rgba(255,91,118,0.5);background:rgba(255,91,118,0.14)'
      : risk === 'MEDIUM'
        ? 'color:#ffe09c;border-color:rgba(255,188,59,0.5);background:rgba(255,188,59,0.14)'
        : 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)';

  const auditHtml = report
    ? `
      <div class="card">
        <div class="row-between">
          <span class="card-title">Read-Only Audit — ${esc(report.name)}</span>
          <span class="pill-badge" style="${riskBadgeColor(report.riskLevel)}">${report.riskLevel} RISK</span>
        </div>
        <div class="muted-note" style="color:var(--text)">${esc(report.summary)}</div>
        <div class="row-between muted-note">
          <span>Category: <strong>${esc(report.category)}</strong></span>
          <span>Runtime: <strong>${esc(report.runtime)}</strong></span>
          <span>Files: <strong>${report.fileCount}</strong></span>
        </div>
        <div class="row-between muted-note">
          <span>Est. Disk: <strong>${report.estimatedDiskMb} MB</strong></span>
          <span>RAM: <strong>${report.ramTier}</strong></span>
          <span>GPU: <strong>${report.requiresGpu ? 'Required' : 'CPU OK'}</strong></span>
        </div>
        <div class="muted-note">API Keys Detected: <strong>${report.requiredEnvKeys.length ? esc(report.requiredEnvKeys.join(', ')) : 'None'}</strong></div>
        <div class="muted-note">Dependencies (${report.dependencies.length}): ${esc(report.dependencies.slice(0, 12).join(', ') || 'None declared')}</div>
        ${
          report.redFlags.length > 0
            ? `<div style="display:flex;flex-direction:column;gap:4px;margin-top:4px">
                <div class="muted-note" style="color:#ffb3c0"><strong>Security Red Flags (${report.redFlags.length}):</strong></div>
                ${report.redFlags
                  .map(
                    (f) =>
                      `<div class="muted-note" style="font-size:11px">[${f.severity}] <code>${esc(f.file)}</code> — ${esc(f.detail)}</div>`,
                  )
                  .join('')}
              </div>`
            : `<div class="muted-note" style="color:var(--emerald)">No security red flags found in static scan (zero code executed).</div>`
        }
      </div>
    `
    : '';

  const comparisonHtml = cmp
    ? `
      <div class="card confirm-card">
        <div class="card-title">Comparison &amp; Atomic Swap Gate</div>
        <div class="muted-note" style="color:var(--text)"><strong>Recommendation: ${cmp.recommendation}</strong> — ${esc(cmp.reason)}</div>
        ${
          cmp.existing
            ? `<div class="row" style="align-items:stretch;flex-wrap:nowrap">
                <div style="flex:1;padding:8px;border-radius:10px;background:rgba(255,255,255,0.04);font-size:11.5px">
                  <div style="color:var(--text-dim);font-weight:700">EXISTING</div>
                  <div><strong>${esc(cmp.existing.name)}</strong></div>
                  <div>Disk: ${cmp.existing.disk_size_mb} MB · RAM: ${cmp.existing.ram_tier}</div>
                  <div>Offline: ${cmp.existing.offline_capable ? 'Yes' : 'No'} · ${cmp.existing.protected ? 'LOCKED CORE' : 'Plugin'}</div>
                </div>
                <div style="flex:1;padding:8px;border-radius:10px;background:rgba(72,232,255,0.08);font-size:11.5px">
                  <div style="color:var(--cyan);font-weight:700">NEW CANDIDATE</div>
                  <div><strong>${esc(cmp.candidate.name)}</strong></div>
                  <div>Est: ${cmp.candidate.estimatedDiskMb} MB · RAM: ${cmp.candidate.ramTier}</div>
                  <div>Offline: ${cmp.candidate.offlineCapable ? 'Yes' : 'No'} · Risk: ${cmp.candidate.riskLevel}</div>
                </div>
              </div>`
            : ''
        }
        <div class="row">
          <button class="btn amber" id="sk-swap" ${cmp.existing?.protected ? 'disabled' : ''}>Install &amp; Swap Old</button>
          <button class="btn primary" id="sk-keep">Keep Both</button>
          <button class="btn danger" id="sk-cancel">Cancel</button>
        </div>
        <div class="muted-note" style="font-size:11px">Note: Full isolated <code>venv</code> install, health check, and atomic disk delete execute via <code>companion-win/skill_manager.py</code>.</div>
      </div>
    `
    : '';

  const registryHtml = state.registry
    .map(
      (s) => `
      <div class="part-row" style="cursor:default">
        <span class="part-name" title="${esc(s.entry_point)}">
          <strong>${esc(s.name)}</strong>
          <span class="muted-note" style="display:block;font-size:10.5px">${esc(s.category)} · ${s.disk_size_mb} MB · ${s.ram_tier}${s.protected ? ' · PROTECTED' : ''}</span>
        </span>
      </div>
    `,
    )
    .join('');

  if (!state.adapterLoaded && !state.adapterLoading) {
    void fetchAdapterSkills(state, rerender, onNotify);
  }

  const summarizeSkill = state.adapterSkills.find((s) => s.name === 'screen_summarize');
  const summarizeEnabled = Boolean(summarizeSkill?.enabled);

  const adapterRowsHtml = state.adapterSkills.length
    ? state.adapterSkills
        .map(
          (s) => `
          <div class="part-row" style="cursor:default;align-items:center;gap:10px;padding:8px 10px">
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:6px">
                <strong style="font-size:12.5px">${esc(s.name)}</strong>
                <span class="pill-badge" style="font-size:10px;padding:1px 6px;${
                  s.enabled
                    ? 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)'
                    : 'color:#ffb3c0;border-color:rgba(255,91,118,0.45);background:rgba(255,91,118,0.12)'
                }">${s.enabled ? 'ON' : 'OFF'}</span>
              </div>
              <div class="muted-note" style="font-size:11px;margin-top:2px">${esc(s.description)}</div>
            </div>
            <label class="nova-switch" title="Toggle ${esc(s.name)}">
              <input type="checkbox" class="sk-adapter-toggle" data-skill="${esc(s.name)}" ${s.enabled ? 'checked' : ''} />
              <span class="nova-switch-track"></span>
            </label>
          </div>
        `,
        )
        .join('')
    : `<div class="muted-note">${state.adapterLoading ? 'Loading…' : 'No adapter skills returned yet.'}</div>`;

  const summarizeResultHtml =
    state.summarizeOutput || state.summarizeMeta
      ? `
      <div id="sk-adapter-result" style="margin-top:6px;padding:10px;border-radius:10px;background:${
        state.summarizeIsError ? 'rgba(255,91,118,0.10)' : 'rgba(52,245,181,0.08)'
      };border:1px solid ${
        state.summarizeIsError ? 'rgba(255,91,118,0.38)' : 'rgba(52,245,181,0.32)'
      }">
        ${state.summarizeMeta ? `<div class="muted-note" style="font-size:10.5px;margin-bottom:4px">${esc(state.summarizeMeta)}</div>` : ''}
        <div style="font-size:12.5px;line-height:1.45;white-space:pre-wrap;color:var(--text)">${esc(state.summarizeOutput)}</div>
      </div>
    `
      : '';

  const adapterSectionHtml = `
    <div class="card">
      <div class="row-between">
        <span class="card-title">Skills (companion-win)</span>
        <button class="btn" id="sk-adapter-refresh" style="padding:4px 10px;font-size:11px" ${state.adapterLoading ? 'disabled' : ''}>
          ${state.adapterLoading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      ${state.adapterStatus ? `<div class="muted-note" style="font-size:11px">${esc(state.adapterStatus)}</div>` : ''}
      ${state.adapterError ? `<div class="muted-note" style="color:#ff99aa;font-size:11px">${esc(state.adapterError)}</div>` : ''}
      <div id="sk-adapter-list" style="display:flex;flex-direction:column;gap:6px;margin-top:4px">${adapterRowsHtml}</div>
    </div>

    <div class="card">
      <div class="row-between">
        <span class="card-title">Test: screen_summarize</span>
        <span class="muted-note" style="font-size:11px">${
          summarizeSkill ? (summarizeEnabled ? 'Ready' : 'Disabled — toggle ON above') : 'Not loaded'
        }</span>
      </div>
      <label class="field">Paste any text to summarize
        <textarea id="sk-adapter-text" rows="4" placeholder="Paste screen text, notes, or a paragraph here…">${esc(state.summarizeInput)}</textarea>
      </label>
      <div class="row">
        <button class="btn primary" id="sk-adapter-run" ${!summarizeEnabled || state.summarizeRunning ? 'disabled' : ''}>
          ${state.summarizeRunning ? 'Summarizing…' : 'Summarize'}
        </button>
      </div>
      ${summarizeResultHtml}
    </div>
  `;

  container.innerHTML = `
    ${adapterSectionHtml}
    <div class="card">
      <div class="card-title">GitHub Repo &amp; .ZIP Skill Importer</div>
      <div class="muted-note">Read-only static audit runs directly in your browser (zero execution). Paste a GitHub URL or upload a downloaded <code>.zip</code>.</div>
      <label class="field">GitHub Repository URL
        <input id="sk-url" type="url" value="${esc(state.urlInput)}" placeholder="https://github.com/owner/repo" />
      </label>
      <div class="row">
        <button class="btn primary" id="sk-analyze-url">Audit GitHub URL</button>
        <label class="btn" style="cursor:pointer">Upload .ZIP File
          <input id="sk-file-zip" type="file" accept=".zip" style="display:none" />
        </label>
      </div>
      ${state.status ? `<div class="muted-note">${esc(state.status)}</div>` : ''}
    </div>
    ${auditHtml}
    ${comparisonHtml}
    <details class="card" open>
      <summary class="row-between" style="cursor:pointer;list-style:none">
        <span class="card-title">Skills Registry (${state.registry.length})</span>
        <span class="muted-note">skills_registry.json</span>
      </summary>
      <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px">${registryHtml}</div>
    </details>
  `;

  container.querySelector('#sk-adapter-refresh')?.addEventListener('click', () => {
    void fetchAdapterSkills(state, rerender, onNotify);
  });

  container.querySelectorAll<HTMLInputElement>('.sk-adapter-toggle').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      const name = checkbox.dataset.skill ?? '';
      const desired = checkbox.checked;
      checkbox.disabled = true;
      try {
        const base = getCompanionSkillsBaseUrl();
        const res = await fetch(`${base}/skills/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, enabled: desired }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => res.statusText)}`);
        }
        const json = (await res.json()) as { skill?: CompanionAdapterSkill };
        if (json.skill) {
          state.adapterSkills = state.adapterSkills.map((s) => (s.name === name ? json.skill! : s));
        }
        const msg = `${name} turned ${desired ? 'ON' : 'OFF'}.`;
        state.adapterStatus = msg;
        onNotify(msg, false);
      } catch (err) {
        checkbox.checked = !desired;
        const msg = err instanceof Error ? err.message : 'Toggle failed';
        state.adapterError = msg;
        onNotify(msg, true);
      }
      rerender();
    });
  });

  const textEl = container.querySelector<HTMLTextAreaElement>('#sk-adapter-text');
  textEl?.addEventListener('input', () => {
    state.summarizeInput = textEl.value;
  });

  container.querySelector('#sk-adapter-run')?.addEventListener('click', async () => {
    const text = (container.querySelector<HTMLTextAreaElement>('#sk-adapter-text')?.value ?? state.summarizeInput).trim();
    state.summarizeInput = container.querySelector<HTMLTextAreaElement>('#sk-adapter-text')?.value ?? state.summarizeInput;
    if (!text) {
      state.summarizeIsError = true;
      state.summarizeMeta = 'Input needed';
      state.summarizeOutput = 'Paste some text first, then click Summarize.';
      rerender();
      return;
    }
    state.summarizeRunning = true;
    state.summarizeIsError = false;
    state.summarizeMeta = 'Running screen_summarize…';
    state.summarizeOutput = '';
    rerender();
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'screen_summarize', params: { text_or_prompt: text } }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        detail?: string;
        result?: {
          ok?: boolean;
          used_llm?: boolean;
          provider?: string;
          model?: string;
          summary?: string;
          error?: string;
          fallback_excerpt?: string;
        };
      };
      if (!res.ok) {
        throw new Error(json.detail || `HTTP ${res.status}`);
      }
      const result = json.result ?? {};
      if (result.ok && result.summary) {
        state.summarizeIsError = false;
        state.summarizeMeta = `Done via ${result.provider ?? 'LLM'}${result.model ? ` · ${result.model}` : ''}`;
        state.summarizeOutput = result.summary;
      } else {
        state.summarizeIsError = true;
        state.summarizeMeta = result.used_llm ? `${result.provider ?? 'LLM'} error` : 'No LLM API key in companion-win env';
        state.summarizeOutput = [
          result.error || result.summary || 'Skill returned no summary.',
          result.fallback_excerpt ? `\nExcerpt: ${result.fallback_excerpt}` : '',
        ].join('');
      }
    } catch (err) {
      state.summarizeIsError = true;
      state.summarizeMeta = 'Request failed';
      state.summarizeOutput = err instanceof Error ? err.message : 'Could not execute screen_summarize.';
    } finally {
      state.summarizeRunning = false;
      rerender();
    }
  });

  container.querySelector('#sk-analyze-url')?.addEventListener('click', async () => {
    const url = container.querySelector<HTMLInputElement>('#sk-url')?.value.trim() ?? '';
    state.urlInput = url;
    state.status = 'Running read-only GitHub audit…';
    rerender();
    try {
      const rep = await analyzeGitHubRepo(url);
      state.report = rep;
      state.comparison = compareSkillWithRegistry(state.registry, rep);
      state.status = `Audited ${rep.name} (${rep.fileCount} files, zero execution).`;
      onNotify(state.status, false);
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'GitHub audit failed';
      onNotify(state.status, true);
    }
    rerender();
  });

  container.querySelector<HTMLInputElement>('#sk-file-zip')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    state.status = `Auditing ${file.name} locally (JSZip, read-only)…`;
    rerender();
    try {
      const rep = await analyzeLocalZip(file);
      state.report = rep;
      state.comparison = compareSkillWithRegistry(state.registry, rep);
      state.status = `Audited ${file.name} (${rep.fileCount} files, ${rep.redFlags.length} flag(s)).`;
      onNotify(state.status, false);
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'ZIP audit failed';
      onNotify(state.status, true);
    }
    rerender();
  });

  const handleDecision = (decision: 'swap' | 'keep_both' | 'cancel') => {
    if (!state.comparison) return;
    const res = applyRegistryDecision(state.registry, state.comparison, decision);
    state.registry = res.registry;
    state.status = res.message;
    state.comparison = null;
    if (decision === 'cancel') state.report = null;
    onNotify(res.message, false);
    rerender();
  };

  container.querySelector('#sk-swap')?.addEventListener('click', () => handleDecision('swap'));
  container.querySelector('#sk-keep')?.addEventListener('click', () => handleDecision('keep_both'));
  container.querySelector('#sk-cancel')?.addEventListener('click', () => handleDecision('cancel'));
}
