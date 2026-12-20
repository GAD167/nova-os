export type SkillCategory =
  | 'coding'
  | '3d_tool'
  | 'vision'
  | 'tts'
  | 'stt'
  | 'video_edit'
  | 'data_tool'
  | 'automation'
  | 'general';

export type RamTier = 'LOW' | 'MEDIUM' | 'HIGH';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface RedFlag {
  severity: RiskLevel;
  pattern: string;
  file: string;
  detail: string;
}

export interface SkillAuditReport {
  id: string;
  name: string;
  source: 'github' | 'zip';
  sourceRef: string;
  summary: string;
  category: SkillCategory;
  fileCount: number;
  totalSizeKb: number;
  estimatedDiskMb: number;
  ramTier: RamTier;
  requiresGpu: boolean;
  offlineCapable: boolean;
  dependencies: string[];
  requiredEnvKeys: string[];
  entryFiles: string[];
  treePreview: string[];
  readmeExcerpt: string;
  redFlags: RedFlag[];
  riskLevel: RiskLevel;
  runtime: 'python' | 'node' | 'hybrid' | 'static';
}

export interface RegisteredSkill {
  id: string;
  name: string;
  category: SkillCategory | string;
  source: 'core' | 'github' | 'zip';
  repoUrl: string | null;
  version: string;
  protected: boolean;
  installed: boolean;
  disk_size_mb: number;
  ram_tier: RamTier;
  requires_gpu: boolean;
  offline_capable: boolean;
  venv_path: string | null;
  entry_point: string;
  capabilities: string[];
  health_status: string;
  risk_level?: RiskLevel;
}

export interface SkillComparison {
  existing: RegisteredSkill | null;
  candidate: SkillAuditReport;
  recommendation: 'INSTALL' | 'SWAP' | 'SKIP' | 'BLOCKED_PROTECTED';
  reason: string;
  estimatedFreedMb: number;
}
