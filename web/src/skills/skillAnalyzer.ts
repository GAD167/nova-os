import JSZip from 'jszip';
import type {
  RamTier,
  RedFlag,
  RiskLevel,
  SkillAuditReport,
  SkillCategory,
} from './skillTypes';

export interface RawArchiveFile {
  path: string;
  sizeBytes: number;
  content?: string;
}

const RISK_RULES: ReadonlyArray<{
  severity: RiskLevel;
  pattern: string;
  re: RegExp;
  detail: string;
}> = [
  {
    severity: 'HIGH',
    pattern: 'arbitrary_shell',
    re: /(subprocess\.(?:Popen|run|call)\([^)]*shell\s*=\s*True|os\.system\(|child_process\.(?:exec|execSync)\()/i,
    detail: 'Executes arbitrary shell commands.',
  },
  {
    severity: 'HIGH',
    pattern: 'obfuscated_exec',
    re: /(\beval\s*\(|\bexec\s*\(|base64\.b64decode\(|atob\s*\()/i,
    detail: 'Dynamic code execution or base64 decoding detected.',
  },
  {
    severity: 'HIGH',
    pattern: 'file_deletion',
    re: /(shutil\.rmtree\(|os\.remove\(|rm\s+-rf|fs\.rmSync\(|unlinkSync\()/i,
    detail: 'Contains recursive or direct file deletion calls.',
  },
  {
    severity: 'MEDIUM',
    pattern: 'network_exfil',
    re: /(discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot|pastebin\.com|ngrok\.io)/i,
    detail: 'References external webhook or tunneling endpoints.',
  },
  {
    severity: 'LOW',
    pattern: 'raw_network',
    re: /(requests\.post\(|httpx\.post\(|fetch\()/i,
    detail: 'Makes outbound HTTP POST requests.',
  },
];

const ENV_KEY_RE =
  /(?:os\.(?:getenv|environ\.get)\(\s*['"]([A-Z0-9_]{4,})['"]|process\.env\.([A-Z0-9_]{4,}))/g;

function normalizeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'nova-skill'
  );
}

export function classifySkillCategory(text: string): SkillCategory {
  const t = text.toLowerCase();
  if (/(three\.js|blender|gltf|glb|3d model|mesh|obj|stl|cad)/.test(t)) return '3d_tool';
  if (/(ffmpeg|moviepy|video edit|subtitle|reel|trim clip|caption)/.test(t)) return 'video_edit';
  if (/(edge-tts|piper|coqui|text-to-speech|tts|voice synth)/.test(t)) return 'tts';
  if (/(faster-whisper|whisper|speech-to-text|stt|transcrib)/.test(t)) return 'stt';
  if (/(opencv|rembg|ocr|yolo|mediapipe|computer vision|object detect|vision)/.test(t)) return 'vision';
  if (/(pandas|numpy|csv|excel|sqlite|matplotlib|analytics|data frame)/.test(t)) return 'data_tool';
  if (/(eslint|pytest|linter|formatter|refactor|ast|debug|code review|coding)/.test(t)) return 'coding';
  if (/(selenium|playwright|pyautogui|automate|cron|workflow|scrape)/.test(t)) return 'automation';
  return 'general';
}

export function parseDependencies(files: RawArchiveFile[]): {
  deps: string[];
  runtime: SkillAuditReport['runtime'];
} {
  const hasPy = files.some((f) => /(^|\/)(requirements\.txt|pyproject\.toml)$/i.test(f.path));
  const hasNode = files.some((f) => /(^|\/)package\.json$/i.test(f.path));
  const deps = new Set<string>();

  for (const f of files) {
    if (/(^|\/)requirements\.txt$/i.test(f.path) && f.content) {
      for (const line of f.content.split(/\r?\n/)) {
        const clean = line.split('#')[0].trim();
        if (!clean || clean.startsWith('-')) continue;
        deps.add(clean.split(/[<>=!~;\[]/)[0].trim());
      }
    } else if (/(^|\/)package\.json$/i.test(f.path) && f.content) {
      try {
        const pkg = JSON.parse(f.content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        for (const name of Object.keys(pkg.dependencies ?? {})) deps.add(name);
        for (const name of Object.keys(pkg.devDependencies ?? {})) deps.add(name);
      } catch {
        // Ignore malformed package.json during read-only audit
      }
    }
  }

  const runtime: SkillAuditReport['runtime'] =
    hasPy && hasNode ? 'hybrid' : hasPy ? 'python' : hasNode ? 'node' : 'static';
  return { deps: Array.from(deps).slice(0, 40), runtime };
}

function estimateFootprint(deps: string[], totalSizeKb: number): {
  diskMb: number;
  ramTier: RamTier;
  requiresGpu: boolean;
  offlineCapable: boolean;
} {
  const joined = deps.join(' ').toLowerCase();
  const heavyMl = /(torch|tensorflow|jax|transformers|diffusers|cuda|onnxruntime-gpu|faster-whisper)/.test(joined);
  const medium = /(opencv|rembg|moviepy|pillow|scipy|pandas|playwright|three|mediapipe)/.test(joined);

  let diskMb = Math.max(0.5, totalSizeKb / 1024 + deps.length * 1.4);
  if (heavyMl) diskMb += 650;
  else if (medium) diskMb += 140;
  else if (deps.length > 0) diskMb += 25;

  const ramTier: RamTier = heavyMl ? 'HIGH' : medium ? 'MEDIUM' : 'LOW';
  const requiresGpu = /(cuda|tensorrt|diffusers|vllm)/.test(joined);
  const offlineCapable = !/(openai|anthropic|groq|elevenlabs|serpapi|twilio|stripe)/.test(joined);

  return {
    diskMb: Number(diskMb.toFixed(1)),
    ramTier,
    requiresGpu,
    offlineCapable,
  };
}

/**
 * Pure read-only static analyzer shared by both GitHub API and local .ZIP archives.
 * Never executes any code.
 */
export function auditExtractedFiles(
  name: string,
  source: 'github' | 'zip',
  sourceRef: string,
  files: RawArchiveFile[],
): SkillAuditReport {
  const readmeFile = files.find((f) => /(^|\/)readme\.md$/i.test(f.path));
  const readme = readmeFile?.content ?? '';
  const { deps, runtime } = parseDependencies(files);
  const totalSizeKb = Math.round(files.reduce((sum, f) => sum + f.sizeBytes, 0) / 1024);

  const entryFiles = files
    .map((f) => f.path)
    .filter((p) =>
      /(^|\/)(main|app|index|server|cli|skill|run)\.(py|ts|js|mjs)$/i.test(p),
    )
    .slice(0, 8);

  const redFlags: RedFlag[] = [];
  const envKeys = new Set<string>();
  const seenFlagKeys = new Set<string>();

  for (const f of files) {
    if (!f.content) continue;
    if (!/\.(py|js|ts|mjs|cjs|sh|ps1|bat|env|example|md)$/i.test(f.path)) continue;

    ENV_KEY_RE.lastIndex = 0;
    let envMatch: RegExpExecArray | null;
    while ((envMatch = ENV_KEY_RE.exec(f.content)) !== null) {
      const key = envMatch[1] || envMatch[2];
      if (key) envKeys.add(key);
    }

    if (/\.(md|example)$/i.test(f.path)) continue;

    for (const rule of RISK_RULES) {
      if (rule.re.test(f.content)) {
        const dedupeKey = `${rule.pattern}:${f.path}`;
        if (!seenFlagKeys.has(dedupeKey)) {
          seenFlagKeys.add(dedupeKey);
          redFlags.push({
            severity: rule.severity,
            pattern: rule.pattern,
            file: f.path,
            detail: rule.detail,
          });
        }
      }
    }
  }

  const hasHigh = redFlags.some((r) => r.severity === 'HIGH');
  const hasMedium = redFlags.some((r) => r.severity === 'MEDIUM');
  const riskLevel: RiskLevel = hasHigh ? 'HIGH' : hasMedium ? 'MEDIUM' : 'LOW';

  const combinedText = `${name} ${readme.slice(0, 1200)} ${deps.join(' ')} ${files.map((f) => f.path).slice(0, 40).join(' ')}`;
  const category = classifySkillCategory(combinedText);
  const { diskMb, ramTier, requiresGpu, offlineCapable } = estimateFootprint(deps, totalSizeKb);

  const firstParagraph = readme
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/^#+\s*/gm, '').replace(/[`*_]/g, '').trim())
    .find((p) => p.length > 20);

  return {
    id: normalizeSlug(name),
    name,
    source,
    sourceRef,
    summary:
      firstParagraph?.slice(0, 220) ||
      `${runtime.toUpperCase()} package containing ${files.length} files (${deps.length} declared dependencies).`,
    category,
    fileCount: files.length,
    totalSizeKb,
    estimatedDiskMb: diskMb,
    ramTier,
    requiresGpu,
    offlineCapable,
    dependencies: deps,
    requiredEnvKeys: Array.from(envKeys).slice(0, 12),
    entryFiles,
    treePreview: files.map((f) => f.path).slice(0, 24),
    readmeExcerpt: readme.slice(0, 500),
    redFlags: redFlags.slice(0, 15),
    riskLevel,
    runtime,
  };
}

/**
 * Browser-only read-only analyzer for local .ZIP archives downloaded from GitHub (JSZip).
 */
export async function analyzeLocalZip(file: File): Promise<SkillAuditReport> {
  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);

  const files: RawArchiveFile[] = [];
  const entries = Object.values(zip.files).filter((e) => !e.dir);

  // Strip common GitHub top-level folder prefix (e.g. "repo-main/")
  const firstParts = entries.map((e) => e.name.split('/')[0]);
  const sharedRoot =
    firstParts.length > 0 && firstParts.every((p) => p === firstParts[0])
      ? `${firstParts[0]}/`
      : '';

  const inspectTextRe =
    /(readme\.md|requirements\.txt|package\.json|pyproject\.toml|\.(py|js|ts|mjs|sh|ps1|bat))$/i;

  for (const entry of entries.slice(0, 250)) {
    const cleanPath = sharedRoot && entry.name.startsWith(sharedRoot)
      ? entry.name.slice(sharedRoot.length)
      : entry.name;
    if (!cleanPath || /(^|\/)(node_modules|\.git|__pycache__|venv)\//.test(cleanPath)) continue;

    let content: string | undefined;
    const rawData = entry as unknown as { _data?: { uncompressedSize?: number } };
    const sizeBytes = rawData._data?.uncompressedSize ?? 0;

    if (inspectTextRe.test(cleanPath) && sizeBytes <= 180_000) {
      try {
        content = await entry.async('string');
      } catch {
        content = undefined;
      }
    }
    files.push({
      path: cleanPath,
      sizeBytes: content ? Math.max(sizeBytes, content.length) : sizeBytes,
      content,
    });
  }

  const repoName = file.name.replace(/\.zip$/i, '').replace(/-(main|master)$/i, '');
  return auditExtractedFiles(repoName, 'zip', file.name, files);
}

/**
 * Parses a GitHub repository URL into owner/repo.
 */
export function parseGitHubRepoUrl(url: string): { owner: string; repo: string } | null {
  const match = url
    .trim()
    .match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git|\/|$)/i);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

/**
 * Browser-only read-only analyzer using the public GitHub REST API (zero execution).
 */
export async function analyzeGitHubRepo(repoUrl: string): Promise<SkillAuditReport> {
  const parsed = parseGitHubRepoUrl(repoUrl);
  if (!parsed) {
    throw new Error('Enter a valid GitHub repository URL (e.g., https://github.com/owner/repo).');
  }

  const metaRes = await fetch(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!metaRes.ok) {
    throw new Error(`GitHub API HTTP ${metaRes.status}: could not fetch ${parsed.owner}/${parsed.repo}`);
  }
  const meta = (await metaRes.json()) as {
    name: string;
    description?: string;
    default_branch?: string;
    size?: number;
  };
  const branch = meta.default_branch ?? 'main';

  const treeRes = await fetch(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${branch}?recursive=1`,
    { headers: { Accept: 'application/vnd.github+json' } },
  );
  const treeJson = treeRes.ok
    ? ((await treeRes.json()) as { tree?: Array<{ path: string; type: string; size?: number }> })
    : { tree: [] };

  const blobs = (treeJson.tree ?? []).filter((t) => t.type === 'blob').slice(0, 200);
  const files: RawArchiveFile[] = blobs.map((b) => ({
    path: b.path,
    sizeBytes: b.size ?? 0,
  }));

  // Read only key manifest/README/entry files for zero-execution audit
  const targetFiles = files.filter((f) =>
    /(^|\/)(readme\.md|requirements\.txt|package\.json|main\.py|app\.py|index\.(js|ts)|server\.py)$/i.test(
      f.path,
    ),
  ).slice(0, 8);

  await Promise.all(
    targetFiles.map(async (f) => {
      try {
        const rawRes = await fetch(
          `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${branch}/${f.path}`,
        );
        if (rawRes.ok) {
          const text = await rawRes.text();
          f.content = text.slice(0, 120_000);
          f.sizeBytes = Math.max(f.sizeBytes, text.length);
        }
      } catch {
        // Skip unreadable optional file
      }
    }),
  );

  const report = auditExtractedFiles(meta.name || parsed.repo, 'github', repoUrl.trim(), files);
  if (meta.description && report.summary.startsWith(report.runtime.toUpperCase())) {
    report.summary = meta.description.slice(0, 220);
  }
  return report;
}
