import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowUpCircle,
  Clock,
  CornerDownRight,
  Cpu,
  IdCard,
  Network,
  Puzzle,
  Radio,
  RadioTower,
  X,
} from 'lucide-react';
import { apiRequest, setCsrfToken } from './api';
import { AuthGate } from './components/AuthGate';
import { PublicStatusDashboard } from './components/PublicStatusDashboard';
import { TopHealthBar } from './components/TopHealthBar';
import { OverviewView } from './components/OverviewView';
import { StationIdentityView } from './components/StationIdentityView';
import { PortBrokerView } from './components/PortBrokerView';
import { PluginRegistryView } from './components/PluginRegistryView';
import { SystemdView } from './components/SystemdView';
import { SchedulerAudioView } from './components/SchedulerAudioView';
import { BackupRestoreView } from './components/BackupRestoreView';
import { DiagProbePanel, NetBeaconPanel } from './components/PluginPanels';
import { AllStarLink3Panel } from './components/AllStarLink3Panel';
import { AslConnectionsPanel } from './components/AslConnectionsPanel';
import { Sa818Panel } from './components/Sa818Panel';
import { SimpleUsbTunePanel } from './components/SimpleUsbTunePanel';
import { AboutCreditsView } from './components/AboutCreditsView';
import type {
  AudioTarget,
  ConsoleNavId,
  CoreBootstrapPayload,
  HostHealth,
  LastHeardEntry,
  ManagedInstance,
  PluginSnapshotView,
  RadioActivityState,
  SSEFeedItem,
  SessionInfo,
  StationIdentity,
} from './types';

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [core, setCore] = useState<CoreBootstrapPayload | null>(null);
  const [activeNav, setActiveNav] = useState<ConsoleNavId>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseFeed, setSseFeed] = useState<SSEFeedItem[]>([]);
  const [darkMode, setDarkMode] = useState(true);
  const [showLoginView, setShowLoginView] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  const checkSession = useCallback(async () => {
    try {
      const info = await apiRequest<SessionInfo>('/api/auth/session');
      setCsrfToken(info.csrfToken);
      setSession(info);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Unable to reach OverWatch server.');
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await apiRequest<CoreBootstrapPayload>('/api/core/bootstrap');
      setCore(data);
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('authentication')) {
        setSession((prev) => (prev ? { ...prev, authenticated: false, csrfToken: null } : prev));
        setCsrfToken(null);
      }
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    if (session?.authenticated) {
      void loadBootstrap();
    }
  }, [session?.authenticated, loadBootstrap]);

  useEffect(() => {
    if (session?.authenticated && activeNav === 'plugins') {
      void loadBootstrap();
    }
  }, [session?.authenticated, activeNav, loadBootstrap]);

  // Unified SSE Event Bus connection
  useEffect(() => {
    if (!session?.authenticated) return;

    const es = new EventSource('/api/events', { withCredentials: true });
    let feedSeq = 1;

    const pushFeed = (type: string, timestamp: string, summary: string) => {
      setSseFeed((prev) => [{ id: feedSeq++, type, timestamp, summary }, ...prev].slice(0, 40));
    };

    es.onopen = () => {
      setSseConnected(true);
    };

    es.onerror = () => {
      setSseConnected(false);
    };

    es.addEventListener('init', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: {
          health?: HostHealth;
          station?: StationIdentity;
          plugins?: PluginSnapshotView[];
          radioState?: RadioActivityState;
          audioTargets?: AudioTarget[];
          instances?: ManagedInstance[];
          lastHeard?: LastHeardEntry[];
        };
      };
      setSseConnected(true);
      pushFeed('init', env.timestamp, 'Unified SSE Event Bus connected and state synchronized.');
      setCore((prev) =>
        prev
          ? {
              ...prev,
              health: env.payload.health || prev.health,
              station: env.payload.station || prev.station,
              plugins: env.payload.plugins || prev.plugins,
              radioState: env.payload.radioState || prev.radioState,
              audioTargets: env.payload.audioTargets || prev.audioTargets,
              instances: env.payload.instances || prev.instances,
              lastHeard: env.payload.lastHeard || prev.lastHeard,
            }
          : prev
      );
    });

    es.addEventListener('health', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: HostHealth;
      };
      setCore((prev) => (prev ? { ...prev, health: env.payload } : prev));
    });

    es.addEventListener('radio:txrx', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: RadioActivityState;
      };
      setCore((prev) => (prev ? { ...prev, radioState: env.payload } : prev));
      pushFeed(
        'radio:txrx',
        env.timestamp,
        env.payload.active
          ? `${env.payload.state} active: ${env.payload.callsign} on ${env.payload.talkgroup}`
          : 'Transceiver returned to IDLE'
      );
    });

    es.addEventListener('radio:lastheard', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: LastHeardEntry;
      };
      const entry = env.payload;
      setCore((prev) => {
        if (!prev) return prev;
        if (prev.lastHeard.some((item) => item.id === entry.id)) return prev;
        return { ...prev, lastHeard: [entry, ...prev.lastHeard].slice(0, 50) };
      });
      pushFeed(
        'radio:lastheard',
        env.timestamp,
        `${entry.direction} ${entry.callsign} (${entry.dmrId}) · ${entry.talkgroup} · ${entry.durationSec}s`
      );
    });

    es.addEventListener('service:status', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: ManagedInstance & { removed?: boolean };
      };
      pushFeed(
        'service:status',
        env.timestamp,
        `${env.payload.unitName} → ${env.payload.removed ? 'removed' : env.payload.state}`
      );
      void loadBootstrap();
    });

    es.addEventListener('ports:updated', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: { leaseCount: number; conflictCount: number };
      };
      pushFeed(
        'ports:updated',
        env.timestamp,
        `Port Broker updated (${env.payload.leaseCount} leases, ${env.payload.conflictCount} conflicts)`
      );
      void loadBootstrap();
    });

    es.addEventListener('plugin:lifecycle', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: { pluginId: string; action: string };
      };
      pushFeed('plugin:lifecycle', env.timestamp, `Plugin ${env.payload.pluginId}: ${env.payload.action}`);
      void loadBootstrap();
    });

    es.addEventListener('audio:keyed', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: { target: AudioTarget; action: string };
      };
      setCore((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          audioTargets: prev.audioTargets.map((t) =>
            t.id === env.payload.target.id ? env.payload.target : t
          ),
        };
      });
      pushFeed(
        'audio:keyed',
        env.timestamp,
        `Audio Target ${env.payload.target.id}: ${env.payload.action}`
      );
    });

    es.addEventListener('scheduler:run', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: { job: { name: string; lastStatus: string } };
      };
      pushFeed(
        'scheduler:run',
        env.timestamp,
        `Scheduler executed "${env.payload.job.name}" (${env.payload.job.lastStatus})`
      );
      void loadBootstrap();
    });

    es.addEventListener('system:restored', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as { timestamp: string };
      pushFeed('system:restored', env.timestamp, 'Backup snapshot restored across Core & plugins.');
      void loadBootstrap();
    });

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [session?.authenticated, loadBootstrap]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setCsrfToken(null);
    setCore(null);
    setShowLoginView(false);
    await checkSession();
  };

  if (bootError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-sm text-rose-500 font-mono">
        OverWatch Core boot error: {bootError}
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-xs font-mono text-slate-500">
        Connecting to OverWatch Radio Console...
      </div>
    );
  }

  if (!session.authenticated) {
    if (showLoginView) {
      return (
        <AuthGate
          session={session}
          onBackToPublic={() => setShowLoginView(false)}
          onAuthenticated={({ username, csrfToken }) => {
            setShowLoginView(false);
            setSession((prev) =>
              prev
                ? { ...prev, initialized: true, authenticated: true, username, csrfToken }
                : prev
            );
          }}
        />
      );
    }

    return (
      <PublicStatusDashboard
        session={session}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((v) => !v)}
        onOpenLogin={() => setShowLoginView(true)}
      />
    );
  }

  if (!core) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-xs font-mono text-slate-500">
        Loading station telemetry & plugin registry...
      </div>
    );
  }

  const asl3Plugin = core.plugins.find((p) => p.id === 'allstarlink3');
  const aslConnectionsPlugin = core.plugins.find((p) => p.id === 'asl-connections');
  const aslConnectionsEnabled = Boolean(
    aslConnectionsPlugin?.installed && aslConnectionsPlugin?.enabled
  );
  const sa818Plugin = core.plugins.find((p) => p.id === 'sa818');
  const sa818Enabled = Boolean(sa818Plugin?.installed && sa818Plugin?.enabled);
  const simpleUsbTunePlugin = core.plugins.find((p) => p.id === 'simpleusb-tune');
  const simpleUsbTuneEnabled = Boolean(simpleUsbTunePlugin?.installed && simpleUsbTunePlugin?.enabled);
  const asl3NodesForSelect = Array.isArray(
    (asl3Plugin?.config as { nodes?: { nodeNumber: string; label: string }[] } | undefined)?.nodes
  )
    ? ((asl3Plugin?.config as { nodes: { nodeNumber: string; label: string }[] }).nodes)
    : [];
  const enabledPluginNavs = core.plugins.filter(
    (p) =>
      p.installed &&
      p.enabled &&
      p.uiComponent &&
      p.id !== 'allstarlink3' &&
      p.id !== 'asl-connections' &&
      p.id !== 'sa818' &&
      p.id !== 'simpleusb-tune'
  );

  const coreNavItems: { id: ConsoleNavId; label: string; icon: React.ReactNode; alert?: boolean }[] = [
    { id: 'overview', label: 'Overview & Live Bus', icon: <Activity className="w-4 h-4" /> },
    { id: 'station', label: 'Station Identity', icon: <IdCard className="w-4 h-4" /> },
    {
      id: 'ports',
      label: 'Port Broker',
      icon: <Network className="w-4 h-4" />,
      alert: core.ports.conflicts.length > 0,
    },
    { id: 'plugins', label: 'Plugin Registry', icon: <Puzzle className="w-4 h-4" /> },
    { id: 'systemd', label: 'Systemd & Instances', icon: <Cpu className="w-4 h-4" /> },
    { id: 'scheduler', label: 'Scheduler & Audio Bus', icon: <Clock className="w-4 h-4" /> },
    { id: 'backup', label: 'Backup & Restore', icon: <Archive className="w-4 h-4" /> },
  ];

  const selectNav = (id: ConsoleNavId) => {
    setActiveNav(id);
    setMobileNavOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      <div className="h-12 px-4 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Radio className="w-4 h-4 text-amber-500 shrink-0" />
          <span className="font-bold text-sm tracking-tight text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap truncate">
            OverWatch Core
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-6">
        <div>
          <div className="px-2.5 mb-2 text-[11px] font-semibold text-slate-400 dark:text-[#667489]">
            Core Platform
          </div>
          <ul className="space-y-0.5">
            {coreNavItems.map((item) => {
              const active = activeNav === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => selectNav(item.id)}
                    className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                        : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0">{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.alert && (
                      <span className="font-mono text-[11px] text-rose-500 font-semibold shrink-0">
                        {core.ports.conflicts.length}!
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Dedicated Plugin #1: AllStarLink 3 (ASL3) Configuration Tab */}
        <div>
          <div className="px-2.5 mb-2 text-[11px] font-semibold text-slate-400 dark:text-[#667489]">
            Radio Systems
          </div>
          <ul className="space-y-0.5">
            <li>
              <button
                type="button"
                onClick={() => selectNav('plugin:allstarlink3')}
                className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  activeNav === 'plugin:allstarlink3'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <RadioTower className="w-4 h-4 shrink-0" />
                  <span className="truncate">AllStarLink 3 (ASL3)</span>
                </span>
                {asl3Plugin && !asl3Plugin.enabled && (
                  <span className="font-mono text-[10px] text-slate-400 shrink-0">Off</span>
                )}
              </button>
              {(aslConnectionsEnabled || sa818Enabled || simpleUsbTuneEnabled) && (
                <ul className="mt-0.5 space-y-0.5">
                  {aslConnectionsEnabled && (
                    <li>
                      <button
                        type="button"
                        onClick={() => selectNav('plugin:asl-connections')}
                        className={`w-full flex items-center gap-2 pl-7 pr-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          activeNav === 'plugin:asl-connections'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                            : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                        }`}
                      >
                        <CornerDownRight className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-[#667489]" />
                        <span className="truncate">ASL Connections</span>
                      </button>
                    </li>
                  )}
                  {simpleUsbTuneEnabled && (
                    <li>
                      <button
                        type="button"
                        onClick={() => selectNav('plugin:simpleusb-tune')}
                        className={`w-full flex items-center gap-2 pl-7 pr-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          activeNav === 'plugin:simpleusb-tune'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                            : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                        }`}
                      >
                        <CornerDownRight className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-[#667489]" />
                        <span className="truncate">SimpleUSB Tune</span>
                      </button>
                    </li>
                  )}
                  {sa818Enabled && (
                    <li>
                      <button
                        type="button"
                        onClick={() => selectNav('plugin:sa818')}
                        className={`w-full flex items-center gap-2 pl-7 pr-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          activeNav === 'plugin:sa818'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                            : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                        }`}
                      >
                        <CornerDownRight className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-[#667489]" />
                        <span className="truncate">SA818 Radio Config</span>
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </li>
          </ul>
        </div>

        {/* Dynamic Plugin-Driven Sidebar Section */}
        <div>
          <div className="px-2.5 mb-2 text-[11px] font-semibold text-slate-400 dark:text-[#667489]">
            Other Active Plugins ({enabledPluginNavs.length})
          </div>
          {enabledPluginNavs.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-slate-500 dark:text-[#7B8899]">
              Enable additional plugins in the registry.
            </div>
          ) : (
            <ul className="space-y-0.5">
              {enabledPluginNavs.map((plugin) => {
                const navId: ConsoleNavId = `plugin:${plugin.id}`;
                const active = activeNav === navId;
                return (
                  <li key={plugin.id}>
                    <button
                      type="button"
                      onClick={() => selectNav(navId)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                          : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                      }`}
                    >
                      <Puzzle className="w-4 h-4 shrink-0" />
                      <span className="truncate">{plugin.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>

      <div className="p-3 border-t border-slate-200 dark:border-[#1E2736] text-[11px] font-mono text-slate-500 dark:text-[#667489] space-y-2">
        <div className="space-y-0.5">
          <div>Operator: {session.username}</div>
          <div>
            DMR: {core.station.dmrId}
            {core.station.nxdnId ? ` · NXDN: ${core.station.nxdnId}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => selectNav('about')}
          className={`w-full px-2.5 py-1.5 rounded-md border text-xs font-sans font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
            activeNav === 'about'
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-400'
              : 'border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#10151E] text-slate-700 dark:text-[#C9D3DF] hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400'
          }`}
        >
          <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Update from GitHub</span>
        </button>
        <button
          type="button"
          onClick={() => selectNav('about')}
          className={`text-left transition-colors cursor-pointer ${
            activeNav === 'about'
              ? 'text-amber-500 font-semibold'
              : 'text-slate-500 dark:text-[#7B8899] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
          }`}
        >
          Install Guide, Credits &amp; GPLv3
        </button>
      </div>
    </div>
  );

  const renderActiveView = () => {
    if (activeNav === 'overview') {
      return (
        <OverviewView
          station={core.station}
          health={core.health}
          radioState={core.radioState}
          lastHeard={core.lastHeard}
          ports={core.ports}
          plugins={core.plugins}
          instances={core.instances}
          audioTargets={core.audioTargets}
          sseFeed={sseFeed}
          onKeyUpTarget={async (targetId) => {
            await apiRequest(`/api/core/audio-targets/${encodeURIComponent(targetId)}/key-up`, {
              method: 'POST',
              body: { message: 'Overview Quick Key-Up Test', durationMs: 1800 },
            });
          }}
          onNavigate={(nav) => selectNav(nav as ConsoleNavId)}
        />
      );
    }

    if (activeNav === 'station') {
      return (
        <StationIdentityView
          station={core.station}
          onUpdated={(next) => setCore((prev) => (prev ? { ...prev, station: next } : prev))}
        />
      );
    }

    if (activeNav === 'ports') {
      return <PortBrokerView ports={core.ports} onRefresh={loadBootstrap} />;
    }

    if (activeNav === 'plugins') {
      return (
        <PluginRegistryView
          plugins={core.plugins}
          onLifecycleComplete={async () => {
            await loadBootstrap();
          }}
          onOpenPluginUi={(pluginId) => selectNav(`plugin:${pluginId}`)}
        />
      );
    }

    if (activeNav === 'systemd') {
      return (
        <SystemdView
          hostMode={core.health.hostMode}
          policy={core.systemdPolicy}
          instances={core.instances}
          onRefresh={loadBootstrap}
        />
      );
    }

    if (activeNav === 'scheduler') {
      return (
        <SchedulerAudioView
          audioTargets={core.audioTargets}
          jobs={core.jobs}
          onRefresh={loadBootstrap}
        />
      );
    }

    if (activeNav === 'backup') {
      return <BackupRestoreView onRestored={loadBootstrap} />;
    }

    if (activeNav === 'about') {
      return <AboutCreditsView />;
    }

    if (activeNav === 'plugin:diag-probe') {
      const enabled = core.plugins.some((p) => p.id === 'diag-probe' && p.enabled);
      if (!enabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500">
            Plugin <span className="font-mono">diag-probe</span> is disabled. Re-enable it in the Plugin Registry.
          </div>
        );
      }
      return <DiagProbePanel onRefreshCore={loadBootstrap} />;
    }

    if (activeNav === 'plugin:net-beacon') {
      const enabled = core.plugins.some((p) => p.id === 'net-beacon' && p.enabled);
      if (!enabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500">
            Plugin <span className="font-mono">net-beacon</span> is disabled. Re-enable it in the Plugin Registry.
          </div>
        );
      }
      return <NetBeaconPanel audioTargets={core.audioTargets} onRefreshCore={loadBootstrap} />;
    }

    if (activeNav === 'plugin:allstarlink3') {
      const enabled = core.plugins.some((p) => p.id === 'allstarlink3' && p.enabled);
      if (!enabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500">
            Plugin <span className="font-mono">allstarlink3</span> is disabled. Re-enable it in the Plugin Registry.
          </div>
        );
      }
      return (
        <AllStarLink3Panel
          onRefreshCore={loadBootstrap}
          aslConnectionsEnabled={aslConnectionsEnabled}
          sa818Enabled={sa818Enabled}
          simpleUsbTuneEnabled={simpleUsbTuneEnabled}
        />
      );
    }

    if (activeNav === 'plugin:asl-connections') {
      if (!aslConnectionsEnabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500 space-y-2">
            <div>
              Plugin <span className="font-mono">asl-connections</span> (ASL Connections) is not installed or enabled.
            </div>
            <button
              type="button"
              onClick={() => selectNav('plugins')}
              className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
            >
              Open Plugin Registry
            </button>
          </div>
        );
      }
      return (
        <AslConnectionsPanel
          onNavigateAsl={() => selectNav('plugin:allstarlink3')}
          onRefreshCore={loadBootstrap}
        />
      );
    }

    if (activeNav === 'plugin:simpleusb-tune') {
      if (!simpleUsbTuneEnabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500 space-y-2">
            <div>
              Optional plugin <span className="font-mono">simpleusb-tune</span> (SimpleUSB Tune) is not installed or enabled.
            </div>
            <button
              type="button"
              onClick={() => selectNav('plugins')}
              className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
            >
              Open Plugin Registry
            </button>
          </div>
        );
      }
      return (
        <SimpleUsbTunePanel
          onNavigateAsl={() => selectNav('plugin:allstarlink3')}
          onRefreshCore={loadBootstrap}
        />
      );
    }

    if (activeNav === 'plugin:sa818') {
      if (!sa818Enabled) {
        return (
          <div className="p-6 border border-slate-200 dark:border-[#1E2736] rounded-lg text-sm text-slate-500 space-y-2">
            <div>
              Optional plugin <span className="font-mono">sa818</span> (SA818 Radio Configurator) is not installed or enabled.
            </div>
            <button
              type="button"
              onClick={() => selectNav('plugins')}
              className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
            >
              Open Plugin Registry
            </button>
          </div>
        );
      }
      return (
        <Sa818Panel
          aslNodes={asl3NodesForSelect}
          onNavigateAsl={() => selectNav('plugin:allstarlink3')}
          onRefreshCore={loadBootstrap}
        />
      );
    }

    return null;
  };

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#090C11] text-slate-900 dark:text-[#E6EDF3]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 border-r border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117]">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#0D1117] border-r border-slate-200 dark:border-[#1E2736] z-10">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <TopHealthBar
          station={core.station}
          health={core.health}
          sseConnected={sseConnected}
          username={session.username || 'admin'}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode((v) => !v)}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onJumpToPorts={() => selectNav('ports')}
          onJumpToSystemd={() => selectNav('systemd')}
          onLogout={handleLogout}
        />

        <main className="flex-1 overflow-y-auto p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {renderActiveView()}
        </main>
      </div>
    </div>
  );
}
