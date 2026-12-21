import { analyzeGitHubRepo, analyzeLocalZip } from './skillAnalyzer';
import { getSkillRunnableStatus, loadSkillsRegistry, saveSkillsRegistry } from './skillRegistry';
import type { RegisteredSkill } from './skillTypes';

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface EvolutionPrecheck {
  ok: boolean;
  repo_name: string;
  size_mb?: number;
  primary_language?: string;
  weight_class?: 'lightweight' | 'medium' | 'heavy';
  recommended_mode?: string;
  description?: string;
  error?: string;
}

export interface CompanionAdapterSkill {
  name: string;
  description: string;
  entry_point: string;
  function: string;
  parameters?: Record<string, unknown>;
  enabled: boolean;
  has_backup?: boolean;
}

export interface EvolutionBlueprintItem {
  module: string;
  capability: string;
  kind?: string;
  target_file?: string;
  status?: 'extractable' | 'heavy_skip';
  reason?: string;
  heavy_deps?: string[];
  approach: string;
}

export interface EvolutionReport {
  id: string;
  slug: string;
  name: string;
  source: 'github' | 'zip';
  source_ref: string;
  summary: string;
  category: string;
  tier: 'simple_tool' | 'multi_file_extract' | 'standalone_app';
  tier_label: string;
  tier_reason: string;
  file_count: number;
  code_file_count: number;
  estimated_install_mb: number;
  has_multi_service: boolean;
  dependencies: string[];
  blocked_deps: string[];
  blocked_auto_install: boolean;
  block_reasons: string[];
  required_env_keys: string[];
  entry_files: string[];
  extracted_tools: string[];
  extracted_functions: string[];
  extracted_commands: string[];
  red_flags: Array<{ severity: string; pattern: string; file: string; detail: string }>;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  runnable_status: 'Recorded Only' | 'Ready to Run';
  comparison: {
    used_llm: boolean;
    engine: string;
    already_have: string[];
    upgrade_candidate: string[];
    new_skill: string[];
    feature_blueprint: EvolutionBlueprintItem[];
  };
  feature_blueprint: EvolutionBlueprintItem[];
}

export interface EvolutionPrepareResult {
  slug: string;
  plugin_id: string;
  staged_path: string;
  sandbox_passed: boolean;
  timed_out: boolean;
  duration_ms: number;
  stdout_preview: string;
  error: string | null;
  used_llm: boolean;
  generator: string;
  is_upgrade: boolean;
  diff_preview: string;
}

export interface SkillPanelState {
  urlInput: string;
  status: string;
  prechecking: boolean;
  precheck: EvolutionPrecheck | null;
  analyzing: boolean;
  evoReport: EvolutionReport | null;
  evoPrepare: EvolutionPrepareResult | null;
  cherryPickingSkill: string | null;
  preparing: boolean;
  approving: boolean;
  showBlueprint: boolean;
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
  pluginRegistryLoaded: boolean;
  pluginRegistrySource: string;
  selectedPluginId: string | null;
}

export function auditReportToEvolutionReport(
  r: import('./skillTypes').SkillAuditReport,
): EvolutionReport {
  return {
    id: r.id,
    slug: r.id.replace(/-/g, '_'),
    name: r.name,
    source: r.source,
    source_ref: r.sourceRef,
    summary: r.summary,
    category: r.category,
    tier: r.fileCount > 50 ? 'standalone_app' : r.fileCount >= 10 ? 'multi_file_extract' : 'simple_tool',
    tier_label: r.fileCount > 50 ? 'Tier 3' : r.fileCount >= 10 ? 'Tier 2' : 'Tier 1',
    tier_reason: 'Analyzed locally in browser (companion-win offline or drag-and-drop preview).',
    file_count: r.fileCount,
    code_file_count: r.fileCount,
    estimated_install_mb: r.estimatedDiskMb,
    has_multi_service: false,
    dependencies: r.dependencies,
    blocked_deps: [],
    blocked_auto_install: r.riskLevel === 'HIGH',
    block_reasons: r.riskLevel === 'HIGH' ? ['HIGH risk flags detected'] : [],
    required_env_keys: r.requiredEnvKeys,
    entry_files: r.entryFiles,
    extracted_tools: r.learnedTools,
    extracted_functions: r.learnedFunctions,
    extracted_commands: r.learnedCommands,
    red_flags: r.redFlags,
    risk_level: r.riskLevel,
    runnable_status: 'Recorded Only',
    comparison: {
      used_llm: false,
      engine: 'browser_offline_fallback',
      already_have: [],
      upgrade_candidate: [],
      new_skill: r.learnedTools.slice(0, 6),
      feature_blueprint: [],
    },
    feature_blueprint: [],
  };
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
    prechecking: false,
    precheck: null,
    analyzing: false,
    evoReport: null,
    evoPrepare: null,
    cherryPickingSkill: null,
    preparing: false,
    approving: false,
    showBlueprint: false,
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
    pluginRegistryLoaded: false,
    pluginRegistrySource: 'local',
    selectedPluginId: null,
  };
}

function riskBadgeStyle(risk: string): string {
  return risk === 'HIGH'
    ? 'color:#ff99aa;border-color:rgba(255,91,118,0.5);background:rgba(255,91,118,0.14)'
    : risk === 'MEDIUM'
      ? 'color:#ffe09c;border-color:rgba(255,188,59,0.5);background:rgba(255,188,59,0.14)'
      : 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)';
}

function tierBadgeStyle(tier: string): string {
  return tier === 'standalone_app'
    ? 'color:#c4b5fd;border-color:rgba(167,139,250,0.55);background:rgba(139,92,246,0.16)'
    : tier === 'multi_file_extract'
      ? 'color:#ffe09c;border-color:rgba(255,188,59,0.5);background:rgba(255,188,59,0.14)'
      : 'color:#7cf3ff;border-color:rgba(72,232,255,0.45);background:rgba(72,232,255,0.12)';
}

function runnableBadgeStyle(status: 'Recorded Only' | 'Ready to Run'): string {
  return status === 'Ready to Run'
    ? 'color:#34f5b5;border-color:rgba(52,245,181,0.5);background:rgba(52,245,181,0.14)'
    : 'color:#ffe09c;border-color:rgba(255,188,59,0.5);background:rgba(255,188,59,0.14)';
}

function renderChipList(items: string[], emptyLabel: string): string {
  if (!items.length) {
    return `<span class="muted-note" style="font-size:11px"> ${esc(emptyLabel)}</span>`;
  }
  return `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:3px">${items
    .map(
      (item) =>
        `<code style="font-size:10.5px;padding:2px 6px;border-radius:6px;background:rgba(72,232,255,0.08);border:1px solid rgba(72,232,255,0.22);color:#d7f9ff">${esc(item)}</code>`,
    )
    .join('')}</div>`;
}

async function fetchAdapterSkills(
  state: SkillPanelState,
  rerender: () => void,
  onNotify: (msg: string, isError?: boolean) => void,
  force = false,
): Promise<void> {
  if (state.adapterLoading) return;
  if (state.adapterLoaded && !force) return;
  state.adapterLoading = true;
  state.adapterError = '';
  rerender();
  try {
    const base = getCompanionSkillsBaseUrl();
    const res = await fetch(`${base}/skills`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { skills?: CompanionAdapterSkill[] };
    state.adapterSkills = Array.isArray(json.skills) ? json.skills : [];
    state.adapterLoaded = true;
    state.adapterStatus = `Connected · ${state.adapterSkills.length} skill(s)`;
  } catch (err) {
    state.adapterLoaded = true;
    state.adapterError =
      err instanceof Error
        ? `companion-win offline (${err.message}). Start server.py on 127.0.0.1:8765.`
        : 'Could not reach companion-win /skills.';
    state.adapterStatus = '';
    onNotify(state.adapterError, true);
  } finally {
    state.adapterLoading = false;
    rerender();
  }
}

async function fetchPluginRegistry(
  state: SkillPanelState,
  rerender: () => void,
  force = false,
): Promise<void> {
  if (state.pluginRegistryLoaded && !force) return;
  state.pluginRegistryLoaded = true;
  try {
    const base = getCompanionSkillsBaseUrl();
    const res = await fetch(`${base}/plugins/registry`);
    if (!res.ok) return;
    const json = (await res.json()) as { skills?: RegisteredSkill[] };
    if (!Array.isArray(json.skills) || json.skills.length === 0) return;
    const byId = new Map<string, RegisteredSkill>();
    for (const s of state.registry) byId.set(s.id, s);
    for (const s of json.skills) byId.set(s.id, s);
    state.registry = Array.from(byId.values());
    state.pluginRegistrySource = 'plugins/skills_registry.json';
    saveSkillsRegistry(state.registry);
    rerender();
  } catch {
    // Keep local registry gracefully when offline
  }
}

export function renderSkillsPanel(
  container: HTMLElement,
  state: SkillPanelState,
  rerender: () => void,
  onNotify: (msg: string, isError?: boolean) => void,
): void {
  if (!state.adapterLoaded && !state.adapterLoading) {
    void fetchAdapterSkills(state, rerender, onNotify);
  }
  if (!state.pluginRegistryLoaded) {
    void fetchPluginRegistry(state, rerender);
  }

  const rep = state.evoReport;
  const prep = state.evoPrepare;
  const summarizeSkill = state.adapterSkills.find((s) => s.name === 'screen_summarize');
  const summarizeEnabled = Boolean(summarizeSkill?.enabled);

  // --- Evolution Result Card ---
  const evoCardHtml = rep
    ? (() => {
        const isTier3 = rep.tier === 'standalone_app';
        const sandboxReady = Boolean(prep && prep.slug === rep.slug && prep.sandbox_passed);
        const blueprintHtml =
          isTier3 && state.showBlueprint
            ? `<div style="margin-top:8px;display:flex;flex-direction:column;gap:6px">
                <div class="muted-note" style="font-size:11px;color:#d8b4fe"><strong>Selective Cherry-Pick Blueprint (${rep.feature_blueprint.length}):</strong></div>
                ${rep.feature_blueprint
                  .map((bp) => {
                    const isHeavy = bp.status === 'heavy_skip';
                    const isBusy = state.cherryPickingSkill === bp.capability;
                    return `<div style="padding:7px 9px;border-radius:8px;background:${
                      isHeavy ? 'rgba(255,91,118,0.08)' : 'rgba(139,92,246,0.10)'
                    };border:1px solid ${
                      isHeavy ? 'rgba(255,91,118,0.34)' : 'rgba(167,139,250,0.32)'
                    };font-size:11px">
                      <div class="row-between" style="gap:6px;flex-wrap:wrap">
                        <strong style="color:#ede9fe">${esc(bp.capability)}</strong>
                        <span class="pill-badge" style="font-size:9.5px;padding:1px 6px;${
                          isHeavy
                            ? 'color:#ff99aa;border-color:rgba(255,91,118,0.5);background:rgba(255,91,118,0.14)'
                            : 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)'
                        }">${isHeavy ? 'Heavy (Skip)' : 'Extractable'}</span>
                      </div>
                      ${bp.target_file ? `<div class="muted-note" style="font-size:10px;margin-top:2px">File: <code>${esc(bp.target_file)}</code></div>` : ''}
                      <div class="muted-note" style="font-size:10.5px;margin-top:2px">${esc(bp.reason || bp.approach)}</div>
                      ${
                        !isHeavy && bp.target_file && rep.source === 'github'
                          ? `<button class="btn primary sk-cherry-btn" data-skill-name="${esc(bp.capability)}" data-target-file="${esc(bp.target_file)}" style="margin-top:5px;padding:3px 9px;font-size:10.5px" ${isBusy ? 'disabled' : ''}>
                               ${isBusy ? 'Extracting + Testing…' : 'Learn This Skill'}
                             </button>`
                          : ''
                      }
                    </div>`;
                  })
                  .join('')}
              </div>`
            : '';

        const cherryApproveHtml =
          isTier3 && prep && prep.sandbox_passed
            ? `<button class="btn primary" id="sk-evo-approve" ${state.approving ? 'disabled' : ''}>
                 ${state.approving ? 'Installing…' : `Approve & Install (${esc(prep.slug)})`}
               </button>`
            : '';

        const sandboxHtml =
          prep && (prep.slug === rep.slug || isTier3)
            ? `<div style="margin-top:6px;padding:8px 10px;border-radius:9px;background:${
                prep.sandbox_passed ? 'rgba(52,245,181,0.09)' : 'rgba(255,91,118,0.11)'
              };border:1px solid ${
                prep.sandbox_passed ? 'rgba(52,245,181,0.35)' : 'rgba(255,91,118,0.4)'
              };font-size:11px">
                <div><strong>10s Sandbox Test (${esc(prep.slug)}): ${prep.sandbox_passed ? 'PASSED' : prep.timed_out ? 'TIMED OUT' : 'FAILED'}</strong> · ${prep.duration_ms} ms · ${esc(prep.generator)}</div>
                ${prep.error ? `<div style="color:#ffb3c0;margin-top:3px">${esc(prep.error)}</div>` : ''}
                ${prep.diff_preview ? `<details style="margin-top:5px"><summary style="cursor:pointer;color:var(--cyan)">Preview Adapter Diff</summary><pre style="max-height:140px;overflow:auto;font-size:10px;margin:4px 0 0;white-space:pre-wrap;color:#dbeafe">${esc(prep.diff_preview)}</pre></details>` : ''}
              </div>`
            : '';

        const actionHtml = isTier3
          ? `<button class="btn" id="sk-evo-blueprint" style="border-color:rgba(167,139,250,0.55);color:#ddd6fe">
               ${state.showBlueprint ? 'Hide Feature Blueprint' : 'View Feature Blueprint'}
             </button>
             ${cherryApproveHtml}`
          : rep.blocked_auto_install
            ? `<span class="muted-note" style="color:#ffb3c0;font-size:11px">Auto-install blocked: ${esc(rep.block_reasons.join(' · '))}</span>`
            : `<button class="btn" id="sk-evo-prepare" ${state.preparing ? 'disabled' : ''}>
                 ${state.preparing ? 'Testing (10s)…' : sandboxReady ? 'Re-run Sandbox Test' : 'Sandbox Test'}
               </button>
               ${
                 sandboxReady
                   ? `<button class="btn primary" id="sk-evo-approve" ${state.approving ? 'disabled' : ''}>
                        ${state.approving ? 'Installing…' : prep?.is_upgrade ? 'Approve & Upgrade' : 'Approve & Install'}
                      </button>`
                   : ''
               }`;

        return `
          <div class="card" id="sk-evo-card" style="border-color:rgba(72,232,255,0.38)">
            <div class="row-between" style="gap:6px;flex-wrap:wrap">
              <span class="card-title">${esc(rep.name)}</span>
              <div style="display:flex;gap:4px;flex-wrap:wrap">
                <span class="pill-badge" style="${tierBadgeStyle(rep.tier)}">${esc(rep.tier_label)} · ${esc(rep.tier.replace(/_/g, ' '))}</span>
                <span class="pill-badge" style="${riskBadgeStyle(rep.risk_level)}">${rep.risk_level} RISK</span>
                <span class="pill-badge" style="${runnableBadgeStyle(rep.runnable_status)}">${esc(rep.runnable_status)}</span>
              </div>
            </div>
            <div class="muted-note" style="color:var(--text);font-size:11.5px">${esc(stripHtml(rep.summary))}</div>
            <div class="muted-note" style="font-size:10.5px">${esc(rep.tier_reason)}</div>
            <div class="row-between muted-note" style="font-size:10.5px;flex-wrap:wrap">
              <span>Category: <strong>${esc(rep.category)}</strong></span>
              <span>Code Files: <strong>${rep.code_file_count}</strong></span>
              <span>Est: <strong>${rep.estimated_install_mb} MB</strong></span>
            </div>
            ${
              rep.blocked_deps.length
                ? `<div class="muted-note" style="color:#ffb3c0;font-size:10.5px">Blocked heavy deps: <code>${esc(rep.blocked_deps.join(', '))}</code></div>`
                : `<div class="muted-note" style="color:var(--emerald);font-size:10.5px">Hardware check OK (lightweight, &lt; 300 MB).</div>`
            }
            <div class="muted-note" style="font-size:10.5px"><strong>Tools (${rep.extracted_tools.length}):</strong>${renderChipList(rep.extracted_tools, 'None detected')}</div>
            <div class="muted-note" style="font-size:10.5px"><strong>Functions (${rep.extracted_functions.length}):</strong>${renderChipList(rep.extracted_functions, 'None detected')}</div>
            <div class="muted-note" style="font-size:10.5px"><strong>Commands (${rep.extracted_commands.length}):</strong>${renderChipList(rep.extracted_commands, 'None detected')}</div>
            <div style="margin-top:4px;padding:7px 9px;border-radius:9px;background:rgba(255,255,255,0.03);font-size:10.5px;display:flex;flex-direction:column;gap:3px">
              <div class="muted-note"><strong>Comparison vs NOVA</strong> (${esc(rep.comparison.engine)})</div>
              <div><strong style="color:#94a3b8">Already Have:</strong> ${esc(rep.comparison.already_have.join('; ') || 'None')}</div>
              <div><strong style="color:#ffe09c">Upgrade Candidate:</strong> ${esc(rep.comparison.upgrade_candidate.join('; ') || 'None')}</div>
              <div><strong style="color:#34f5b5">New Skill:</strong> ${esc(rep.comparison.new_skill.join('; ') || 'None')}</div>
            </div>
            ${sandboxHtml}
            <div class="row" style="margin-top:6px;gap:6px;flex-wrap:wrap">${actionHtml}</div>
            ${blueprintHtml}
          </div>
        `;
      })()
    : '';

  // --- Active Adapter Skills List ---
  const adapterRowsHtml = state.adapterSkills.length
    ? state.adapterSkills
        .map(
          (s) => `
          <div class="part-row" style="cursor:default;align-items:center;gap:8px;padding:8px 10px">
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong style="font-size:12.5px;color:var(--text)">${esc(s.name)}</strong>
                <span class="pill-badge" style="font-size:9.5px;padding:1px 6px;${
                  s.enabled
                    ? 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)'
                    : 'color:#ffb3c0;border-color:rgba(255,91,118,0.45);background:rgba(255,91,118,0.12)'
                }">${s.enabled ? 'ON' : 'OFF'}</span>
              </div>
              <div class="muted-note" style="font-size:10.5px;margin-top:2px">${esc(s.description)}</div>
            </div>
            ${
              s.has_backup
                ? `<button class="btn sk-rollback-btn" data-skill="${esc(s.name)}" style="padding:3px 8px;font-size:10.5px" title="Restore v_prev backup">Rollback</button>`
                : ''
            }
            <label class="nova-switch" title="Toggle ${esc(s.name)}">
              <input type="checkbox" class="sk-adapter-toggle" data-skill="${esc(s.name)}" ${s.enabled ? 'checked' : ''} />
              <span class="nova-switch-track"></span>
            </label>
          </div>
        `,
        )
        .join('')
    : `<div class="muted-note">${state.adapterLoading ? 'Loading…' : 'No adapter skills registered yet.'}</div>`;

  // --- Plugins Registry Inspector ---
  const selectedPlugin = state.registry.find((s) => s.id === state.selectedPluginId) ?? null;
  const selectedPluginHtml = selectedPlugin
    ? (() => {
        const risk = selectedPlugin.risk_level ?? 'LOW';
        const status = getSkillRunnableStatus(selectedPlugin);
        return `
          <div class="card" id="sk-plugin-inspector" style="margin-top:6px;border-color:rgba(72,232,255,0.3)">
            <div class="row-between" style="gap:6px;flex-wrap:wrap">
              <span class="card-title">What NOVA Learned — ${esc(selectedPlugin.name)}</span>
              <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
                <span class="pill-badge" style="${riskBadgeStyle(risk)}">${risk} RISK</span>
                <span class="pill-badge" style="${runnableBadgeStyle(status)}">${esc(status)}</span>
                <button class="btn" id="sk-close-inspector" style="padding:2px 7px;font-size:10.5px">✕</button>
              </div>
            </div>
            ${selectedPlugin.description ? `<div class="muted-note" style="color:var(--text);font-size:11px">${esc(stripHtml(selectedPlugin.description))}</div>` : ''}
            <div class="muted-note" style="font-size:10.5px">Entry: <code>${esc(selectedPlugin.entry_point)}</code> · Category: <strong>${esc(selectedPlugin.category)}</strong></div>
            <div class="muted-note" style="font-size:10.5px"><strong>Tools:</strong>${renderChipList(selectedPlugin.extracted_tools ?? [], 'None recorded')}</div>
            <div class="muted-note" style="font-size:10.5px"><strong>Functions:</strong>${renderChipList(selectedPlugin.extracted_functions ?? [], 'None recorded')}</div>
            <div class="muted-note" style="font-size:10.5px"><strong>Commands:</strong>${renderChipList(selectedPlugin.extracted_commands ?? [], 'None recorded')}</div>
          </div>
        `;
      })()
    : '';

  const registryHtml = state.registry
    .map((s) => {
      const risk = s.risk_level ?? 'LOW';
      const status = getSkillRunnableStatus(s);
      const isSelected = s.id === state.selectedPluginId;
      return `
      <button type="button" class="part-row sk-plugin-row" data-plugin-id="${esc(s.id)}" style="width:100%;text-align:left;cursor:pointer;align-items:center;gap:8px;color:var(--text);font:inherit;${
        isSelected ? 'border-color:rgba(72,232,255,0.65);background:rgba(72,232,255,0.08)' : ''
      }">
        <span class="part-name" style="flex:1;min-width:0" title="${esc(s.entry_point)}">
          <strong>${esc(s.name)}</strong>
          <span class="muted-note" style="display:block;font-size:10.5px">${esc(s.category)} · ${risk} RISK · ${s.protected ? 'CORE' : esc(s.source)}</span>
        </span>
        <span class="pill-badge" style="font-size:9.5px;padding:1px 6px;flex-shrink:0;${runnableBadgeStyle(status)}">${esc(status)}</span>
      </button>
    `;
    })
    .join('');

  const summarizeResultHtml =
    state.summarizeOutput || state.summarizeMeta
      ? `<div id="sk-adapter-result" style="margin-top:6px;padding:9px;border-radius:10px;background:${
          state.summarizeIsError ? 'rgba(255,91,118,0.10)' : 'rgba(52,245,181,0.08)'
        };border:1px solid ${state.summarizeIsError ? 'rgba(255,91,118,0.38)' : 'rgba(52,245,181,0.32)'}">
          ${state.summarizeMeta ? `<div class="muted-note" style="font-size:10.5px;margin-bottom:4px">${esc(state.summarizeMeta)}</div>` : ''}
          <div style="font-size:12px;line-height:1.45;white-space:pre-wrap;color:var(--text)">${esc(state.summarizeOutput)}</div>
        </div>`
      : '';

  const precheckBadgeHtml = state.precheck
    ? state.precheck.ok
      ? (() => {
          const wc = state.precheck.weight_class ?? 'lightweight';
          const style =
            wc === 'heavy'
              ? 'color:#ff99aa;border-color:rgba(255,91,118,0.5);background:rgba(255,91,118,0.14)'
              : wc === 'medium'
                ? 'color:#ffe09c;border-color:rgba(255,188,59,0.5);background:rgba(255,188,59,0.14)'
                : 'color:#34f5b5;border-color:rgba(52,245,181,0.45);background:rgba(52,245,181,0.12)';
          const label = wc === 'heavy' ? 'Heavy' : wc === 'medium' ? 'Medium' : 'Lightweight';
          return `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px">
            <span class="pill-badge" style="font-size:10px;padding:2px 7px;${style}">${label} · ${state.precheck.size_mb ?? 0} MB</span>
            <span class="muted-note" style="font-size:10.5px">${esc(state.precheck.primary_language ?? '')} · ${esc(state.precheck.recommended_mode ?? '')}</span>
          </div>`;
        })()
      : `<div class="muted-note" style="font-size:10.5px;color:#ffe09c;margin-top:3px">${esc(state.precheck.error ?? 'Pre-check unavailable.')}</div>`
    : '';

  container.innerHTML = `
    <div class="card">
      <div class="card-title">Skill Lab — Analyze &amp; Evolve</div>
      <div class="muted-note" style="font-size:11px">Zero-execution scan (150 MB cap, temp auto-cleanup, 10s sandbox gate).</div>
      <label class="field">GitHub Repo URL (or pick a .ZIP)
        <input id="sk-url" type="url" value="${esc(state.urlInput)}" placeholder="https://github.com/owner/repo" />
      </label>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <button class="btn" id="sk-precheck-btn" ${state.prechecking ? 'disabled' : ''}>${state.prechecking ? 'Checking…' : 'Pre-Check'}</button>
        <button class="btn primary" id="sk-analyze-btn" ${state.analyzing ? 'disabled' : ''}>${state.analyzing ? 'Analyzing…' : 'Analyze'}</button>
        <label class="btn" style="cursor:pointer">Upload .ZIP
          <input id="sk-file-zip" type="file" accept=".zip" style="display:none" />
        </label>
      </div>
      ${precheckBadgeHtml}
      ${state.status ? `<div class="muted-note" style="font-size:11px">${esc(state.status)}</div>` : ''}
    </div>
    ${evoCardHtml}

    <div class="card">
      <div class="row-between">
        <span class="card-title">Active Skills (${state.adapterSkills.length})</span>
        <div style="display:flex;gap:5px">
          <button class="btn" id="sk-reindex-btn" style="padding:3px 9px;font-size:10.5px" title="Refresh installed apps &amp; local drives index">Refresh Apps &amp; Files Index</button>
          <button class="btn" id="sk-adapter-refresh" style="padding:3px 9px;font-size:10.5px" ${state.adapterLoading ? 'disabled' : ''}>Refresh</button>
        </div>
      </div>
      ${state.adapterError ? `<div class="muted-note" style="color:#ff99aa;font-size:11px">${esc(state.adapterError)}</div>` : ''}
      <div id="sk-adapter-list" style="display:flex;flex-direction:column;gap:6px;margin-top:4px">${adapterRowsHtml}</div>
    </div>

    <details class="card">
      <summary class="row-between" style="cursor:pointer;list-style:none">
        <span class="card-title">Quick Test: screen_summarize</span>
        <span class="muted-note" style="font-size:10.5px">${summarizeEnabled ? 'Ready' : 'OFF'}</span>
      </summary>
      <label class="field" style="margin-top:6px">Text to summarize
        <textarea id="sk-adapter-text" rows="3" placeholder="Paste screen text or notes…">${esc(state.summarizeInput)}</textarea>
      </label>
      <button class="btn primary" id="sk-adapter-run" ${!summarizeEnabled || state.summarizeRunning ? 'disabled' : ''}>
        ${state.summarizeRunning ? 'Summarizing…' : 'Summarize'}
      </button>
      ${summarizeResultHtml}
    </details>

    <details class="card">
      <summary class="row-between" style="cursor:pointer;list-style:none">
        <span class="card-title">Plugins Registry (${state.registry.length})</span>
        <span class="muted-note" style="font-size:10.5px">${esc(state.pluginRegistrySource)}</span>
      </summary>
      <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px">${registryHtml}</div>
      ${selectedPluginHtml}
    </details>
  `;

  // --- Event wiring ---
  const urlInput = container.querySelector<HTMLInputElement>('#sk-url');
  urlInput?.addEventListener('input', () => {
    state.urlInput = urlInput.value;
  });

  const runBrowserFallback = async (mode: 'url' | 'zip', payload: string | File) => {
    const r = mode === 'url' ? await analyzeGitHubRepo(payload as string) : await analyzeLocalZip(payload as File);
    const evo: EvolutionReport = {
      id: r.id,
      slug: r.id.replace(/-/g, '_'),
      name: r.name,
      source: r.source,
      source_ref: r.sourceRef,
      summary: r.summary,
      category: r.category,
      tier: r.fileCount > 50 ? 'standalone_app' : r.fileCount >= 10 ? 'multi_file_extract' : 'simple_tool',
      tier_label: r.fileCount > 50 ? 'Tier 3' : r.fileCount >= 10 ? 'Tier 2' : 'Tier 1',
      tier_reason: 'Analyzed in browser offline fallback (companion-win unreachable).',
      file_count: r.fileCount,
      code_file_count: r.fileCount,
      estimated_install_mb: r.estimatedDiskMb,
      has_multi_service: false,
      dependencies: r.dependencies,
      blocked_deps: [],
      blocked_auto_install: r.riskLevel === 'HIGH',
      block_reasons: r.riskLevel === 'HIGH' ? ['HIGH risk flags detected'] : [],
      required_env_keys: r.requiredEnvKeys,
      entry_files: r.entryFiles,
      extracted_tools: r.learnedTools,
      extracted_functions: r.learnedFunctions,
      extracted_commands: r.learnedCommands,
      red_flags: r.redFlags,
      risk_level: r.riskLevel,
      runnable_status: 'Recorded Only',
      comparison: {
        used_llm: false,
        engine: 'browser_offline_fallback',
        already_have: [],
        upgrade_candidate: [],
        new_skill: r.learnedTools.slice(0, 6),
        feature_blueprint: [],
      },
      feature_blueprint: [],
    };
    return evo;
  };

  const runPrecheck = async (url: string) => {
    state.prechecking = true;
    rerender();
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/evolution/precheck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ github_url: url }),
      });
      const json = (await res.json().catch(() => ({}))) as EvolutionPrecheck & { detail?: string };
      if (!res.ok) {
        state.precheck = { ok: false, repo_name: '', error: json.detail || `Pre-check HTTP ${res.status}` };
      } else {
        state.precheck = json;
      }
    } catch {
      state.precheck = { ok: false, repo_name: '', error: 'Pre-check unavailable (companion-win offline).' };
    } finally {
      state.prechecking = false;
      rerender();
    }
  };

  container.querySelector('#sk-precheck-btn')?.addEventListener('click', () => {
    const url = (container.querySelector<HTMLInputElement>('#sk-url')?.value ?? '').trim();
    state.urlInput = url;
    if (!url) {
      state.status = 'Paste a GitHub repo URL first.';
      rerender();
      return;
    }
    void runPrecheck(url);
  });

  container.querySelector('#sk-analyze-btn')?.addEventListener('click', async () => {
    const url = (container.querySelector<HTMLInputElement>('#sk-url')?.value ?? '').trim();
    state.urlInput = url;
    if (!url) {
      state.status = 'Paste a GitHub repo URL or upload a .ZIP file.';
      rerender();
      return;
    }
    state.analyzing = true;
    state.evoPrepare = null;
    state.showBlueprint = false;
    state.status = 'Pre-checking weight & running Stage 1 + 2 scan…';
    rerender();
    void runPrecheck(url);
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/evolution/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ github_url: url }),
      });
      const json = (await res.json().catch(() => ({}))) as { detail?: string; report?: EvolutionReport };
      if (!res.ok || !json.report) {
        throw new Error(json.detail || `HTTP ${res.status}`);
      }
      state.evoReport = json.report;
      state.status = `Analyzed ${json.report.name} → ${json.report.tier_label} (${json.report.code_file_count} code files).`;
      void fetchPluginRegistry(state, rerender, true);
      onNotify(state.status, false);
    } catch (err) {
      try {
        state.evoReport = await runBrowserFallback('url', url);
        state.status = `Offline fallback scan done for ${state.evoReport.name}.`;
      } catch (fbErr) {
        state.status = fbErr instanceof Error ? fbErr.message : err instanceof Error ? err.message : 'Analyze failed';
        onNotify(state.status, true);
      }
    } finally {
      state.analyzing = false;
      rerender();
    }
  });

  container.querySelector<HTMLInputElement>('#sk-file-zip')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    state.analyzing = true;
    state.evoPrepare = null;
    state.showBlueprint = false;
    state.status = `Analyzing ${file.name} (Stage 1 + 2, zero execution)…`;
    rerender();
    try {
      const base = getCompanionSkillsBaseUrl();
      const form = new FormData();
      form.append('file', file, file.name);
      const res = await fetch(`${base}/skills/evolution/analyze`, { method: 'POST', body: form });
      const json = (await res.json().catch(() => ({}))) as { detail?: string; report?: EvolutionReport };
      if (!res.ok || !json.report) throw new Error(json.detail || `HTTP ${res.status}`);
      state.evoReport = json.report;
      state.status = `Analyzed ${file.name} → ${json.report.tier_label}.`;
      void fetchPluginRegistry(state, rerender, true);
      onNotify(state.status, false);
    } catch (err) {
      try {
        state.evoReport = await runBrowserFallback('zip', file);
        state.status = `Offline fallback scan done for ${file.name}.`;
      } catch (fbErr) {
        state.status = fbErr instanceof Error ? fbErr.message : err instanceof Error ? err.message : 'ZIP analysis failed';
        onNotify(state.status, true);
      }
    } finally {
      state.analyzing = false;
      rerender();
    }
  });

  container.querySelector('#sk-evo-blueprint')?.addEventListener('click', () => {
    state.showBlueprint = !state.showBlueprint;
    rerender();
  });

  container.querySelectorAll<HTMLButtonElement>('.sk-cherry-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.evoReport || state.evoReport.source !== 'github') return;
      const skillName = btn.dataset.skillName ?? '';
      const targetFile = btn.dataset.targetFile ?? '';
      if (!skillName || !targetFile) return;
      state.cherryPickingSkill = skillName;
      state.status = `Cherry-picking ${skillName} from ${targetFile} & running 10s sandbox…`;
      rerender();
      try {
        const base = getCompanionSkillsBaseUrl();
        const res = await fetch(`${base}/skills/evolution/cherry-pick`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            github_url: state.evoReport.source_ref,
            skill_name: skillName,
            target_file: targetFile,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as EvolutionPrepareResult & { detail?: string };
        if (!res.ok) throw new Error(json.detail || `Cherry-pick HTTP ${res.status}`);
        state.evoPrepare = json;
        state.status = json.sandbox_passed
          ? `Cherry-picked "${skillName}" · Sandbox PASSED (${json.duration_ms} ms) — ready to Approve & Install!`
          : `Cherry-pick sandbox ${json.timed_out ? 'TIMED OUT' : 'FAILED'}: ${json.error ?? 'error'}`;
        onNotify(state.status, !json.sandbox_passed);
      } catch (err) {
        state.status = err instanceof Error ? err.message : 'Cherry-pick failed';
        onNotify(state.status, true);
      } finally {
        state.cherryPickingSkill = null;
        rerender();
      }
    });
  });

  container.querySelector('#sk-evo-prepare')?.addEventListener('click', async () => {
    if (!state.evoReport) return;
    state.preparing = true;
    state.status = 'Generating staged adapter & running 10s sandbox test…';
    rerender();
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/evolution/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.evoReport),
      });
      const json = (await res.json().catch(() => ({}))) as EvolutionPrepareResult & { detail?: string };
      if (!res.ok) throw new Error(json.detail || `HTTP ${res.status}`);
      state.evoPrepare = json;
      state.status = json.sandbox_passed
        ? `Sandbox PASSED in ${json.duration_ms} ms — ready for approval.`
        : `Sandbox ${json.timed_out ? 'TIMED OUT' : 'FAILED'}: ${json.error ?? 'unknown error'}`;
      onNotify(state.status, !json.sandbox_passed);
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'Sandbox test failed';
      onNotify(state.status, true);
    } finally {
      state.preparing = false;
      rerender();
    }
  });

  container.querySelector('#sk-evo-approve')?.addEventListener('click', async () => {
    if (!state.evoReport || !state.evoPrepare?.sandbox_passed) return;
    state.approving = true;
    rerender();
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/evolution/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: state.evoPrepare.slug }),
      });
      const json = (await res.json().catch(() => ({}))) as { detail?: string; backup_created?: boolean; slug?: string };
      if (!res.ok) throw new Error(json.detail || `HTTP ${res.status}`);
      state.evoReport.runnable_status = 'Ready to Run';
      state.evoPrepare = null;
      state.status = `Approved & installed "${json.slug}"${json.backup_created ? ' (v_prev backup saved)' : ''} — Ready to Run!`;
      void fetchAdapterSkills(state, rerender, onNotify, true);
      void fetchPluginRegistry(state, rerender, true);
      onNotify(state.status, false);
    } catch (err) {
      state.status = err instanceof Error ? err.message : 'Approval failed';
      onNotify(state.status, true);
    } finally {
      state.approving = false;
      rerender();
    }
  });

  container.querySelector('#sk-reindex-btn')?.addEventListener('click', async () => {
    try {
      const base = getCompanionSkillsBaseUrl();
      const res = await fetch(`${base}/skills/files/reindex`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.status = 'Background refresh started for installed apps & local file index.';
      onNotify(state.status, false);
    } catch (err) {
      state.status = `Could not start index refresh (${err instanceof Error ? err.message : 'offline'}).`;
      onNotify(state.status, true);
    }
    rerender();
  });

  container.querySelector('#sk-adapter-refresh')?.addEventListener('click', () => {
    void fetchAdapterSkills(state, rerender, onNotify, true);
    void fetchPluginRegistry(state, rerender, true);
  });

  container.querySelectorAll<HTMLInputElement>('.sk-adapter-toggle').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const name = cb.dataset.skill ?? '';
      const desired = cb.checked;
      cb.disabled = true;
      try {
        const base = getCompanionSkillsBaseUrl();
        const res = await fetch(`${base}/skills/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, enabled: desired }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { skill?: CompanionAdapterSkill };
        if (json.skill) {
          state.adapterSkills = state.adapterSkills.map((s) => (s.name === name ? { ...s, ...json.skill! } : s));
        }
        onNotify(`${name} turned ${desired ? 'ON' : 'OFF'}.`, false);
      } catch (err) {
        cb.checked = !desired;
        onNotify(err instanceof Error ? err.message : 'Toggle failed', true);
      }
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('.sk-rollback-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.skill ?? '';
      try {
        const base = getCompanionSkillsBaseUrl();
        const res = await fetch(`${base}/skills/evolution/rollback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        const json = (await res.json().catch(() => ({}))) as { detail?: string; message?: string };
        if (!res.ok) throw new Error(json.detail || `HTTP ${res.status}`);
        state.status = json.message || `Rolled back ${name} to v_prev.`;
        onNotify(state.status, false);
        void fetchAdapterSkills(state, rerender, onNotify, true);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Rollback failed', true);
      }
      rerender();
    });
  });

  const textEl = container.querySelector<HTMLTextAreaElement>('#sk-adapter-text');
  textEl?.addEventListener('input', () => {
    state.summarizeInput = textEl.value;
  });

  container.querySelector('#sk-adapter-run')?.addEventListener('click', async () => {
    const raw = container.querySelector<HTMLTextAreaElement>('#sk-adapter-text')?.value ?? state.summarizeInput;
    state.summarizeInput = raw;
    const text = raw.trim();
    if (!text) {
      state.summarizeIsError = true;
      state.summarizeMeta = 'Input needed';
      state.summarizeOutput = 'Paste some text first.';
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
        result?: { ok?: boolean; used_llm?: boolean; provider?: string; model?: string; summary?: string; error?: string; fallback_excerpt?: string };
      };
      if (!res.ok) throw new Error(json.detail || `HTTP ${res.status}`);
      const result = json.result ?? {};
      if (result.ok && result.summary) {
        state.summarizeIsError = false;
        state.summarizeMeta = `Done via ${result.provider ?? 'LLM'}${result.model ? ` · ${result.model}` : ''}`;
        state.summarizeOutput = result.summary;
      } else {
        state.summarizeIsError = true;
        state.summarizeMeta = result.used_llm ? `${result.provider ?? 'LLM'} error` : 'No LLM API key in companion-win env';
        state.summarizeOutput = `${result.error || result.summary || 'No summary.'}${result.fallback_excerpt ? `\nExcerpt: ${result.fallback_excerpt}` : ''}`;
      }
    } catch (err) {
      state.summarizeIsError = true;
      state.summarizeMeta = 'Request failed';
      state.summarizeOutput = err instanceof Error ? err.message : 'Failed to run skill.';
    } finally {
      state.summarizeRunning = false;
      rerender();
    }
  });

  container.querySelectorAll<HTMLButtonElement>('.sk-plugin-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pluginId ?? null;
      state.selectedPluginId = state.selectedPluginId === id ? null : id;
      rerender();
    });
  });

  container.querySelector('#sk-close-inspector')?.addEventListener('click', () => {
    state.selectedPluginId = null;
    rerender();
  });
}
