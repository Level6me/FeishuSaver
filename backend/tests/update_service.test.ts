import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { assertValidCardV2 } from '../src/cards/cardkitV2';
import {
  buildUpdateCheckCard,
  buildUpdateDoneCard,
  buildUpdateErrorCard,
  buildUpdateProgressCard,
  buildVersionCard,
  formatSquareProgressBar,
} from '../src/cards/feishuCards';
import {
  checkForUpdate,
  consumePendingUpdateNotification,
  isUpdateAdmin,
  performUpdate,
  redactSensitiveOutput,
} from '../src/services/UpdateService';
import { compareSemver, getAppVersionInfo, readLocalVersion } from '../src/utils/version';

describe('Version system & GitHub OTA UpdateService', () => {
  test('SemVer comparison, local v1.0.0 version, redaction, and admin guard', () => {
    expect(compareSemver('1.0.0', '0.2.5')).toBe(1);
    expect(compareSemver('v1.2.0', '1.10.0')).toBe(-1);
    expect(compareSemver('1.0.0', 'v1.0.0')).toBe(0);

    const info = getAppVersionInfo();
    expect(info.version).toBe('1.0.0');
    expect(readLocalVersion(info.repoRoot)).toBe('1.0.0');

    const masked = redactSensitiveOutput(
      'fatal: https://user:ghp_1234567890abcdef123456@github.com/Level6me/FeishuSaver.git ghp_abcdef1234567890abcd'
    );
    expect(masked).not.toContain('ghp_1234567890abcdef123456');
    expect(masked).not.toContain('ghp_abcdef1234567890abcd');
    expect(masked).toContain('https://***@github.com');

    const prevAdmin = process.env.FEISHU_ADMIN_OPEN_IDS;
    try {
      delete process.env.FEISHU_ADMIN_OPEN_IDS;
      expect(isUpdateAdmin('ou_anyone')).toBe(true);

      process.env.FEISHU_ADMIN_OPEN_IDS = 'ou_admin1, ou_admin2';
      expect(isUpdateAdmin('ou_admin1')).toBe(true);
      expect(isUpdateAdmin('ou_guest')).toBe(false);
    } finally {
      if (prevAdmin === undefined) delete process.env.FEISHU_ADMIN_OPEN_IDS;
      else process.env.FEISHU_ADMIN_OPEN_IDS = prevAdmin;
    }
  });

  test('all version & update CardKit 2.0 cards conform strictly to Card 2.0 and render □■ progress bar', () => {
    expect(formatSquareProgressBar(0)).toBe('□□□□□□□□□□');
    expect(formatSquareProgressBar(40)).toBe('■■■■□□□□□□');
    expect(formatSquareProgressBar(100)).toBe('■■■■■■■■■■');

    const cards = [
      buildVersionCard({ version: '1.0.0', commit: 'abc1234', branch: 'main', repoRoot: '/tmp', isGitRepo: true }),
      buildUpdateCheckCard({
        ok: true,
        isGitRepo: true,
        branch: 'main',
        currentVersion: '1.0.0',
        currentCommit: 'abc1234',
        remoteVersion: '1.0.0',
        remoteCommit: 'abc1234',
        behindCount: 0,
        hasUpdate: false,
        changelog: [],
        isDirty: false,
      }),
      buildUpdateCheckCard({
        ok: true,
        isGitRepo: true,
        branch: 'main',
        currentVersion: '1.0.0',
        currentCommit: 'abc1234',
        remoteVersion: '1.1.0',
        remoteCommit: 'def5678',
        behindCount: 2,
        hasUpdate: true,
        changelog: ['def5678 feat: add cardkit 2.0', 'bcd2345 fix: patch issue'],
        isDirty: true,
      }),
      buildUpdateCheckCard({
        ok: false,
        isGitRepo: true,
        branch: 'main',
        currentVersion: '1.0.0',
        currentCommit: 'abc1234',
        remoteVersion: '1.0.0',
        remoteCommit: 'abc1234',
        behindCount: 0,
        hasUpdate: false,
        changelog: [],
        isDirty: false,
        error: 'network timeout',
      }),
      buildUpdateProgressCard({
        percent: 60,
        stage: '更新后端依赖',
        detail: 'npm install',
        elapsed: 3.2,
        logs: ['当前版本 v1.0.0', '正在执行 npm install…'],
      }),
      buildUpdateDoneCard('1.0.0', '1.1.0', 'abc1234', 'def5678'),
      buildUpdateErrorCard('⚠️ 更新失败（已自动回滚）', '编译错误', 'TS2322: type error'),
    ];

    for (const c of cards) {
      assertValidCardV2(c);
    }

    expect(JSON.stringify(cards[4])).toContain('■■■■■■□□□□');
  });

  test('end-to-end git checkForUpdate & performUpdate with local bare remote and notify marker', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'feishusaver-upd-'));
    const bareDir = path.join(tmpRoot, 'origin.git');
    const seedDir = path.join(tmpRoot, 'seed');
    const localDir = path.join(tmpRoot, 'local');
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
    };

    try {
      execFileSync('git', ['init', '--bare', bareDir], { stdio: 'ignore' });
      fs.mkdirSync(path.join(seedDir, 'backend'), { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: seedDir, stdio: 'ignore' });
      fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'feishusaver', version: '1.0.0' }));
      fs.writeFileSync(path.join(seedDir, 'backend', 'package.json'), JSON.stringify({ name: 'feishusaver-server', version: '1.0.0' }));
      execFileSync('git', ['add', '-A'], { cwd: seedDir, env: gitEnv, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'chore: release v1.0.0'], { cwd: seedDir, env: gitEnv, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', bareDir], { cwd: seedDir, stdio: 'ignore' });
      execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir, stdio: 'ignore' });

      // Clone local working copy
      execFileSync('git', ['clone', '-b', 'main', bareDir, localDir], { stdio: 'ignore' });

      // Initially up-to-date
      const check0 = await checkForUpdate(localDir);
      expect(check0.ok).toBe(true);
      expect(check0.hasUpdate).toBe(false);
      expect(check0.currentVersion).toBe('1.0.0');

      // Push v1.1.0 to origin
      fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'feishusaver', version: '1.1.0' }));
      fs.writeFileSync(path.join(seedDir, 'README_NOTE.txt'), 'release 1.1.0\n');
      execFileSync('git', ['add', '-A'], { cwd: seedDir, env: gitEnv, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'feat: release v1.1.0'], { cwd: seedDir, env: gitEnv, stdio: 'ignore' });
      execFileSync('git', ['push', 'origin', 'main'], { cwd: seedDir, stdio: 'ignore' });

      // checkForUpdate detects behindCount=1 and remoteVersion=1.1.0
      const check1 = await checkForUpdate(localDir);
      expect(check1.ok).toBe(true);
      expect(check1.hasUpdate).toBe(true);
      expect(check1.behindCount).toBe(1);
      expect(check1.remoteVersion).toBe('1.1.0');
      expect(check1.changelog.some((l) => l.includes('feat: release v1.1.0'))).toBe(true);

      // performUpdate pulls cleanly, skips build & restart in unit test, records progress & notify marker
      const stages: number[] = [];
      const res = await performUpdate({
        repoRoot: localDir,
        chatId: 'oc_test_update',
        messageId: 'om_test_update',
        skipBuild: true,
        triggerRestart: false,
        onProgress: (p) => {
          stages.push(p.percent);
        },
      });

      expect(res.ok).toBe(true);
      expect(res.oldVersion).toBe('1.0.0');
      expect(res.newVersion).toBe('1.1.0');
      expect(stages).toEqual([20, 40, 60, 80, 100]);
      expect(readLocalVersion(localDir)).toBe('1.1.0');

      // Post-restart notification marker round-trip
      const pending = consumePendingUpdateNotification(localDir);
      expect(pending).not.toBeNull();
      expect(pending?.chatId).toBe('oc_test_update');
      expect(pending?.oldVersion).toBe('1.0.0');
      expect(pending?.newVersion).toBe('1.1.0');
      expect(consumePendingUpdateNotification(localDir)).toBeNull();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
