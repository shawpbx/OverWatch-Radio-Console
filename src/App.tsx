import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Cpu,
  IdCard,
  Loader2,
  Lock,
  Network,
  Power,
  Puzzle,
  Radar,
  Radio,
  RadioTower,
  RotateCcw,
  Square,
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
import { FleetStatusPage } from './components/FleetStatusPage';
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
  SystemActionResult,
  UserRole,
} from './types';

type SystemControlAction = 'stop-all' | 'reboot' | 'shutdown';

const CORE_PLATFORM_NAV_IDS = new Set<ConsoleNavId>([
  'overview',
  'station',
  'ports',
  'plugins',
  'systemd',
  'scheduler',
  'backup',
]);

const ADMIN_ONLY_NAV_IDS = new Set<ConsoleNavId>(['ports', 'plugins', 'systemd', 'backup']);

const SYSTEM_ACTION_COPY: Record<
  SystemControlAction,
  {
    title: string;
    confirmLabel: string;
    runningLabel: string;
    description: string;
    consequences: string[];
    tone: 'amber' | 'rose';
    endpoint: string;
  }
> = {
  'stop-all': {
    title: 'Stop All Managed Radio Services',
    confirmLabel: 'Stop All Services',
    runningLabel: 'Stopping Services...',
    description:
      'Gracefully stops all active radio services, bridges, reflectors, and background processes managed by OverWatch Radio Console without powering down the host OS.',
    consequences: [
      'Unkeys active SimpleUSB Tune test tones and releases busy Audio Bus targets.',
      'Stops all active OverWatch plugin systemd units and Asterisk (ASL3) on live hosts.',
      'Keeps OverWatch Radio Console web UI and host operating system online.',
    ],
    tone: 'amber',
    endpoint: '/api/core/system/stop-all',
  },
  reboot: {
    title: 'Reboot Host System',
    confirmLabel: 'Reboot Host',
    runningLabel: 'Initiating Reboot...',
    description:
      'Safely stops all OverWatch-managed radio services and Asterisk, then restarts the host operating system.',
    consequences: [
      'All active radio links, bridges, and audio streams will disconnect immediately.',
      'The web console will become unavailable until the Debian host finishes booting.',
      'Services configured with boot-disabled isolation remain stopped until started.',
    ],
    tone: 'amber',
    endpoint: '/api/core/system/reboot',
  },
  shutdown: {
    title: 'Shut Down Host System',
    confirmLabel: 'Power Off Host',
    runningLabel: 'Shutting Down...',
    description:
      'Safely stops all OverWatch-managed radio services and Asterisk, then powers off the host operating system.',
    consequences: [
      'All active radio links, repeaters, and bridges will go offline.',
      'Physical power-on or Wake-on-LAN will be required to bring the node back online.',
      'OverWatch Radio Console will disconnect once the host powers down.',
    ],
    tone: 'rose',
    endpoint: '/api/core/system/shutdown',
  },
};

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [core, setCore] = useState<CoreBootstrapPayload | null>(null);
  const [activeNav, setActiveNav] = useState<ConsoleNavId>('plugin:allstarlink3');
  const [corePlatformOpen, setCorePlatformOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseFeed, setSseFeed] = useState<SSEFeedItem[]>([]);
  const [darkMode, setDarkMode] = useState(true);
  const [showLoginView, setShowLoginView] = useState(false);

  // Pinned System Control modal & execution feedback state
  const [pendingSystemAction, setPendingSystemAction] = useState<SystemControlAction | null>(null);
  const [executingSystemAction, setExecutingSystemAction] = useState(false);
  const [systemBanner, setSystemBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // GitHub Update check indicator state
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [commitsBehind, setCommitsBehind] = useState<number | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateRefreshToken, setUpdateRefreshToken] = useState(0);

  const initialNavResolvedRef = useRef(false);

  const userRole: UserRole = session?.role === 'operator' ? 'operator' : 'admin';
  const isAdmin = userRole === 'admin';

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  // Close confirmation modal on Escape
  useEffect(() => {
    if (!pendingSystemAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executingSystemAction) {
        setPendingSystemAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingSystemAction, executingSystemAction]);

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
        setSession((prev) =>
          prev ? { ...prev, authenticated: false, role: null, csrfToken: null } : prev
        );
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
      // Quiet cached GitHub update check on login so the top bar reflects update availability
      void apiRequest<{ updateAvailable?: boolean; commitsBehind?: number | null }>('/api/core/update/status')
        .then((res) => {
          setUpdateAvailable(Boolean(res.updateAvailable));
          setCommitsBehind(typeof res.commitsBehind === 'number' ? res.commitsBehind : null);
        })
        .catch(() => {
          // ignore network errors during background check
        });
    } else {
      initialNavResolvedRef.current = false;
      setCorePlatformOpen(false);
      setUpdateAvailable(false);
      setCommitsBehind(null);
    }
  }, [session?.authenticated, loadBootstrap]);

  const handleHeaderCheckUpdates = useCallback(async () => {
    setCheckingUpdate(true);
    setActiveNav('about');
    setMobileNavOpen(false);
    setUpdateRefreshToken((n) => n + 1);
    try {
      const res = await apiRequest<{ updateAvailable?: boolean; commitsBehind?: number | null }>(
        '/api/core/update/status?refresh=1'
      );
      setUpdateAvailable(Boolean(res.updateAvailable));
      setCommitsBehind(typeof res.commitsBehind === 'number' ? res.commitsBehind : null);
    } catch {
      // AboutCreditsView displays detailed error state
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  // Select default active radio view on initial load so Core Platform starts collapsed cleanly
  useEffect(() => {
    if (!core || initialNavResolvedRef.current) return;
    initialNavResolvedRef.current = true;
    const hasAslConnections = core.plugins.some(
      (p) => p.id === 'asl-connections' && p.installed && p.enabled
    );
    const hasAsl3 = core.plugins.some((p) => p.id === 'allstarlink3' && p.installed && p.enabled);
    if (hasAslConnections) {
      setActiveNav('plugin:asl-connections');
      setCorePlatformOpen(false);
    } else if (hasAsl3) {
      setActiveNav('plugin:allstarlink3');
      setCorePlatformOpen(false);
    } else {
      setActiveNav('overview');
      setCorePlatformOpen(true);
    }
  }, [core]);

  // If a non-admin session ends up on an admin-only route, redirect safely
  useEffect(() => {
    if (session?.authenticated && !isAdmin && ADMIN_ONLY_NAV_IDS.has(activeNav)) {
      setActiveNav('overview');
      setCorePlatformOpen(true);
    }
  }, [session?.authenticated, isAdmin, activeNav]);

  useEffect(() => {
    if (session?.authenticated && isAdmin && activeNav === 'plugins') {
      void loadBootstrap();
    }
  }, [session?.authenticated, isAdmin, activeNav, loadBootstrap]);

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

    es.addEventListener('system:action', (evt) => {
      const env = JSON.parse((evt as MessageEvent).data) as {
        timestamp: string;
        payload: { action: string; actor?: string; message?: string };
      };
      pushFeed(
        'system:action',
        env.timestamp,
        env.payload.message || `System action "${env.payload.action}" triggered by ${env.payload.actor || 'admin'}`
      );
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
    setPendingSystemAction(null);
    setSystemBanner(null);
    await checkSession();
  };

  const handleConfirmSystemAction = async () => {
    if (!pendingSystemAction || !isAdmin) return;
    const spec = SYSTEM_ACTION_COPY[pendingSystemAction];
    setExecutingSystemAction(true);
    setSystemBanner(null);
    try {
      const result = await apiRequest<SystemActionResult>(spec.endpoint, { method: 'POST' });
      setSystemBanner({
        kind: result.ok ? 'ok' : 'err',
        text: result.message,
      });
      setPendingSystemAction(null);
      await loadBootstrap();
    } catch (err) {
      setSystemBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'System action failed.',
      });
      setPendingSystemAction(null);
    } finally {
      setExecutingSystemAction(false);
    }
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
          onAuthenticated={({ username, role, csrfToken }) => {
            setShowLoginView(false);
            setSession((prev) =>
              prev
                ? { ...prev, initialized: true, authenticated: true, username, role, csrfToken }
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
        Loading station telemetry &amp; plugin registry...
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
    ? (asl3Plugin?.config as { nodes: { nodeNumber: string; label: string }[] }).nodes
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

  const allCoreNavItems: {
    id: ConsoleNavId;
    label: string;
    icon: React.ReactNode;
    adminOnly?: boolean;
    alert?: boolean;
  }[] = [
    { id: 'overview', label: 'Overview & Live Event Bus', icon: <Activity className="w-4 h-4" /> },
    { id: 'station', label: 'Station Identity', icon: <IdCard className="w-4 h-4" /> },
    {
      id: 'ports',
      label: 'Port Broker',
      icon: <Network className="w-4 h-4" />,
      adminOnly: true,
      alert: core.ports.conflicts.length > 0,
    },
    { id: 'plugins', label: 'Plugin Registry', icon: <Puzzle className="w-4 h-4" />, adminOnly: true },
    { id: 'systemd', label: 'Systemd & Instance', icon: <Cpu className="w-4 h-4" />, adminOnly: true },
    { id: 'scheduler', label: 'Scheduler & Audio', icon: <Clock className="w-4 h-4" /> },
    { id: 'backup', label: 'Backup & Restore', icon: <Archive className="w-4 h-4" />, adminOnly: true },
  ];

  const visibleCoreNavItems = allCoreNavItems.filter((item) => isAdmin || !item.adminOnly);
  const isCoreChildActive = CORE_PLATFORM_NAV_IDS.has(activeNav);

  const selectNav = (id: ConsoleNavId) => {
    if (!isAdmin && ADMIN_ONLY_NAV_IDS.has(id)) {
      return;
    }
    if (CORE_PLATFORM_NAV_IDS.has(id)) {
      setCorePlatformOpen(true);
    }
    setActiveNav(id);
    setMobileNavOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Brand Header */}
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

      {/* Scrollable Upper Section: Active Radio Systems & Plugins */}
      <nav className="flex-1 min-h-0 overflow-y-auto py-4 px-3 space-y-5">
        {/* Radio Systems */}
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
            <li>
              <button
                type="button"
                onClick={() => selectNav('fleet')}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  activeNav === 'fleet'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
                }`}
              >
                <Radar className="w-4 h-4 shrink-0" />
                <span className="truncate">Local Fleet Status</span>
              </button>
            </li>
          </ul>
        </div>

        {/* Dynamic Plugin-Driven Sidebar Section */}
        <div>
          <div className="px-2.5 mb-2 text-[11px] font-semibold text-slate-400 dark:text-[#667489]">
            Active Plugins ({enabledPluginNavs.length})
          </div>
          {enabledPluginNavs.length === 0 ? (
            <div className="px-2.5 py-1.5 text-xs text-slate-500 dark:text-[#7B8899]">
              {isAdmin
                ? 'Enable additional plugins in Core Platform → Plugin Registry.'
                : 'No additional plugins enabled.'}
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

      {/* Bottom Collapsible Accordion: Core Platform (Collapsed by Default) */}
      <div className="shrink-0 border-t border-slate-200 dark:border-[#1E2736] px-3 py-2">
        <button
          type="button"
          aria-expanded={corePlatformOpen}
          aria-controls="core-platform-nav-list"
          onClick={() => setCorePlatformOpen((open) => !open)}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
            isCoreChildActive && !corePlatformOpen
              ? 'text-amber-700 dark:text-amber-400 bg-amber-500/10'
              : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#161E2B]'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {corePlatformOpen ? (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">Core Platform</span>
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            {isAdmin && core.ports.conflicts.length > 0 && (
              <span className="font-mono text-[11px] text-rose-500 font-semibold">
                {core.ports.conflicts.length}!
              </span>
            )}
            {isCoreChildActive && !corePlatformOpen && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" aria-hidden="true" />
            )}
          </span>
        </button>

        {corePlatformOpen && (
          <ul id="core-platform-nav-list" className="mt-1 space-y-0.5 max-h-60 overflow-y-auto">
            {visibleCoreNavItems.map((item) => {
              const active = activeNav === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => selectNav(item.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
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
        )}
      </div>

      {/* Pinned Bottom System Action Bar & Operator Footer */}
      <div className="shrink-0 p-3 border-t border-slate-200 dark:border-[#1E2736] bg-slate-50/70 dark:bg-[#0A0E14] space-y-2.5">
        {/* Operator Identity & About Link */}
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-[#667489]">
          <span className="truncate">
            {session.username} · {isAdmin ? 'Admin' : 'Operator'}
          </span>
          <button
            type="button"
            onClick={() => selectNav('about')}
            className={`shrink-0 transition-colors cursor-pointer whitespace-nowrap ${
              activeNav === 'about'
                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                : 'text-slate-500 dark:text-[#7B8899] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
            }`}
          >
            {isAdmin ? 'Update & GPLv3' : 'About & GPLv3'}
          </button>
        </div>

        {/* Administrator-Only Pinned Host System Controls */}
        {isAdmin && (
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Host system controls">
            <button
              type="button"
              onClick={() => setPendingSystemAction('stop-all')}
              title="Stop all managed radio services without shutting down the host OS"
              className="px-1.5 py-2 rounded-md border border-slate-200 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:border-amber-500/60 hover:text-amber-600 dark:hover:text-amber-400 text-slate-700 dark:text-[#C9D3DF] text-[11px] font-medium transition-colors flex flex-col items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 shrink-0" />
              <span>Stop All</span>
            </button>

            <button
              type="button"
              onClick={() => setPendingSystemAction('reboot')}
              title="Safely stop managed services and reboot the host OS"
              className="px-1.5 py-2 rounded-md border border-slate-200 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:border-amber-500/60 hover:text-amber-600 dark:hover:text-amber-400 text-slate-700 dark:text-[#C9D3DF] text-[11px] font-medium transition-colors flex flex-col items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>Reboot</span>
            </button>

            <button
              type="button"
              onClick={() => setPendingSystemAction('shutdown')}
              title="Safely stop managed services and power off the host OS"
              className="px-1.5 py-2 rounded-md border border-rose-500/25 bg-rose-500/5 hover:border-rose-500/60 hover:bg-rose-500/15 text-rose-700 dark:text-rose-400 text-[11px] font-medium transition-colors flex flex-col items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Power className="w-3.5 h-3.5 shrink-0" />
              <span>Shutdown</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );

  const renderAdminRestrictedPanel = (title: string) => (
    <div className="max-w-xl border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-3">
      <div className="flex items-center gap-2.5 text-amber-600 dark:text-amber-400">
        <Lock className="w-5 h-5 shrink-0" />
        <h1 className="text-base font-semibold">Administrator Access Required (403)</h1>
      </div>
      <p className="text-sm text-slate-600 dark:text-[#8B98A9] leading-relaxed">
        Access to <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{title}</span> is restricted to authenticated Administrator accounts. Sign in with an Administrator account to manage system-wide infrastructure and host controls.
      </p>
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
          isAdmin={isAdmin}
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
          isAdmin={isAdmin}
          onUpdated={(next) => setCore((prev) => (prev ? { ...prev, station: next } : prev))}
        />
      );
    }

    if (activeNav === 'ports') {
      if (!isAdmin) return renderAdminRestrictedPanel('Port Broker');
      return <PortBrokerView ports={core.ports} onRefresh={loadBootstrap} />;
    }

    if (activeNav === 'plugins') {
      if (!isAdmin) return renderAdminRestrictedPanel('Plugin Registry');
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
      if (!isAdmin) return renderAdminRestrictedPanel('Systemd & Instance');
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
      if (!isAdmin) return renderAdminRestrictedPanel('Backup & Restore');
      return <BackupRestoreView onRestored={loadBootstrap} />;
    }

    if (activeNav === 'about') {
      return (
        <AboutCreditsView
          isAdmin={isAdmin}
          refreshToken={updateRefreshToken}
          onUpdateStatusChange={(available, behind) => {
            setUpdateAvailable(available);
            setCommitsBehind(behind);
          }}
        />
      );
    }

    if (activeNav === 'fleet') {
      return <FleetStatusPage />;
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
            {isAdmin && (
              <button
                type="button"
                onClick={() => selectNav('plugins')}
                className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
              >
                Open Plugin Registry
              </button>
            )}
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
            {isAdmin && (
              <button
                type="button"
                onClick={() => selectNav('plugins')}
                className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
              >
                Open Plugin Registry
              </button>
            )}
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
            {isAdmin && (
              <button
                type="button"
                onClick={() => selectNav('plugins')}
                className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
              >
                Open Plugin Registry
              </button>
            )}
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

  const activeModalSpec = pendingSystemAction ? SYSTEM_ACTION_COPY[pendingSystemAction] : null;

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#090C11] text-slate-900 dark:text-[#E6EDF3]">
      {/* Desktop Sidebar (full viewport height, sticky so pinned bottom actions stay anchored) */}
      <aside className="hidden lg:flex lg:flex-col h-screen sticky top-0 w-60 shrink-0 border-r border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117]">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[85vw] h-full bg-white dark:bg-[#0D1117] border-r border-slate-200 dark:border-[#1E2736] z-10 flex flex-col">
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
          role={userRole}
          darkMode={darkMode}
          updateAvailable={updateAvailable}
          commitsBehind={commitsBehind}
          checkingUpdate={checkingUpdate}
          onCheckUpdates={() => void handleHeaderCheckUpdates()}
          onToggleTheme={() => setDarkMode((v) => !v)}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onJumpToPorts={() => selectNav('ports')}
          onJumpToSystemd={() => selectNav('systemd')}
          onLogout={handleLogout}
        />

        <main className="flex-1 overflow-y-auto p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {systemBanner && (
            <div
              className={`mb-5 p-3.5 rounded-lg border text-xs flex items-start justify-between gap-3 ${
                systemBanner.kind === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
              }`}
            >
              <span>{systemBanner.text}</span>
              <button
                type="button"
                onClick={() => setSystemBanner(null)}
                aria-label="Dismiss notification"
                className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {renderActiveView()}
        </main>
      </div>

      {/* Accessible Confirmation Modal for Pinned System Controls */}
      {pendingSystemAction && activeModalSpec && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
          role="dialog"
          aria-modal="true"
          aria-labelledby="system-control-modal-title"
          onClick={() => {
            if (!executingSystemAction) setPendingSystemAction(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-lg border border-slate-200 dark:border-[#243044] bg-white dark:bg-[#10151E] p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-md border flex items-center justify-center shrink-0 ${
                  activeModalSpec.tone === 'rose'
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-500'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-500'
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2
                  id="system-control-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]"
                >
                  {activeModalSpec.title}
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-[#8B98A9] leading-relaxed">
                  {activeModalSpec.description}
                </p>
              </div>
            </div>

            <ul className="space-y-1.5 text-xs text-slate-600 dark:text-[#9AA7B8] bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#1E2736] rounded-md p-3.5 list-disc pl-6">
              {activeModalSpec.consequences.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={executingSystemAction}
                onClick={() => setPendingSystemAction(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-[#243044] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executingSystemAction}
                onClick={() => void handleConfirmSystemAction()}
                className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap cursor-pointer ${
                  activeModalSpec.tone === 'rose'
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {executingSystemAction && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {executingSystemAction
                    ? activeModalSpec.runningLabel
                    : activeModalSpec.confirmLabel}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
