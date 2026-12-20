export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

export interface FixProposal {
  explanation: string;
  fixedText: string;
  language: string;
  hasChanges: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Computes a clean line-level Before / After diff using LCS.
 * Pure and dependency-free for instant diff card rendering.
 */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;

  // Guard huge inputs against O(m*n) memory spikes
  if (m * n > 250_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: 'removed', text })),
      ...b.map((text): DiffLine => ({ kind: 'added', text })),
    ];
  }

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i] });
      i++;
    } else {
      out.push({ kind: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ kind: 'removed', text: a[i++] });
  while (j < n) out.push({ kind: 'added', text: b[j++] });
  return out;
}

/**
 * Extracts a concise explanation and fenced fixed code/text block from an LLM reply.
 */
export function parseFixProposal(rawReply: string, originalText: string): FixProposal {
  const cleaned = rawReply.replace(/\[(?:FORM|MOOD|STATE|INTENT)(?::[^\]]*)?\]/gi, '').trim();
  const fenceMatch = cleaned.match(/```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/);
  if (fenceMatch) {
    const language = fenceMatch[1] || 'text';
    const fixedText = fenceMatch[2].replace(/\s+$/, '');
    const explanation = cleaned.replace(fenceMatch[0], '').trim() || 'Applied targeted fix.';
    return {
      explanation,
      fixedText,
      language,
      hasChanges: fixedText.trim() !== originalText.trim(),
    };
  }

  const afterMatch = cleaned.match(/\bAFTER:\s*([\s\S]+)$/i);
  if (afterMatch) {
    const fixedText = afterMatch[1].trim();
    const explanation = cleaned.slice(0, afterMatch.index).trim() || 'Updated text for clarity.';
    return {
      explanation,
      fixedText,
      language: 'text',
      hasChanges: fixedText.trim() !== originalText.trim(),
    };
  }

  return {
    explanation: cleaned || 'No changes suggested.',
    fixedText: originalText,
    language: 'text',
    hasChanges: false,
  };
}

export function buildMistakeFixPrompt(
  input: string,
  mode: 'code' | 'writing',
  storyMode = false,
): string {
  const style = storyMode
    ? 'Explain the mistake like a simple, relatable story (easy Tamil/Tanglish-friendly English).'
    : 'Explain the mistake clearly in 1-2 short plain sentences.';
  if (mode === 'writing') {
    return `${style} Then return the corrected version inside a fenced \`\`\`text block.\n\nOriginal writing:\n${input}`;
  }
  return `${style} Spot any syntax, logic, or performance bugs and return the full fixed code inside a single fenced code block.\n\nOriginal code:\n\`\`\`\n${input}\n\`\`\``;
}

export function renderDiffCardHtml(diffLines: DiffLine[]): string {
  return diffLines
    .map((line) => {
      const prefix = line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ';
      return `<div class="diff-line ${line.kind}">${escapeHtml(prefix + line.text)}</div>`;
    })
    .join('');
}
