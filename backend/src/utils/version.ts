import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export interface AppVersionInfo {
  version: string;
  commit: string;
  branch: string;
  repoRoot: string;
  isGitRepo: boolean;
}

/**
 * Resolve the FeishuSaver repository root directory regardless of whether
 * the process starts from repo root or `backend/`.
 */
export function getRepoRoot(): string {
  const candidates = [
    process.cwd(),
    path.resolve(process.cwd(), '..'),
    path.resolve(__dirname, '..', '..', '..'),
    path.resolve(__dirname, '..', '..'),
  ];
  for (const dir of candidates) {
    const rootPkg = path.join(dir, 'package.json');
    const backendPkg = path.join(dir, 'backend', 'package.json');
    if (fs.existsSync(rootPkg) && fs.existsSync(backendPkg)) {
      return dir;
    }
  }
  return process.cwd();
}

export function readLocalVersion(repoRoot = getRepoRoot()): string {
  const candidates = [
    path.join(repoRoot, 'package.json'),
    path.join(repoRoot, 'backend', 'package.json'),
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (parsed?.version) {
          return String(parsed.version).trim().replace(/^v/i, '');
        }
      }
    } catch (_) {}
  }
  return '1.0.0';
}

function tryGitSync(repoRoot: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) {
    return '';
  }
}

export function getAppVersionInfo(repoRoot = getRepoRoot()): AppVersionInfo {
  const version = readLocalVersion(repoRoot);
  const gitDir = tryGitSync(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  const isGitRepo = gitDir === 'true';
  const commit = isGitRepo ? tryGitSync(repoRoot, ['rev-parse', '--short', 'HEAD']) : '';
  const branch = isGitRepo ? tryGitSync(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main' : 'main';
  return {
    version,
    commit,
    branch,
    repoRoot,
    isGitRepo,
  };
}

export function formatVersionBadge(info = getAppVersionInfo()): string {
  const base = `v${info.version}`;
  return info.commit ? `${base} (${info.commit})` : base;
}

/**
 * Compare two SemVer strings (e.g. "1.0.0" vs "1.1.0").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}
