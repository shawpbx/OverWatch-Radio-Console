import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  Network,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { apiRequest } from '../api';
import type {
  FleetConflictAlert,
  FleetNodeBeacon,
  FleetSnapshot,
} from '../types';

const MODE_OPTIONS = ['ASL3', 'FM', 'DMR', 'YSF', 'P25', 'NXDN', 'D-Star'] as const;

function getSafeExternalUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatUptimeShort(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatRfReadout(rf: FleetNodeBeacon['rf']): { primary: string; detail: string } {
  const rx = rf?.rxFreqMhz;
  const tx = rf?.txFreqMhz;
  if (rx === null && tx === null) {
    return { primary: 'No RF Radio', detail: rf?.toneOrCc || 'Bridge / Network Only' };
  }
  if (rx !== null && tx !== null) {
    if (Math.abs(rx - tx) < 0.0001) {
      return {
        primary: `${rx.toFixed(4)} MHz`,
        detail: `Simplex${rf?.toneOrCc ? ` · ${rf.toneOrCc}` : ''}`,
      };
    }
    const offset = tx - rx;
    const sign = offset > 0 ? '+' : '';
    return {
      primary: `RX ${rx.toFixed(4)} / TX ${tx.toFixed(4)} MHz`,
      detail: `${sign}${offset.toFixed(3)} MHz${rf?.toneOrCc ? ` · ${rf.toneOrCc}` : ''}`,
    };
  }
  const single = rx ?? tx ?? 0;
  return {
    primary: `${single.toFixed(4)} MHz`,
    detail: rf?.toneOrCc || 'RF Active',
  };
}

function portsObjectToLines(ports?: Record<string, number>): string {
  if (!ports) return '';
  return Object.entries(ports)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parsePortLines(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const eqIdx = line.indexOf('=');
    const colonIdx = line.indexOf(':');
    const sep = eqIdx !== -1 ? eqIdx : colonIdx;
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim().slice(0, 32);
    const port = Number.parseInt(line.slice(sep + 1).trim(), 10);
    if (key && Number.isInteger(port) && port >= 1 && port <= 65535) {
      out[key] = port;
    }
  }
  return out;
}

export const FleetStatusPage: React.FC = () => {
  const [snapshot, setSnapshot] = useState<FleetSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [sseLive, setSseLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [peerFilter, setPeerFilter] = useState<'all' | 'peers' | 'conflicts' | 'simulated'>('all');
  const [expandedPorts, setExpandedPorts] = useState<Record<string, boolean>>({});
  const [showSources, setShowSources] = useState(false);

  // Slide-over Drawer state (Manual Override & Peer Simulator)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'override' | 'simulator'>('override');
  const [savingOverride, setSavingOverride] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [simulatingPreset, setSimulatingPreset] = useState<string | null>(null);

  // Override Form Fields
  const [ovCallsign, setOvCallsign] = useState('');
  const [ovNodeId, setOvNodeId] = useState('');
  const [ovDmrId, setOvDmrId] = useState('');
  const [ovRxMhz, setOvRxMhz] = useState('');
  const [ovTxMhz, setOvTxMhz] = useState('');
  const [ovTone, setOvTone] = useState('');
  const [ovModes, setOvModes] = useState<string[]>([]);
  const [ovWebUrl, setOvWebUrl] = useState('');
  const [ovSiteNote, setOvSiteNote] = useState('');
  const [ovPortsText, setOvPortsText] = useState('');

  const hydrateOverrideForm = useCallback((snap: FleetSnapshot) => {
    const ov = snap.override || {};
    const local = snap.localNode;
    setOvCallsign(ov.callsign ?? local.callsign ?? '');
    setOvNodeId(ov.nodeId ?? local.nodeId ?? '');
    setOvDmrId(ov.dmrId ?? local.dmrId ?? '');
    setOvRxMhz(
      ov.rxFreqMhz !== undefined && ov.rxFreqMhz !== null
        ? String(ov.rxFreqMhz)
        : local.rf.rxFreqMhz !== null
        ? String(local.rf.rxFreqMhz)
        : ''
    );
    setOvTxMhz(
      ov.txFreqMhz !== undefined && ov.txFreqMhz !== null
        ? String(ov.txFreqMhz)
        : local.rf.txFreqMhz !== null
        ? String(local.rf.txFreqMhz)
        : ''
    );
    setOvTone(ov.toneOrCc ?? local.rf.toneOrCc ?? '');
    setOvModes(ov.activeModes && ov.activeModes.length > 0 ? ov.activeModes : local.activeModes);
    setOvWebUrl(ov.webUiUrl ?? local.webUiUrl ?? '');
    setOvSiteNote(ov.siteNote ?? local.siteNote ?? '');
    setOvPortsText(portsObjectToLines(ov.ports));
  }, []);

  const fetchInitialState = useCallback(async () => {
    try {
      const data = await apiRequest<FleetSnapshot>('/api/fleet/state');
      setSnapshot(data);
      hydrateOverrideForm(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load local fleet discovery state.');
    } finally {
      setLoading(false);
    }
  }, [hydrateOverrideForm]);

  useEffect(() => {
    void fetchInitialState();
  }, [fetchInitialState]);

  // Real-time Server-Sent Events subscription (/api/fleet/stream)
  useEffect(() => {
    const es = new EventSource('/api/fleet/stream', { withCredentials: true });
    es.onopen = () => setSseLive(true);
    es.onerror = () => setSseLive(false);
    es.addEventListener('snapshot', (evt) => {
      try {
        const next = JSON.parse((evt as MessageEvent).data) as FleetSnapshot;
        setSnapshot(next);
        setSseLive(true);
        setLoading(false);
      } catch {
        // ignore malformed frame
      }
    });
    return () => {
      es.close();
      setSseLive(false);
    };
  }, []);

  // Close drawer on Escape
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const conflictingIds = useMemo(() => {
    const set = new Set<string>();
    for (const alert of snapshot?.conflicts || []) {
      for (const id of alert.involvedInstanceIds) set.add(id);
    }
    return set;
  }, [snapshot?.conflicts]);

  const filteredNodes = useMemo(() => {
    const all = snapshot?.nodes || [];
    const q = search.trim().toLowerCase();
    return all.filter((node) => {
      if (peerFilter === 'peers' && node.isSelf) return false;
      if (peerFilter === 'conflicts' && !conflictingIds.has(node.instanceId)) return false;
      if (peerFilter === 'simulated' && !node.isSimulated) return false;
      if (!q) return true;
      const portStr = Object.entries(node.ports || {})
        .map(([k, v]) => `${k}:${v}`)
        .join(' ');
      return (
        node.callsign.toLowerCase().includes(q) ||
        node.nodeId.toLowerCase().includes(q) ||
        node.hostname.toLowerCase().includes(q) ||
        node.ipAddress.toLowerCase().includes(q) ||
        node.software.join(' ').toLowerCase().includes(q) ||
        node.activeModes.join(' ').toLowerCase().includes(q) ||
        portStr.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.nodes, search, peerFilter, conflictingIds]);

  const handleOpenDrawer = (tab: 'override' | 'simulator') => {
    if (snapshot) hydrateOverrideForm(snapshot);
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const handleRescan = async () => {
    setRescanning(true);
    setNotice(null);
    setError(null);
    try {
      const next = await apiRequest<FleetSnapshot>('/api/fleet/rescan', { method: 'POST' });
      setSnapshot(next);
      setNotice('Rescanned host configs & Docker socket and broadcast updated UDP heartbeat.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rescan failed.');
    } finally {
      setRescanning(false);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOverride(true);
    setError(null);
    setNotice(null);
    try {
      const next = await apiRequest<FleetSnapshot>('/api/fleet/override', {
        method: 'PUT',
        body: {
          callsign: ovCallsign.trim() || undefined,
          nodeId: ovNodeId.trim() || undefined,
          dmrId: ovDmrId.trim() || undefined,
          rxFreqMhz: ovRxMhz.trim() === '' ? null : Number.parseFloat(ovRxMhz),
          txFreqMhz: ovTxMhz.trim() === '' ? null : Number.parseFloat(ovTxMhz),
          toneOrCc: ovTone.trim() === '' ? null : ovTone.trim(),
          activeModes: ovModes,
          webUiUrl: ovWebUrl.trim() || undefined,
          siteNote: ovSiteNote.trim() || undefined,
          ports: parsePortLines(ovPortsText),
        },
      });
      setSnapshot(next);
      setNotice('Saved overrides to data/node-beacon.json and rebroadcast fleet heartbeat.');
      setDrawerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save override.');
    } finally {
      setSavingOverride(false);
    }
  };

  const handleSimulatePeer = async (
    preset: 'host-port' | 'gateway-overlap' | 'rf-proximity' | 'duplicate-id' | 'delayed' | 'healthy'
  ) => {
    setSimulatingPreset(preset);
    setError(null);
    setNotice(null);
    try {
      const next = await apiRequest<FleetSnapshot>('/api/fleet/simulate', {
        method: 'POST',
        body: { preset },
      });
      setSnapshot(next);
      setNotice(`Injected simulated peer (${preset}) into live fleet table.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Peer simulation failed.');
    } finally {
      setSimulatingPreset(null);
    }
  };

  const handleRemoveSimulated = async (instanceId?: string) => {
    setError(null);
    try {
      const url = instanceId
        ? `/api/fleet/simulate/${encodeURIComponent(instanceId)}`
        : '/api/fleet/simulate';
      const next = await apiRequest<FleetSnapshot>(url, { method: 'DELETE' });
      setSnapshot(next);
      setNotice(instanceId ? 'Removed simulated peer.' : 'Cleared all simulated peers.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove simulated peer.');
    }
  };

  const toggleMode = (mode: string) => {
    setOvModes((prev) =>
      prev.includes(mode) ? prev.filter((m) => m !== mode) : [...prev, mode]
    );
  };

  const togglePortRow = (instanceId: string) => {
    setExpandedPorts((prev) => ({ ...prev, [instanceId]: !prev[instanceId] }));
  };

  if (loading && !snapshot) {
    return (
      <div className="space-y-4">
        <div className="h-16 rounded-lg border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] animate-pulse" />
        <div className="h-44 rounded-lg border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] animate-pulse" />
        <div className="h-64 rounded-lg border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] animate-pulse" />
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="p-6 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-600 dark:text-rose-400">
        {error || 'Unable to reach Fleet Beacon Daemon.'}
      </div>
    );
  }

  const { localNode, nodes, conflicts, transport, sources } = snapshot;
  const criticalCount = conflicts.filter((c) => c.severity === 'critical').length;
  const warningCount = conflicts.filter((c) => c.severity === 'warning').length;
  const simulatedCount = nodes.filter((n) => n.isSimulated).length;
  const peerCount = nodes.filter((n) => !n.isSelf).length;
  const localRf = formatRfReadout(localNode.rf);
  const localPorts = Object.entries(localNode.ports || {});

  return (
    <div className="space-y-6">
      {/* Page Header & Primary Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Local Fleet Discovery &amp; Status
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-slate-500 dark:text-[#8B98A9] tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  sseLive ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
                aria-hidden="true"
              />
              <span>{sseLive ? 'SSE Stream Live' : 'Reconnecting'}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {transport.transport === 'multicast'
                ? `UDP Multicast ${transport.multicastGroup}:${transport.udpPort}`
                : transport.transport === 'broadcast'
                ? `UDP Broadcast 255.255.255.255:${transport.udpPort}`
                : `Local Discovery Mode (UDP ${transport.udpPort})`}
            </span>
            <span aria-hidden="true">·</span>
            <span>{transport.intervalSec}s Heartbeat</span>
            <span aria-hidden="true">·</span>
            <span>
              {nodes.length} Active Node{nodes.length === 1 ? '' : 's'} ({peerCount} Peer
              {peerCount === 1 ? '' : 's'})
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleRescan()}
            disabled={rescanning}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#171F2C] text-slate-700 dark:text-slate-200 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rescanning ? 'animate-spin' : ''}`} />
            <span>{rescanning ? 'Rescanning...' : 'Rescan Configs'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleOpenDrawer('simulator')}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:border-amber-500/50 hover:text-amber-600 dark:hover:text-amber-400 text-slate-700 dark:text-slate-200 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>Simulate Peer{simulatedCount > 0 ? ` (${simulatedCount})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={() => handleOpenDrawer('override')}
            className="px-3.5 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Node Override</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Notifications */}
      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="cursor-pointer opacity-75 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
            className="cursor-pointer opacity-75 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 1. Collision Alert Banner */}
      {conflicts.length > 0 ? (
        <section
          aria-label="Fleet collision alerts"
          className={`rounded-lg border p-5 space-y-3 ${
            criticalCount > 0
              ? 'border-rose-500/40 bg-rose-500/10'
              : 'border-amber-500/40 bg-amber-500/10'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-black/10 dark:border-white/10">
            <div className="flex items-center gap-2.5">
              {criticalCount > 0 ? (
                <AlertOctagon className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Fleet Collision &amp; Interference Alerts Detected
                </h2>
                <p className="text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  {criticalCount > 0 ? `${criticalCount} Critical` : '0 Critical'} ·{' '}
                  {warningCount > 0 ? `${warningCount} Warning` : '0 Warnings'}
                </p>
              </div>
            </div>
            {simulatedCount > 0 && (
              <button
                type="button"
                onClick={() => void handleRemoveSimulated()}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-[#2E3C54] bg-white/80 dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:text-rose-500 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear {simulatedCount} Simulated Peer{simulatedCount === 1 ? '' : 's'}
              </button>
            )}
          </div>

          <ul className="divide-y divide-black/10 dark:divide-white/10">
            {conflicts.map((alert: FleetConflictAlert) => (
              <li key={alert.id} className="py-3 first:pt-0 last:pb-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`font-mono font-semibold ${
                      alert.severity === 'critical'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    [{alert.severity === 'critical' ? 'CRITICAL' : 'WARNING'}]
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    {alert.title}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                  {alert.message}
                </p>
                <p className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    Recommended Fix:
                  </span>{' '}
                  {alert.fixHint}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              <strong>All Clear:</strong> Zero host port collisions, NAT gateway overlaps, ±25 kHz RF proximity conflicts, or duplicate IDs across {nodes.length} active node{nodes.length === 1 ? '' : 's'}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => handleOpenDrawer('simulator')}
            className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Test with Simulated Peer
          </button>
        </section>
      )}

      {/* 2. "This Local Node" Hero Card */}
      <section className="rounded-lg border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-5 border-b border-slate-200 dark:border-[#1E2736]">
          <div className="flex items-start gap-4 min-w-0">
            <div className="w-12 h-12 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
              <Radio className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-amber-600 dark:text-amber-400">
                This Local Node · Broadcasting Every {transport.intervalSec}s
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-2xl font-mono font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
                  {localNode.callsign}
                </h2>
                <span className="text-sm font-mono text-slate-600 dark:text-[#9AA7B8] tabular-nums">
                  Node {localNode.nodeId}
                  {localNode.dmrId ? ` · DMR ${localNode.dmrId}` : ''}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-slate-500 dark:text-[#8B98A9] tabular-nums">
                <span>{localNode.hostname}</span>
                <span aria-hidden="true">·</span>
                <span>{localNode.ipAddress}</span>
                <span aria-hidden="true">·</span>
                <span>Uptime {formatUptimeShort(localNode.uptimeSec)}</span>
              </div>
              {localNode.siteNote && (
                <p className="mt-1.5 text-xs text-slate-600 dark:text-[#9AA7B8]">
                  {localNode.siteNote}
                </p>
              )}
            </div>
          </div>

          {/* Active Mode Pills (explicitly requested by user) */}
          <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {localNode.activeModes.map((mode) => (
                <span
                  key={mode}
                  className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs font-mono font-semibold"
                >
                  {mode}
                </span>
              ))}
            </div>
            <div className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              Stack: {localNode.software.join(' · ')}
            </div>
          </div>
        </div>

        {/* Local RF Frequency + Bound Ports Split */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* RF Readout */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
              Local RF Allocation
            </div>
            <div className="text-base font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
              {localRf.primary}
            </div>
            <div className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              {localRf.detail}
            </div>
          </div>

          {/* Bound Ports */}
          <div className="lg:col-span-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                Advertised Network Ports ({localPorts.length})
              </div>
              <button
                type="button"
                onClick={() => setShowSources((v) => !v)}
                className="text-xs font-medium text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white flex items-center gap-1 cursor-pointer"
              >
                {showSources ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                <span>Config Scraper Sources</span>
              </button>
            </div>

            {localPorts.length === 0 ? (
              <div className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
                No radio service ports detected yet. Use Node Override to declare custom ports.
              </div>
            ) : (
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-mono tabular-nums">
                {localPorts.map(([label, port]) => (
                  <span key={label} className="text-slate-700 dark:text-slate-300">
                    <span className="text-slate-400 dark:text-[#667489]">{label}:</span>{' '}
                    <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{port}</span>
                  </span>
                ))}
              </div>
            )}

            {showSources && (
              <div className="pt-3 mt-2 border-t border-slate-200 dark:border-[#1E2736] grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {sources.map((src) => (
                  <div
                    key={src.path}
                    className="p-2.5 rounded border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17]"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {src.label}
                      </span>
                      <span
                        className={
                          src.found
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-400 dark:text-[#667489]'
                        }
                      >
                        {src.found ? 'Detected' : 'Absent'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-[#8B98A9] truncate">
                      {src.detail}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Discovered Network Peers Table */}
      <section className="rounded-lg border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Discovered Fleet Nodes &amp; LAN Peers
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Live multicast/broadcast peer table · Delayed &gt;20s · Stale &gt;30s · Expired &gt;60s
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter callsign, IP, port..."
                className="h-8 pl-8 pr-3 w-48 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-200 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded-md">
              {(
                [
                  ['all', `All (${nodes.length})`],
                  ['peers', `Peers (${peerCount})`],
                  ['conflicts', `Conflicts (${conflictingIds.size})`],
                  ['simulated', `Simulated (${simulatedCount})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPeerFilter(id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    peerFilter === id
                      ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3]'
                      : 'text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                <th className="py-2.5 px-4">Heartbeat</th>
                <th className="py-2.5 px-4">Node / Callsign</th>
                <th className="py-2.5 px-4">Host &amp; Console</th>
                <th className="py-2.5 px-4">Software Stack</th>
                <th className="py-2.5 px-4">RF &amp; Tone/CC</th>
                <th className="py-2.5 px-4 text-right">Ports</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs">
              {filteredNodes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-4 text-center text-slate-500 dark:text-[#8B98A9]">
                    {nodes.length <= 1 && peerFilter === 'peers' ? (
                      <div className="space-y-2">
                        <div>
                          Listening on UDP {transport.multicastGroup}:{transport.udpPort} — no remote LAN peers heard yet.
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOpenDrawer('simulator')}
                          className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] text-slate-700 dark:text-slate-200 hover:border-amber-500/50 cursor-pointer"
                        >
                          Open Peer Simulator
                        </button>
                      </div>
                    ) : (
                      'No discovered fleet nodes match your current filter.'
                    )}
                  </td>
                </tr>
              ) : (
                filteredNodes.map((node) => {
                  const status = node.status || 'active';
                  const rfInfo = formatRfReadout(node.rf);
                  const portEntries = Object.entries(node.ports || {});
                  const isExpanded = Boolean(expandedPorts[node.instanceId]);
                  const safeUrl = getSafeExternalUrl(node.webUiUrl);
                  const hasConflict = conflictingIds.has(node.instanceId);

                  return (
                    <React.Fragment key={node.instanceId}>
                      <tr
                        className={`hover:bg-slate-50 dark:hover:bg-[#141B27] transition-colors ${
                          hasConflict ? 'bg-rose-500/[0.04]' : ''
                        }`}
                      >
                        {/* Live Heartbeat Dot + Label */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                status === 'active'
                                  ? 'bg-emerald-500'
                                  : status === 'delayed'
                                  ? 'bg-amber-400'
                                  : 'bg-rose-500'
                              }`}
                              aria-hidden="true"
                            />
                            <span
                              className={
                                status === 'active'
                                  ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                  : status === 'delayed'
                                  ? 'text-amber-600 dark:text-amber-400 font-medium'
                                  : 'text-rose-600 dark:text-rose-400 font-medium'
                              }
                            >
                              {status === 'active'
                                ? 'Active'
                                : status === 'delayed'
                                ? 'Delayed'
                                : 'Stale'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400 dark:text-[#667489]">
                            {node.isSelf ? 'Local' : `${node.ageSec ?? 0}s ago`}
                          </div>
                        </td>

                        {/* Node / Callsign */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2 font-mono">
                            <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">
                              {node.callsign}
                            </span>
                            <span className="text-slate-500 dark:text-[#8B98A9] tabular-nums">
                              #{node.nodeId}
                            </span>
                            {node.isSelf && (
                              <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                                SELF
                              </span>
                            )}
                            {node.isSimulated && (
                              <span className="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                                SIM
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#7B8899] truncate max-w-[220px]">
                            {node.dmrId ? `DMR ${node.dmrId}` : ''}
                            {node.dmrId && node.siteNote ? ' · ' : ''}
                            {node.siteNote || (!node.dmrId ? node.activeModes.join(' · ') : '')}
                          </div>
                        </td>

                        {/* Hostname & Clickable Web Console Link */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono">
                          <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
                            <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            {safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-amber-600 dark:hover:text-amber-400 underline decoration-slate-300 dark:decoration-[#2E3C54] underline-offset-2 inline-flex items-center gap-1"
                              >
                                <span>{node.hostname}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            ) : (
                              <span>{node.hostname}</span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#7B8899] tabular-nums">
                            {node.ipAddress} · up {formatUptimeShort(node.uptimeSec)}
                          </div>
                        </td>

                        {/* Software Stack Badges */}
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1">
                            {node.software.map((sw) => (
                              <span
                                key={sw}
                                className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#243044] bg-slate-50 dark:bg-[#0D131C] text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap"
                              >
                                {sw}
                              </span>
                            ))}
                          </div>
                          {node.activeModes.length > 0 && (
                            <div className="mt-1 text-[11px] font-mono text-slate-500 dark:text-[#7B8899]">
                              {node.activeModes.join(' / ')}
                            </div>
                          )}
                        </td>

                        {/* RF & Tone/CC */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                          <div className="text-slate-900 dark:text-[#E6EDF3] font-medium">
                            {rfInfo.primary}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-[#7B8899]">
                            {rfInfo.detail}
                          </div>
                        </td>

                        {/* Expandable Port List & Sim Removal */}
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => togglePortRow(node.instanceId)}
                              className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#243044] text-slate-700 dark:text-slate-300 hover:border-amber-500/50 hover:text-amber-600 dark:hover:text-amber-400 font-mono text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                              <span>{portEntries.length} Ports</span>
                            </button>
                            {node.isSimulated && (
                              <button
                                type="button"
                                onClick={() => void handleRemoveSimulated(node.instanceId)}
                                aria-label={`Remove simulated peer ${node.hostname}`}
                                title="Remove simulated peer"
                                className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-slate-400 hover:text-rose-500 hover:border-rose-500/40 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Port Details Row */}
                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-[#0B0F17]">
                          <td colSpan={6} className="px-6 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-[#8B98A9] flex items-center gap-1.5">
                                <Network className="w-3.5 h-3.5" />
                                <span>
                                  Bound Ports for {node.callsign} ({node.ipAddress})
                                </span>
                              </span>
                              <span className="text-[11px] font-mono text-slate-400 dark:text-[#667489]">
                                Instance: {node.instanceId}
                              </span>
                            </div>
                            {portEntries.length === 0 ? (
                              <div className="text-xs font-mono text-slate-500 dark:text-[#7B8899]">
                                No ports advertised by this node.
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-3 font-mono text-xs tabular-nums">
                                {portEntries.map(([label, port]) => (
                                  <div
                                    key={label}
                                    className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E]"
                                  >
                                    <span className="text-slate-500 dark:text-[#8B98A9]">
                                      {label}:
                                    </span>{' '}
                                    <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">
                                      {port}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Manual Override & Peer Simulator Slide-Over Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fleet-drawer-title"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="w-full max-w-lg h-full bg-white dark:bg-[#0D1117] border-l border-slate-200 dark:border-[#1E2736] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-3 shrink-0">
              <div>
                <h2
                  id="fleet-drawer-title"
                  className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]"
                >
                  Beacon Configuration &amp; Simulator
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
                  Override local metadata in <span className="font-mono">data/node-beacon.json</span> or test collision alerts.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#18202D] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Tab Switcher */}
            <div className="px-6 pt-4 shrink-0">
              <div className="grid grid-cols-2 p-1 bg-slate-100 dark:bg-[#10151E] border border-slate-200 dark:border-[#1E2736] rounded-md">
                <button
                  type="button"
                  onClick={() => setDrawerTab('override')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                    drawerTab === 'override'
                      ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3]'
                      : 'text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Local Node Override
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('simulator')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                    drawerTab === 'simulator'
                      ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3]'
                      : 'text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Peer Collision Simulator
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5">
              {drawerTab === 'override' ? (
                <form onSubmit={handleSaveOverride} className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Callsign
                      </label>
                      <input
                        type="text"
                        value={ovCallsign}
                        onChange={(e) => setOvCallsign(e.target.value.toUpperCase())}
                        maxLength={16}
                        placeholder="W1AW"
                        className="w-full h-9 px-3 text-xs font-mono uppercase bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        ASL / Primary Node ID
                      </label>
                      <input
                        type="text"
                        value={ovNodeId}
                        onChange={(e) => setOvNodeId(e.target.value)}
                        maxLength={24}
                        placeholder="20801"
                        className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        RX Freq (MHz)
                      </label>
                      <input
                        type="text"
                        value={ovRxMhz}
                        onChange={(e) => setOvRxMhz(e.target.value)}
                        placeholder="446.1000"
                        className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        TX Freq (MHz)
                      </label>
                      <input
                        type="text"
                        value={ovTxMhz}
                        onChange={(e) => setOvTxMhz(e.target.value)}
                        placeholder="446.1000"
                        className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Tone / CC
                      </label>
                      <input
                        type="text"
                        value={ovTone}
                        onChange={(e) => setOvTone(e.target.value)}
                        maxLength={24}
                        placeholder="CC1 or 100.0 Hz"
                        className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      DMR ID (Include 2-digit SSID if running multiple hotspots)
                    </label>
                    <input
                      type="text"
                      value={ovDmrId}
                      onChange={(e) => setOvDmrId(e.target.value.replace(/\D/g, '').slice(0, 9))}
                      placeholder="310947801"
                      className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Active Modes
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {MODE_OPTIONS.map((mode) => {
                        const selected = ovModes.includes(mode);
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => toggleMode(mode)}
                            className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors cursor-pointer ${
                              selected
                                ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                                : 'border-slate-300 dark:border-[#243044] text-slate-600 dark:text-[#8B98A9] hover:border-slate-400'
                            }`}
                          >
                            {mode}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Site / Antenna Note
                    </label>
                    <input
                      type="text"
                      value={ovSiteNote}
                      onChange={(e) => setOvSiteNote(e.target.value)}
                      maxLength={140}
                      placeholder="SHARI PiHat UHF · Diamond X50 @ 25ft"
                      className="w-full h-9 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Web Console URL (http:// or https://)
                    </label>
                    <input
                      type="url"
                      value={ovWebUrl}
                      onChange={(e) => setOvWebUrl(e.target.value)}
                      placeholder="http://192.168.1.50:3000"
                      className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Additional Port Overrides (one <span className="font-mono">label=port</span> per line)
                    </label>
                    <textarea
                      rows={3}
                      value={ovPortsText}
                      onChange={(e) => setOvPortsText(e.target.value)}
                      placeholder={'iax2=4569\nusrp_tx=34001'}
                      className="w-full p-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div className="pt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDrawerOpen(false)}
                      className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingOverride}
                      className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{savingOverride ? 'Saving...' : 'Save & Broadcast'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 dark:text-[#8B98A9] leading-relaxed">
                    Inject realistic peer beacons into the live fleet table to verify real-time collision alerts, SSE updates, and heartbeat status transitions without powering up extra hardware.
                  </p>

                  <div className="space-y-2.5">
                    {(
                      [
                        {
                          id: 'host-port',
                          label: 'Host / Container Port Collision (Critical)',
                          detail: `Spawns a DockStar container on ${localNode.ipAddress} binding an already-bound local port.`,
                          accent: 'border-rose-500/30 hover:border-rose-500/60',
                        },
                        {
                          id: 'gateway-overlap',
                          label: 'LAN NAT Gateway Port Overlap (Warning)',
                          detail: 'Spawns a second LAN node advertising IAX2 port 4569 (router port-forwarding overlap).',
                          accent: 'border-amber-500/30 hover:border-amber-500/60',
                        },
                        {
                          id: 'rf-proximity',
                          label: 'RF ±25 kHz Frequency Proximity (Warning/Critical)',
                          detail: 'Spawns an MMDVMHost hotspot operating +12.5 kHz from your local RF frequency.',
                          accent: 'border-amber-500/30 hover:border-amber-500/60',
                        },
                        {
                          id: 'duplicate-id',
                          label: 'Duplicate ASL Node / DMR ID Loop (Warning)',
                          detail: `Advertises Node ${localNode.nodeId} and identical DMR ID without distinct SSID.`,
                          accent: 'border-amber-500/30 hover:border-amber-500/60',
                        },
                        {
                          id: 'delayed',
                          label: 'Delayed Heartbeat Peer (>20s Yellow)',
                          detail: 'Adds a peer whose last UDP beacon was received 24 seconds ago.',
                          accent: 'border-slate-300 dark:border-[#243044] hover:border-amber-500/50',
                        },
                        {
                          id: 'healthy',
                          label: 'Clean Healthy Repeater Peer',
                          detail: 'Adds an ASL3 + DVSwitch peer on clean frequencies and non-overlapping ports.',
                          accent: 'border-emerald-500/30 hover:border-emerald-500/60',
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={simulatingPreset !== null}
                        onClick={() => void handleSimulatePeer(item.id)}
                        className={`w-full text-left p-3.5 rounded-md border bg-slate-50 dark:bg-[#10151E] transition-colors cursor-pointer disabled:opacity-50 ${item.accent}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
                            {item.label}
                          </span>
                          <Wifi className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-[#8B98A9] leading-snug">
                          {item.detail}
                        </p>
                      </button>
                    ))}
                  </div>

                  {simulatedCount > 0 && (
                    <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-3">
                      <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
                        {simulatedCount} simulated peer{simulatedCount === 1 ? '' : 's'} active
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveSimulated()}
                        className="px-3 py-1.5 text-xs font-medium rounded-md border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        Clear All Simulated
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
