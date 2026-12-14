import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Lock,
  Moon,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { apiRequest } from '../api';
import type {
  PublicAsl3DashboardPayload,
  PublicConnectedNodeView,
  PublicLocalNodeView,
  SessionInfo,
} from '../types';

interface PublicStatusDashboardProps {
  session: SessionInfo;
  darkMode: boolean;
  onToggleTheme: () => void;
  onOpenLogin: () => void;
}

type NodeFilterMode = 'all' | 'linked' | 'public' | 'private';

const POLL_INTERVAL_MS = 4000;

function formatModeLabel(mode: PublicConnectedNodeView['mode']): string {
  if (mode === 'monitor') return 'Monitor (RX)';
  if (mode === 'connecting') return 'Connecting';
  return 'Transceive';
}

function formatDirectionLabel(dir: PublicConnectedNodeView['direction']): string {
  if (dir === 'IN') return 'Inbound';
  if (dir === 'OUT') return 'Outbound';
  return '—';
}

function formatDescriptionLocation(item: {
  description: string | null;
  location: string | null;
}): string {
  const desc = item.description?.trim() || '';
  const loc = item.location?.trim() || '';
  if (desc && loc && desc.toLowerCase() !== loc.toLowerCase()) {
    return `${desc} · ${loc}`;
  }
  return desc || loc || '—';
}

export const PublicStatusDashboard: React.FC<PublicStatusDashboardProps> = ({
  session,
  darkMode,
  onToggleTheme,
  onOpenLogin,
}) => {
  const [data, setData] = useState<PublicAsl3DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<NodeFilterMode>('all');
  const [stationClock, setStationClock] = useState('');

  const fetchStatus = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const payload = await apiRequest<PublicAsl3DashboardPayload>('/api/public/asl3-status');
      setData(payload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load public ASL3 node status.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(false);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchStatus(false);
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [fetchStatus]);

  // Live station clock using configured IANA timezone
  const stationTz = data?.station.timezone || 'UTC';
  useEffect(() => {
    const updateClock = () => {
      try {
        const fmt = new Intl.DateTimeFormat('en-US', {
          timeZone: stationTz,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
          timeZoneName: 'short',
        });
        setStationClock(fmt.format(new Date()));
      } catch {
        setStationClock(`${new Date().toISOString().slice(11, 19)} UTC`);
      }
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [stationTz]);

  const filteredNodes = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();

    return data.nodes
      .filter((node) => {
        if (filterMode === 'linked' && node.connectedCount === 0) return false;
        if (filterMode === 'public' && node.nodeType !== 'public') return false;
        if (filterMode === 'private' && node.nodeType !== 'private') return false;
        if (!q) return true;

        const localFields = [
          node.nodeNumber,
          node.callsign,
          node.label,
          node.frequency || '',
          node.description || '',
          node.location || '',
          node.channelDriver || '',
        ]
          .join(' ')
          .toLowerCase();
        if (localFields.includes(q)) return true;

        return node.connectedNodes.some((c) =>
          [
            c.nodeNumber,
            c.callsign || '',
            c.frequency || '',
            c.description || '',
            c.location || '',
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      })
      .map((node): PublicLocalNodeView => {
        if (!q) return node;
        const localHit = [
          node.nodeNumber,
          node.callsign,
          node.label,
          node.frequency || '',
          node.description || '',
          node.location || '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(q);
        if (localHit) return node;
        const matchedLinks = node.connectedNodes.filter((c) =>
          [
            c.nodeNumber,
            c.callsign || '',
            c.frequency || '',
            c.description || '',
            c.location || '',
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
        return { ...node, connectedNodes: matchedLinks };
      });
  }, [data, searchQuery, filterMode]);

  const allActiveLinks = useMemo(() => {
    if (!data) return [];
    const rows: { localNode: PublicLocalNodeView; remote: PublicConnectedNodeView }[] = [];
    for (const node of data.nodes) {
      for (const remote of node.connectedNodes) {
        rows.push({ localNode: node, remote });
      }
    }
    return rows;
  }, [data]);

  const stationDisplay = data?.station.fullCallsign || session.stationCallsign || 'Station';
  const stationLocationText = data
    ? [data.station.locationName, data.station.state].filter(Boolean).join(', ')
    : '';
  const lastUpdatedText = useMemo(() => {
    if (!data?.generatedAt) return '—';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: stationTz,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(data.generatedAt));
    } catch {
      return data.generatedAt.slice(11, 19);
    }
  }, [data?.generatedAt, stationTz]);

  const isSetup = !session.initialized;

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#090C11] text-slate-900 dark:text-[#E6EDF3]">
      {/* Strictly 3-zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200 dark:border-[#1E2736] bg-white/95 dark:bg-[#0D1117]/95 backdrop-blur-sm">
        <div className="max-w-[1440px] h-full mx-auto px-5 lg:px-8 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#overview"
            className="flex items-center gap-2.5 text-sm font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
          >
            <Radio className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
            <span>OverWatch Radio Console</span>
          </a>

          {/* Zone 2: Concise single-line navigation links */}
          <nav
            aria-label="Public dashboard sections"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-[#9AA7B8]"
          >
            <a
              href="#overview"
              className="hover:text-slate-900 dark:hover:text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0"
            >
              Overview
            </a>
            <a
              href="#local-nodes"
              className="hover:text-slate-900 dark:hover:text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0"
            >
              Local Nodes
            </a>
            <a
              href="#active-links"
              className="hover:text-slate-900 dark:hover:text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0"
            >
              Active Links
            </a>
          </nav>

          {/* Zone 3: Theme switcher + Primary Operator Login CTA */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle light and dark theme"
              className="w-10 h-10 flex items-center justify-center rounded-md text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#161E2B] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onOpenLogin}
              className="h-10 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#0D1117]"
            >
              {isSetup ? <ShieldCheck className="w-4 h-4 shrink-0" /> : <Lock className="w-3.5 h-3.5 shrink-0" />}
              <span>{isSetup ? 'Operator Setup' : 'Operator Login'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 lg:px-8 py-6 lg:py-8 space-y-8">
        {/* Station Masthead & Summary Strip */}
        <section id="overview" className="space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-[#8B98A9]">
                <span>AllStarLink 3 Public Status</span>
                <span aria-hidden="true">·</span>
                <span>Read-Only View</span>
                {data && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {data.dataSource === 'asterisk-live'
                        ? 'Live Asterisk Telemetry'
                        : 'OverWatch Node Directory'}
                    </span>
                  </>
                )}
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3] text-balance">
                Station {stationDisplay}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600 dark:text-[#9AA7B8]">
                {stationLocationText && <span>{stationLocationText}</span>}
                {stationLocationText && data?.station.gridSquare && (
                  <span className="text-slate-300 dark:text-[#2B374B]" aria-hidden="true">
                    ·
                  </span>
                )}
                {data?.station.gridSquare && (
                  <span className="font-mono text-xs text-slate-600 dark:text-[#9AA7B8]">
                    Grid {data.station.gridSquare}
                  </span>
                )}
                {(stationLocationText || data?.station.gridSquare) && (
                  <span className="text-slate-300 dark:text-[#2B374B]" aria-hidden="true">
                    ·
                  </span>
                )}
                <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-[#9AA7B8]">
                  {stationClock}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-[#8B98A9] shrink-0">
              <span className="font-mono tabular-nums whitespace-nowrap">
                Updated {lastUpdatedText}
              </span>
              <button
                type="button"
                onClick={() => void fetchStatus(true)}
                disabled={refreshing}
                className="h-9 px-3.5 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] hover:border-amber-500/50 text-slate-700 dark:text-[#C9D3DF] font-medium rounded-md transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* 4-Column Single-Elevation Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E2736]">
            <div className="p-4 lg:p-5">
              <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Configured Local Nodes</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {loading ? '—' : data?.summary.localNodeCount ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-[#7B8899]">
                {data
                  ? `${data.nodes.filter((n) => n.nodeType === 'public').length} public · ${
                      data.nodes.filter((n) => n.nodeType === 'private').length
                    } private`
                  : 'Loading node list'}
              </div>
            </div>

            <div className="p-4 lg:p-5">
              <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Active Connected Links</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {loading ? '—' : data?.summary.totalConnectedLinks ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-[#7B8899]">
                {data && data.summary.totalConnectedLinks > 0
                  ? 'Live ASL3 link sessions'
                  : 'All local nodes standing by'}
              </div>
            </div>

            <div className="p-4 lg:p-5">
              <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Radio Activity</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums">
                {loading ? (
                  <span className="text-slate-400">—</span>
                ) : (data?.summary.activeTxNodes ?? 0) > 0 ? (
                  <span className="text-rose-600 dark:text-rose-400">TX Keyed</span>
                ) : (data?.summary.activeRxNodes ?? 0) > 0 ? (
                  <span className="text-emerald-600 dark:text-emerald-400">RX Active</span>
                ) : (
                  <span className="text-slate-900 dark:text-[#E6EDF3]">Standby</span>
                )}
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-[#7B8899]">
                {data
                  ? `TX ${data.summary.activeTxNodes} · RX ${data.summary.activeRxNodes}`
                  : 'Checking carrier state'}
              </div>
            </div>

            <div className="p-4 lg:p-5">
              <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Nodelist Directory</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {loading
                  ? '—'
                  : data?.nodelist.available
                  ? data.nodelist.entryCount.toLocaleString()
                  : 'Local'}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-[#7B8899]">
                {data?.nodelist.available
                  ? data.nodelist.hasRichMetadata
                    ? 'Callsign & location database loaded'
                    : 'ExtNodes routing table loaded'
                  : 'Using local configured node labels'}
              </div>
            </div>
          </div>
        </section>

        {error && (
          <div
            role="alert"
            className="p-4 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300 flex items-center justify-between gap-4"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void fetchStatus(true)}
              className="px-3 py-1.5 text-xs font-semibold rounded-md border border-rose-500/40 hover:bg-rose-500/20 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Local ASL3 Nodes & Live Connections Section */}
        <section id="local-nodes" className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Local AllStarLink 3 Nodes &amp; Connections
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                Live link topology enriched from the local ASL3 nodelist database and configured private node labels.
              </p>
            </div>

            {/* Search & Segmented Filter Controls */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="relative">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search node #, callsign, location..."
                  aria-label="Search nodes by number, callsign, or location"
                  className="w-full sm:w-64 h-10 pl-9 pr-3 text-xs bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/50 focus:border-amber-500"
                />
              </div>

              <div
                role="group"
                aria-label="Filter local nodes"
                className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#10151E] border border-slate-200 dark:border-[#1E2736] rounded-md shrink-0"
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'linked', label: 'Linked' },
                    { id: 'public', label: 'Public' },
                    { id: 'private', label: 'Private' },
                  ] as { id: NodeFilterMode; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterMode(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filterMode === tab.id
                        ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3] shadow-sm'
                        : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Loading Skeleton */}
          {loading ? (
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] rounded-lg divide-y divide-slate-200 dark:divide-[#1E2736]">
              {[0, 1].map((idx) => (
                <div key={idx} className="p-5 space-y-3 animate-pulse">
                  <div className="h-5 w-56 bg-slate-200 dark:bg-[#1A2230] rounded" />
                  <div className="h-4 w-80 bg-slate-100 dark:bg-[#141B27] rounded" />
                  <div className="h-10 w-full bg-slate-100 dark:bg-[#141B27] rounded" />
                </div>
              ))}
            </div>
          ) : filteredNodes.length === 0 ? (
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] rounded-lg p-8 text-center space-y-3">
              <div className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">
                {data && data.nodes.length > 0
                  ? 'No nodes match the current filter.'
                  : 'No AllStarLink 3 nodes are configured yet.'}
              </div>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9] max-w-md mx-auto">
                {data && data.nodes.length > 0
                  ? 'Clear your search query or switch back to All Nodes to view all configured local nodes.'
                  : 'Sign in as an operator to configure local ASL3 public or private nodes.'}
              </p>
              {data && data.nodes.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setFilterMode('all');
                  }}
                  className="h-9 px-4 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B] cursor-pointer"
                >
                  Clear Filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="h-9 px-4 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
                >
                  {isSetup ? 'Operator Setup' : 'Operator Login'}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {filteredNodes.map((node) => (
                <article
                  key={node.nodeNumber}
                  className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] rounded-lg overflow-hidden"
                >
                  {/* Local Node Header */}
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h3 className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                          Node {node.nodeNumber}
                        </h3>
                        <span className="font-mono text-sm font-semibold text-amber-600 dark:text-amber-400">
                          {node.callsign}
                        </span>
                        <span className="text-sm font-medium text-slate-700 dark:text-[#C9D3DF] truncate">
                          {node.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-[#8B98A9]">
                        <span>{node.nodeType === 'public' ? 'Public ASL3 Node' : 'Private Node'}</span>
                        {node.frequency && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-700 dark:text-[#C9D3DF]">
                              {node.frequency}
                            </span>
                          </>
                        )}
                        {node.location && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{node.location}</span>
                          </>
                        )}
                        {node.channelDriver && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{node.channelDriver}</span>
                          </>
                        )}
                        {node.uptime && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">Uptime {node.uptime}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Live Carrier State + Link Count (Unboxed, explicit text + color) */}
                    <div className="flex items-center gap-4 text-xs font-mono tabular-nums shrink-0">
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        {node.txActive ? (
                          <>
                            <span className="w-2 h-2 rounded-full bg-rose-500" aria-hidden="true" />
                            <span className="text-rose-600 dark:text-rose-400 font-semibold">
                              TX Keyed
                            </span>
                          </>
                        ) : node.rxActive ? (
                          <>
                            <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                              RX Signal
                            </span>
                          </>
                        ) : (
                          <span className="text-slate-500 dark:text-[#8B98A9]">Idle</span>
                        )}
                      </div>

                      <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
                        /
                      </span>

                      <span className="text-slate-700 dark:text-[#C9D3DF] font-medium whitespace-nowrap">
                        {node.connectedCount}{' '}
                        {node.connectedCount === 1 ? 'Connected Node' : 'Connected Nodes'}
                      </span>
                    </div>
                  </div>

                  {/* Connected Nodes High-Density Table */}
                  {node.connectedNodes.length === 0 ? (
                    <div className="px-5 py-4 text-xs text-slate-500 dark:text-[#7B8899]">
                      No remote nodes are currently linked to Node{' '}
                      <span className="font-mono tabular-nums">{node.nodeNumber}</span>.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#1E2736] bg-slate-50/70 dark:bg-[#10151E] text-[11px] font-semibold text-slate-500 dark:text-[#8B98A9]">
                            <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Node</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Callsign</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Frequency / Tone</th>
                            <th className="py-2.5 px-3">Description &amp; Location</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Mode</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Direction</th>
                            <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Connected</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/80 dark:divide-[#1E2736]/80 text-xs">
                          {node.connectedNodes.map((conn) => (
                            <tr
                              key={`${node.nodeNumber}-${conn.nodeNumber}`}
                              className="hover:bg-slate-50/80 dark:hover:bg-[#131A26]/70 transition-colors"
                            >
                              <td className="py-2.5 pl-5 pr-3 font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap">
                                {conn.nodeNumber}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
                                {conn.callsign || '—'}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-[#C9D3DF] whitespace-nowrap">
                                {conn.frequency || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#C9D3DF] min-w-[200px]">
                                {formatDescriptionLocation(conn)}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={
                                    conn.mode === 'transceive'
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : conn.mode === 'monitor'
                                      ? 'text-sky-700 dark:text-sky-400 font-medium'
                                      : 'text-amber-700 dark:text-amber-400 font-medium'
                                  }
                                >
                                  {formatModeLabel(conn.mode)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9AA7B8] whitespace-nowrap">
                                {formatDirectionLabel(conn.direction)}
                              </td>
                              <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums text-slate-600 dark:text-[#9AA7B8] whitespace-nowrap">
                                {conn.connectedDuration || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Consolidated Active Links Directory Anchor */}
        <section id="active-links" className="space-y-3 pt-2">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
              All Active Network Links
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#8B98A9]">
              {allActiveLinks.length} total
            </span>
          </div>

          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] rounded-lg overflow-hidden">
            {allActiveLinks.length === 0 ? (
              <div className="px-5 py-5 text-xs text-slate-500 dark:text-[#7B8899]">
                No remote AllStarLink nodes are linked right now. Active inbound and outbound sessions will appear here automatically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1E2736] bg-slate-50/70 dark:bg-[#10151E] text-[11px] font-semibold text-slate-500 dark:text-[#8B98A9]">
                      <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Local Node</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Connected Node</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Callsign</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Frequency / Tone</th>
                      <th className="py-2.5 px-3">Description &amp; Location</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Mode</th>
                      <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-[#1E2736]/80 text-xs">
                    {allActiveLinks.map(({ localNode, remote }) => (
                      <tr
                        key={`summary-${localNode.nodeNumber}-${remote.nodeNumber}`}
                        className="hover:bg-slate-50/80 dark:hover:bg-[#131A26]/70 transition-colors"
                      >
                        <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-slate-700 dark:text-[#C9D3DF] whitespace-nowrap">
                          {localNode.nodeNumber}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap">
                          {remote.nodeNumber}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
                          {remote.callsign || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-[#C9D3DF] whitespace-nowrap">
                          {remote.frequency || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-[#C9D3DF] min-w-[200px]">
                          {formatDescriptionLocation(remote)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={
                              remote.mode === 'transceive'
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : remote.mode === 'monitor'
                                ? 'text-sky-700 dark:text-sky-400 font-medium'
                                : 'text-amber-700 dark:text-amber-400 font-medium'
                            }
                          >
                            {formatModeLabel(remote.mode)}
                          </span>
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums text-slate-600 dark:text-[#9AA7B8] whitespace-nowrap">
                          {remote.connectedDuration || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-[#1E2736] py-4 px-5 lg:px-8 mt-auto">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-[#7B8899]">
          <div>
            OverWatch Radio Console · Public Read-Only Status View
          </div>
          <button
            type="button"
            onClick={onOpenLogin}
            className="text-slate-600 dark:text-[#9AA7B8] hover:text-amber-600 dark:hover:text-amber-400 font-medium transition-colors cursor-pointer"
          >
            {isSetup ? 'Initialize Operator Account' : 'Operator Login for Controls & Configuration'}
          </button>
        </div>
      </footer>
    </div>
  );
};
