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
    } else if (/(^|\/)pyproject\.toml$/i.test(f.path) && f.content) {
      let inDeps = false;
      for (const line of f.content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (/^\[(project\.optional-dependencies|project|tool\.poetry)\]/.test(trimmed)) {
          inDeps = trimmed === '[project]' || trimmed === '[tool.poetry]';
          continue;
        }
        if (/^\[/.test(trimmed)) {
          inDeps = false;
          continue;
        }
        if (inDeps && trimmed.startsWith('dependencies')) {
          const matches = trimmed.match(/["']([A-Za-z0-9_.-]+)(?:[<>=!~;\[\s"'])/g) ?? [];
          for (const raw of matches) {
            deps.add(raw.replace(/^["']|["'<>=!~;\[\s]$/g, ''));
          }
        }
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
 * Extracts exact tools, functions, and CLI commands statically from scanned files
 * and README code blocks (zero execution).
 */
export function extractLearnedCapabilities(
  files: RawArchiveFile[],
  readme: string,
): {
  tools: string[];
  functions: string[];
  commands: string[];
} {
  const tools = new Set<string>();
  const functions = new Set<string>();
  const commands = new Set<string>();

  const pyRouteRe = /@(?:app|router|bp)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/gi;
  const pyToolDecRe = /@(?:[\w.]*\.)?(?:tool|mcp\.tool|function_tool)\b[^\n]*\n\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  const pyCliDecRe = /@(?:[\w.]*\.)?command\(\s*(?:['"]([^'"]+)['"])?[^\n]*\n\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  const argparseRe = /add_parser\(\s*['"]([^'"]+)['"]/g;
  const pyDefRe = /^(?:[ \t]{0,4})(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(/gm;
  const pyClassRe = /^class\s+([A-Z][A-Za-z0-9_]*)\b/gm;
  const jsExportFnRe = /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm;
  const jsExportArrowRe = /^\s*export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/gm;
  const jsExportClassRe = /^\s*export\s+(?:default\s+)?class\s+([A-Z][A-Za-z0-9_]*)\b/gm;
  const cjsExportsRe = /module\.exports\s*=\s*\{([^}]+)\}/g;

  for (const f of files) {
    if (!f.content) continue;
    if (/(^|\/)package\.json$/i.test(f.path)) {
      try {
        const pkg = JSON.parse(f.content) as {
          scripts?: Record<string, string>;
          bin?: string | Record<string, string>;
          main?: string;
        };
        for (const scriptName of Object.keys(pkg.scripts ?? {})) {
          commands.add(`npm run ${scriptName}`);
        }
        if (typeof pkg.bin === 'string') {
          commands.add(pkg.bin);
        } else if (pkg.bin && typeof pkg.bin === 'object') {
          for (const binName of Object.keys(pkg.bin)) {
            tools.add(`cli:${binName}`);
          }
        }
        if (pkg.main) {
          tools.add(`entry:${pkg.main}`);
        }
      } catch {
        // Ignore malformed package.json
      }
      continue;
    }

    if (/(^|\/)pyproject\.toml$/i.test(f.path)) {
      const sectionRe = /\[(?:project\.scripts|tool\.poetry\.scripts)\]([\s\S]*?)(?:\r?\n\[|$)/gi;
      let sec: RegExpExecArray | null;
      while ((sec = sectionRe.exec(f.content)) !== null) {
        for (const line of sec[1].split(/\r?\n/)) {
          const kv = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*['"]([^'"]+)['"]/);
          if (kv) {
            commands.add(kv[1]);
            tools.add(`cli:${kv[1]}`);
          }
        }
      }
      continue;
    }

    if (/(^|\/)(setup\.py|setup\.cfg)$/i.test(f.path)) {
      const csRe = /([A-Za-z0-9_.-]+)\s*=\s*[A-Za-z0-9_.]+:[A-Za-z0-9_]+/g;
      let m: RegExpExecArray | null;
      while ((m = csRe.exec(f.content)) !== null) {
        commands.add(m[1]);
        tools.add(`cli:${m[1]}`);
      }
      continue;
    }

    if (/(^|\/)makefile$/i.test(f.path)) {
      const tgtRe = /^([a-z][a-z0-9_-]{1,28})\s*:/gm;
      let m: RegExpExecArray | null;
      while ((m = tgtRe.exec(f.content)) !== null) {
        if (!['phony', 'default', 'all'].includes(m[1])) {
          commands.add(`make ${m[1]}`);
        }
      }
      continue;
    }

    if (/(^|\/)dockerfile$/i.test(f.path)) {
      const cmdRe = /^(?:CMD|ENTRYPOINT)\s+(.+)$/gim;
      let m: RegExpExecArray | null;
      while ((m = cmdRe.exec(f.content)) !== null) {
        commands.add(m[1].trim().slice(0, 72));
      }
      continue;
    }

    if (/\.(py)$/i.test(f.path)) {
      let m: RegExpExecArray | null;
      pyRouteRe.lastIndex = 0;
      while ((m = pyRouteRe.exec(f.content)) !== null) {
        tools.add(`${m[1].toUpperCase()} ${m[2]}`);
      }
      pyToolDecRe.lastIndex = 0;
      while ((m = pyToolDecRe.exec(f.content)) !== null) {
        tools.add(`tool:${m[1]}`);
      }
      pyCliDecRe.lastIndex = 0;
      while ((m = pyCliDecRe.exec(f.content)) !== null) {
        commands.add(m[1] || m[2]);
      }
      argparseRe.lastIndex = 0;
      while ((m = argparseRe.exec(f.content)) !== null) {
        commands.add(m[1]);
      }
      pyClassRe.lastIndex = 0;
      while ((m = pyClassRe.exec(f.content)) !== null) {
        tools.add(`class:${m[1]}`);
      }
      pyDefRe.lastIndex = 0;
      while ((m = pyDefRe.exec(f.content)) !== null) {
        const fn = m[1];
        if (!fn.startsWith('_')) functions.add(`${fn}()`);
      }
    } else if (/\.(js|ts|mjs|cjs)$/i.test(f.path)) {
      let m: RegExpExecArray | null;
      jsExportFnRe.lastIndex = 0;
      while ((m = jsExportFnRe.exec(f.content)) !== null) {
        functions.add(`${m[1]}()`);
      }
      jsExportArrowRe.lastIndex = 0;
      while ((m = jsExportArrowRe.exec(f.content)) !== null) {
        functions.add(`${m[1]}()`);
      }
      jsExportClassRe.lastIndex = 0;
      while ((m = jsExportClassRe.exec(f.content)) !== null) {
        tools.add(`class:${m[1]}`);
      }
      cjsExportsRe.lastIndex = 0;
      while ((m = cjsExportsRe.exec(f.content)) !== null) {
        for (const sym of m[1].split(',')) {
          const clean = sym.split(':')[0].trim();
          if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(clean)) functions.add(`${clean}()`);
        }
      }
    }
  }

  // Pull concise runnable CLI commands from README fenced blocks
  const fenceRe = /```(?:bash|sh|shell|powershell|ps1|cmd|console|zsh)?\r?\n([\s\S]*?)```/gi;
  const cmdStartRe =
    /^(?:python3?|py|node|npm|npx|pnpm|yarn|bun|pip3?|poetry|uv|git|ollama|cargo|go|uvicorn|docker|curl|make|streamlit|gradio)\s+\S+/i;
  let fence: RegExpExecArray | null;
  while ((fence = fenceRe.exec(readme)) !== null) {
    for (const rawLine of fence[1].split(/\r?\n/)) {
      const line = rawLine.replace(/^[$>]\s*/, '').trim();
      if (!line || line.startsWith('#') || line.length > 90) continue;
      if (cmdStartRe.test(line)) {
        commands.add(line);
      }
    }
  }

  // If no fenced commands matched, scan short inline CLI examples in README
  if (commands.size === 0) {
    const inlineCmdRe = /`((?:python3?|npm|npx|pip3?|uv|poetry|docker|streamlit|gradio|uvicorn|node)\s+[^`\n]{2,64})`/gi;
    let im: RegExpExecArray | null;
    while ((im = inlineCmdRe.exec(readme)) !== null) {
      commands.add(im[1].trim());
    }
  }

  return {
    tools: Array.from(tools).slice(0, 16),
    functions: Array.from(functions).slice(0, 16),
    commands: Array.from(commands).slice(0, 12),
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
  const learned = extractLearnedCapabilities(files, readme);

  const sanitizedReadme = readme
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const firstParagraph = sanitizedReadme
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/^#+\s*/gm, '').replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim())
    .find((p) => p.length > 20 && !/^https?:\/\//.test(p));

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
    learnedTools: learned.tools,
    learnedFunctions: learned.functions,
    learnedCommands: learned.commands,
    runnableStatus: 'Recorded Only',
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
    /(readme\.md|requirements\.txt|package\.json|pyproject\.toml|setup\.py|setup\.cfg|makefile|dockerfile|\.(py|js|ts|mjs|sh|ps1|bat))$/i;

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

  // Prioritize README, manifests, entry/tool files, AND shallow top-level code files (up to 20 total)
  const priorityRe =
    /(^|\/)(readme\.md|pyproject\.toml|requirements\.txt|package\.json|setup\.py|setup\.cfg|makefile|dockerfile|main\.py|app\.py|index\.(js|ts|mjs)|server\.py|cli\.py|run\.py|start\.py|tools?\.py|skills?\.py|commands?\.py|agent\.py|assistant\.py|actions?\.py|handlers?\.py|routes?\.py|api\.py|core\.py)$/i;
  const shallowCodeRe = /^([^/]+\/)?[^/]+\.(py|js|ts|mjs)$/i;
  const skipCodeRe = /(^|\/)(test_|.*_test\.|.*\.test\.|.*\.spec\.|node_modules|venv|\.venv|dist|build)/i;

  const pickedPaths = new Set<string>();
  const targetFiles: RawArchiveFile[] = [];
  for (const f of files) {
    if (priorityRe.test(f.path) && !pickedPaths.has(f.path)) {
      pickedPaths.add(f.path);
      targetFiles.push(f);
      if (targetFiles.length >= 20) break;
    }
  }
  if (targetFiles.length < 20) {
    for (const f of files) {
      if (
        shallowCodeRe.test(f.path) &&
        !skipCodeRe.test(f.path) &&
        !pickedPaths.has(f.path)
      ) {
        pickedPaths.add(f.path);
        targetFiles.push(f);
        if (targetFiles.length >= 20) break;
      }
    }
  }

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
