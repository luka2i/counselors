import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { MAX_SLUG_LENGTH, RUN_MARKER } from '../constants.js';

export function promptDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function secondsTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, MAX_SLUG_LENGTH)
      .replace(/^-|-$/g, '') || 'untitled'
  );
}

/**
 * Generate a timestamped slug from prompt text.
 * Format: {seconds}-{slug}
 */
export function generateSlug(text: string): string {
  return `${secondsTimestamp()}-${slugify(text)}`;
}

/**
 * Generate a timestamped slug from a file path.
 * Uses the parent directory name if available, otherwise the filename.
 */
export function generateSlugFromFile(filePath: string): string {
  const dir = dirname(filePath);
  const dirName = basename(dir);
  // If parent dir has a meaningful name (not . or empty), use it
  if (dirName && dirName !== '.' && dirName !== '..') {
    return `${secondsTimestamp()}-${slugify(dirName)}`;
  }
  return `${secondsTimestamp()}-${slugify(basename(filePath, '.md'))}`;
}

// Only mark directories created by this call. A user-supplied prompt
// inside an existing directory must never make it eligible for cleanup.
export function resolveOutputDir(baseDir: string, slug: string): string {
  mkdirSync(baseDir, { recursive: true });
  let outputDir = resolve(baseDir, slug);
  try {
    mkdirSync(outputDir, { mode: 0o700 });
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    outputDir = mkdtempSync(`${outputDir}-`);
  }
  writeFileSync(join(outputDir, RUN_MARKER), basename(outputDir), {
    flag: 'wx',
    mode: 0o600,
  });
  return outputDir;
}

/**
 * Build the standard prompt template wrapping user's inline prompt.
 */
export function buildPrompt(question: string, context?: string): string {
  const parts: string[] = [
    '# Second Opinion Request',
    '',
    '## Question',
    question,
    '',
  ];

  if (context) {
    parts.push('## Context', '', context, '');
  }

  parts.push(
    '## Instructions',
    'You are providing an independent second opinion. Be critical and thorough.',
    '- Analyze the question in the context provided',
    '- Identify risks, tradeoffs, and blind spots',
    '- Suggest alternatives if you see better approaches',
    "- Be direct and opinionated — don't hedge",
    '- Structure your response with clear headings',
    '- Keep your response focused and actionable',
    '',
  );

  return parts.join('\n');
}
