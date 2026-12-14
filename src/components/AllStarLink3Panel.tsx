import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Link2,
  RefreshCw,
  Save,
  Terminal,
  Unlink,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';
import type { AudioTarget, ManagedInstance, PortLease } from '../types';

interface Asl3Config {
  nodeNumber: string;
  channelDriver: 'SimpleUSB' | 'USRP' | 'Pseudo';
  duplexMode: 0 | 1 | 2 | 3 | 4;
  telemetryMode: 'full' | 'timed' | 'minimal';
  allowConnections: boolean;
  nodelistRefreshMinutes: number;
  usrpBridgeEnabled: boolean;
}

interface Asl3LinkedNode {
  nodeNumber: string;
  mode: 'transceive' | 'monitor';
  connectedAt: string;
}

interface Asl3HostPreflight {
  osPrettyName: string;
  osId: string;
  osVersionId: string;
  osCodename: string;
  isDebian13Trixie: boolean;
  isRoot: boolean;
  passwordlessSudo: boolean;
  canExecuteNativeInstall: boolean;
  packages: {
    name: string;
    description: string;
    installed: boolean;
    version: string | null;
  }[];
  binaries: {
    name: string;
    available: boolean;
    path: string | null;
  }[];
  repoDebUrl: string;
  commands: string[];
  checkedAt: string;
}

interface Asl3InstallRun {
  ranAt: string;
  mode: 'native' | 'preflight-only';
  succeeded: boolean;
  summary: string;
  steps: {
    id: string;
    command: string;
    status: 'pending' | 'ok' | 'skipped' | 'error';
    output: string;
    durationMs: number;
  }[];
}

interface Asl3StatusPayload {
  pluginId: string;
  config: Asl3Config;
  linkedNodes: Asl3LinkedNode[];
  leases: PortLease[];
  instances: ManagedInstance[];
  targets: AudioTarget[];
  preflight: Asl3HostPreflight;
  lastInstallRun: Asl3InstallRun | null;
  configs: {
    rptConf: string;
    iaxConf: string;
  };
}

type Asl3Tab = 'installer' | 'links' | 'config' | 'files';

export const AllStarLink3Panel: React.FC<{ onRefreshCore: () => Promise<void> }> = ({
  onRefreshCore,
}) => {
  const [tab, setTab] = useState<Asl3Tab>('installer');
  const [data, setData] = useState<Asl3StatusPayload | null>(null);
  const [form, setForm] = useState<Asl3Config | null>(null);
  const [targetNode, setTargetNode] = useState('');
  const [linkMode, setLinkMode] = useState<'transceive' | 'monitor'>('transceive');
  const [dtmfInput, setDtmfInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const payload = await apiRequest<Asl3StatusPayload>('/api/plugins/allstarlink3/status');
      setData(payload);
      setForm(payload.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AllStarLink 3 status.');
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Clipboard write failed in this browser context.');
    }
  };

  const handleRunInstaller = async () => {
    setBusy('install');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        preflight: Asl3HostPreflight;
        installRun: Asl3InstallRun;
      }>('/api/plugins/allstarlink3/install-packages', { method: 'POST' });

      setData((prev) =>
        prev ? { ...prev, preflight: res.preflight, lastInstallRun: res.installRun } : prev
      );
      if (res.installRun.succeeded) {
        setNotice(res.installRun.summary);
      } else {
        setError(res.installRun.summary);
      }
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Installer execution failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRecheckPreflight = async () => {
    setBusy('preflight');
    setError(null);
    try {
      const preflight = await apiRequest<Asl3HostPreflight>('/api/plugins/allstarlink3/preflight');
      setData((prev) => (prev ? { ...prev, preflight } : prev));
      setNotice('Host OS and Debian 13 ASL3 package check refreshed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preflight check failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleUpdateNodelist = async () => {
    setBusy('nodelist');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; output: string }>(
        '/api/plugins/allstarlink3/nodelist/update',
        { method: 'POST' }
      );
      if (res.ok) setNotice(res.output);
      else setError(res.output);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Nodelist update failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleConnectNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('connect');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ linkedNodes: Asl3LinkedNode[]; note: string }>(
        '/api/plugins/allstarlink3/nodes/connect',
        {
          method: 'POST',
          body: { targetNode, mode: linkMode },
        }
      );
      setData((prev) => (prev ? { ...prev, linkedNodes: res.linkedNodes } : prev));
      setTargetNode('');
      setNotice(`Linked node ${targetNode} (${linkMode}). ${res.note}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect node.');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnectNode = async (nodeNumber: string) => {
    setBusy(`disconnect:${nodeNumber}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ linkedNodes: Asl3LinkedNode[] }>(
        '/api/plugins/allstarlink3/nodes/disconnect',
        {
          method: 'POST',
          body: { targetNode: nodeNumber },
        }
      );
      setData((prev) => (prev ? { ...prev, linkedNodes: res.linkedNodes } : prev));
      setNotice(`Disconnected node ${nodeNumber}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect node.');
    } finally {
      setBusy(null);
    }
  };

  const handleSendDtmf = async (command: string) => {
    setBusy(`dtmf:${command}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ command: string; output: string }>(
        '/api/plugins/allstarlink3/dtmf',
        {
          method: 'POST',
          body: { command },
        }
      );
      setNotice(`DTMF ${res.command}: ${res.output}`);
      setDtmfInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DTMF command failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setBusy('config');
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/plugins/allstarlink3/config', {
        method: 'PUT',
        body: form,
      });
      await loadStatus();
      await onRefreshCore();
      setNotice('ASL3 node configuration saved and rpt.conf / iax.conf regenerated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save ASL3 configuration.');
    } finally {
      setBusy(null);
    }
  };

  if (!data || !form) {
    return (
      <div className="p-6 text-xs font-mono text-slate-500">
        Loading AllStarLink 3 plugin state and Debian 13 host preflight...
      </div>
    );
  }

  const iaxLease = data.leases.find((l) => l.poolId === 'asl-iax');
  const usrpLease = data.leases.find((l) => l.poolId === 'dvswitch-usrp');
  const installScriptText = data.preflight.commands.join('\n');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            AllStarLink 3 (ASL3)
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            Plugin #1 · Target OS: Debian 13 (Trixie) · Node{' '}
            <span className="font-mono text-slate-900 dark:text-[#E6EDF3] font-semibold">
              {data.config.nodeNumber}
            </span>{' '}
            · Fail-closed route <span className="font-mono">/api/plugins/allstarlink3/*</span>
          </p>
        </div>

        {/* Segmented Tab Navigation */}
        <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md overflow-x-auto shrink-0">
          {(
            [
              { id: 'installer', label: 'Debian 13 Installer' },
              { id: 'links', label: 'Node Links & DTMF' },
              { id: 'config', label: 'Node Config' },
              { id: 'files', label: 'rpt.conf / iax.conf' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === t.id
                  ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                  : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Bound Core Infrastructure Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">IAX2 Port Lease</div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
            {iaxLease ? `UDP ${iaxLease.port}` : 'Unassigned'}
          </div>
          <div className="mt-1 text-xs font-mono text-slate-500 dark:text-[#7B8899]">
            Pool: {iaxLease?.poolId || 'asl-iax'}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">USRP Cross-Mode Bridge</div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums">
            {usrpLease ? `UDP ${usrpLease.port}` : 'Disabled'}
          </div>
          <div className="mt-1 text-xs font-mono text-slate-500 dark:text-[#7B8899]">
            {usrpLease ? 'Ready for DVSwitch Plugin #2' : 'Enable in Node Config'}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Isolated Systemd Unit</div>
          <div className="mt-1.5 font-mono text-xs font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
            {data.instances[0]?.unitName || 'Not registered'}
          </div>
          <div className="mt-1 text-xs font-mono text-emerald-600 dark:text-emerald-400">
            {data.instances[0]?.state || 'inactive'} ·{' '}
            {data.instances[0]?.enabledAtBoot ? 'boot-enabled' : 'boot-disabled'}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Core Audio Target</div>
          <div className="mt-1.5 font-mono text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
            {data.targets[0]?.id || 'None'}
          </div>
          <div className="mt-1 text-xs font-mono text-slate-500 dark:text-[#7B8899]">
            Mode: {data.targets[0]?.mode || 'ASL3'} · {data.targets[0]?.txCount || 0} TX
          </div>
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

      {/* TAB 1: DEBIAN 13 (TRIXIE) INSTALLER */}
      {tab === 'installer' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
            {/* Official Debian 13 Installation Commands & Action */}
            <section className="xl:col-span-3 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Debian 13 (Trixie) ASL3 Installation Pipeline
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                    Configures the official AllStarLink APT repository and installs <span className="font-mono">asl3</span> and <span className="font-mono">asl3-update-nodelist</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => copyText('commands', installScriptText)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedKey === 'commands' ? 'Copied' : 'Copy Commands'}</span>
                </button>
              </div>

              <pre className="bg-[#090C11] border border-[#1E2736] rounded-md p-4 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
                {installScriptText}
              </pre>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
                  Host OS:{' '}
                  <span className="text-slate-900 dark:text-[#E6EDF3] font-medium">
                    {data.preflight.osPrettyName}
                  </span>{' '}
                  ·{' '}
                  <span
                    className={
                      data.preflight.isDebian13Trixie
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-amber-600 dark:text-amber-400 font-semibold'
                    }
                  >
                    {data.preflight.isDebian13Trixie ? 'Debian 13 Trixie Verified' : 'Non-Trixie / Container Host'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleRecheckPreflight}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy === 'preflight' ? 'animate-spin' : ''}`} />
                    <span>Re-check Host</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleUpdateNodelist}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Run Nodelist Updater
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleRunInstaller}
                    className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {busy === 'install'
                        ? 'Running Installer...'
                        : data.preflight.canExecuteNativeInstall
                        ? 'Install ASL3 Packages'
                        : 'Run Preflight & Verify'}
                    </span>
                  </button>
                </div>
              </div>
            </section>

            {/* Included Packages & Host Binary Status */}
            <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Included Packages & Host Readiness
              </h2>

              <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {data.preflight.packages.map((pkg) => (
                  <div key={pkg.name} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div>
                      <div className="font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                        {pkg.name}
                      </div>
                      <div className="text-slate-500 dark:text-[#8B98A9] mt-0.5">{pkg.description}</div>
                    </div>
                    <div className="font-mono shrink-0 flex items-center gap-1.5">
                      {pkg.installed ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {pkg.version || 'Installed'}
                          </span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-3.5 h-3.5 text-slate-400" />
                          <span className="text-slate-500 dark:text-[#8B98A9]">Not installed</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736]">
                <div className="text-xs font-medium text-slate-500 dark:text-[#8B98A9] mb-2">
                  Host Tooling & Binaries
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                  {data.preflight.binaries.map((b) => (
                    <div key={b.name} className="flex items-center gap-1.5">
                      {b.available ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      <span className="text-slate-800 dark:text-slate-200 truncate">{b.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Installer Execution Step Results */}
          {data.lastInstallRun && (
            <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  <Terminal className="w-4 h-4 text-amber-500" />
                  <span>
                    Last Installer Run ({data.lastInstallRun.mode}) —{' '}
                    {new Date(data.lastInstallRun.ranAt).toLocaleTimeString([], { hour12: false })}
                  </span>
                </div>
                <span
                  className={`text-xs font-mono font-semibold ${
                    data.lastInstallRun.succeeded
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {data.lastInstallRun.succeeded ? 'SUCCEEDED' : 'PREFLIGHT / ACTION REQUIRED'}
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {data.lastInstallRun.steps.map((step) => (
                  <div key={step.id} className="px-5 py-3 text-xs font-mono space-y-1">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-slate-900 dark:text-[#E6EDF3] font-semibold">
                        $ {step.command}
                      </span>
                      <span
                        className={
                          step.status === 'ok'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : step.status === 'error'
                            ? 'text-rose-500'
                            : 'text-slate-500 dark:text-[#8B98A9]'
                        }
                      >
                        {step.status.toUpperCase()}
                        {step.durationMs > 0 ? ` · ${step.durationMs}ms` : ''}
                      </span>
                    </div>
                    <div className="text-slate-500 dark:text-[#8B98A9] whitespace-pre-wrap break-words">
                      {step.output}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: NODE LINKS & DTMF */}
      {tab === 'links' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Linked AllStarLink Nodes ({data.linkedNodes.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
                  Dispatches fixed-argument asterisk -rx rpt fun commands (*3 transceive, *2 monitor, *1 disconnect)
                </p>
              </div>

              <form onSubmit={handleConnectNode} className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  pattern="\d{4,7}"
                  value={targetNode}
                  onChange={(e) => setTargetNode(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="Node # (e.g. 55553)"
                  className="h-8 w-36 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
                <select
                  value={linkMode}
                  onChange={(e) => setLinkMode(e.target.value as 'transceive' | 'monitor')}
                  className="h-8 px-2 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                >
                  <option value="transceive">Transceive (*3)</option>
                  <option value="monitor">Monitor (*2)</option>
                </select>
                <button
                  type="submit"
                  disabled={busy !== null}
                  className="h-8 px-3 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Connect</span>
                </button>
              </form>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                    <th className="py-2.5 px-4">Remote Node</th>
                    <th className="py-2.5 px-4">Link Mode</th>
                    <th className="py-2.5 px-4">Connected Since</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono tabular-nums">
                  {data.linkedNodes.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 px-4 text-center font-sans text-slate-500 dark:text-[#8B98A9]">
                        No active remote AllStarLink links. Enter a 4–7 digit node number above to connect.
                      </td>
                    </tr>
                  ) : (
                    data.linkedNodes.map((n) => (
                      <tr key={n.nodeNumber}>
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-[#E6EDF3]">
                          Node {n.nodeNumber}
                        </td>
                        <td className="py-3 px-4 text-emerald-600 dark:text-emerald-400">
                          {n.mode === 'transceive' ? 'Transceive (*3)' : 'Monitor (*2)'}
                        </td>
                        <td className="py-3 px-4 text-slate-500 dark:text-[#8B98A9]">
                          {new Date(n.connectedAt).toLocaleTimeString([], { hour12: false })}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => handleDisconnectNode(n.nodeNumber)}
                            className="px-2.5 py-1 text-xs border border-rose-500/40 text-rose-500 hover:bg-rose-500/10 rounded inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Unlink className="w-3 h-3" />
                            <span>Disconnect</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Quick DTMF Macro Dispatch
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                Standard app_rpt functions validated against strict DTMF allowlist
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2">
              {[
                { code: '*70', label: 'Node Connection Status (*70)' },
                { code: '*80', label: 'Force Station ID (*80)' },
                { code: '*81', label: 'Announce Station Time (*81)' },
                { code: '*76', label: 'Disconnect All Links (*76)' },
              ].map((m) => (
                <button
                  key={m.code}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleSendDtmf(m.code)}
                  className="px-3 py-2 text-left text-xs font-mono border border-slate-200 dark:border-[#243044] hover:border-amber-500/50 hover:bg-amber-500/5 text-slate-800 dark:text-slate-200 rounded-md transition-colors cursor-pointer"
                >
                  {m.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (dtmfInput.trim()) void handleSendDtmf(dtmfInput.trim());
              }}
              className="pt-3 border-t border-slate-200 dark:border-[#1E2736] flex gap-2"
            >
              <input
                type="text"
                value={dtmfInput}
                onChange={(e) => setDtmfInput(e.target.value.toUpperCase())}
                placeholder="Custom DTMF (*99...)"
                maxLength={16}
                className="flex-1 h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
              <button
                type="submit"
                disabled={busy !== null || !dtmfInput.trim()}
                className="h-9 px-3 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
              >
                Send
              </button>
            </form>
          </section>
        </div>
      )}

      {/* TAB 3: NODE CONFIGURATION */}
      {tab === 'config' && (
        <form
          onSubmit={handleSaveConfig}
          className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-5 max-w-3xl"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                AllStarLink Node Number
              </label>
              <input
                type="text"
                required
                pattern="\d{4,7}"
                value={form.nodeNumber}
                onChange={(e) =>
                  setForm({ ...form, nodeNumber: e.target.value.replace(/\D/g, '').slice(0, 7) })
                }
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Channel Driver (rxchannel)
              </label>
              <select
                value={form.channelDriver}
                onChange={(e) =>
                  setForm({
                    ...form,
                    channelDriver: e.target.value as Asl3Config['channelDriver'],
                  })
                }
                className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                <option value="USRP">USRP (Cross-Mode / DVSwitch Ready)</option>
                <option value="SimpleUSB">SimpleUSB (RF Radio Interface)</option>
                <option value="Pseudo">Pseudo (Hub / Allmon Bridge)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Duplex Mode
              </label>
              <select
                value={form.duplexMode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    duplexMode: Number(e.target.value) as Asl3Config['duplexMode'],
                  })
                }
                className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                <option value={0}>0 — Half-duplex, no telemetry or hang time</option>
                <option value={1}>1 — Half-duplex with telemetry & hang time (Simplex/Bridge)</option>
                <option value={2}>2 — Full-duplex with telemetry (Repeater)</option>
                <option value={3}>3 — Full-duplex, no repeat audio</option>
                <option value={4}>4 — Full-duplex, repeat audio only during telemetry</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Nodelist Updater Interval (minutes)
              </label>
              <input
                type="number"
                min={5}
                max={1440}
                value={form.nodelistRefreshMinutes}
                onChange={(e) =>
                  setForm({ ...form, nodelistRefreshMinutes: Number(e.target.value) })
                }
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Telemetry Policy
              </label>
              <select
                value={form.telemetryMode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    telemetryMode: e.target.value as Asl3Config['telemetryMode'],
                  })
                }
                className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                <option value="timed">Timed (Recommended)</option>
                <option value="full">Full Telemetry</option>
                <option value="minimal">Minimal</option>
              </select>
            </div>

            <div className="flex items-center pt-5">
              <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.usrpBridgeEnabled}
                  onChange={(e) => setForm({ ...form, usrpBridgeEnabled: e.target.checked })}
                  className="rounded border-slate-300 dark:border-[#243044] text-amber-500"
                />
                <span>Reserve USRP UDP bridge port from dvswitch-usrp pool</span>
              </label>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] flex justify-end">
            <button
              type="submit"
              disabled={busy !== null}
              className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-semibold text-xs rounded-md flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{busy === 'config' ? 'Saving...' : 'Save & Regenerate Conf Files'}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 4: GENERATED CONFIGS */}
      {tab === 'files' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                <FileCode2 className="w-4 h-4 text-amber-500" />
                <span>rpt.conf ({data.instances[0]?.instanceDir}/rpt.conf)</span>
              </div>
              <button
                type="button"
                onClick={() => copyText('rpt', data.configs.rptConf)}
                className="text-xs font-medium text-slate-500 hover:text-amber-500 cursor-pointer"
              >
                {copiedKey === 'rpt' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-4 overflow-x-auto leading-relaxed">
              {data.configs.rptConf}
            </pre>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                <FileCode2 className="w-4 h-4 text-amber-500" />
                <span>iax.conf ({data.instances[0]?.instanceDir}/iax.conf)</span>
              </div>
              <button
                type="button"
                onClick={() => copyText('iax', data.configs.iaxConf)}
                className="text-xs font-medium text-slate-500 hover:text-amber-500 cursor-pointer"
              >
                {copiedKey === 'iax' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-4 overflow-x-auto leading-relaxed">
              {data.configs.iaxConf}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
};
