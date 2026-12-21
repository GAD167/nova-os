import type { RegisteredSkill, SkillAuditReport, SkillComparison } from './skillTypes';

const REGISTRY_KEY = 'nova_os_skills_registry_v1';

const CORE_SEED_SKILLS: RegisteredSkill[] = [
  {
    id: 'core-hologram',
    name: 'AETHER-FLUX GLSL Hologram',
    category: '3d_tool',
    source: 'core',
    repoUrl: null,
    version: '1.0.0',
    protected: true,
    installed: true,
    disk_size_mb: 0.6,
    ram_tier: 'LOW',
    requires_gpu: false,
    offline_capable: true,
    venv_path: null,
    entry_point: 'web/src/hologram/aetherFlux.ts',
    capabilities: ['3d-hologram', '7-morph-forms', 'fft-reactive'],
    health_status: 'healthy',
    risk_level: 'LOW',
  },
  {
    id: 'core-clap-dsp',
    name: 'Clap-to-Wake DSP Engine',
    category: 'wake',
    source: 'core',
    repoUrl: null,
    version: '1.0.0',
    protected: true,
    installed: true,
    disk_size_mb: 0.1,
    ram_tier: 'LOW',
    requires_gpu: false,
    offline_capable: true,
    venv_path: null,
    entry_point: 'web/src/audio/clapWorklet.ts',
    capabilities: ['double-clap-wake', 'room-calibration'],
    health_status: 'healthy',
    risk_level: 'LOW',
  },
  {
    id: 'core-audio-fsm',
    name: 'NovaStateMachine Audio FSM',
    category: 'core_runtime',
    source: 'core',
    repoUrl: null,
    version: '1.0.0',
    protected: true,
    installed: true,
    disk_size_mb: 0.1,
    ram_tier: 'LOW',
    requires_gpu: false,
    offline_capable: true,
    venv_path: null,
    entry_point: 'web/src/audio/stateMachine.ts',
    capabilities: ['audio-orchestration', 'echo-cooldown'],
    health_status: 'healthy',
    risk_level: 'LOW',
  },
  {
    id: 'core-nvidia-proxy',
    name: 'LLM Proxy & Action Router',
    category: 'brain_proxy',
    source: 'core',
    repoUrl: null,
    version: '1.0.0',
    protected: true,
    installed: false,
    disk_size_mb: 0.2,
    ram_tier: 'LOW',
    requires_gpu: false,
    offline_capable: false,
    venv_path: null,
    entry_point: 'companion-win/server.py',
    capabilities: ['cors-proxy', 'action-router', 'confirm-gate'],
    health_status: 'planned_phase_2',
    risk_level: 'LOW',
  },
];

export function loadSkillsRegistry(): RegisteredSkill[] {
  try {
    const raw = localStorage.getItem(REGISTRY_KEY);
    if (!raw) return structuredClone(CORE_SEED_SKILLS);
    const parsed = JSON.parse(raw) as RegisteredSkill[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return structuredClone(CORE_SEED_SKILLS);
    }
    // Always preserve protected core modules
    const byId = new Map(parsed.map((s) => [s.id, s]));
    for (const core of CORE_SEED_SKILLS) {
      if (!byId.has(core.id)) {
        parsed.unshift(structuredClone(core));
      } else {
        byId.get(core.id)!.protected = true;
      }
    }
    return parsed;
  } catch {
    return structuredClone(CORE_SEED_SKILLS);
  }
}

export function saveSkillsRegistry(skills: RegisteredSkill[]): void {
  try {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(skills));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Compares a newly audited GitHub/ZIP candidate against any installed skill
 * in the same capability category and generates a clear recommendation.
 */
export function compareSkillWithRegistry(
  registry: RegisteredSkill[],
  candidate: SkillAuditReport,
): SkillComparison {
  const existing =
    registry.find((s) => s.installed && s.category === candidate.category) ?? null;

  if (!existing) {
    if (candidate.riskLevel === 'HIGH') {
      return {
        existing: null,
        candidate,
        recommendation: 'SKIP',
        reason: `HIGH security risk (${candidate.redFlags.filter((r) => r.severity === 'HIGH').length} red flag(s)). Review source manually before installing.`,
        estimatedFreedMb: 0,
      };
    }
    return {
      existing: null,
      candidate,
      recommendation: 'INSTALL',
      reason: `No installed plugin in category "${candidate.category}". Safe to install into an isolated environment.`,
      estimatedFreedMb: 0,
    };
  }

  if (existing.protected) {
    return {
      existing,
      candidate,
      recommendation: 'BLOCKED_PROTECTED',
      reason: `"${existing.name}" is a protected core NOVA module and can never be auto-swapped. Use Keep Both only if you want an extra sidecar tool.`,
      estimatedFreedMb: 0,
    };
  }

  if (candidate.riskLevel === 'HIGH') {
    return {
      existing,
      candidate,
      recommendation: 'SKIP',
      reason: `Candidate triggered HIGH risk red flags while "${existing.name}" is already working safely. Skip installation.`,
      estimatedFreedMb: 0,
    };
  }

  if (candidate.requiresGpu && !existing.requires_gpu) {
    return {
      existing,
      candidate,
      recommendation: 'SKIP',
      reason: `Candidate requires GPU acceleration while existing "${existing.name}" runs lighter on CPU. Skip unless you have a CUDA GPU.`,
      estimatedFreedMb: 0,
    };
  }

  if (candidate.estimatedDiskMb < existing.disk_size_mb * 0.85 || (candidate.offlineCapable && !existing.offline_capable)) {
    return {
      existing,
      candidate,
      recommendation: 'SWAP',
      reason: `Candidate is lighter or better suited for offline laptop use than "${existing.name}". Safe atomic swap recommended.`,
      estimatedFreedMb: Number(Math.max(0, existing.disk_size_mb).toFixed(1)),
    };
  }

  return {
    existing,
    candidate,
    recommendation: 'SWAP',
    reason: `Duplicate category "${candidate.category}". Swap to save ~${existing.disk_size_mb.toFixed(1)} MB, or Keep Both if you need both tools.`,
    estimatedFreedMb: Number(Math.max(0, existing.disk_size_mb).toFixed(1)),
  };
}

export function getSkillRunnableStatus(skill: RegisteredSkill): 'Recorded Only' | 'Ready to Run' {
  if (skill.runnable_status) return skill.runnable_status;
  if (skill.installed && skill.health_status === 'healthy') return 'Ready to Run';
  return 'Recorded Only';
}

export function auditToRegisteredSkill(
  report: SkillAuditReport,
  status = 'staged_browser_audit',
): RegisteredSkill {
  const combinedCaps = Array.from(
    new Set([report.category, report.runtime, ...report.learnedTools.slice(0, 6)]),
  );
  return {
    id: report.id,
    name: report.name,
    description: report.summary,
    category: report.category,
    source: report.source,
    repoUrl: report.source === 'github' ? report.sourceRef : null,
    version: '0.1.0',
    protected: false,
    installed: false,
    disk_size_mb: report.estimatedDiskMb,
    ram_tier: report.ramTier,
    requires_gpu: report.requiresGpu,
    offline_capable: report.offlineCapable,
    venv_path: report.runtime === 'python' || report.runtime === 'hybrid'
      ? `companion-win/plugins/${report.id}/venv`
      : null,
    entry_point: report.entryFiles[0] ?? 'README.md',
    capabilities: combinedCaps,
    health_status: status,
    risk_level: report.riskLevel,
    extracted_tools: report.learnedTools,
    extracted_functions: report.learnedFunctions,
    extracted_commands: report.learnedCommands,
    runnable_status: report.runnableStatus,
  };
}

export function applyRegistryDecision(
  registry: RegisteredSkill[],
  comparison: SkillComparison,
  decision: 'swap' | 'keep_both' | 'cancel',
): { registry: RegisteredSkill[]; message: string; freedMb: number } {
  if (decision === 'cancel') {
    return { registry, message: 'Cancelled — existing skills untouched.', freedMb: 0 };
  }

  const next = registry.filter((s) => s.id !== comparison.candidate.id);
  const newEntry = auditToRegisteredSkill(comparison.candidate);

  if (decision === 'swap' && comparison.existing && !comparison.existing.protected) {
    const freedMb = comparison.existing.disk_size_mb;
    const withoutOld = next.filter((s) => s.id !== comparison.existing!.id);
    withoutOld.push(newEntry);
    saveSkillsRegistry(withoutOld);
    return {
      registry: withoutOld,
      message: `Swapped "${comparison.existing.name}" → "${newEntry.name}" (would free ~${freedMb.toFixed(1)} MB on companion-win atomic swap).`,
      freedMb,
    };
  }

  next.push(newEntry);
  saveSkillsRegistry(next);
  return {
    registry: next,
    message: `Recorded "${newEntry.name}" alongside existing skills (ready for companion-win isolated venv install).`,
    freedMb: 0,
  };
}
