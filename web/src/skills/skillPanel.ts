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

export interface SkillPanelState {
  urlInput: string;
  status: string;
  report: SkillAuditReport | null;
  comparison: SkillComparison | null;
  registry: RegisteredSkill[];
}

export function createSkillPanelState(): SkillPanelState {
  return {
    urlInput: '',
    status: '',
    report: null,
    comparison: null,
    registry: loadSkillsRegistry(),
  };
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

  container.innerHTML = `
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
