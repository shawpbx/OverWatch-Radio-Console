import React, { useEffect, useState } from 'react';
import { Radio, Send, Settings } from 'lucide-react';
import { apiRequest } from '../api';
import type { AudioTarget, ManagedInstance, PortLease } from '../types';

interface DiagStatus {
  pluginId: string;
  config: {
    loopbackTalkgroup?: string;
    txHoldMs?: number;
  };
  leases: PortLease[];
  instances: ManagedInstance[];
  targets: AudioTarget[];
}

export const DiagProbePanel: React.FC<{ onRefreshCore: () => Promise<void> }> = ({
  onRefreshCore,
}) => {
  const [status, setStatus] = useState<DiagStatus | null>(null);
  const [txMessage, setTxMessage] = useState('OverWatch Milestone 1 Audio Loopback Check');
  const [rxCallsign, setRxCallsign] = useState('K1TEST');
  const [rxDmr, setRxDmr] = useState('3109999');
  const [rxTg, setRxTg] = useState('TG 9990 (Parrot)');
  const [rxDuration, setRxDuration] = useState('2.8');
  const [talkgroupCfg, setTalkgroupCfg] = useState('TG 9990 (Parrot)');
  const [txHoldMs, setTxHoldMs] = useState('1800');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const data = await apiRequest<DiagStatus>('/api/plugins/diag-probe/status');
      setStatus(data);
      if (data.config.loopbackTalkgroup) setTalkgroupCfg(data.config.loopbackTalkgroup);
      if (data.config.txHoldMs) setTxHoldMs(String(data.config.txHoldMs));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to query diag-probe plugin.');
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const handleTestTx = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ durationMs: number; message: string }>(
        '/api/plugins/diag-probe/test-tx',
        {
          method: 'POST',
          body: { message: txMessage },
        }
      );
      setNotice(`TX Key-Up sent via /api/plugins/diag-probe/test-tx (${res.durationMs}ms). Watch SSE bus & Last Heard.`);
      await loadStatus();
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test TX failed.');
    }
  };

  const handleEchoRx = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/plugins/diag-probe/echo-rx', {
        method: 'POST',
        body: {
          callsign: rxCallsign,
          dmrId: rxDmr,
          talkgroup: rxTg,
          durationSec: Number(rxDuration),
        },
      });
      setNotice(`Logged RX packet from ${rxCallsign} (DMR ${rxDmr}) onto Unified SSE Event Bus & Last Heard.`);
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RX packet injection failed.');
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/plugins/diag-probe/config', {
        method: 'PUT',
        body: {
          loopbackTalkgroup: talkgroupCfg,
          txHoldMs: Number(txHoldMs),
        },
      });
      setNotice('Diagnostic plugin settings persisted (included in Backup snapshots).');
      await loadStatus();
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Config update failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          RF Loopback & Diagnostics
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Plugin UI dynamically mounted by <span className="font-mono">diag-probe</span> · Routed through Core fail-closed middleware at <span className="font-mono">/api/plugins/diag-probe/*</span>.
        </p>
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

      {/* Bound Core Resources */}
      {status && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Allocated Port Broker Lease</div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-amber-600 dark:text-amber-400">
              {status.leases[0]
                ? `${status.leases[0].protocol.toUpperCase()} ${status.leases[0].port}`
                : 'Unassigned'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-[#7B8899]">
              Pool: {status.leases[0]?.poolId || 'none'}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Isolated Systemd Unit</div>
            <div className="mt-1.5 font-mono text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
              {status.instances[0]?.unitName || 'None'}
            </div>
            <div className="mt-1 text-xs font-mono text-emerald-600 dark:text-emerald-400">
              State: {status.instances[0]?.state || 'inactive'} ·{' '}
              {status.instances[0]?.enabledAtBoot ? 'boot-enabled' : 'boot-disabled'}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Exposed Audio Target</div>
            <div className="mt-1.5 font-mono text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              {status.targets[0]?.id || 'None'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-[#7B8899]">
              {status.targets[0]?.channel} · {status.targets[0]?.txCount || 0} TX events
            </div>
          </div>
        </div>
      )}

      {/* Interactive Loopback Tools */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            <Radio className="w-4 h-4 text-amber-500" />
            <span>TX Key-Up Loopback Test</span>
          </div>
          <form onSubmit={handleTestTx} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">
                Loopback Transmission Note
              </label>
              <input
                type="text"
                value={txMessage}
                onChange={(e) => setTxMessage(e.target.value)}
                className="w-full h-9 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md cursor-pointer"
            >
              Key Up Loopback Audio Target
            </button>
          </form>
        </section>

        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            <Send className="w-4 h-4 text-emerald-500" />
            <span>Emit Test RX Frame (Last Heard & SSE Bus)</span>
          </div>
          <form onSubmit={handleEchoRx} className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">RX Callsign</label>
              <input
                type="text"
                required
                value={rxCallsign}
                onChange={(e) => setRxCallsign(e.target.value.toUpperCase())}
                className="w-full h-9 px-2.5 text-xs font-mono uppercase bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">7-Digit DMR ID</label>
              <input
                type="text"
                required
                pattern="\d{7}"
                value={rxDmr}
                onChange={(e) => setRxDmr(e.target.value.replace(/\D/g, '').slice(0, 7))}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Talkgroup</label>
              <input
                type="text"
                required
                value={rxTg}
                onChange={(e) => setRxTg(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Duration (sec)</label>
              <input
                type="number"
                step="0.1"
                min="0.5"
                max="120"
                value={rxDuration}
                onChange={(e) => setRxDuration(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div className="col-span-2">
              <button
                type="submit"
                className="px-4 py-2 border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 font-semibold text-xs rounded-md cursor-pointer"
              >
                Push RX Frame to Event Bus
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Persisted Plugin Settings */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4 max-w-2xl">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
          <Settings className="w-4 h-4 text-slate-400" />
          <span>Plugin Persisted Configuration</span>
        </div>
        <form onSubmit={handleSaveConfig} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div className="sm:col-span-1">
            <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Talkgroup Channel</label>
            <input
              type="text"
              value={talkgroupCfg}
              onChange={(e) => setTalkgroupCfg(e.target.value)}
              className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">TX Hold (ms)</label>
            <input
              type="number"
              min={500}
              max={10000}
              value={txHoldMs}
              onChange={(e) => setTxHoldMs(e.target.value)}
              className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
          </div>
          <button
            type="submit"
            className="h-9 px-4 border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-xs font-medium rounded-md cursor-pointer"
          >
            Save Plugin Config
          </button>
        </form>
      </section>
    </div>
  );
};

export const NetBeaconPanel: React.FC<{
  audioTargets: AudioTarget[];
  onRefreshCore: () => Promise<void>;
}> = ({ audioTargets, onRefreshCore }) => {
  const [targetId, setTargetId] = useState(audioTargets[0]?.id || 'diag-loopback-0');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleAnnounce = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ text: string; targetId: string }>(
        '/api/plugins/net-beacon/announce-now',
        {
          method: 'POST',
          body: { targetId, text },
        }
      );
      setNotice(`Transmitted station ID on ${res.targetId}: "${res.text}"`);
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to transmit announcement.');
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          Station ID Announcer
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Plugin <span className="font-mono">net-beacon</span> · Depends on <span className="font-mono">diag-probe</span> · Consumes the Core Audio Target Registry.
        </p>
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

      <form
        onSubmit={handleAnnounce}
        className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-4"
      >
        <div>
          <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">
            Destination Audio Target
          </label>
          <select
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className="w-full h-10 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
          >
            {audioTargets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} — {t.name} ({t.mode})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">
            Custom Announcement Text (leave blank for automatic Callsign + Grid ID)
          </label>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Automatic callsign & Maidenhead grid announcement"
            className="w-full h-10 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
          />
        </div>

        <button
          type="submit"
          className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md cursor-pointer"
        >
          Transmit Station ID Now
        </button>
      </form>
    </div>
  );
};
