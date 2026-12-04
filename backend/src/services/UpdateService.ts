import axios from 'axios';
import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { logger } from '../utils/logger';
import {
  compareSemver,
  getAppVersionInfo,
  getRepoRoot,
  readLocalVersion,
} from '../utils/version';

const execFileAsync = promisify(execFile);

const SECRET_URL_RE = /(https?:\/\/)([^/\s:@]+:[^/\s@]+|[^/\s@]+)@/gi;
const SECRET_TOKEN_RE =
  /\b(?:ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|gho_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,})\b/g;

export const UPDATE_NOTIFY_FILE = '.update_notify.json';
const GITHUB_REPO = 'Level6me/FeishuSaver';

export interface UpdateCheckResult {
  ok: boolean;
  isGitRepo: boolean;
  branch: string;
  currentVersion: string;
  currentCommit: string;
  remoteVersion: string;
  remoteCommit: string;
  behindCount: number;
  hasUpdate: boolean;
  changelog: string[];
  isDirty: boolean;
  error?: string;
}

export interface UpdateProgress {
  percent: number;
  stage: string;
  detail: string;
  elapsed: number;
  logs: string[];
}

export interface UpdateExecutionResult {
  ok: boolean;
  alreadyUpToDate?: boolean;
  rolledBack?: boolean;
  oldVersion: string;
  newVersion: string;
  oldCommit: string;
  newCommit: string;
  message: string;
  logs: string;
}

export interface PendingUpdateNotification {
  chatId: string;
  messageId?: string;
  oldVersion: string;
  newVersion: string;
  oldCommit: string;
  newCommit: string;
  updatedAt: number;
}

export function redactSensitiveOutput(text: string | undefined | null): string {
  if (!text) return '';
  return String(text)
    .replace(SECRET_URL_RE, '$1***@')
    .replace(SECRET_TOKEN_RE, '***REDACTED***');
}

export function isUpdateAdmin(openId?: string): boolean {
  const raw = (process.env.FEISHU_ADMIN_OPEN_IDS || '').trim();
  if (!raw) return true;
  if (!openId) return false;
  const allowSet = new Set(
    raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  return allowSet.size === 0 || allowSet.has(openId);
}

async function runCmd(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 30000
): Promise<{ ok: boolean; code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'echo',
  };
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: true,
      code: 0,
      stdout: redactSensitiveOutput(stdout),
      stderr: redactSensitiveOutput(stderr),
    };
  } catch (err: any) {
    const code = typeof err?.code === 'number' ? err.code : 1;
    return {
      ok: false,
      code,
      stdout: redactSensitiveOutput(err?.stdout || ''),
      stderr: redactSensitiveOutput(err?.stderr || err?.message || String(err)),
    };
  }
}

function hashDependencyFiles(repoRoot: string): string {
  const h = crypto.createHash('sha256');
  const files = [
    path.join(repoRoot, 'backend', 'package.json'),
    path.join(repoRoot, 'backend', 'package-lock.json'),
  ];
  for (const f of files) {
    if (fs.existsSync(f)) {
      h.update(fs.readFileSync(f));
    }
  }
  return h.digest('hex');
}

function parseDirtyTrackedLines(porcelain: string): string[] {
  return porcelain
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => {
      if (!l) return false;
      // Ignore untracked files (??) such as .env, .agents/, .update_notify.json
      if (l.startsWith('?? ')) return false;
      return true;
    });
}

let updateInProgress = false;

export function isUpdateRunning(): boolean {
  return updateInProgress;
}

export async function checkForUpdate(repoRoot = getRepoRoot()): Promise<UpdateCheckResult> {
  const info = getAppVersionInfo(repoRoot);
  const branch = info.branch && info.branch !== 'HEAD' ? info.branch : 'main';

  if (info.isGitRepo) {
    const fetchRes = await runCmd('git', ['fetch', 'origin', branch], repoRoot, 25000);
    if (!fetchRes.ok) {
      return {
        ok: false,
        isGitRepo: true,
        branch,
        currentVersion: info.version,
        currentCommit: info.commit,
        remoteVersion: info.version,
        remoteCommit: info.commit,
        behindCount: 0,
        hasUpdate: false,
        changelog: [],
        isDirty: false,
        error: fetchRes.stderr.trim() || '连接 GitHub 拉取远端状态失败',
      };
    }

    const remoteRef = `origin/${branch}`;
    const [behindRes, remoteCommitRes, remotePkgRes, logRes, statusRes] = await Promise.all([
      runCmd('git', ['rev-list', '--count', `HEAD..${remoteRef}`], repoRoot, 8000),
      runCmd('git', ['rev-parse', '--short', remoteRef], repoRoot, 8000),
      runCmd('git', ['show', `${remoteRef}:package.json`], repoRoot, 8000),
      runCmd('git', ['log', `HEAD..${remoteRef}`, '--pretty=format:%h %s', '-n', '10'], repoRoot, 8000),
      runCmd('git', ['status', '--porcelain'], repoRoot, 8000),
    ]);

    const behindCount = parseInt(behindRes.stdout.trim(), 10) || 0;
    const remoteCommit = remoteCommitRes.stdout.trim() || info.commit;
    let remoteVersion = info.version;
    if (remotePkgRes.ok && remotePkgRes.stdout.trim()) {
      try {
        const parsed = JSON.parse(remotePkgRes.stdout);
        if (parsed?.version) {
          remoteVersion = String(parsed.version).trim().replace(/^v/i, '');
        }
      } catch (_) {}
    }

    const changelog = logRes.ok
      ? logRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
    const isDirty = parseDirtyTrackedLines(statusRes.stdout).length > 0;
    const hasUpdate = behindCount > 0 || compareSemver(remoteVersion, info.version) > 0;

    return {
      ok: true,
      isGitRepo: true,
      branch,
      currentVersion: info.version,
      currentCommit: info.commit,
      remoteVersion,
      remoteCommit,
      behindCount,
      hasUpdate,
      changelog,
      isDirty,
    };
  }

  // Fallback for non-git deployments: inspect GitHub REST API
  try {
    const [commitResp, pkgResp] = await Promise.all([
      axios.get(`https://api.github.com/repos/${GITHUB_REPO}/commits/${branch}`, {
        timeout: 8000,
        headers: { 'User-Agent': 'FeishuSaver-Updater' },
      }),
      axios.get(`https://raw.githubusercontent.com/${GITHUB_REPO}/${branch}/package.json`, {
        timeout: 8000,
      }),
    ]);
    const remoteCommit = String(commitResp.data?.sha || '').slice(0, 7);
    const remoteVersion = String(pkgResp.data?.version || info.version).trim().replace(/^v/i, '');
    const msg = String(commitResp.data?.commit?.message || '').split('\n')[0];
    const hasUpdate = compareSemver(remoteVersion, info.version) > 0;
    return {
      ok: true,
      isGitRepo: false,
      branch,
      currentVersion: info.version,
      currentCommit: info.commit,
      remoteVersion,
      remoteCommit,
      behindCount: hasUpdate ? 1 : 0,
      hasUpdate,
      changelog: msg ? [`${remoteCommit} ${msg}`] : [],
      isDirty: false,
    };
  } catch (err: any) {
    return {
      ok: false,
      isGitRepo: false,
      branch,
      currentVersion: info.version,
      currentCommit: info.commit,
      remoteVersion: info.version,
      remoteCommit: info.commit,
      behindCount: 0,
      hasUpdate: false,
      changelog: [],
      isDirty: false,
      error: redactSensitiveOutput(err?.message || 'GitHub API 检测失败'),
    };
  }
}

export function writePendingUpdateNotification(
  payload: PendingUpdateNotification,
  repoRoot = getRepoRoot()
): void {
  try {
    fs.writeFileSync(
      path.join(repoRoot, UPDATE_NOTIFY_FILE),
      JSON.stringify(payload, null, 2),
      'utf8'
    );
  } catch (e) {
    logger.warn('Failed to write update notify marker:', e);
  }
}

export function consumePendingUpdateNotification(
  repoRoot = getRepoRoot(),
  maxAgeMs = 10 * 60 * 1000
): PendingUpdateNotification | null {
  const filePath = path.join(repoRoot, UPDATE_NOTIFY_FILE);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    fs.unlinkSync(filePath);
    const parsed = JSON.parse(raw) as PendingUpdateNotification;
    if (!parsed?.chatId) return null;
    if (Date.now() - Number(parsed.updatedAt || 0) > maxAgeMs) return null;
    return parsed;
  } catch (e) {
    try {
      fs.unlinkSync(filePath);
    } catch (_) {}
    logger.warn('Failed to parse update notify marker:', e);
    return null;
  }
}

export function schedulePm2Restart(appName = 'feishusaver-bot', delayMs = 600): void {
  setTimeout(() => {
    try {
      const child = spawn('pm2', ['restart', appName], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch (e) {
      logger.error('Failed to trigger pm2 restart:', e);
    }
  }, delayMs);
}

export async function performUpdate(options: {
  repoRoot?: string;
  chatId?: string;
  messageId?: string;
  onProgress?: (progress: UpdateProgress) => Promise<void> | void;
  triggerRestart?: boolean;
  skipBuild?: boolean;
  pm2AppName?: string;
}): Promise<UpdateExecutionResult> {
  const repoRoot = options.repoRoot || getRepoRoot();
  const info = getAppVersionInfo(repoRoot);
  const branch = info.branch && info.branch !== 'HEAD' ? info.branch : 'main';

  if (updateInProgress) {
    return {
      ok: false,
      oldVersion: info.version,
      newVersion: info.version,
      oldCommit: info.commit,
      newCommit: info.commit,
      message: '已有更新任务正在执行中，请等待当前更新完成。',
      logs: '',
    };
  }

  if (!info.isGitRepo) {
    return {
      ok: false,
      oldVersion: info.version,
      newVersion: info.version,
      oldCommit: info.commit,
      newCommit: info.commit,
      message: '当前部署目录不是 Git 仓库，无法自动执行 git pull，请使用 install.sh 重新克隆部署。',
      logs: '',
    };
  }

  updateInProgress = true;
  const startedAt = Date.now();
  const logLines: string[] = [];
  let stashed = false;
  let oldHead = '';

  const emit = async (percent: number, stage: string, detail: string, logLine?: string) => {
    if (logLine) {
      logLines.push(redactSensitiveOutput(logLine));
    }
    if (options.onProgress) {
      try {
        await options.onProgress({
          percent,
          stage,
          detail,
          elapsed: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
          logs: logLines.slice(-6),
        });
      } catch (_) {}
    }
  };

  const rollback = async (reason: string) => {
    if (oldHead) {
      logLines.push(`[回滚] 正在恢复至更新前提交 ${oldHead.slice(0, 7)}…`);
      await runCmd('git', ['reset', '--hard', oldHead], repoRoot, 15000);
    }
    if (stashed) {
      await runCmd('git', ['stash', 'pop'], repoRoot, 15000);
      stashed = false;
    }
    logLines.push(`[回滚完成] 原因：${reason}`);
  };

  try {
    // Stage 1: Check workspace & snapshot HEAD + dependency hashes
    await emit(20, '检查工作区', '记录回滚点并校验本地改动', `当前版本 v${info.version} (${info.commit})`);

    const headRes = await runCmd('git', ['rev-parse', 'HEAD'], repoRoot, 8000);
    oldHead = headRes.stdout.trim();
    const depHashBefore = hashDependencyFiles(repoRoot);

    const statusRes = await runCmd('git', ['status', '--porcelain'], repoRoot, 8000);
    const dirtyTracked = parseDirtyTrackedLines(statusRes.stdout);
    if (dirtyTracked.length > 0) {
      const stashRes = await runCmd(
        'git',
        ['stash', 'push', '-m', `feishusaver-auto-update-${Date.now()}`],
        repoRoot,
        15000
      );
      if (!stashRes.ok) {
        return {
          ok: false,
          oldVersion: info.version,
          newVersion: info.version,
          oldCommit: info.commit,
          newCommit: info.commit,
          message: `暂存本地改动失败：${stashRes.stderr.trim().slice(0, 180)}`,
          logs: logLines.join('\n'),
        };
      }
      stashed = true;
      logLines.push(`已自动暂存 ${dirtyTracked.length} 个本地跟踪文件改动`);
    }

    // Stage 2: Fetch & Fast-Forward Pull from GitHub
    await emit(40, '拉取 GitHub 代码', `git pull --ff-only origin ${branch}`);
    const fetchRes = await runCmd('git', ['fetch', 'origin', branch], repoRoot, 30000);
    if (!fetchRes.ok) {
      if (stashed) await runCmd('git', ['stash', 'pop'], repoRoot, 15000);
      return {
        ok: false,
        oldVersion: info.version,
        newVersion: info.version,
        oldCommit: info.commit,
        newCommit: info.commit,
        message: `拉取远端元数据失败：${fetchRes.stderr.trim().slice(0, 180)}`,
        logs: [...logLines, fetchRes.stderr].join('\n').trim(),
      };
    }

    const pullRes = await runCmd('git', ['pull', '--ff-only', 'origin', branch], repoRoot, 60000);
    if (!pullRes.ok) {
      await rollback('git pull --ff-only 失败');
      return {
        ok: false,
        rolledBack: true,
        oldVersion: info.version,
        newVersion: info.version,
        oldCommit: info.commit,
        newCommit: info.commit,
        message: `代码拉取失败（已回滚）：${(pullRes.stderr || pullRes.stdout).trim().slice(0, 180)}`,
        logs: [...logLines, pullRes.stdout, pullRes.stderr].filter(Boolean).join('\n'),
      };
    }

    const newHeadRes = await runCmd('git', ['rev-parse', '--short', 'HEAD'], repoRoot, 8000);
    const newCommit = newHeadRes.stdout.trim() || info.commit;
    const newVersion = readLocalVersion(repoRoot);
    const pullSummary = (pullRes.stdout || pullRes.stderr || 'Updated').trim().split('\n')[0];
    logLines.push(pullSummary);

    if (oldHead && newCommit && oldHead.startsWith(newCommit) && compareSemver(newVersion, info.version) === 0) {
      if (stashed) await runCmd('git', ['stash', 'pop'], repoRoot, 15000);
      await emit(100, '已是最新版本', `v${newVersion} (${newCommit})`);
      return {
        ok: true,
        alreadyUpToDate: true,
        oldVersion: info.version,
        newVersion,
        oldCommit: info.commit,
        newCommit,
        message: `当前已是最新版本 v${newVersion} (${newCommit})，无需重启。`,
        logs: logLines.join('\n'),
      };
    }

    // Stage 3: Smart dependency installation (only when package.json / lockfile changed)
    const depHashAfter = hashDependencyFiles(repoRoot);
    const backendDir = path.join(repoRoot, 'backend');
    if (depHashBefore !== depHashAfter && fs.existsSync(path.join(backendDir, 'package.json'))) {
      await emit(60, '更新后端依赖', '检测到 package.json 变更，正在安装依赖…', '正在执行 npm install…');
      let npmRes = await runCmd('npm', ['install', '--no-audit', '--no-fund'], backendDir, 180000);
      if (!npmRes.ok) {
        logLines.push('官方源安装失败，尝试切换 npmmirror 镜像重试…');
        npmRes = await runCmd(
          'npm',
          ['install', '--no-audit', '--no-fund', '--registry=https://registry.npmmirror.com'],
          backendDir,
          180000
        );
      }
      if (!npmRes.ok) {
        await rollback('npm install 失败');
        return {
          ok: false,
          rolledBack: true,
          oldVersion: info.version,
          newVersion: info.version,
          oldCommit: info.commit,
          newCommit: info.commit,
          message: `依赖安装失败（已自动回滚至 v${info.version}）：${npmRes.stderr.trim().slice(0, 180)}`,
          logs: [...logLines, npmRes.stderr].filter(Boolean).join('\n'),
        };
      }
      logLines.push('后端依赖安装完成');
    } else {
      await emit(60, '跳过依赖安装', 'package.json 未变化，已跳过 npm install', '依赖无变更，跳过 npm install');
    }

    // Stage 4: TypeScript build verification (with automatic rollback on failure)
    if (!options.skipBuild && fs.existsSync(path.join(backendDir, 'package.json'))) {
      await emit(80, '编译 TypeScript', '执行 npm run build (tsc) 校验构建…');
      const buildRes = await runCmd('npm', ['run', 'build'], backendDir, 90000);
      if (!buildRes.ok) {
        await rollback('TypeScript 编译失败');
        return {
          ok: false,
          rolledBack: true,
          oldVersion: info.version,
          newVersion: info.version,
          oldCommit: info.commit,
          newCommit: info.commit,
          message: `编译校验失败（已自动回滚至 v${info.version}）：${(buildRes.stderr || buildRes.stdout).trim().slice(0, 180)}`,
          logs: [...logLines, buildRes.stdout, buildRes.stderr].filter(Boolean).join('\n'),
        };
      }
      logLines.push('TypeScript 编译通过');
    } else {
      await emit(80, '编译校验完成', '已跳过构建步骤');
    }

    // Stage 5: Persist post-restart notification marker & trigger smooth PM2 restart
    if (options.chatId) {
      writePendingUpdateNotification(
        {
          chatId: options.chatId,
          messageId: options.messageId,
          oldVersion: info.version,
          newVersion,
          oldCommit: info.commit,
          newCommit,
          updatedAt: Date.now(),
        },
        repoRoot
      );
    }

    const restartEnabled = options.triggerRestart !== false;
    await emit(
      100,
      restartEnabled ? '正在平滑重启服务…' : '更新完成',
      `v${info.version} (${info.commit}) → v${newVersion} (${newCommit})`,
      restartEnabled ? '即将重启 feishusaver-bot，恢复在线后将自动推送完成通知' : '更新已完成'
    );

    if (restartEnabled) {
      schedulePm2Restart(options.pm2AppName || 'feishusaver-bot', 600);
    }

    return {
      ok: true,
      oldVersion: info.version,
      newVersion,
      oldCommit: info.commit,
      newCommit,
      message: `更新成功：v${info.version} (${info.commit}) → v${newVersion} (${newCommit})`,
      logs: logLines.join('\n'),
    };
  } finally {
    updateInProgress = false;
  }
}
