import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const GITHUB_OWNER = 'shawpbx';
export const GITHUB_REPO = 'OverWatch-Radio-Console';
export const GITHUB_BRANCH = 'main';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
export const GITHUB_CLONE_URL = `${GITHUB_REPO_URL}.git`;
const GITHUB_API_COMMIT_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/commits/${GITHUB_BRANCH}`;

const GITHUB_API_COMMITS_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/commits?sha=${GITHUB_BRANCH}&per_page=5`;
const GITHUB_API_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

const COMMIT_MARKER_FILE = '.overwatch-commit';
const STATUS_CACHE_TTL_MS = 5 * 60 * 1000;
const CLI_UPDATE_COMMAND = 'sudo bash /opt/overwatch/app/install.sh --update';

export interface RecentGitHubCommit {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

export interface UpdateStepResult {
  id: string;
  command: string;
  status: 'ok' | 'error' | 'skipped';
  output: string;
  durationMs: number;
}

export interface GitHubUpdateStatus {
  repoUrl: string;
  branch: string;
  localVersion: string;
  localCommit: string | null;
  remoteCommit: string | null;
  remoteMessage: string | null;
  remoteAuthor: string | null;
  remoteDate: string | null;
  latestReleaseTag: string | null;
  latestReleaseUrl: string | null;
  commitsBehind: number | null;
  recentCommits: RecentGitHubCommit[];
  cliUpdateCommand: string;
  updateAvailable: boolean;
  upToDate: boolean;
  installMode: 'git-repo' | 'managed-app' | 'dev-preview';
  canSelfUpdate: boolean;
  runningUnderSystemd: boolean;
  updateInProgress: boolean;
  checkedAt: string;
  cached?: boolean;
  error?: string;
}

export interface GitHubUpdateApplyResult {
  ok: boolean;
  installMode: 'git-repo' | 'managed-app' | 'dev-preview';
  previousCommit: string | null;
  updatedCommit: string | null;
  restartingService: boolean;
  summary: string;
  steps: UpdateStepResult[];
  completedAt: string;
}

let updateInProgress = false;
let cachedStatus: { status: GitHubUpdateStatus; expiresAt: number } | null = null;

function sanitizeGitHubUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' && u.hostname === 'github.com') {
      return u.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

async function runFixed(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 180000,
  extraEnv?: Record<string, string>
): Promise<{ ok: boolean; stdout: string; stderr: string; output: string; durationMs: number }> {
  const start = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 6 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(extraEnv || {}) },
    });
    const output = [stdout, stderr].filter(Boolean).join('\n').trim().slice(-2500);
    return {
      ok: true,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      output: output || 'Completed successfully.',
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim().slice(-2500);
    return {
      ok: false,
      stdout: (e.stdout || '').trim(),
      stderr: (e.stderr || '').trim(),
      output: output || 'Command failed.',
      durationMs: Date.now() - start,
    };
  }
}

function readLocalVersion(cwd: string): string {
  try {
    const pkgPath = path.join(cwd, 'package.json');
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return typeof raw.version === 'string' ? raw.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

async function detectInstallMode(cwd: string): Promise<'git-repo' | 'managed-app' | 'dev-preview'> {
  if (fs.existsSync(path.join(cwd, '.git'))) {
    const remote = await runFixed('git', ['remote', 'get-url', 'origin'], cwd, 5000);
    if (remote.ok && remote.stdout.includes(`${GITHUB_OWNER}/${GITHUB_REPO}`)) {
      return 'git-repo';
    }
  }
  const isProd = process.env.NODE_ENV === 'production';
  const isSystemd = Boolean(process.env.INVOCATION_ID);
  const inOptOverwatch = path.resolve(cwd).startsWith('/opt/overwatch');
  if (isProd || isSystemd || inOptOverwatch) {
    return 'managed-app';
  }
  return 'dev-preview';
}

async function readLocalCommit(cwd: string): Promise<string | null> {
  if (fs.existsSync(path.join(cwd, '.git'))) {
    const res = await runFixed('git', ['rev-parse', 'HEAD'], cwd, 5000);
    if (res.ok && /^[0-9a-f]{40}$/i.test(res.stdout)) {
      return res.stdout.toLowerCase();
    }
  }
  const markerPath = path.join(cwd, COMMIT_MARKER_FILE);
  try {
    if (fs.existsSync(markerPath)) {
      const text = fs.readFileSync(markerPath, 'utf-8').trim();
      if (/^[0-9a-f]{7,40}$/i.test(text)) {
        return text.toLowerCase();
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function writeLocalCommitMarker(cwd: string, sha: string | null): void {
  if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) return;
  try {
    const markerPath = path.resolve(cwd, COMMIT_MARKER_FILE);
    if (!markerPath.startsWith(path.resolve(cwd) + path.sep)) return;
    fs.writeFileSync(markerPath, `${sha.toLowerCase()}\n`, { encoding: 'utf-8', mode: 0o644 });
  } catch {
    // non-fatal
  }
}

async function fetchGitHubJson<T>(url: string, timeoutMs = 6000): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'OverWatchRadioConsole/1.0',
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, status: resp.status, data: null };
    }
    const data = (await resp.json()) as T;
    return { ok: true, status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestGitHubMetadata(localCommit: string | null): Promise<{
  latest: RecentGitHubCommit;
  recentCommits: RecentGitHubCommit[];
  latestReleaseTag: string | null;
  latestReleaseUrl: string | null;
  commitsBehind: number | null;
}> {
  const [commitsResp, releaseResp] = await Promise.all([
    fetchGitHubJson<
      Array<{
        sha?: string;
        html_url?: string;
        commit?: {
          message?: string;
          author?: { name?: string; date?: string };
        };
      }>
    >(GITHUB_API_COMMITS_URL),
    fetchGitHubJson<{ tag_name?: string; html_url?: string }>(GITHUB_API_LATEST_RELEASE_URL).catch(() => ({
      ok: false,
      status: 0,
      data: null,
    })),
  ]);

  if (!commitsResp.ok || !Array.isArray(commitsResp.data) || commitsResp.data.length === 0) {
    // Fallback to single commit endpoint
    const single = await fetchGitHubJson<{
      sha?: string;
      html_url?: string;
      commit?: { message?: string; author?: { name?: string; date?: string } };
    }>(GITHUB_API_COMMIT_URL);
    if (!single.ok || !single.data?.sha || !/^[0-9a-f]{7,40}$/i.test(single.data.sha)) {
      throw new Error(`GitHub API returned HTTP ${commitsResp.status || single.status || 'network error'}`);
    }
    const sha = single.data.sha.toLowerCase();
    const fallbackCommit: RecentGitHubCommit = {
      sha,
      shortSha: sha.slice(0, 7),
      message: String(single.data.commit?.message || 'Latest commit on main').split('\n')[0].trim().slice(0, 140),
      author: String(single.data.commit?.author?.name || GITHUB_OWNER).slice(0, 64),
      date: String(single.data.commit?.author?.date || new Date().toISOString()),
      url: sanitizeGitHubUrl(single.data.html_url, `${GITHUB_REPO_URL}/commit/${sha}`),
    };
    return {
      latest: fallbackCommit,
      recentCommits: [fallbackCommit],
      latestReleaseTag: null,
      latestReleaseUrl: null,
      commitsBehind: null,
    };
  }

  const recentCommits: RecentGitHubCommit[] = [];
  for (const item of commitsResp.data) {
    if (!item?.sha || !/^[0-9a-f]{7,40}$/i.test(item.sha)) continue;
    const sha = item.sha.toLowerCase();
    recentCommits.push({
      sha,
      shortSha: sha.slice(0, 7),
      message: String(item.commit?.message || 'Commit on main').split('\n')[0].trim().slice(0, 140),
      author: String(item.commit?.author?.name || GITHUB_OWNER).slice(0, 64),
      date: String(item.commit?.author?.date || new Date().toISOString()),
      url: sanitizeGitHubUrl(item.html_url, `${GITHUB_REPO_URL}/commit/${sha}`),
    });
  }

  if (recentCommits.length === 0) {
    throw new Error('GitHub API response did not contain valid commit metadata.');
  }

  const latest = recentCommits[0];
  let commitsBehind: number | null = null;

  if (localCommit && /^[0-9a-f]{7,40}$/i.test(localCommit)) {
    const matchIdx = recentCommits.findIndex(
      (c) => c.sha === localCommit || c.sha.startsWith(localCommit) || localCommit.startsWith(c.sha)
    );
    if (matchIdx >= 0) {
      commitsBehind = matchIdx;
    } else {
      // Query GitHub compare endpoint with strictly validated hex SHA
      const compareUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/compare/${encodeURIComponent(
        localCommit
      )}...${GITHUB_BRANCH}`;
      const cmp = await fetchGitHubJson<{ ahead_by?: number }>(compareUrl, 5000).catch(() => ({
        ok: false,
        status: 0,
        data: null,
      }));
      if (cmp.ok && typeof cmp.data?.ahead_by === 'number' && Number.isFinite(cmp.data.ahead_by)) {
        commitsBehind = Math.max(0, Math.floor(cmp.data.ahead_by));
      }
    }
  }

  const latestReleaseTag =
    releaseResp.ok && typeof releaseResp.data?.tag_name === 'string' && releaseResp.data.tag_name.trim()
      ? releaseResp.data.tag_name.trim().slice(0, 40)
      : null;
  const latestReleaseUrl =
    latestReleaseTag && releaseResp.data?.html_url
      ? sanitizeGitHubUrl(releaseResp.data.html_url, `${GITHUB_REPO_URL}/releases`)
      : null;

  return {
    latest,
    recentCommits,
    latestReleaseTag,
    latestReleaseUrl,
    commitsBehind,
  };
}

export async function getGitHubUpdateStatus(forceRefresh = false): Promise<GitHubUpdateStatus> {
  if (!forceRefresh && cachedStatus && Date.now() < cachedStatus.expiresAt && !updateInProgress) {
    return { ...cachedStatus.status, updateInProgress, cached: true };
  }

  const cwd = process.cwd();
  const [installMode, localCommit] = await Promise.all([
    detectInstallMode(cwd),
    readLocalCommit(cwd),
  ]);
  const localVersion = readLocalVersion(cwd);
  const runningUnderSystemd = Boolean(process.env.INVOCATION_ID);
  const canSelfUpdate = installMode === 'git-repo' || installMode === 'managed-app';

  try {
    const meta = await fetchLatestGitHubMetadata(localCommit);
    const upToDate = Boolean(
      localCommit &&
        (meta.latest.sha === localCommit ||
          meta.latest.sha.startsWith(localCommit) ||
          localCommit.startsWith(meta.latest.sha) ||
          meta.commitsBehind === 0)
    );

    const status: GitHubUpdateStatus = {
      repoUrl: GITHUB_REPO_URL,
      branch: GITHUB_BRANCH,
      localVersion,
      localCommit,
      remoteCommit: meta.latest.sha,
      remoteMessage: meta.latest.message,
      remoteAuthor: meta.latest.author,
      remoteDate: meta.latest.date,
      latestReleaseTag: meta.latestReleaseTag,
      latestReleaseUrl: meta.latestReleaseUrl,
      commitsBehind: upToDate ? 0 : meta.commitsBehind,
      recentCommits: meta.recentCommits,
      cliUpdateCommand: CLI_UPDATE_COMMAND,
      updateAvailable: !upToDate,
      upToDate,
      installMode,
      canSelfUpdate,
      runningUnderSystemd,
      updateInProgress,
      checkedAt: new Date().toISOString(),
      cached: false,
    };

    cachedStatus = {
      status,
      expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
    };
    return status;
  } catch (err) {
    return {
      repoUrl: GITHUB_REPO_URL,
      branch: GITHUB_BRANCH,
      localVersion,
      localCommit,
      remoteCommit: null,
      remoteMessage: null,
      remoteAuthor: null,
      remoteDate: null,
      latestReleaseTag: null,
      latestReleaseUrl: null,
      commitsBehind: null,
      recentCommits: [],
      cliUpdateCommand: CLI_UPDATE_COMMAND,
      updateAvailable: false,
      upToDate: false,
      installMode,
      canSelfUpdate,
      runningUnderSystemd,
      updateInProgress,
      checkedAt: new Date().toISOString(),
      cached: false,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub API.',
    };
  }
}

export async function applyGitHubUpdate(): Promise<GitHubUpdateApplyResult> {
  if (updateInProgress) {
    throw new Error('An update from GitHub is already in progress.');
  }

  const cwd = process.cwd();
  const installMode = await detectInstallMode(cwd);
  const previousCommit = await readLocalCommit(cwd);

  if (installMode === 'dev-preview') {
    return {
      ok: false,
      installMode,
      previousCommit,
      updatedCommit: previousCommit,
      restartingService: false,
      summary:
        'Self-update is disabled in local preview mode so uncommitted workspace files are not overwritten. On your Debian 13 server, click Update from GitHub or run: sudo /opt/overwatch/app/install.sh --update',
      steps: [],
      completedAt: new Date().toISOString(),
    };
  }

  updateInProgress = true;
  const steps: UpdateStepResult[] = [];
  let updatedCommit: string | null = previousCommit;
  let tmpCloneDir: string | null = null;

  try {
    if (installMode === 'git-repo') {
      const fetchRes = await runFixed(
        'git',
        ['fetch', '--depth', '1', 'origin', GITHUB_BRANCH],
        cwd,
        60000
      );
      steps.push({
        id: 'git-fetch',
        command: `git fetch --depth 1 origin ${GITHUB_BRANCH}`,
        status: fetchRes.ok ? 'ok' : 'error',
        output: fetchRes.output,
        durationMs: fetchRes.durationMs,
      });
      if (!fetchRes.ok) {
        return {
          ok: false,
          installMode,
          previousCommit,
          updatedCommit,
          restartingService: false,
          summary: 'Failed to fetch latest commits from GitHub.',
          steps,
          completedAt: new Date().toISOString(),
        };
      }

      const pullRes = await runFixed(
        'git',
        ['pull', '--ff-only', 'origin', GITHUB_BRANCH],
        cwd,
        60000
      );
      steps.push({
        id: 'git-pull',
        command: `git pull --ff-only origin ${GITHUB_BRANCH}`,
        status: pullRes.ok ? 'ok' : 'error',
        output: pullRes.output,
        durationMs: pullRes.durationMs,
      });
      if (!pullRes.ok) {
        return {
          ok: false,
          installMode,
          previousCommit,
          updatedCommit,
          restartingService: false,
          summary: 'git pull --ff-only failed (check for local modifications or run CLI update).',
          steps,
          completedAt: new Date().toISOString(),
        };
      }

      updatedCommit = await readLocalCommit(cwd);
      writeLocalCommitMarker(cwd, updatedCommit);
    } else {
      // managed-app (/opt/overwatch/app): clone hardcoded official repo to temp dir and rsync safely
      tmpCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overwatch-update-'));
      const cloneRes = await runFixed(
        'git',
        ['clone', '--depth', '1', '--branch', GITHUB_BRANCH, GITHUB_CLONE_URL, tmpCloneDir],
        os.tmpdir(),
        90000
      );
      steps.push({
        id: 'git-clone',
        command: `git clone --depth 1 --branch ${GITHUB_BRANCH} ${GITHUB_CLONE_URL}`,
        status: cloneRes.ok ? 'ok' : 'error',
        output: cloneRes.output,
        durationMs: cloneRes.durationMs,
      });
      if (!cloneRes.ok) {
        return {
          ok: false,
          installMode,
          previousCommit,
          updatedCommit,
          restartingService: false,
          summary: 'Failed to download latest source from GitHub.',
          steps,
          completedAt: new Date().toISOString(),
        };
      }

      const revRes = await runFixed('git', ['rev-parse', 'HEAD'], tmpCloneDir, 5000);
      if (revRes.ok && /^[0-9a-f]{40}$/i.test(revRes.stdout)) {
        updatedCommit = revRes.stdout.toLowerCase();
      }

      const rsyncRes = await runFixed(
        'rsync',
        [
          '-a',
          '--delete',
          '--exclude',
          'node_modules',
          '--exclude',
          'dist',
          '--exclude',
          'data',
          '--exclude',
          '.env',
          '--exclude',
          '.git',
          '--exclude',
          COMMIT_MARKER_FILE,
          `${tmpCloneDir}/`,
          `${cwd}/`,
        ],
        cwd,
        60000
      );
      steps.push({
        id: 'sync-files',
        command: 'rsync -a --delete (preserving data/, .env, node_modules/)',
        status: rsyncRes.ok ? 'ok' : 'error',
        output: rsyncRes.output,
        durationMs: rsyncRes.durationMs,
      });
      if (!rsyncRes.ok) {
        return {
          ok: false,
          installMode,
          previousCommit,
          updatedCommit,
          restartingService: false,
          summary: 'Failed to sync updated files into application directory.',
          steps,
          completedAt: new Date().toISOString(),
        };
      }

      try {
        const installedScript = path.join(cwd, 'install.sh');
        if (fs.existsSync(installedScript)) {
          fs.chmodSync(installedScript, 0o755);
        }
      } catch {
        // non-fatal
      }

      writeLocalCommitMarker(cwd, updatedCommit);
    }

    // Always include dev & optional dependencies (tsx, tailwindcss, @esbuild/linux-*) even under NODE_ENV=production
    const npmBuildEnv = { NODE_ENV: 'development', npm_config_production: 'false' };
    const npmInstallRes = await runFixed(
      'npm',
      ['install', '--include=dev', '--include=optional', '--no-audit', '--no-fund'],
      cwd,
      180000,
      npmBuildEnv
    );
    steps.push({
      id: 'npm-install',
      command: 'npm install --include=dev --include=optional --no-audit --no-fund',
      status: npmInstallRes.ok ? 'ok' : 'error',
      output: npmInstallRes.output,
      durationMs: npmInstallRes.durationMs,
    });
    if (!npmInstallRes.ok) {
      return {
        ok: false,
        installMode,
        previousCommit,
        updatedCommit,
        restartingService: false,
        summary: 'npm install failed while applying update.',
        steps,
        completedAt: new Date().toISOString(),
      };
    }

    // Smoke-test tsx/esbuild native binary (catches missing @esbuild/linux-x64 or linux-arm64)
    const tsxBin = path.join(cwd, 'node_modules', '.bin', 'tsx');
    let tsxSmoke = fs.existsSync(tsxBin)
      ? await runFixed(tsxBin, ['-e', 'process.exit(0)'], cwd, 15000, npmBuildEnv)
      : { ok: false, stdout: '', stderr: '', output: 'tsx binary missing', durationMs: 0 };

    if (!tsxSmoke.ok) {
      // Self-heal corrupted/stale node_modules optional platform binaries
      try {
        fs.rmSync(path.join(cwd, 'node_modules'), { recursive: true, force: true });
        fs.rmSync(path.join(cwd, 'package-lock.json'), { force: true });
      } catch {
        // continue
      }
      const cleanInstallRes = await runFixed(
        'npm',
        ['install', '--include=dev', '--include=optional', '--no-audit', '--no-fund'],
        cwd,
        240000,
        npmBuildEnv
      );
      steps.push({
        id: 'npm-clean-reinstall',
        command: 'Clean node_modules reinstall (--include=dev --include=optional)',
        status: cleanInstallRes.ok ? 'ok' : 'error',
        output: cleanInstallRes.output,
        durationMs: cleanInstallRes.durationMs,
      });
      if (!cleanInstallRes.ok) {
        return {
          ok: false,
          installMode,
          previousCommit,
          updatedCommit,
          restartingService: false,
          summary: 'Clean npm reinstall failed while repairing platform binaries.',
          steps,
          completedAt: new Date().toISOString(),
        };
      }
      tsxSmoke = fs.existsSync(tsxBin)
        ? await runFixed(tsxBin, ['-e', 'process.exit(0)'], cwd, 15000, npmBuildEnv)
        : { ok: false, stdout: '', stderr: '', output: 'tsx binary missing after clean install', durationMs: 0 };
    }

    steps.push({
      id: 'tsx-verify',
      command: 'Verify tsx & @esbuild platform runtime binary',
      status: tsxSmoke.ok ? 'ok' : 'error',
      output: tsxSmoke.ok ? 'tsx runtime verified OK.' : tsxSmoke.output,
      durationMs: tsxSmoke.durationMs,
    });
    if (!tsxSmoke.ok) {
      return {
        ok: false,
        installMode,
        previousCommit,
        updatedCommit,
        restartingService: false,
        summary: 'Update aborted before restart because tsx/esbuild runtime verification failed.',
        steps,
        completedAt: new Date().toISOString(),
      };
    }

    const buildRes = await runFixed('npm', ['run', 'build'], cwd, 120000, npmBuildEnv);
    steps.push({
      id: 'npm-build',
      command: 'npm run build',
      status: buildRes.ok ? 'ok' : 'error',
      output: buildRes.output,
      durationMs: buildRes.durationMs,
    });
    if (!buildRes.ok) {
      return {
        ok: false,
        installMode,
        previousCommit,
        updatedCommit,
        restartingService: false,
        summary: 'Frontend production build failed.',
        steps,
        completedAt: new Date().toISOString(),
      };
    }

    const runningUnderSystemd = Boolean(process.env.INVOCATION_ID);
    if (runningUnderSystemd) {
      // Trigger clean systemd auto-restart after HTTP response flushes
      setTimeout(() => {
        console.log('[OverWatch Updater] Restarting overwatch-console.service to load updated release...');
        process.exit(1);
      }, 1400).unref();
    }

    return {
      ok: true,
      installMode,
      previousCommit,
      updatedCommit,
      restartingService: runningUnderSystemd,
      summary: runningUnderSystemd
        ? `Updated to ${updatedCommit ? updatedCommit.slice(0, 7) : 'latest main'} and restarting overwatch-console.service automatically...`
        : `Updated to ${updatedCommit ? updatedCommit.slice(0, 7) : 'latest main'}. Restart OverWatch to load updated server code.`,
      steps,
      completedAt: new Date().toISOString(),
    };
  } finally {
    updateInProgress = false;
    cachedStatus = null;
    if (tmpCloneDir) {
      try {
        fs.rmSync(tmpCloneDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}
