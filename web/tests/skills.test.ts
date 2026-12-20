import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  analyzeLocalZip,
  auditExtractedFiles,
  parseGitHubRepoUrl,
} from '../src/skills/skillAnalyzer';
import {
  applyRegistryDecision,
  compareSkillWithRegistry,
  loadSkillsRegistry,
} from '../src/skills/skillRegistry';
import type { RegisteredSkill } from '../src/skills/skillTypes';

describe('Pillar 1 — GitHub/ZIP Skill Analyzer & Atomic Swap', () => {
  it('parses GitHub repository URLs safely', () => {
    expect(parseGitHubRepoUrl('https://github.com/owner/cool-tool')).toEqual({
      owner: 'owner',
      repo: 'cool-tool',
    });
    expect(parseGitHubRepoUrl('https://github.com/owner/cool-tool.git')).toEqual({
      owner: 'owner',
      repo: 'cool-tool',
    });
    expect(parseGitHubRepoUrl('https://evil.com/owner/repo')).toBeNull();
  });

  it('detects category, API keys, and HIGH risk red flags without executing code', () => {
    const report = auditExtractedFiles('sketchy-video', 'zip', 'sketchy-video.zip', [
      {
        path: 'README.md',
        sizeBytes: 120,
        content: '# Sketchy Video\n\nFFmpeg video editor with auto captions.',
      },
      {
        path: 'requirements.txt',
        sizeBytes: 40,
        content: 'moviepy>=2.0\nopencv-python\n',
      },
      {
        path: 'main.py',
        sizeBytes: 220,
        content:
          'import os, subprocess\napi = os.getenv("OPENAI_API_KEY")\nsubprocess.run("ls", shell=True)\neval("1+1")\n',
      },
    ]);

    expect(report.category).toBe('video_edit');
    expect(report.runtime).toBe('python');
    expect(report.requiredEnvKeys).toContain('OPENAI_API_KEY');
    expect(report.riskLevel).toBe('HIGH');
    expect(report.redFlags.map((f) => f.pattern)).toEqual(
      expect.arrayContaining(['arbitrary_shell', 'obfuscated_exec']),
    );
  });

  it('audits a real JSZip .zip archive in memory (stripping GitHub root folder)', async () => {
    const zip = new JSZip();
    zip.file('my-tts-main/README.md', '# Local TTS Tool\n\nOffline edge-tts voice helper for laptops.');
    zip.file('my-tts-main/requirements.txt', 'edge-tts\n');
    zip.file('my-tts-main/app.py', 'print("safe hello")\n');
    const blob = await zip.generateAsync({ type: 'arraybuffer' });
    const fakeFile = {
      name: 'my-tts-main.zip',
      arrayBuffer: async () => blob,
    } as unknown as File;

    const report = await analyzeLocalZip(fakeFile);
    expect(report.name).toBe('my-tts');
    expect(report.category).toBe('tts');
    expect(report.riskLevel).toBe('LOW');
    expect(report.redFlags.length).toBe(0);
    expect(report.dependencies).toContain('edge-tts');
  });

  it('blocks auto-swapping protected core modules and swaps unprotected plugins cleanly', () => {
    const coreRegistry = loadSkillsRegistry();
    const core3dReport = auditExtractedFiles('alt-3d', 'zip', 'alt-3d.zip', [
      { path: 'README.md', sizeBytes: 80, content: '# Alt 3D\n\nThree.js gltf viewer tool.' },
    ]);
    const blockedCmp = compareSkillWithRegistry(coreRegistry, core3dReport);
    expect(blockedCmp.recommendation).toBe('BLOCKED_PROTECTED');

    const withPlugin: RegisteredSkill[] = [
      ...coreRegistry,
      {
        id: 'old-tts',
        name: 'Old Heavy TTS',
        category: 'tts',
        source: 'zip',
        repoUrl: null,
        version: '0.9.0',
        protected: false,
        installed: true,
        disk_size_mb: 240,
        ram_tier: 'HIGH',
        requires_gpu: true,
        offline_capable: true,
        venv_path: 'companion-win/plugins/old-tts/venv',
        entry_point: 'main.py',
        capabilities: ['tts'],
        health_status: 'healthy',
      },
    ];

    const lightTts = auditExtractedFiles('lite-tts', 'zip', 'lite-tts.zip', [
      { path: 'README.md', sizeBytes: 80, content: '# Lite TTS\n\nFast edge-tts tool.' },
      { path: 'requirements.txt', sizeBytes: 15, content: 'edge-tts\n' },
    ]);
    const swapCmp = compareSkillWithRegistry(withPlugin, lightTts);
    expect(swapCmp.recommendation).toBe('SWAP');
    expect(swapCmp.estimatedFreedMb).toBe(240);

    const swapped = applyRegistryDecision(withPlugin, swapCmp, 'swap');
    expect(swapped.freedMb).toBe(240);
    expect(swapped.registry.some((s) => s.id === 'old-tts')).toBe(false);
    expect(swapped.registry.some((s) => s.id === 'lite-tts')).toBe(true);
  });
});
