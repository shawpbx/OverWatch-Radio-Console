import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Loader2,
  RefreshCw,
  Scale,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';

interface CoreDocsPayload {
  licenseName: string;
  licenseText: string;
  creditsText: string;
  installGuideText: string;
  installScriptText: string;
}

interface RecentGitHubCommit {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

interface UpdateStepResult {
  id: string;
  command: string;
  status: 'ok' | 'error' | 'skipped';
  output: string;
  durationMs: number;
}

interface GitHubUpdateStatus {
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

interface GitHubUpdateApplyResult {
  ok: boolean;
  installMode: 'git-repo' | 'managed-app' | 'dev-preview';
  previousCommit: string | null;
  updatedCommit: string | null;
  restartingService: boolean;
  summary: string;
  steps: UpdateStepResult[];
  completedAt: string;
}

interface CreditItem {
  title: string;
  description: string;
}

interface CreditSection {
  heading: string;
  items: CreditItem[];
}

const CREDIT_SECTIONS: CreditSection[] = [
  {
    heading: 'Ecosystem & Software Integrations',
    items: [
      {
        title: 'DVSwitch Project (Analog_Bridge, MMDVM_Bridge, DVSwitch.sh, pyUC)',
        description:
          'Core digital voice bridging and USRP client architecture developed by the DVSwitch team (N4IRS, N4IRR, and contributors).',
      },
      {
        title: 'AllStarLink (ASL3 / Asterisk)',
        description:
          'Repeater and node linking infrastructure (rpt, localplay/playback telemetry).',
      },
      {
        title: 'Caddy Web Server',
        description: 'Reverse proxy and automatic HTTPS management.',
      },
    ],
  },
  {
    heading: 'Design Inspiration & Compatibility',
    items: [
      {
        title: 'WxScripts',
        description:
          'Originally written by Randy Hammock (KC6HUR) and maintained by Chris (W0ANM).',
      },
      {
        title: 'AutoSky',
        description:
          'Polled NWS county/zone feeds via cron and played pre-recorded or TTS alert banners alongside tail messages.',
      },
      {
        title: 'AutoSkyWarn (ASW)',
        description:
          'Created by Steve Mahler (KF5VH) around 2017 for AllStar DIAL; a shell-script suite using Festival and SoX to monitor and announce 49 types of NWS warnings, watches, advisories, and special weather statements.',
      },
      {
        title: 'Allmon, Allmon2 & Allmon3',
        description:
          'Allmon (AllStar Monitor) was originally created by Tim Sawyer (WD6AWP) in the early 2010s during the ACID and Limey Linux era of AllStarLink, with Allmon3 primarily developed by Jason McCormick (N8EI).',
      },
      {
        title: 'Supermon',
        description:
          "Built directly on top of Allmon2's codebase; Supermon (and later Supermon2, maintained by Paul Aidukas / KN2R and Dave / KB4FXC) added administrative shortcuts, system status metrics, log viewers, and external links, becoming a standard dashboard for HamVoIP users.",
      },
      {
        title: 'Announcement Manager',
        description:
          'Created by James Carnathan (N5AD). Thank you for your hard work building Announcement Manager and adding multi-node support.',
      },
    ],
  },
  {
    heading: 'Public Data Feeds & TTS Engines',
    items: [
      {
        title: 'National Weather Service (NWS) API (api.weather.gov)',
        description: 'Weather alerts and gridpoint forecast data.',
      },
      {
        title: 'USGS Earthquake Hazards Program (earthquake.usgs.gov)',
        description: 'Seismic event feeds.',
      },
      {
        title: 'NIFC WFIGS (arcgis.com)',
        description: 'Active wildfire perimeter data.',
      },
      {
        title: 'Piper TTS & Kokoro TTS',
        description: 'Local neural text-to-speech synthesis engines.',
      },
    ],
  },
  {
    heading: 'Key Contributors to Radio over IP & Digital Voice',
    items: [
      {
        title: 'Jim Dixon (WB6NIL, SK)',
        description:
          'Creator of app_rpt for Asterisk and founder of AllStarLink, pioneering open-source VoIP repeater linking and DSP USB radio interfaces.',
      },
      {
        title: 'Jonathan Naylor (G4KLX)',
        description:
          'Creator of MMDVM (Multi-Mode Digital Voice Modem) and core open-source gateways across D-STAR, DMR, Yaesu System Fusion (YSF), P25, NXDN, and POCSAG.',
      },
      {
        title: 'David Cameron (VE7LTD)',
        description:
          'Inventor of IRLP (Internet Radio Linking Project), who pioneered Linux-based VoIP repeater linking in the late 1990s.',
      },
      {
        title: 'Steve Zingman (N4IRS) & Mike (N4IRR)',
        description:
          'Co-developers of the DVSwitch suite, bridging analog AllStarLink/USRP audio with modern digital voice networks.',
      },
      {
        title: 'Mark Spencer',
        description:
          "Original creator of the open-source Asterisk PBX platform that underpins AllStarLink's telephony and repeater architecture.",
      },
    ],
  },
];

const QUICK_INSTALL_CMD = `sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console
sudo bash ./install.sh --with-asl3 --with-caddy`;

const CLI_UPDATE_CMD = `sudo bash /opt/overwatch/app/install.sh --update`;
const CLI_CHECK_CMD = `bash /opt/overwatch/app/install.sh --check-update`;
const CLI_GIT_MANUAL_CMD = `cd /opt/overwatch/app
git pull --ff-only origin main
NODE_ENV=development npm install --include=dev --include=optional
NODE_ENV=development npm run build
sudo systemctl restart overwatch-console`;

function getSafeGitHubUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && u.hostname === 'github.com') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatCommitDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

interface AboutCreditsViewProps {
  isAdmin?: boolean;
  refreshToken?: number;
  onUpdateStatusChange?: (available: boolean, commitsBehind: number | null) => void;
}

export const AboutCreditsView: React.FC<AboutCreditsViewProps> = ({
  isAdmin = true,
  refreshToken = 0,
  onUpdateStatusChange,
}) => {
  const [tab, setTab] = useState<'install' | 'credits' | 'license'>('install');
  const [docs, setDocs] = useState<CoreDocsPayload | null>(null);
  const [updateStatus, setUpdateStatus] = useState<GitHubUpdateStatus | null>(null);
  const [updateResult, setUpdateResult] = useState<GitHubUpdateApplyResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedItem, setCopiedItem] = useState<
    'cmd' | 'update-cmd' | 'check-cmd' | 'git-manual' | 'script' | null
  >(null);

  const checkGitHubUpdate = useCallback(
    async (forceRefresh = false) => {
      setCheckingUpdate(true);
      setError(null);
      try {
        const endpoint = forceRefresh
          ? '/api/core/update/status?refresh=1'
          : '/api/core/update/status';
        const status = await apiRequest<GitHubUpdateStatus>(endpoint);
        setUpdateStatus(status);
        onUpdateStatusChange?.(status.updateAvailable, status.commitsBehind);
        if (status.error) {
          setError(`GitHub check warning: ${status.error}`);
        } else if (forceRefresh) {
          setNotice(
            status.upToDate
              ? `Checked GitHub (${status.branch}): you are running the latest commit (${status.remoteCommit?.slice(0, 7) || 'current'}).`
              : `Checked GitHub (${status.branch}): newer commit ${status.remoteCommit?.slice(0, 7) || ''} is available${
                  status.commitsBehind ? ` (${status.commitsBehind} commit${status.commitsBehind === 1 ? '' : 's'} behind)` : ''
                }.`
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to check GitHub for updates.');
      } finally {
        setCheckingUpdate(false);
      }
    },
    [onUpdateStatusChange]
  );

  useEffect(() => {
    void apiRequest<CoreDocsPayload>('/api/core/docs')
      .then(setDocs)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load console documentation.'));
  }, []);

  useEffect(() => {
    void checkGitHubUpdate(refreshToken > 0);
  }, [checkGitHubUpdate, refreshToken]);

  const waitForRestartAndReload = useCallback(async () => {
    // Give the backend 2.2s to trigger exit(1) and let systemd begin restarting
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const resp = await fetch('/api/auth/session', { cache: 'no-store' });
        if (resp.ok) {
          window.location.reload();
          return;
        }
      } catch {
        // Server still restarting; keep waiting
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setError(
      'Service restart took longer than 45 seconds. Check status with: sudo systemctl status overwatch-console'
    );
  }, []);

  const handleApplyGitHubUpdate = async () => {
    setApplyingUpdate(true);
    setError(null);
    setNotice(null);
    setUpdateResult(null);
    try {
      const res = await apiRequest<GitHubUpdateApplyResult>('/api/core/update/apply', {
        method: 'POST',
      });
      setUpdateResult(res);
      if (res.ok) {
        if (res.restartingService) {
          setNotice(
            `${res.summary} Waiting for overwatch-console.service to come back online before reloading...`
          );
          void waitForRestartAndReload();
        } else {
          setNotice(res.summary);
          await checkGitHubUpdate(true);
        }
      } else {
        setError(res.summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub update failed.');
    } finally {
      setApplyingUpdate(false);
    }
  };

  const handleCopy = async (
    kind: 'cmd' | 'update-cmd' | 'check-cmd' | 'git-manual' | 'script',
    text: string
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedItem(kind);
      setTimeout(() => setCopiedItem(null), 1800);
    } catch {
      setError('Clipboard copy failed in this browser context.');
    }
  };

  const handleDownloadScript = () => {
    if (!docs?.installScriptText) return;
    const blob = new Blob([docs.installScriptText], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'install.sh';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const safeRepoUrl = getSafeGitHubUrl(updateStatus?.repoUrl);
  const safeReleaseUrl = getSafeGitHubUrl(updateStatus?.latestReleaseUrl);

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Updates, Install Guide &amp; License
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            OverWatch Radio Console · GitHub Updater (<span className="font-mono">shawpbx/OverWatch-Radio-Console</span>) · GNU GPLv3
          </p>
        </div>

        <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('install')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'install'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Updates &amp; Install</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('credits')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'credits'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Credits</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('license')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'license'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Scale className="w-3.5 h-3.5" />
            <span>GNU GPLv3</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400">
          {notice}
        </div>
      )}

      {tab === 'install' && (
        <div className="space-y-5">
          {/* GitHub Self-Updater Panel */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#1E2736]">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>GitHub Software Update</span>
                  {safeRepoUrl && (
                    <a
                      href={safeRepoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-mono font-normal text-cyan-600 dark:text-cyan-400 hover:underline inline-flex items-center gap-1"
                    >
                      <span>shawpbx/OverWatch-Radio-Console</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Checks <span className="font-mono">main</span> on GitHub and updates in place while preserving <span className="font-mono">.env</span>, <span className="font-mono">data/</span>, ASL3 configs, and Caddy.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={checkingUpdate || applyingUpdate}
                  onClick={() => void checkGitHubUpdate(true)}
                  className="px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-[#1E2736] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-50 dark:hover:bg-[#161D2A] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdate ? 'Checking...' : 'Check for Updates'}</span>
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    disabled={applyingUpdate || checkingUpdate || !updateStatus?.canSelfUpdate}
                    onClick={() => void handleApplyGitHubUpdate()}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {applyingUpdate ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ArrowUpCircle className="w-3.5 h-3.5" />
                    )}
                    <span>{applyingUpdate ? 'Updating...' : 'Update from GitHub'}</span>
                  </button>
                )}
              </div>
            </div>

            {updateStatus && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono tabular-nums">
                <div className="p-3 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17]">
                  <div className="text-[11px] text-slate-500 dark:text-[#7B8899]">Installed Build</div>
                  <div className="mt-1 font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    v{updateStatus.localVersion} ·{' '}
                    {updateStatus.localCommit ? updateStatus.localCommit.slice(0, 7) : 'untracked'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#8B98A9]">
                    Mode: {updateStatus.installMode}
                  </div>
                </div>

                <div className="p-3 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17]">
                  <div className="text-[11px] text-slate-500 dark:text-[#7B8899] flex items-center justify-between gap-2">
                    <span>Latest on GitHub ({updateStatus.branch})</span>
                    {updateStatus.latestReleaseTag && safeReleaseUrl && (
                      <a
                        href={safeReleaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-600 dark:text-cyan-400 hover:underline"
                      >
                        {updateStatus.latestReleaseTag}
                      </a>
                    )}
                  </div>
                  <div className="mt-1 font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    {updateStatus.remoteCommit ? updateStatus.remoteCommit.slice(0, 7) : 'Unavailable'}
                    {updateStatus.remoteDate ? ` · ${formatCommitDate(updateStatus.remoteDate)}` : ''}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#8B98A9] truncate">
                    {updateStatus.remoteMessage || 'Click Check for Updates'}
                  </div>
                </div>

                <div className="p-3 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17]">
                  <div className="text-[11px] text-slate-500 dark:text-[#7B8899]">Update Status</div>
                  <div
                    className={`mt-1 font-semibold ${
                      updateStatus.upToDate
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : updateStatus.updateAvailable
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {updateStatus.upToDate
                      ? 'Up to date'
                      : updateStatus.updateAvailable
                      ? updateStatus.commitsBehind && updateStatus.commitsBehind > 0
                        ? `Update available (${updateStatus.commitsBehind} behind)`
                        : 'Update available'
                      : 'Check required'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#8B98A9]">
                    {updateStatus.canSelfUpdate
                      ? updateStatus.runningUnderSystemd
                        ? 'Auto-restarts systemd service'
                        : 'Manual restart after build'
                      : 'Preview mode (use CLI on Debian host)'}
                  </div>
                </div>
              </div>
            )}

            {/* Recent Commits on GitHub main */}
            {updateStatus && updateStatus.recentCommits.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    Recent Commits on GitHub ({updateStatus.branch})
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                    Checked {new Date(updateStatus.checkedAt).toLocaleTimeString()}
                  </span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-[#1A2230] border border-slate-200 dark:border-[#1E2736] rounded-md overflow-hidden">
                  {updateStatus.recentCommits.map((commit) => {
                    const commitUrl = getSafeGitHubUrl(commit.url);
                    const isInstalled = Boolean(
                      updateStatus.localCommit &&
                        (commit.sha === updateStatus.localCommit ||
                          commit.sha.startsWith(updateStatus.localCommit) ||
                          updateStatus.localCommit.startsWith(commit.sha))
                    );
                    return (
                      <div
                        key={commit.sha}
                        className="px-3 py-2 bg-slate-50/70 dark:bg-[#0B0F17] flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {commitUrl ? (
                            <a
                              href={commitUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-mono text-cyan-600 dark:text-cyan-400 hover:underline shrink-0"
                            >
                              {commit.shortSha}
                            </a>
                          ) : (
                            <span className="font-mono text-slate-500 shrink-0">{commit.shortSha}</span>
                          )}
                          <span className="text-slate-800 dark:text-[#D5DEE9] truncate">
                            {commit.message}
                          </span>
                          {isInstalled && (
                            <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 shrink-0">
                              (installed)
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-[#7B8899] whitespace-nowrap shrink-0">
                          {commit.author} · {formatCommitDate(commit.date)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Command-Line Update (Without Reinstalling) */}
            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
              <div>
                <div className="text-xs font-semibold text-slate-800 dark:text-[#E6EDF3]">
                  Update from Command Line (Without Reinstalling)
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Pulls the latest GitHub code, rebuilds the UI, and restarts <span className="font-mono">overwatch-console.service</span> without touching <span className="font-mono">/opt/overwatch/data</span>, <span className="font-mono">.env</span>, ASL3, or Caddy.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-md bg-[#090C11] border border-[#1E2736]">
                <div className="font-mono text-xs text-cyan-300 overflow-x-auto">
                  <span className="text-slate-500 select-none">In-Place Update: </span>
                  {CLI_UPDATE_CMD}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy('update-cmd', CLI_UPDATE_CMD)}
                  className="px-2.5 py-1 text-xs font-medium rounded border border-[#243044] text-slate-200 hover:bg-[#161E2B] flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
                >
                  {copiedItem === 'update-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedItem === 'update-cmd' ? 'Copied' : 'Copy Update'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-md bg-[#090C11] border border-[#1E2736]">
                <div className="font-mono text-xs text-slate-300 overflow-x-auto">
                  <span className="text-slate-500 select-none">Check Only (No Changes): </span>
                  {CLI_CHECK_CMD}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy('check-cmd', CLI_CHECK_CMD)}
                  className="px-2.5 py-1 text-xs font-medium rounded border border-[#243044] text-slate-200 hover:bg-[#161E2B] flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
                >
                  {copiedItem === 'check-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedItem === 'check-cmd' ? 'Copied' : 'Copy Check'}</span>
                </button>
              </div>

              <details className="text-xs text-slate-600 dark:text-[#8B98A9]">
                <summary className="cursor-pointer hover:text-slate-900 dark:hover:text-[#E6EDF3] font-medium">
                  Running directly from a manual Git clone instead of install.sh?
                </summary>
                <div className="mt-2 relative">
                  <pre className="bg-[#090C11] border border-[#1E2736] text-slate-300 font-mono text-xs p-3 rounded-md overflow-x-auto leading-relaxed">
                    {CLI_GIT_MANUAL_CMD}
                  </pre>
                  <button
                    type="button"
                    onClick={() => void handleCopy('git-manual', CLI_GIT_MANUAL_CMD)}
                    className="absolute top-2 right-2 px-2 py-1 text-[11px] font-medium rounded border border-[#243044] bg-[#0D1117] text-slate-200 hover:bg-[#161E2B] flex items-center gap-1 cursor-pointer"
                  >
                    {copiedItem === 'git-manual' ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedItem === 'git-manual' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </details>
            </div>

            {updateResult && updateResult.steps.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Update Execution Steps
                </div>
                <div className="space-y-2">
                  {updateResult.steps.map((step) => (
                    <div
                      key={step.id}
                      className="p-2.5 rounded border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11] text-xs font-mono"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                          {step.status === 'ok' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                          )}
                          <span>{step.command}</span>
                        </span>
                        <span className="text-[11px] text-slate-500">{step.durationMs}ms</span>
                      </div>
                      {step.output && (
                        <pre className="mt-1.5 text-[11px] text-slate-600 dark:text-[#8B98A9] whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                          {step.output}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Debian 13 (Trixie) Quick Start
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Installs Node.js 22 LTS, OverWatch into <span className="font-mono">/opt/overwatch</span>, systemd service, optional AllStarLink 3, and Caddy HTTPS.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy('cmd', QUICK_INSTALL_CMD)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-[#1E2736] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-50 dark:hover:bg-[#161D2A] flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedItem === 'cmd' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedItem === 'cmd' ? 'Copied' : 'Copy Command'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadScript}
                  disabled={!docs?.installScriptText}
                  className="px-2.5 py-1.5 text-xs font-medium rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download install.sh</span>
                </button>
              </div>
            </div>
            <pre className="bg-[#090C11] text-cyan-300 font-mono text-xs p-4 rounded-md overflow-x-auto leading-relaxed">
{`# 1. Clone from GitHub (https://github.com/shawpbx/OverWatch-Radio-Console)
sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console

# 2. Install Core Console + AllStarLink 3 (Debian 13) + Caddy LAN HTTPS
sudo bash ./install.sh --with-asl3 --with-caddy

# Or with a public domain (automatic Let's Encrypt HTTPS)
sudo bash ./install.sh --with-asl3 --domain radio.example.org`}
            </pre>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                How-To Guide (INSTALL.md)
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">INSTALL.md</span>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[45vh] overflow-y-auto leading-relaxed whitespace-pre-wrap">
              {docs ? docs.installGuideText : 'Loading INSTALL.md...'}
            </pre>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Automated Installer Script (install.sh)
              </span>
              <button
                type="button"
                onClick={() => docs?.installScriptText && void handleCopy('script', docs.installScriptText)}
                disabled={!docs?.installScriptText}
                className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-[#1E2736] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-50 dark:hover:bg-[#161D2A] flex items-center gap-1.5 cursor-pointer"
              >
                {copiedItem === 'script' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedItem === 'script' ? 'Copied Script' : 'Copy Script'}</span>
              </button>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[50vh] overflow-y-auto leading-relaxed whitespace-pre">
              {docs ? docs.installScriptText : 'Loading install.sh...'}
            </pre>
          </section>
        </div>
      )}

      {tab === 'credits' && (
        <div className="space-y-5">
          {CREDIT_SECTIONS.map((section) => (
            <section
              key={section.heading}
              className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
                {section.heading}
              </h2>
              <ul className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {section.items.map((item) => (
                  <li key={item.title} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      {item.title}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-[#9AA7B8] leading-relaxed">
                      {item.description}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {tab === 'license' && (
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
            <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
              {docs?.licenseName || 'GNU General Public License v3.0 (GPL-3.0-or-later)'}
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">LICENSE.md</span>
          </div>
          <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[65vh] overflow-y-auto leading-relaxed whitespace-pre-wrap">
            {docs ? docs.licenseText : 'Loading LICENSE.md...'}
          </pre>
        </section>
      )}
    </div>
  );
};
