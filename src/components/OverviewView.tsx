import React, { useMemo, useState } from 'react';
import { Radio, Search } from 'lucide-react';
import type {
  AudioTarget,
  HostHealth,
  LastHeardEntry,
  ManagedInstance,
  PluginSnapshotView,
  PortBrokerSummary,
  RadioActivityState,
  SSEFeedItem,
  StationIdentity,
} from '../types';

interface OverviewViewProps {
  station: StationIdentity;
  health: HostHealth;
  radioState: RadioActivityState;
  lastHeard: LastHeardEntry[];
  ports: PortBrokerSummary;
  plugins: PluginSnapshotView[];
  instances: ManagedInstance[];
  audioTargets: AudioTarget[];
  sseFeed: SSEFeedItem[];
  isAdmin: boolean;
  onKeyUpTarget: (targetId: string) => Promise<void>;
  onNavigate: (nav: string) => void;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  return `${hours}h ${mins}m`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  station,
  health,
  radioState,
  lastHeard,
  ports,
  plugins,
  instances,
  audioTargets,
  sseFeed,
  isAdmin,
  onKeyUpTarget,
  onNavigate,
}) => {
  const [search, setSearch] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'TX' | 'RX'>('ALL');
  const [keyingId, setKeyingId] = useState<string | null>(null);

  const filteredHeard = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lastHeard.filter((entry) => {
      if (directionFilter !== 'ALL' && entry.direction !== directionFilter) return false;
      if (!q) return true;
      return (
        entry.callsign.toLowerCase().includes(q) ||
        entry.dmrId.includes(q) ||
        entry.talkgroup.toLowerCase().includes(q) ||
        entry.mode.toLowerCase().includes(q)
      );
    });
  }, [lastHeard, search, directionFilter]);

  const enabledPlugins = plugins.filter((p) => p.enabled).length;

  const handleQuickKeyUp = async (id: string) => {
    setKeyingId(id);
    try {
      await onKeyUpTarget(id);
    } finally {
      setKeyingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Station Overview & Live Event Bus
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            {station.callsign}
            {station.repeaterSuffix} · DMR {station.dmrId}
            {station.nxdnId ? ` · NXDN ${station.nxdnId}` : ''} · {station.locationName}, {station.state} ({station.gridSquare}) · Host {health.hostname}
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono text-slate-500 dark:text-[#8B98A9] shrink-0">
          <span>Uptime {formatUptime(health.uptimeSec)}</span>
          <span aria-hidden="true">·</span>
          <span>Load {health.loadAvg.join(' / ')}</span>
          <span aria-hidden="true">·</span>
          <span>Runtime {health.hostMode}</span>
        </div>
      </div>

      {/* Primary Focal Anchor: Active TX/RX Transceiver Ribbon */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div
              className={`w-12 h-12 rounded-md border flex items-center justify-center shrink-0 ${
                radioState.state === 'TX'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-500'
                  : radioState.state === 'RX'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-500'
                  : 'bg-slate-100 dark:bg-[#171E2B] border-slate-200 dark:border-[#243044] text-slate-500 dark:text-[#8B98A9]'
              }`}
            >
              <Radio className="w-6 h-6" />
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                Transceiver Audio Bus State
              </div>
              <div className="mt-0.5 flex items-baseline gap-3">
                <span
                  className={`text-2xl font-mono font-semibold tabular-nums ${
                    radioState.state === 'TX'
                      ? 'text-amber-500'
                      : radioState.state === 'RX'
                      ? 'text-emerald-500'
                      : 'text-slate-900 dark:text-[#E6EDF3]'
                  }`}
                >
                  {radioState.state === 'TX'
                    ? 'TRANSMITTING'
                    : radioState.state === 'RX'
                    ? 'RECEIVING'
                    : 'STANDBY / IDLE'}
                </span>
                {radioState.active && radioState.callsign && (
                  <span className="text-sm font-mono text-slate-700 dark:text-slate-300">
                    {radioState.callsign} ({radioState.dmrId}) · {radioState.talkgroup} · {radioState.mode}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {audioTargets.length > 0 ? (
              <button
                type="button"
                disabled={keyingId !== null || audioTargets[0].busy}
                onClick={() => handleQuickKeyUp(audioTargets[0].id)}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 transition-colors whitespace-nowrap cursor-pointer"
              >
                {audioTargets[0].busy ? 'Target Keyed (TX)...' : `Key Up ${audioTargets[0].name}`}
              </button>
            ) : isAdmin ? (
              <button
                type="button"
                onClick={() => onNavigate('plugins')}
                className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#18202D] whitespace-nowrap cursor-pointer"
              >
                Enable Plugin to Expose Audio Target
              </button>
            ) : (
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9] whitespace-nowrap">
                No Audio Targets Registered
              </span>
            )}
          </div>
        </div>
      </section>

      {/* 4-Column Flat Telemetry Summary Grid */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Host Compute & Memory</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
              {health.cpuPercent.toFixed(1)}%
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">CPU</span>
          </div>
          <div className="mt-2 text-xs font-mono tabular-nums text-slate-500 dark:text-[#8B98A9]">
            RAM {health.ramUsedMb} / {health.ramTotalMb} MB ({health.ramPercent.toFixed(0)}%)
          </div>
        </div>

        <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Storage & Thermal</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
              {health.diskPercent.toFixed(0)}%
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              {health.diskUsedGb}/{health.diskTotalGb} GB
            </span>
          </div>
          <div className="mt-2 text-xs font-mono tabular-nums text-slate-500 dark:text-[#8B98A9]">
            Thermal Sensor: {health.tempC !== null ? `${health.tempC.toFixed(1)} °C` : 'Unavailable in container'}
          </div>
        </div>

        {isAdmin ? (
          <button
            type="button"
            onClick={() => onNavigate('ports')}
            className="text-left border border-slate-200 dark:border-[#1E2736] hover:border-slate-300 dark:hover:border-[#2E3C54] bg-white dark:bg-[#10151E] rounded-lg p-4 transition-colors cursor-pointer"
          >
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Central Port Broker</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {ports.leases.length}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">Active Leases</span>
            </div>
            <div
              className={`mt-2 text-xs font-mono ${
                ports.conflicts.length > 0
                  ? 'text-rose-500 font-semibold'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {ports.conflicts.length > 0
                ? `${ports.conflicts.length} Conflict Detected`
                : `${ports.pools.length} Pools · ${ports.hostSockets.length} Host Sockets · Clear`}
            </div>
          </button>
        ) : (
          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Port Broker Status</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {health.portConflicts === 0 ? 'Clear' : `${health.portConflicts}`}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
                {health.portConflicts === 0 ? 'No Conflicts' : 'Conflicts'}
              </span>
            </div>
            <div className="mt-2 text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              Managed by Administrator
            </div>
          </div>
        )}

        {isAdmin ? (
          <button
            type="button"
            onClick={() => onNavigate('plugins')}
            className="text-left border border-slate-200 dark:border-[#1E2736] hover:border-slate-300 dark:hover:border-[#2E3C54] bg-white dark:bg-[#10151E] rounded-lg p-4 transition-colors cursor-pointer"
          >
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Plugins & Managed Units</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {enabledPlugins}/{plugins.length}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">Plugins Active</span>
            </div>
            <div className="mt-2 text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              {instances.filter((i) => i.state === 'active').length}/{instances.length} Systemd Units · {audioTargets.length} Audio Targets
            </div>
          </button>
        ) : (
          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-[#8B98A9]">Plugins & Services</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-[#E6EDF3]">
                {enabledPlugins}/{plugins.length}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">Plugins Active</span>
            </div>
            <div className="mt-2 text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              {health.runningServices}/{health.totalServices} Units · {audioTargets.length} Audio Targets
            </div>
          </div>
        )}
      </section>

      {/* Main Split: Last Heard Table + Live SSE Event Bus Stream */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Last Heard Table (2/3 width) */}
        <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">Last Heard Activity</h2>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
                Live TX/RX events published by registered plugins onto the Unified SSE Event Bus
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter callsign / TG..."
                  className="h-8 pl-8 pr-3 w-44 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-200 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded-md">
                {(['ALL', 'TX', 'RX'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setDirectionFilter(mode)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                      directionFilter === mode
                        ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3]'
                        : 'text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                  <th className="py-2.5 px-4">Time</th>
                  <th className="py-2.5 px-4">Dir</th>
                  <th className="py-2.5 px-4">Callsign</th>
                  <th className="py-2.5 px-4">DMR ID</th>
                  <th className="py-2.5 px-4">Talkgroup / Channel</th>
                  <th className="py-2.5 px-4 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono tabular-nums">
                {filteredHeard.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-slate-500 dark:text-[#8B98A9] font-sans">
                      No radio activity matches your filter. Trigger a Key-Up test or RX frame from RF Loopback & Diagnostics.
                    </td>
                  </tr>
                ) : (
                  filteredHeard.slice(0, 15).map((item) => (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50 dark:hover:bg-[#141B27] transition-colors"
                    >
                      <td className="py-2.5 px-4 text-slate-500 dark:text-[#8B98A9] whitespace-nowrap">
                        {new Date(item.timestamp).toLocaleTimeString([], {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={
                            item.direction === 'TX'
                              ? 'text-amber-600 dark:text-amber-400 font-semibold'
                              : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          }
                        >
                          {item.direction}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap">
                        {item.callsign}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {item.dmrId}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">
                        <div>{item.talkgroup}</div>
                        {item.note && (
                          <div className="text-[11px] font-sans text-slate-500 dark:text-[#7B8899] truncate max-w-xs">
                            {item.note}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {item.durationSec.toFixed(1)}s
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Unified SSE Bus Stream (1/3 width) */}
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736]">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">Unified SSE Event Bus</h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Real-time server-pushed telemetry & lifecycle frames
            </p>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-[#171F2C] overflow-y-auto max-h-96 flex-1">
            {sseFeed.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-[#8B98A9] text-center">
                Waiting for SSE events...
              </div>
            ) : (
              sseFeed.map((ev) => (
                <div key={ev.id} className="px-4 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span className="text-amber-600 dark:text-amber-400 font-medium">{ev.type}</span>
                    <span className="text-slate-400 dark:text-[#667489] tabular-nums">
                      {new Date(ev.timestamp).toLocaleTimeString([], {
                        hour12: false,
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="mt-0.5 text-slate-600 dark:text-[#9AA7B8] leading-snug break-words">
                    {ev.summary}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
