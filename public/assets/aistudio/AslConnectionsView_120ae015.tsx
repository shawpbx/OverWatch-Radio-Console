import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Bookmark,
  CalendarClock,
  Clock,
  ExternalLink,
  Globe,
  Headphones,
  Link2,
  Link2Off,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Server,
  Settings,
  ShieldAlert,
  Terminal,
  Timer,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type {
  AllStarConfig,
  AllStarNodeConfig,
  AslConnectionActionType,
  AslConnectionsResponse,
  AslFavoriteNode,
  AslLoopConflictInfo,
  AslNodeConnectionStatus,
  AslSavedCommand,
  AslScheduleAfterAction,
  AslScheduleConnectMode,
  AslScheduledConnection,
  AslSyncSiteSummary,
  BridgeConfig,
} from '../types/dvswitch';
import { authFetch } from '../lib/auth';
import { getAllStarNodes, getAslNodeFileName, isQx18bManagedNode } from '../lib/generators';

interface AslConnectionsViewProps {
  allstar: AllStarConfig;
  bridges: BridgeConfig[];
  isLiveHost: boolean;
  syncEnabled?: boolean;
  onAllStarUpdated?: (allstar: AllStarConfig) => void;
  onNotify?: (message: string, tone?: 'info' | 'success' | 'error') => void;
  onOpenFavoritesManager?: () => void;
  onOpenCommandListManager?: () => void;
}

interface SchedulesApiResponse {
  mode: 'live-debian' | 'workbench';
  scriptPath: string;
  schedules: AslScheduledConnection[];
  crontabPreview: string[];
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function getPublicAslStatsUrl(
  nodeNumber: string,
  linkType?: 'AllStar' | 'EchoLink' | 'Private' | 'USRP'
): string | null {
  if (linkType === 'EchoLink' || linkType === 'Private' || linkType === 'USRP') return null;
  const clean = String(nodeNumber ?? '').replace(/\D/g, '').trim();
  if (!/^\d{4,7}$/.test(clean) || /^3\d{6}$/.test(clean)) return null;
  const num = Number(clean);
  if (!Number.isInteger(num) || num < 2000) return null;
  return `https://stats.allstarlink.org/stats/${clean}`;
}

function formatDaysSummary(days: number[]): string {
  const unique = Array.from(new Set(days)).sort((a, b) => a - b);
  if (unique.length === 7) return 'Every day';
  if (unique.length === 5 && unique.join(',') === '1,2,3,4,5') return 'Weekdays (Mon–Fri)';
  if (unique.length === 2 && unique.join(',') === '0,6') return 'Weekends (Sat–Sun)';
  return unique.map((d) => DAY_LABELS[d] ?? String(d)).join(', ');
}

function formatDurationLabel(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m === 0) return 'Immediately';
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  if (hrs > 0 && rem > 0) return `${hrs}h ${rem}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${rem}m`;
}

function formatEndClock(days: number[], hour: number, minute: number, durationMinutes: number): string {
  const total = hour * 60 + minute + Math.max(0, durationMinutes);
  const dayOffset = Math.floor(total / 1440);
  const rem = total % 1440;
  const endH = Math.floor(rem / 60);
  const endM = rem % 60;
  if (dayOffset === 0) return `${pad2(endH)}:${pad2(endM)}`;
  const shiftedDays = Array.from(new Set(days.map((d) => (d + dayOffset) % 7))).sort((a, b) => a - b);
  return `${pad2(endH)}:${pad2(endM)} (${formatDaysSummary(shiftedDays)})`;
}

function formatConnectModeLabel(mode: AslScheduleConnectMode): string {
  if (mode === 'permanent-connect') return 'Perm Transceive (*813)';
  if (mode === 'permanent-monitor') return 'Perm Monitor (*812)';
  if (mode === 'monitor') return 'Monitor (*2)';
  return 'Connect (*3)';
}

function formatAfterActionLabel(action: AslScheduleAfterAction): string {
  if (action === 'enable_lat') return 'Start Link Activity Timer (cop 45)';
  if (action === 'disconnect') return 'Disconnect Target (*1)';
  return 'Keep Connected (No Action)';
}

function buildPreviewCronLines(
  localNode: string,
  targetNode: string,
  connectMode: AslScheduleConnectMode,
  days: number[],
  hour: number,
  minute: number,
  durationMinutes: number,
  afterAction: AslScheduleAfterAction,
  scriptPath: string
): string[] {
  const cleanLocal = localNode.replace(/\D/g, '').slice(0, 7) || '<local_node>';
  const cleanTarget = targetNode.replace(/\D/g, '').slice(0, 7) || '<target_node>';
  const sortedDays = Array.from(new Set(days)).sort((a, b) => a - b);
  const startDow = sortedDays.length === 0 || sortedDays.length === 7 ? '*' : sortedDays.join(',');
  const connectPhase = durationMinutes === 0 && afterAction === 'enable_lat' ? 'connect_and_lat' : 'connect';
  const lines = [
    `${minute} ${hour} * * ${startDow} ${scriptPath} ${connectPhase} <id> ${cleanLocal} ${cleanTarget} ${connectMode} ${afterAction}`,
  ];
  if (durationMinutes > 0 && afterAction !== 'none') {
    const total = hour * 60 + minute + durationMinutes;
    const dayOffset = Math.floor(total / 1440);
    const rem = total % 1440;
    const endH = Math.floor(rem / 60);
    const endM = rem % 60;
    const shifted = Array.from(new Set(sortedDays.map((d) => (d + dayOffset) % 7))).sort((a, b) => a - b);
    const endDow = shifted.length === 0 || shifted.length === 7 ? '*' : shifted.join(',');
    lines.push(
      `${endM} ${endH} * * ${endDow} ${scriptPath} finish <id> ${cleanLocal} ${cleanTarget} ${connectMode} ${afterAction}`
    );
  }
  return lines;
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export const AslConnectionsView: React.FC<AslConnectionsViewProps> = ({
  allstar,
  bridges,
  isLiveHost,
  syncEnabled = true,
  onAllStarUpdated,
  onNotify,
  onOpenFavoritesManager,
  onOpenCommandListManager,
}) => {
  const [data, setData] = useState<AslConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [siteFilter, setSiteFilter] = useState<string>('all');
  const [targetInputs, setTargetInputs] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [loopWarning, setLoopWarning] = useState<
    (AslLoopConflictInfo & { siteId: string }) | null
  >(null);

  // Scheduled Node Connections (Crontab & Remote Satellite Sync) state
  const [schedules, setSchedules] = useState<AslScheduledConnection[]>(
    allstar.scheduledConnections ?? []
  );
  const [cronScriptPath, setCronScriptPath] = useState<string>(
    '/etc/asterisk/local/asl_scheduled_link.sh'
  );
  const [crontabPreview, setCrontabPreview] = useState<string[]>([]);
  const [schedBusy, setSchedBusy] = useState<string | null>(null);
  const [confirmDeleteSchedId, setConfirmDeleteSchedId] = useState<string | null>(null);

  const configuredNodes = useMemo(() => getAllStarNodes(allstar), [allstar]);
  const defaultLocalNode = configuredNodes[0]?.nodeNumber ?? allstar.nodeNumber ?? '';

  const remoteSites: AslSyncSiteSummary[] = syncEnabled ? (data?.remoteSites ?? []) : [];
  const allNodes: AslNodeConnectionStatus[] = syncEnabled
    ? (data?.nodes ?? [])
    : (data?.nodes ?? []).filter((n) => !n.isRemoteSite);

  // New schedule form state (defaults to Friday 20:00, 1h duration -> Start Link Activity Timer)
  const [newLabel, setNewLabel] = useState('');
  const [newSiteId, setNewSiteId] = useState<string>('local');
  const [newLocalNode, setNewLocalNode] = useState(defaultLocalNode);
  const [newTargetNode, setNewTargetNode] = useState('');
  const [newConnectMode, setNewConnectMode] = useState<AslScheduleConnectMode>('connect');
  const [newDays, setNewDays] = useState<number[]>([5]); // Friday default
  const [newTime, setNewTime] = useState('20:00');
  const [newDurationInput, setNewDurationInput] = useState('60');
  const newDurationMin = Math.max(
    0,
    Math.min(1440, Number.parseInt(newDurationInput, 10) || 0)
  );
  const [newAfterAction, setNewAfterAction] = useState<AslScheduleAfterAction>('enable_lat');

  // Link Activity Timer (rpt.conf) form state
  const [selectedLatNode, setSelectedLatNode] = useState<string>(defaultLocalNode);
  const [latEnable, setLatEnable] = useState(false);
  const [latTime, setLatTime] = useState(1800);
  const [latMacro, setLatMacro] = useState('*52');
  const [latTimerWarn, setLatTimerWarn] = useState('');
  const [savingLat, setSavingLat] = useState(false);

  // Saved Favorites (ASL Connections List) & Saved Asterisk CLI Commands
  const [favoriteNodes, setFavoriteNodes] = useState<AslFavoriteNode[]>(
    Array.isArray(allstar.favoriteNodes) ? allstar.favoriteNodes : []
  );
  const [savedCommands, setSavedCommands] = useState<AslSavedCommand[]>(
    Array.isArray(allstar.savedCommands) ? allstar.savedCommands : []
  );

  // Per-node Asterisk CLI Command List & Execute state (keyed by `${siteId}:${nodeNumber}`)
  const [nodeCmdSelects, setNodeCmdSelects] = useState<Record<string, string>>({});
  const [nodeCmdInputs, setNodeCmdInputs] = useState<Record<string, string>>({});
  const [nodeCmdRunningKey, setNodeCmdRunningKey] = useState<string | null>(null);
  const [nodeCmdErrors, setNodeCmdErrors] = useState<Record<string, string | null>>({});
  const [nodeCmdResults, setNodeCmdResults] = useState<
    Record<
      string,
      {
        ok: boolean;
        command: string;
        output: string;
        executedAt: string;
        mode?: string;
      } | null
    >
  >({});

  useEffect(() => {
    setFavoriteNodes(Array.isArray(allstar.favoriteNodes) ? allstar.favoriteNodes : []);
  }, [allstar.favoriteNodes]);

  useEffect(() => {
    setSavedCommands(Array.isArray(allstar.savedCommands) ? allstar.savedCommands : []);
  }, [allstar.savedCommands]);

  const fetchSavedLists = useCallback(async () => {
    try {
      const [favRes, cmdRes] = await Promise.all([
        authFetch('/api/allstar/favorites'),
        authFetch('/api/allstar/commands'),
      ]);
      if (favRes.ok) {
        const favData = (await favRes.json()) as { favorites?: AslFavoriteNode[] };
        if (Array.isArray(favData.favorites)) setFavoriteNodes(favData.favorites);
      }
      if (cmdRes.ok) {
        const cmdData = (await cmdRes.json()) as { commands?: AslSavedCommand[] };
        if (Array.isArray(cmdData.commands)) setSavedCommands(cmdData.commands);
      }
    } catch {
      // Non-fatal fallback to snapshot state
    }
  }, []);

  const resolveCommandForNode = (rawCommand: string, nodeNumber: string): string => {
    const cleanNum = nodeNumber.replace(/\D/g, '').trim();
    const trimmed = rawCommand.trim();
    if (!trimmed) return '';
    return cleanNum ? trimmed.replace(/<node>/gi, cleanNum) : trimmed;
  };

  const handleExecuteNodeCommand = async (
    nodeKey: string,
    nodeNumber: string,
    overrideCommand?: string
  ) => {
    const raw = overrideCommand ?? nodeCmdInputs[nodeKey] ?? '';
    const cmdToRun = resolveCommandForNode(raw, nodeNumber);
    if (!cmdToRun) {
      setNodeCmdErrors((prev) => ({
        ...prev,
        [nodeKey]: 'Select a saved command or enter an Asterisk CLI command to execute.',
      }));
      return;
    }
    setNodeCmdRunningKey(nodeKey);
    setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: null }));
    try {
      const res = await authFetch('/api/allstar/asterisk-cli', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmdToRun }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: string;
        command?: string;
        output?: string;
        executedAt?: string;
        error?: string;
      };
      if (!res.ok || payload.ok === false) {
        const errMsg = payload.error || `Asterisk CLI failed (HTTP ${res.status})`;
        setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: errMsg }));
        setNodeCmdResults((prev) => ({
          ...prev,
          [nodeKey]: {
            ok: false,
            command: payload.command || cmdToRun,
            output: payload.output || errMsg,
            executedAt: payload.executedAt || new Date().toISOString(),
            mode: payload.mode,
          },
        }));
        onNotify?.(errMsg, 'error');
        return;
      }
      setNodeCmdResults((prev) => ({
        ...prev,
        [nodeKey]: {
          ok: true,
          command: payload.command || cmdToRun,
          output: payload.output ?? '(Command completed with no output)',
          executedAt: payload.executedAt || new Date().toISOString(),
          mode: payload.mode,
        },
      }));
      onNotify?.(`Executed: asterisk -rx "${payload.command || cmdToRun}"`, 'success');
      if (/^rpt\s+/i.test(cmdToRun)) {
        setTimeout(() => {
          void fetchConnections(true);
        }, 700);
      }
    } catch (err) {
      const errMsg = (err as Error).message || 'Failed to execute Asterisk CLI command';
      setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: errMsg }));
      onNotify?.(errMsg, 'error');
    } finally {
      setNodeCmdRunningKey(null);
    }
  };

  // Available nodes for the currently selected schedule site
  const scheduleSiteNodes = useMemo(() => {
    if (newSiteId === 'local') {
      return configuredNodes.map((n) => ({
        nodeNumber: n.nodeNumber.replace(/\D/g, '').trim(),
        label: n.label || `Node ${n.nodeNumber}`,
      }));
    }
    return allNodes
      .filter((n) => n.siteId === newSiteId)
      .map((n) => ({
        nodeNumber: n.nodeNumber,
        label: n.label || `Node ${n.nodeNumber}`,
      }));
  }, [newSiteId, configuredNodes, allNodes]);

  // Keep default schedule node & LAT node synced when site or configured nodes change
  useEffect(() => {
    if (scheduleSiteNodes.length > 0) {
      if (!scheduleSiteNodes.some((n) => n.nodeNumber === newLocalNode)) {
        setNewLocalNode(scheduleSiteNodes[0].nodeNumber);
      }
    } else if (newSiteId === 'local' && configuredNodes.length === 0) {
      setNewLocalNode('');
    }
  }, [scheduleSiteNodes, newLocalNode, newSiteId, configuredNodes.length]);

  useEffect(() => {
    if (configuredNodes.length === 0) return;
    if (!configuredNodes.some((n) => n.nodeNumber === selectedLatNode)) {
      setSelectedLatNode(configuredNodes[0].nodeNumber);
    }
  }, [configuredNodes, selectedLatNode]);

  // Populate Link Activity Timer form when selected node or allstar config changes
  const activeLatNodeConfig: AllStarNodeConfig | undefined = useMemo(
    () => configuredNodes.find((n) => n.nodeNumber === selectedLatNode) ?? configuredNodes[0],
    [configuredNodes, selectedLatNode]
  );

  useEffect(() => {
    if (!activeLatNodeConfig) return;
    setLatEnable(Boolean(activeLatNodeConfig.lnkActEnable));
    setLatTime(
      typeof activeLatNodeConfig.lnkActTime === 'number' && activeLatNodeConfig.lnkActTime >= 60
        ? activeLatNodeConfig.lnkActTime
        : 1800
    );
    setLatMacro(activeLatNodeConfig.lnkActMacro ?? '');
    setLatTimerWarn(activeLatNodeConfig.lnkActTimerWarn ?? '');
  }, [
    activeLatNodeConfig?.nodeNumber,
    activeLatNodeConfig?.lnkActEnable,
    activeLatNodeConfig?.lnkActTime,
    activeLatNodeConfig?.lnkActMacro,
    activeLatNodeConfig?.lnkActTimerWarn,
  ]);

  const fetchConnections = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await authFetch('/api/allstar/connections');
      const payload = (await res.json()) as AslConnectionsResponse & { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || 'Failed to query ASL connections');
      }
      setData(payload);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const fetchSchedules = useCallback(async () => {
    try {
      const res = await authFetch('/api/allstar/schedules');
      if (!res.ok) return;
      const payload = (await res.json()) as SchedulesApiResponse;
      setSchedules(Array.isArray(payload.schedules) ? payload.schedules : []);
      if (payload.scriptPath) setCronScriptPath(payload.scriptPath);
      setCrontabPreview(Array.isArray(payload.crontabPreview) ? payload.crontabPreview : []);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void fetchConnections(false);
    void fetchSchedules();
    void fetchSavedLists();
  }, [fetchConnections, fetchSchedules, fetchSavedLists, allstar.nodes?.length, bridges.length]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchConnections(true);
    }, 10000);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchConnections]);

  useEffect(() => {
    if (!loopWarning) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && busyKey === null) {
        setLoopWarning(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loopWarning, busyKey]);

  const handleLinkAction = async (
    localNode: string,
    action: AslConnectionActionType,
    targetNode?: string,
    siteId = 'local',
    force = false
  ) => {
    const resolvedSiteId = siteId || 'local';
    const nodeKey = `${resolvedSiteId}:${localNode}`;
    const needsTarget =
      action === 'connect' ||
      action === 'permanent-connect' ||
      action === 'monitor' ||
      action === 'permanent-monitor' ||
      action === 'disconnect' ||
      action === 'permanent-disconnect';
    const cleanTarget = (targetNode ?? targetInputs[nodeKey] ?? '').replace(/\D/g, '').trim();
    if (needsTarget && !cleanTarget) {
      const msg = 'Enter a target ASL node number first.';
      setActionFeedback({ tone: 'error', text: msg });
      onNotify?.(msg, 'error');
      return;
    }

    const opKey = `${nodeKey}:${action}:${cleanTarget}`;
    setBusyKey(opKey);
    setActionFeedback(null);
    try {
      const res = await authFetch('/api/allstar/connections/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: resolvedSiteId,
          localNode,
          targetNode: needsTarget ? cleanTarget : undefined,
          action,
          ...(force ? { force: true } : {}),
        }),
      });
      const payload = (await res.json()) as Partial<AslLoopConflictInfo> & {
        ok?: boolean;
        queued?: boolean;
        message?: string;
        error?: string;
      };
      if (res.status === 409 && payload.loopDetected && payload.chainDisplay) {
        setLoopWarning({
          loopDetected: true,
          localNode: payload.localNode || localNode,
          targetNode: payload.targetNode || cleanTarget,
          requestedAction: payload.requestedAction || action,
          reason: payload.reason || 'shared_hub_ring_loop',
          conflictingNode: payload.conflictingNode || cleanTarget,
          chain: Array.isArray(payload.chain) ? payload.chain : [localNode, cleanTarget],
          chainDisplay: payload.chainDisplay,
          summary:
            payload.summary ||
            `Connecting Local ${localNode} to Target ${cleanTarget} would create an audio loop (${payload.chainDisplay}).`,
          localTreeCount: payload.localTreeCount ?? 0,
          targetTreeCount: payload.targetTreeCount ?? 0,
          targetQueryStatus: payload.targetQueryStatus ?? 'ok',
          siteId: resolvedSiteId,
        });
        setActionFeedback({
          tone: 'error',
          text: `Connection blocked to prevent an audio loop: ${payload.chainDisplay}`,
        });
        onNotify?.(`Loop detected: ${payload.chainDisplay}`, 'error');
        return;
      }
      if (!res.ok) {
        throw new Error(payload.error || 'ASL link action failed');
      }
      setLoopWarning(null);
      const msg =
        payload.message || (payload.queued ? 'Command queued for remote site.' : 'Command sent to Asterisk.');
      const tone = payload.queued ? 'info' : 'success';
      setActionFeedback({ tone, text: msg });
      onNotify?.(msg, tone);
      if (
        action === 'connect' ||
        action === 'permanent-connect' ||
        action === 'monitor' ||
        action === 'permanent-monitor'
      ) {
        setTargetInputs((prev) => ({ ...prev, [nodeKey]: '' }));
      }
      window.setTimeout(() => {
        void fetchConnections(true);
      }, payload.queued ? 1200 : 900);
    } catch (err) {
      const msg = (err as Error).message;
      setActionFeedback({ tone: 'error', text: msg });
      onNotify?.(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleDay = (dayIndex: number) => {
    setNewDays((prev) => {
      if (prev.includes(dayIndex)) {
        const next = prev.filter((d) => d !== dayIndex);
        return next.length > 0 ? next : prev; // keep at least 1 day selected
      }
      return [...prev, dayIndex].sort((a, b) => a - b);
    });
  };

  const handleAddSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLocal = newLocalNode.replace(/\D/g, '').slice(0, 7);
    const cleanTarget = newTargetNode.replace(/\D/g, '').slice(0, 7);
    if (!cleanLocal || !cleanTarget) {
      onNotify?.('Select or enter a source ASL node and a numeric target ASL node.', 'error');
      return;
    }
    if (cleanLocal === cleanTarget) {
      onNotify?.('Source node and target node cannot be the same.', 'error');
      return;
    }
    const [hStr, mStr] = newTime.split(':');
    const hour = Math.max(0, Math.min(23, Number.parseInt(hStr ?? '20', 10) || 0));
    const minute = Math.max(0, Math.min(59, Number.parseInt(mStr ?? '0', 10) || 0));

    setSchedBusy('create');
    try {
      const res = await authFetch('/api/allstar/schedules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: newSiteId || 'local',
          label: newLabel.trim(),
          localNode: cleanLocal,
          targetNode: cleanTarget,
          connectMode: newConnectMode,
          daysOfWeek: newDays,
          hour,
          minute,
          durationMinutes: Math.max(0, Math.min(1440, Math.floor(newDurationMin || 0))),
          afterDurationAction: newAfterAction,
          enabled: true,
        }),
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        scriptPath?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || 'Failed to add crontab schedule');
      }
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      if (payload.scriptPath) setCronScriptPath(payload.scriptPath);
      setNewLabel('');
      setNewTargetNode('');
      onNotify?.(payload.message || 'Scheduled connection added.', 'success');
    } catch (err) {
      onNotify?.((err as Error).message, 'error');
    } finally {
      setSchedBusy(null);
    }
  };

  const handleToggleSchedule = async (sched: AslScheduledConnection) => {
    setSchedBusy(`toggle:${sched.id}`);
    try {
      const res = await authFetch(`/api/allstar/schedules/${encodeURIComponent(sched.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !sched.enabled }),
      });
      const payload = (await res.json()) as {
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Failed to update schedule');
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      onNotify?.(payload.message || 'Schedule updated.', 'success');
    } catch (err) {
      onNotify?.((err as Error).message, 'error');
    } finally {
      setSchedBusy(null);
    }
  };

  const handleDeleteSchedule = async (sched: AslScheduledConnection) => {
    setSchedBusy(`delete:${sched.id}`);
    try {
      const res = await authFetch(`/api/allstar/schedules/${encodeURIComponent(sched.id)}`, {
        method: 'DELETE',
      });
      const payload = (await res.json()) as {
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Failed to delete schedule');
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      setConfirmDeleteSchedId((prev) => (prev === sched.id ? null : prev));
      onNotify?.(payload.message || 'Scheduled connection deleted from crontab.', 'success');
    } catch (err) {
      onNotify?.((err as Error).message, 'error');
    } finally {
      setSchedBusy(null);
    }
  };

  const handleRunScheduleNow = async (sched: AslScheduledConnection, phase: 'connect' | 'finish') => {
    setSchedBusy(`run:${sched.id}:${phase}`);
    try {
      const res = await authFetch(`/api/allstar/schedules/${encodeURIComponent(sched.id)}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase }),
      });
      const payload = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Failed to execute schedule action');
      onNotify?.(payload.message || 'Executed scheduled action.', 'success');
      window.setTimeout(() => {
        void fetchConnections(true);
      }, 900);
    } catch (err) {
      onNotify?.((err as Error).message, 'error');
    } finally {
      setSchedBusy(null);
    }
  };

  const handleSaveLatConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetNodeNum = activeLatNodeConfig?.nodeNumber;
    if (!targetNodeNum) {
      onNotify?.('No configured ASL node selected.', 'error');
      return;
    }
    setSavingLat(true);
    try {
      const res = await authFetch(
        `/api/allstar/nodes/${encodeURIComponent(targetNodeNum)}/link-activity-timer`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lnkActEnable: latEnable,
            lnkActTime: Math.max(60, Math.min(86400, Math.round(latTime || 1800))),
            lnkActMacro: latMacro.trim(),
            lnkActTimerWarn: latTimerWarn.trim(),
          }),
        }
      );
      const payload = (await res.json()) as {
        ok?: boolean;
        allstar?: AllStarConfig;
        message?: string;
        warning?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || 'Failed to save Link Activity Timer settings');
      }
      if (payload.allstar) {
        onAllStarUpdated?.(payload.allstar);
      }
      onNotify?.(
        payload.message || 'Link Activity Timer saved to rpt.conf.',
        payload.warning ? 'info' : 'success'
      );
    } catch (err) {
      onNotify?.((err as Error).message, 'error');
    } finally {
      setSavingLat(false);
    }
  };

  const [parsedHour, parsedMinute] = useMemo(() => {
    const [hStr, mStr] = newTime.split(':');
    return [
      Math.max(0, Math.min(23, Number.parseInt(hStr ?? '20', 10) || 0)),
      Math.max(0, Math.min(59, Number.parseInt(mStr ?? '0', 10) || 0)),
    ];
  }, [newTime]);

  const draftCronPreview = useMemo(
    () =>
      buildPreviewCronLines(
        newLocalNode,
        newTargetNode || '2060',
        newConnectMode,
        newDays,
        parsedHour,
        parsedMinute,
        newDurationMin,
        newAfterAction,
        cronScriptPath
      ),
    [
      newLocalNode,
      newTargetNode,
      newConnectMode,
      newDays,
      parsedHour,
      parsedMinute,
      newDurationMin,
      newAfterAction,
      cronScriptPath,
    ]
  );

  const visibleLocalNodes = useMemo(() => {
    if (siteFilter !== 'all' && siteFilter !== 'local') return [];
    return allNodes.filter((n) => !n.isRemoteSite);
  }, [allNodes, siteFilter]);

  const visibleRemoteNodes = useMemo(() => {
    if (siteFilter === 'local') return [];
    if (siteFilter === 'all') return allNodes.filter((n) => n.isRemoteSite);
    return allNodes.filter((n) => n.isRemoteSite && n.siteId === siteFilter);
  }, [allNodes, siteFilter]);

  const visibleEmptyRemoteSites = useMemo(() => {
    if (siteFilter === 'local') return [];
    const matchingSites =
      siteFilter === 'all'
        ? remoteSites
        : remoteSites.filter((s) => s.siteId === siteFilter);
    return matchingSites.filter(
      (s) => !visibleRemoteNodes.some((n) => n.siteId === s.siteId)
    );
  }, [remoteSites, siteFilter, visibleRemoteNodes]);

  const localNodeCount = allNodes.filter((n) => !n.isRemoteSite).length;
  const remoteNodeCount = allNodes.length - localNodeCount;
  const totalConnectedPeers = allNodes.reduce((sum, n) => sum + n.connectedNodes.length, 0);
  const privateCount = allNodes.filter((n) => n.isPrivate).length;
  const publicCount = allNodes.length - privateCount;
  const onlineRemoteSitesCount = remoteSites.filter((s) => s.online).length;

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="bg-[#11161D] border border-[#222B38] rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <Link2 className="w-5 h-5 text-[#38BDF8]" />
              <h2 className="text-base font-semibold text-[#E6EDF3]">ASL Connections</h2>
            </div>
            <p className="text-xs text-[#8B98A5] mt-1">
              Live AllStarLink 3 node links across local &amp; paired remote Satellite servers, recurring crontab schedules with Link Activity Timer handoff, and per-node{' '}
              <code className="font-mono text-[#CBD5E1]">rpt.conf</code> Link Activity Timer settings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#222B38] text-xs text-[#E6EDF3] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="accent-[#38BDF8]"
              />
              Auto-refresh (10s)
            </label>
            <button
              type="button"
              onClick={() => void fetchConnections(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-xs font-medium text-[#E6EDF3] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[#222B38]">
          <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg px-3.5 py-2.5">
            <div className="text-[11px] text-[#8B98A5] uppercase tracking-wide">Total ASL Nodes</div>
            <div className="text-xl font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
              {allNodes.length}
              {remoteNodeCount > 0 && (
                <span className="text-xs font-normal text-[#8B98A5] ml-1.5">
                  ({localNodeCount} local · {remoteNodeCount} remote)
                </span>
              )}
            </div>
          </div>
          <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg px-3.5 py-2.5">
            <div className="text-[11px] text-[#8B98A5] uppercase tracking-wide">
              {remoteSites.length > 0 ? 'Paired Remote Sites' : 'Public / Private'}
            </div>
            <div className="text-xl font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
              {remoteSites.length > 0 ? (
                <>
                  <span className="text-[#22C55E]">{onlineRemoteSitesCount}</span>{' '}
                  <span className="text-xs font-normal text-[#8B98A5]">/ {remoteSites.length} online</span>
                </>
              ) : (
                <>
                  {publicCount} <span className="text-xs font-normal text-[#8B98A5]">/</span> {privateCount}
                </>
              )}
            </div>
          </div>
          <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg px-3.5 py-2.5">
            <div className="text-[11px] text-[#8B98A5] uppercase tracking-wide">Active Peer Links</div>
            <div className="text-xl font-semibold text-[#38BDF8] tabular-nums mt-0.5">{totalConnectedPeers}</div>
          </div>
          <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg px-3.5 py-2.5">
            <div className="text-[11px] text-[#8B98A5] uppercase tracking-wide">Scheduled Links</div>
            <div className="text-xl font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
              {schedules.filter((s) => s.enabled).length}{' '}
              <span className="text-xs font-normal text-[#8B98A5]">/ {schedules.length}</span>
            </div>
          </div>
        </div>

        {/* Paired Remote Sites Filter Bar */}
        {remoteSites.length > 0 && (
          <div className="mt-4 pt-3.5 border-t border-[#222B38] flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[#8B98A5] mr-1 inline-flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-[#38BDF8]" />
              Sites:
            </span>
            <button
              type="button"
              onClick={() => setSiteFilter('all')}
              className={`px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                siteFilter === 'all'
                  ? 'bg-[#0284C7]/20 border-[#38BDF8] text-[#E6EDF3]'
                  : 'bg-[#0B0F14] border-[#222B38] text-[#8B98A5] hover:text-[#E6EDF3]'
              }`}
            >
              All ({allNodes.length})
            </button>
            <button
              type="button"
              onClick={() => setSiteFilter('local')}
              className={`px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                siteFilter === 'local'
                  ? 'bg-[#0284C7]/20 border-[#38BDF8] text-[#E6EDF3]'
                  : 'bg-[#0B0F14] border-[#222B38] text-[#8B98A5] hover:text-[#E6EDF3]'
              }`}
            >
              Primary Local ({localNodeCount})
            </button>
            {remoteSites.map((site) => (
              <button
                key={site.siteId}
                type="button"
                onClick={() => setSiteFilter(site.siteId)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  siteFilter === site.siteId
                    ? 'bg-[#0284C7]/20 border-[#38BDF8] text-[#E6EDF3]'
                    : 'bg-[#0B0F14] border-[#222B38] text-[#8B98A5] hover:text-[#E6EDF3]'
                }`}
                title={`Last seen: ${formatRelativeTime(site.lastSeen)}${site.pollIntervalSec ? ` · Poll every ${site.pollIntervalSec}s` : ''}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    site.online ? 'bg-[#22C55E]' : 'bg-[#64748B]'
                  }`}
                />
                <span>{site.siteName}</span>
                <span className="font-mono text-[10px] text-[#64748B]">({site.nodeCount})</span>
                {site.pendingAslCommandsCount > 0 && (
                  <span className="font-mono text-[10px] text-[#F59E0B]">
                    · {site.pendingAslCommandsCount} queued
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* Satellite Mode Banner */}
        {data?.syncMode === 'satellite' && (
          <div className="mt-3 text-xs text-[#CBD5E1] bg-[#0B0F14] border border-[#1E3A5F] rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <Globe className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>
                Satellite Sync active
                {data.satellitePrimaryName ? (
                  <>
                    {' '}
                    — registered as <strong className="text-[#E6EDF3]">{data.satellitePrimaryName}</strong>
                  </>
                ) : null}
                . Live ASL links are reported to the Primary Console, and pushed commands &amp; schedules apply automatically.
              </span>
            </span>
            <span
              className={`font-mono text-[11px] ${
                data.satelliteConnectionStatus === 'connected'
                  ? 'text-[#22C55E]'
                  : data.satelliteConnectionStatus === 'error'
                  ? 'text-[#F87171]'
                  : 'text-[#8B98A5]'
              }`}
            >
              {data.satelliteConnectionStatus === 'connected'
                ? 'Connected to Primary'
                : data.satelliteConnectionStatus === 'error'
                ? 'Sync Error'
                : 'Disconnected'}
            </span>
          </div>
        )}

        {!isLiveHost && (
          <div className="mt-3 text-xs text-[#8B98A5] bg-[#0B0F14] border border-[#222B38] rounded-lg px-3 py-2">
            Workbench preview mode — on your live Debian 13 ASL3 host, connected nodes are polled via Asterisk{' '}
            <code className="font-mono text-[#E6EDF3]">rpt lstats</code> /{' '}
            <code className="font-mono text-[#E6EDF3]">rpt stats</code> /{' '}
            <code className="font-mono text-[#E6EDF3]">rpt xnode</code> and link commands run via{' '}
            <code className="font-mono text-[#E6EDF3]">rpt cmd &lt;node&gt; ilink</code>.
          </div>
        )}
        {isLiveHost && data && !data.available && data.message && (
          <div className="mt-3 text-xs text-[#F59E0B] bg-[#241D11] border border-[#4D3B18] rounded-lg px-3 py-2">
            {data.message}
          </div>
        )}
        {actionFeedback && (
          <div
            className={`mt-3 text-xs rounded-lg px-3 py-2 flex items-center justify-between gap-2 border ${
              actionFeedback.tone === 'error'
                ? 'text-[#F87171] bg-[#2A1519] border-[#5B212A]'
                : actionFeedback.tone === 'info'
                ? 'text-[#93C5FD] bg-[#0F1C2E] border-[#1E3A5F]'
                : 'text-[#86EFAC] bg-[#0F2418] border-[#1E4D32]'
            }`}
          >
            <span>{actionFeedback.text}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {errorMsg && (
          <div className="mt-3 text-xs text-[#F87171] bg-[#2A1519] border border-[#5B212A] rounded-lg px-3 py-2">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Live Nodes List (Local & Remote Satellite Sites) */}
      {(() => {
        const renderNodeCard = (node: AslNodeConnectionStatus) => {
          const nodeSiteId = node.siteId || 'local';
          const nodeKey = `${nodeSiteId}:${node.nodeNumber}`;
          const targetVal = targetInputs[nodeKey] ?? '';
          const isDisconnectingAll = busyKey === `${nodeKey}:disconnect-all:`;
          const favoritePickCandidates = favoriteNodes.filter(
            (fav) => fav.nodeNumber !== node.nodeNumber
          );
          const favoriteNumSet = new Set(favoritePickCandidates.map((f) => f.nodeNumber));
          const quickPickCandidates = (
            node.isRemoteSite
              ? allNodes
                  .filter(
                    (n) =>
                      (n.siteId || 'local') === nodeSiteId && n.nodeNumber !== node.nodeNumber
                  )
                  .map((n) => ({ nodeNumber: n.nodeNumber, label: n.label, isQx: false }))
              : configuredNodes
                  .filter((cn) => cn.nodeNumber.replace(/\D/g, '').trim() !== node.nodeNumber)
                  .sort((a, b) => Number(isQx18bManagedNode(b)) - Number(isQx18bManagedNode(a)))
                  .map((cn) => {
                    const num = cn.nodeNumber.replace(/\D/g, '').trim();
                    return {
                      nodeNumber: num,
                      label:
                        cn.label ||
                        (isQx18bManagedNode(cn) ? 'QX-18B USB Speaker-Mic' : `Node ${num}`),
                      isQx: isQx18bManagedNode(cn),
                    };
                  })
          ).filter((cn) => !favoriteNumSet.has(cn.nodeNumber));
          const hasQuickPickOptions =
            favoritePickCandidates.length > 0 || quickPickCandidates.length > 0;

          return (
            <div
              key={nodeKey}
              className={`bg-[#11161D] border rounded-xl overflow-hidden ${
                node.isRemoteSite ? 'border-[#1E3A5F]' : 'border-[#222B38]'
              }`}
            >
                {/* Node Row Header */}
                <div className="px-5 py-3.5 border-b border-[#222B38] flex flex-wrap items-center justify-between gap-3 bg-[#151C25]">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2">
                      {node.isRemoteSite ? (
                        <Globe className="w-4 h-4 text-[#38BDF8]" />
                      ) : (
                        <Radio className="w-4 h-4 text-[#38BDF8]" />
                      )}
                      <span className="font-mono text-base font-semibold text-[#E6EDF3] tabular-nums">
                        Node {node.nodeNumber}
                      </span>
                      {(() => {
                        const statsUrl = node.isPrivate
                          ? null
                          : getPublicAslStatsUrl(node.nodeNumber);
                        if (!statsUrl) return null;
                        return (
                          <a
                            href={statsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Open official AllStarLink stats for node ${node.nodeNumber} (${statsUrl})`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] hover:border-[#38BDF8]/60 text-[11px] font-medium text-[#38BDF8] transition-colors"
                          >
                            <span>Stats</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        );
                      })()}
                    </div>
                    <span className="text-xs text-[#8B98A5]">{node.label}</span>
                    {node.isRemoteSite ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#E6EDF3] border-l border-[#222B38] pl-3">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              node.siteOnline ? 'bg-[#22C55E]' : 'bg-[#64748B]'
                            }`}
                          />
                          Remote: {node.siteName}
                        </span>
                        <span className="text-[11px] font-mono text-[#8B98A5] border-l border-[#222B38] pl-3">
                          {node.siteOnline
                            ? `Updated ${formatRelativeTime(node.reportedAt || node.siteLastSeen)}`
                            : `Offline · Last seen ${formatRelativeTime(node.siteLastSeen)}`}
                        </span>
                        {(node.pendingCommandsCount ?? 0) > 0 && (
                          <span className="text-[11px] font-mono text-[#F59E0B] border-l border-[#222B38] pl-3">
                            {node.pendingCommandsCount} cmd queued
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="text-[11px] font-mono text-[#8B98A5] border-l border-[#222B38] pl-3">
                          {node.isPrivate ? 'Private (Local/USRP)' : 'Public (Registered)'}
                        </span>
                        <span className="text-[11px] font-mono text-[#8B98A5] border-l border-[#222B38] pl-3">
                          {node.rxChannel}
                        </span>
                        {node.bridgeName && (
                          <span className="text-[11px] text-[#38BDF8] border-l border-[#222B38] pl-3">
                            Bridge: {node.bridgeName}
                            {node.bridgeEnabled === false ? ' (Disabled)' : ''}
                          </span>
                        )}
                        {node.startupMacro && (
                          <span className="text-[11px] font-mono text-[#8B98A5] border-l border-[#222B38] pl-3">
                            startup_macro={node.startupMacro}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono text-[#8B98A5] tabular-nums">
                      {node.connectedNodes.length} connected
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(node.nodeNumber, 'lat-enable', undefined, nodeSiteId)
                      }
                      disabled={busyKey !== null}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[11px] font-medium text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
                      title={`Enable Link Activity Timer now (rpt cmd ${node.nodeNumber} cop 45 0)`}
                    >
                      <Timer className="w-3 h-3 text-[#38BDF8]" />
                      LAT On
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(node.nodeNumber, 'lat-disable', undefined, nodeSiteId)
                      }
                      disabled={busyKey !== null}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[11px] font-medium text-[#94A3B8] disabled:opacity-50 cursor-pointer"
                      title={`Disable Link Activity Timer now (rpt cmd ${node.nodeNumber} cop 46 0)`}
                    >
                      LAT Off
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(
                          node.nodeNumber,
                          'disconnect-all',
                          undefined,
                          nodeSiteId
                        )
                      }
                      disabled={isDisconnectingAll}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#2A1519] hover:bg-[#3A1C22] border border-[#5B212A] text-[11px] font-medium text-[#FCA5A5] disabled:opacity-50 cursor-pointer"
                      title="Disconnect all connected nodes on this ASL node (*76)"
                    >
                      <Unlink className="w-3 h-3" />
                      Disconnect All
                    </button>
                  </div>
                </div>

                {/* Connected Nodes Table */}
                <div className="p-4">
                  {node.queryError ? (
                    <div className="text-xs text-[#F59E0B] bg-[#241D11] border border-[#4D3B18] rounded-lg px-3 py-2 mb-3">
                      Query warning: {node.queryError}
                    </div>
                  ) : null}
                  {node.isRemoteSite && node.siteOnline && !node.reportedAt ? (
                    <div className="text-xs text-[#93C5FD] bg-[#0F1C2E] border border-[#1E3A5F] rounded-lg px-3 py-2 mb-3">
                      Satellite is online via Announcements heartbeat, but has not reported live ASL peer links yet. Update and restart the Satellite console so it streams live <code className="font-mono text-[#E6EDF3]">rpt lstats</code> status and executes pushed ASL commands.
                    </div>
                  ) : null}

                  {node.connectedNodes.length === 0 ? (
                    <div className="text-xs text-[#8B98A5] py-3 px-3 bg-[#0B0F14] border border-[#1E2631] rounded-lg flex items-center justify-between">
                      <span>
                        No remote or local nodes currently linked to Node {node.nodeNumber}
                        {node.isRemoteSite ? ` on ${node.siteName}` : ''}.
                      </span>
                      <span className="font-mono text-[11px] text-[#64748B]">
                        {node.isRemoteSite && !node.siteOnline ? 'Site Offline' : 'Idle'}
                      </span>
                    </div>
                  ) : (
                    <div className="overflow-x-auto border border-[#1E2631] rounded-lg">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#0B0F14] text-[#8B98A5] border-b border-[#1E2631]">
                            <th className="py-2 px-3 font-medium">Connected Node</th>
                            <th className="py-2 px-3 font-medium">Network</th>
                            <th className="py-2 px-3 font-medium">Peer IP</th>
                            <th className="py-2 px-3 font-medium">Direction</th>
                            <th className="py-2 px-3 font-medium">Mode</th>
                            <th className="py-2 px-3 font-medium">Elapsed</th>
                            <th className="py-2 px-3 font-medium">State</th>
                            <th className="py-2 px-3 font-medium text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1E2631]">
                          {node.connectedNodes.map((peer) => {
                            const isDisconnecting =
                              busyKey === `${nodeKey}:disconnect:${peer.nodeNumber}`;
                            const isPermDisconnecting =
                              busyKey === `${nodeKey}:permanent-disconnect:${peer.nodeNumber}`;
                            return (
                              <tr
                                key={`${nodeKey}-${peer.nodeNumber}`}
                                className="hover:bg-[#151C25]/70"
                              >
                                <td className="py-2 px-3 font-mono font-semibold text-[#E6EDF3] tabular-nums">
                                  <div className="inline-flex items-center gap-2">
                                    <span>{peer.nodeNumber}</span>
                                    {(() => {
                                      const peerStatsUrl = getPublicAslStatsUrl(
                                        peer.nodeNumber,
                                        peer.linkType
                                      );
                                      if (!peerStatsUrl) return null;
                                      return (
                                        <a
                                          href={peerStatsUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          title={`Open official AllStarLink stats for node ${peer.nodeNumber} (${peerStatsUrl})`}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] hover:border-[#38BDF8]/60 text-[10px] font-sans font-medium text-[#38BDF8] transition-colors"
                                        >
                                          <span>Stats</span>
                                          <ExternalLink className="w-2.5 h-2.5" />
                                        </a>
                                      );
                                    })()}
                                  </div>
                                </td>
                                <td className="py-2 px-3 text-[#8B98A5]">{peer.linkType}</td>
                                <td className="py-2 px-3 font-mono text-[#8B98A5] tabular-nums">
                                  {peer.ipAddress || '—'}
                                </td>
                                <td className="py-2 px-3 font-mono text-[#E6EDF3]">
                                  {peer.direction}
                                </td>
                                <td className="py-2 px-3 text-[#E6EDF3]">{peer.mode}</td>
                                <td className="py-2 px-3 font-mono text-[#8B98A5] tabular-nums">
                                  {peer.elapsed || '—'}
                                </td>
                                <td className="py-2 px-3">
                                  {peer.isKeyed ? (
                                    <span className="inline-flex items-center gap-1 text-[#22C55E] font-medium">
                                      <Activity className="w-3 h-3" />
                                      Keyed
                                    </span>
                                  ) : (
                                    <span className="text-[#8B98A5]">Linked</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleLinkAction(
                                          node.nodeNumber,
                                          'disconnect',
                                          peer.nodeNumber,
                                          nodeSiteId
                                        )
                                      }
                                      disabled={isDisconnecting || isPermDisconnecting}
                                      title={`Disconnect node ${peer.nodeNumber} via rpt cmd ${node.nodeNumber} ilink 1 ${peer.nodeNumber} (auto-falls back to ilink 11 if permanent)`}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1A222D] hover:bg-[#2A1519] border border-[#2D3848] hover:border-[#5B212A] text-[11px] text-[#E6EDF3] hover:text-[#FCA5A5] disabled:opacity-50 cursor-pointer"
                                    >
                                      <Link2Off className="w-3 h-3" />
                                      {isDisconnecting ? 'Disconnecting...' : 'Disconnect'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleLinkAction(
                                          node.nodeNumber,
                                          'permanent-disconnect',
                                          peer.nodeNumber,
                                          nodeSiteId
                                        )
                                      }
                                      disabled={isDisconnecting || isPermDisconnecting}
                                      title={`Permanent disconnect node ${peer.nodeNumber} via rpt cmd ${node.nodeNumber} ilink 11 ${peer.nodeNumber}`}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#2A1519] hover:bg-[#3A1C22] border border-[#5B212A] text-[11px] text-[#FCA5A5] disabled:opacity-50 cursor-pointer"
                                    >
                                      <Link2Off className="w-3 h-3" />
                                      {isPermDisconnecting ? 'Dropping...' : 'Perm Disc'}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Quick Connect Bar */}
                  <div className="mt-3 pt-3 border-t border-[#1E2631] flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-[#8B98A5]">
                      {node.isRemoteSite
                        ? `Push to ${node.siteName} Node ${node.nodeNumber}:`
                        : `Link Node ${node.nodeNumber} to:`}
                    </span>
                    <select
                      value=""
                      onChange={(e) => {
                        if (!e.target.value) return;
                        setTargetInputs((prev) => ({
                          ...prev,
                          [nodeKey]: e.target.value,
                        }));
                      }}
                      disabled={!hasQuickPickOptions}
                      aria-label={`Quick-pick node for Node ${node.nodeNumber}`}
                      className="px-2.5 py-1.5 rounded-md bg-[#0B0F14] border border-[#222B38] text-xs font-mono text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8] disabled:opacity-60"
                    >
                      <option value="">
                        {hasQuickPickOptions
                          ? 'Quick-pick favorite / node…'
                          : 'Quick-pick (add favorites in Advanced Settings)…'}
                      </option>
                      {favoritePickCandidates.length > 0 && (
                        <optgroup label="ASL Connections List (Favorites)">
                          {favoritePickCandidates.map((fav) => (
                            <option key={`fav-${nodeKey}-${fav.id}`} value={fav.nodeNumber}>
                              ★ {fav.nodeNumber} — {fav.label}
                              {fav.description ? ` (${fav.description})` : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {quickPickCandidates.length > 0 && (
                        <optgroup
                          label={node.isRemoteSite ? 'Site Nodes' : 'Local Configured Nodes'}
                        >
                          {quickPickCandidates.map((cn) => (
                            <option key={`qp-${nodeKey}-${cn.nodeNumber}`} value={cn.nodeNumber}>
                              {cn.isQx ? '★ ' : ''}
                              {cn.nodeNumber} — {cn.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    {onOpenFavoritesManager && (
                      <button
                        type="button"
                        onClick={onOpenFavoritesManager}
                        title="Manage favorite nodes in Advanced Settings → ASL Connections List"
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-[#0B0F14] hover:bg-[#1A222D] border border-[#222B38] text-[11px] text-[#8B98A5] hover:text-[#38BDF8] cursor-pointer"
                      >
                        <Bookmark className="w-3 h-3" />
                        Favorites
                      </button>
                    )}
                    <input
                      type="text"
                      value={targetVal}
                      onChange={(e) =>
                        setTargetInputs((prev) => ({
                          ...prev,
                          [nodeKey]: e.target.value.replace(/\D/g, '').slice(0, 7),
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && targetVal && busyKey === null) {
                          e.preventDefault();
                          void handleLinkAction(node.nodeNumber, 'connect', undefined, nodeSiteId);
                        }
                      }}
                      placeholder="Target node (e.g. 1801 or 2060)"
                      className="w-48 px-2.5 py-1.5 rounded-md bg-[#0B0F14] border border-[#222B38] text-xs font-mono text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(node.nodeNumber, 'connect', undefined, nodeSiteId)
                      }
                      disabled={!targetVal || busyKey !== null}
                      title={`Transceive connect via rpt cmd ${node.nodeNumber} ilink 3 <target>`}
                      className="px-2.5 py-1.5 rounded-md bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B0F14] text-xs font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      Connect
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(
                          node.nodeNumber,
                          'permanent-connect',
                          undefined,
                          nodeSiteId
                        )
                      }
                      disabled={!targetVal || busyKey !== null}
                      title={`Permanent Transceive via rpt cmd ${node.nodeNumber} ilink 13 <target>`}
                      className="px-2.5 py-1.5 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#38BDF8]/40 text-[#E6EDF3] text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      Perm Transceive
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(node.nodeNumber, 'monitor', undefined, nodeSiteId)
                      }
                      disabled={!targetVal || busyKey !== null}
                      title={`Monitor only via rpt cmd ${node.nodeNumber} ilink 2 <target>`}
                      className="px-2.5 py-1.5 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[#E6EDF3] text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      Monitor
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(
                          node.nodeNumber,
                          'permanent-monitor',
                          undefined,
                          nodeSiteId
                        )
                      }
                      disabled={!targetVal || busyKey !== null}
                      title={`Permanent Monitor Only via rpt cmd ${node.nodeNumber} ilink 12 <target>`}
                      className="px-2.5 py-1.5 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[#E6EDF3] text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      Perm Monitor
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(node.nodeNumber, 'disconnect', undefined, nodeSiteId)
                      }
                      disabled={!targetVal || busyKey !== null}
                      className="px-2.5 py-1.5 rounded-md bg-[#1A222D] hover:bg-[#2A1519] border border-[#5B212A]/80 text-[#FCA5A5] text-xs font-medium disabled:opacity-40 cursor-pointer"
                      title={`Disconnect a specific target node via rpt cmd ${node.nodeNumber} ilink 1 <target>`}
                    >
                      Disconnect
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleLinkAction(
                          node.nodeNumber,
                          'permanent-disconnect',
                          undefined,
                          nodeSiteId
                        )
                      }
                      disabled={!targetVal || busyKey !== null}
                      className="px-2.5 py-1.5 rounded-md bg-[#2A1519] hover:bg-[#3A1C22] border border-[#5B212A] text-[#FCA5A5] text-xs font-medium disabled:opacity-40 cursor-pointer"
                      title={`Permanent Disconnect via rpt cmd ${node.nodeNumber} ilink 11 <target>`}
                    >
                      Perm Disconnect
                    </button>
                  </div>

                  {/* Per-Node Command List & Execute Bar */}
                  {(() => {
                    const cmdSelectVal = nodeCmdSelects[nodeKey] ?? '';
                    const cmdInputVal = nodeCmdInputs[nodeKey] ?? '';
                    const resolvedCmd = resolveCommandForNode(cmdInputVal, node.nodeNumber);
                    const isRunningCmd = nodeCmdRunningKey === nodeKey;
                    const cmdErr = nodeCmdErrors[nodeKey] ?? null;
                    const cmdRes = nodeCmdResults[nodeKey] ?? null;

                    return (
                      <div className="mt-3 pt-3 border-t border-[#1E2631] space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8B98A5]">
                            <Terminal className="w-3.5 h-3.5 text-[#38BDF8]" />
                            <span>Command List (Node {node.nodeNumber}):</span>
                          </span>
                          <select
                            value={cmdSelectVal}
                            onChange={(e) => {
                              const id = e.target.value;
                              setNodeCmdSelects((prev) => ({ ...prev, [nodeKey]: id }));
                              const found = savedCommands.find((c) => c.id === id);
                              if (found) {
                                const substituted = resolveCommandForNode(
                                  found.command,
                                  node.nodeNumber
                                );
                                setNodeCmdInputs((prev) => ({
                                  ...prev,
                                  [nodeKey]: substituted,
                                }));
                                setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: null }));
                              }
                            }}
                            aria-label={`Command list for Node ${node.nodeNumber}`}
                            className="px-2.5 py-1.5 rounded-md bg-[#0B0F14] border border-[#222B38] text-xs text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8] max-w-xs"
                          >
                            <option value="">
                              {savedCommands.length > 0
                                ? 'Select saved command…'
                                : 'No saved commands (manage in Command List)…'}
                            </option>
                            {savedCommands.map((cmd) => (
                              <option key={`cmd-${nodeKey}-${cmd.id}`} value={cmd.id}>
                                {cmd.label} — {resolveCommandForNode(cmd.command, node.nodeNumber)}
                              </option>
                            ))}
                          </select>
                          {onOpenCommandListManager && (
                            <button
                              type="button"
                              onClick={onOpenCommandListManager}
                              title="Manage Asterisk CLI commands in Advanced Settings → Command List"
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-[#0B0F14] hover:bg-[#1A222D] border border-[#222B38] text-[11px] text-[#8B98A5] hover:text-[#38BDF8] cursor-pointer"
                            >
                              <Settings className="w-3 h-3" />
                              Commands
                            </button>
                          )}
                          <div className="flex-1 min-w-[220px] flex items-center rounded-md bg-[#0B0F14] border border-[#222B38] focus-within:border-[#38BDF8] overflow-hidden">
                            <span className="px-2 py-1.5 text-[11px] font-mono text-[#64748B] bg-[#0F141B] border-r border-[#222B38] select-none whitespace-nowrap">
                              asterisk -rx
                            </span>
                            <input
                              type="text"
                              value={cmdInputVal}
                              onChange={(e) => {
                                setNodeCmdInputs((prev) => ({
                                  ...prev,
                                  [nodeKey]: e.target.value.slice(0, 240),
                                }));
                                setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: null }));
                              }}
                              onKeyDown={(e) => {
                                if (
                                  e.key === 'Enter' &&
                                  cmdInputVal.trim() &&
                                  nodeCmdRunningKey === null
                                ) {
                                  e.preventDefault();
                                  void handleExecuteNodeCommand(nodeKey, node.nodeNumber);
                                }
                              }}
                              placeholder={`rpt fun ${node.nodeNumber} *722`}
                              className="w-full px-2.5 py-1.5 bg-transparent text-xs font-mono text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleExecuteNodeCommand(nodeKey, node.nodeNumber)}
                            disabled={!cmdInputVal.trim() || nodeCmdRunningKey !== null}
                            title={
                              resolvedCmd
                                ? `Run: asterisk -rx "${resolvedCmd}"`
                                : `Run Asterisk CLI command for Node ${node.nodeNumber}`
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B0F14] text-xs font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            {isRunningCmd ? 'Executing…' : 'Execute'}
                          </button>
                        </div>

                        {cmdInputVal.trim() && /<node>/i.test(cmdInputVal) && (
                          <div className="text-[11px] font-mono text-[#8B98A5] bg-[#0B0F14] border border-[#1E2631] rounded-md px-2.5 py-1">
                            Will run:{' '}
                            <span className="text-[#38BDF8]">
                              asterisk -rx &quot;{resolvedCmd}&quot;
                            </span>
                          </div>
                        )}

                        {cmdErr && (
                          <div className="text-xs text-[#F87171] bg-[#2A1519] border border-[#5B212A] rounded-md px-3 py-1.5">
                            {cmdErr}
                          </div>
                        )}

                        {cmdRes && (
                          <div className="bg-[#0B0F14] border border-[#222B38] rounded-md overflow-hidden">
                            <div className="px-3 py-1.5 border-b border-[#1E2631] bg-[#0F141B] flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-[11px] font-mono">
                                <span
                                  className={`w-2 h-2 rounded-full ${
                                    cmdRes.ok ? 'bg-[#22C55E]' : 'bg-[#F87171]'
                                  }`}
                                />
                                <span className="text-[#CBD5E1]">
                                  $ asterisk -rx &quot;{cmdRes.command}&quot;
                                </span>
                              </div>
                              <div className="flex items-center gap-3 text-[11px] text-[#64748B]">
                                <span className="font-mono">
                                  {new Date(cmdRes.executedAt).toLocaleTimeString()}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNodeCmdResults((prev) => ({ ...prev, [nodeKey]: null }));
                                    setNodeCmdErrors((prev) => ({ ...prev, [nodeKey]: null }));
                                  }}
                                  className="text-[#8B98A5] hover:text-[#E6EDF3] cursor-pointer"
                                >
                                  Clear
                                </button>
                              </div>
                            </div>
                            <pre
                              className={`p-3 text-xs font-mono whitespace-pre-wrap break-words max-h-56 overflow-y-auto ${
                                cmdRes.ok ? 'text-[#CBD5E1]' : 'text-[#FCA5A5]'
                              }`}
                            >
                              {cmdRes.output}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          };

        const hasNothingVisible =
          visibleLocalNodes.length === 0 &&
          visibleRemoteNodes.length === 0 &&
          visibleEmptyRemoteSites.length === 0;

        if (hasNothingVisible) {
          return (
            <div className="bg-[#11161D] border border-[#222B38] rounded-xl p-8 text-center">
              <Server className="w-8 h-8 text-[#8B98A5] mx-auto mb-2.5 opacity-60" />
              <p className="text-sm font-medium text-[#E6EDF3]">
                {siteFilter === 'all'
                  ? 'No AllStarLink nodes configured yet'
                  : 'No ASL nodes found for this site'}
              </p>
              <p className="text-xs text-[#8B98A5] mt-1">
                {siteFilter === 'all'
                  ? 'Add a public ASL3 node under ASL Configuration, create an Analog_Bridge instance, or pair a remote Satellite server under Remote Control → Node Sync.'
                  : 'Once the selected Satellite reports its local Asterisk nodes via heartbeat (or nodes are added manually under Remote Control → Node Sync), they will appear here.'}
              </p>
            </div>
          );
        }

        const showRemoteSection =
          siteFilter !== 'local' &&
          (visibleRemoteNodes.length > 0 || visibleEmptyRemoteSites.length > 0);

        return (
          <div className="space-y-6">
            {/* Local Server Nodes */}
            {visibleLocalNodes.length > 0 && (
              <div className="space-y-4">
                {remoteSites.length > 0 && (
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B98A5]">
                      <Server className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>Local Server Nodes ({visibleLocalNodes.length})</span>
                    </div>
                  </div>
                )}
                {visibleLocalNodes.map(renderNodeCard)}
              </div>
            )}

            {/* Remote / Satellite Sites */}
            {showRemoteSection && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#38BDF8]">
                    <Globe className="w-3.5 h-3.5" />
                    <span>
                      Remote / Satellite Sites ({visibleRemoteNodes.length} node
                      {visibleRemoteNodes.length === 1 ? '' : 's'})
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-[#8B98A5]">
                    {onlineRemoteSitesCount} / {remoteSites.length} site
                    {remoteSites.length === 1 ? '' : 's'} online
                  </span>
                </div>

                {visibleRemoteNodes.map(renderNodeCard)}

                {visibleEmptyRemoteSites.map((site) => (
                  <div
                    key={`empty-site-${site.siteId}`}
                    className="bg-[#11161D] border border-[#1E3A5F] rounded-xl overflow-hidden"
                  >
                    <div className="px-5 py-3.5 border-b border-[#222B38] flex flex-wrap items-center justify-between gap-3 bg-[#151C25]">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Globe className="w-4 h-4 text-[#38BDF8]" />
                          <span className="text-sm font-semibold text-[#E6EDF3]">
                            {site.siteName}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-[#64748B] border-l border-[#222B38] pl-3">
                          {site.siteId}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#E6EDF3] border-l border-[#222B38] pl-3">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              site.online ? 'bg-[#22C55E]' : 'bg-[#64748B]'
                            }`}
                          />
                          {site.online ? 'Online' : 'Offline'}
                        </span>
                        <span className="text-[11px] font-mono text-[#8B98A5] border-l border-[#222B38] pl-3">
                          Last seen: {formatRelativeTime(site.lastSeen)}
                        </span>
                      </div>
                      <span className="text-xs font-mono text-[#8B98A5]">0 nodes reported</span>
                    </div>
                    <div className="p-4 text-xs text-[#8B98A5]">
                      No ASL nodes have been reported by <strong className="text-[#E6EDF3]">{site.siteName}</strong> yet.
                      Nodes auto-populate on the Satellite&apos;s next heartbeat (or you can add Manual Nodes under{' '}
                      <strong className="text-[#CBD5E1]">Remote Control → Node Sync</strong>).
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* Scheduled Node Connections (Crontab & Satellite Sync)                 */}
      {/* ===================================================================== */}
      <section className="bg-[#11161D] border border-[#222B38] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#222B38] bg-[#151C25] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#38BDF8]" />
              <h3 className="text-sm font-semibold text-[#E6EDF3]">
                Scheduled Node Connections (Crontab)
              </h3>
            </div>
            <p className="text-xs text-[#8B98A5] mt-1">
              Schedule recurring Asterisk connections via system <code className="font-mono text-[#CBD5E1]">crontab</code>{' '}
              on this server or push them automatically to paired remote Satellite servers — e.g., connect to ASL node{' '}
              <span className="font-mono text-[#E6EDF3]">2060</span> every Friday at{' '}
              <span className="font-mono text-[#E6EDF3]">20:00</span> for 1 hour, then start the Link Activity Timer (<code className="font-mono text-[#CBD5E1]">cop 45</code>).
            </p>
          </div>
          <span className="font-mono text-[11px] text-[#8B98A5]">{cronScriptPath}</span>
        </div>

        <div className="p-5 space-y-5">
          {/* Add Schedule Form */}
          <form
            onSubmit={handleAddSchedule}
            className="bg-[#0B0F14] border border-[#1E2631] rounded-lg p-4 space-y-4"
          >
            {remoteSites.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 pb-3 border-b border-[#1E2631]">
                <label className="text-[11px] font-medium text-[#94A3B8] inline-flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Target Server / Site
                </label>
                <select
                  value={newSiteId}
                  onChange={(e) => {
                    const nextSite = e.target.value;
                    setNewSiteId(nextSite);
                    setNewLocalNode('');
                  }}
                  className="rounded-md border border-[#222B38] bg-[#11161D] px-3 py-1.5 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                >
                  <option value="local">Primary (Local Server)</option>
                  {remoteSites.map((s) => (
                    <option key={s.siteId} value={s.siteId}>
                      Remote Satellite: {s.siteName} ({s.online ? 'Online' : 'Offline'})
                    </option>
                  ))}
                </select>
                {newSiteId !== 'local' && (
                  <span className="text-[11px] text-[#8B98A5]">
                    Schedule will sync into this Satellite&apos;s local crontab automatically on its next poll.
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8] mb-1">
                  {newSiteId === 'local' ? 'Local ASL Node' : 'Remote Site ASL Node'}
                </label>
                {scheduleSiteNodes.length > 0 ? (
                  <select
                    value={newLocalNode}
                    onChange={(e) => setNewLocalNode(e.target.value)}
                    className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                  >
                    {scheduleSiteNodes.map((n) => (
                      <option key={`${newSiteId}-${n.nodeNumber}`} value={n.nodeNumber}>
                        Node {n.nodeNumber} {n.label ? `(${n.label})` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={newLocalNode}
                    onChange={(e) => setNewLocalNode(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder={newSiteId === 'local' ? 'No local nodes configured' : 'Enter remote node #'}
                    className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                  />
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] font-medium text-[#94A3B8]">
                    Target ASL Node
                  </label>
                  {newSiteId === 'local' &&
                    configuredNodes.some(
                      (cn) => isQx18bManagedNode(cn) && cn.nodeNumber.trim() !== newLocalNode
                    ) && (
                      <button
                        type="button"
                        onClick={() => {
                          const qx = configuredNodes.find((cn) => isQx18bManagedNode(cn));
                          if (qx) setNewTargetNode(qx.nodeNumber.replace(/\D/g, '').slice(0, 7));
                        }}
                        className="text-[10px] font-mono text-[#38BDF8] hover:underline cursor-pointer"
                      >
                        Use QX-18B ({configuredNodes.find((cn) => isQx18bManagedNode(cn))?.nodeNumber})
                      </button>
                    )}
                </div>
                <input
                  type="text"
                  required
                  value={newTargetNode}
                  onChange={(e) => setNewTargetNode(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="e.g. 2060 or 1801"
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8] mb-1">
                  Link Mode
                </label>
                <select
                  value={newConnectMode}
                  onChange={(e) => setNewConnectMode(e.target.value as AslScheduleConnectMode)}
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                >
                  <option value="connect">Connect (*3)</option>
                  <option value="permanent-connect">Permanent Transceive (*813)</option>
                  <option value="monitor">Monitor Only (*2)</option>
                  <option value="permanent-monitor">Permanent Monitor Only (*812)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8] mb-1">
                  Label (Optional)
                </label>
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value.slice(0, 80))}
                  placeholder="e.g. Friday Night Net"
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              {/* Days of week selector */}
              <div className="lg:col-span-5">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-medium text-[#94A3B8]">Days of Week</label>
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setNewDays([0, 1, 2, 3, 4, 5, 6])}
                      className="text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      Every Day
                    </button>
                    <span className="text-[#334155]">·</span>
                    <button
                      type="button"
                      onClick={() => setNewDays([1, 2, 3, 4, 5])}
                      className="text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      Weekdays
                    </button>
                    <span className="text-[#334155]">·</span>
                    <button
                      type="button"
                      onClick={() => setNewDays([5])}
                      className="text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      Fri Only
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-7 gap-1.5">
                  {DAY_LABELS.map((dayName, idx) => {
                    const active = newDays.includes(idx);
                    return (
                      <button
                        key={dayName}
                        type="button"
                        onClick={() => toggleDay(idx)}
                        className={`py-1.5 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#0284C7]/25 border-[#38BDF8] text-[#E6EDF3]'
                            : 'bg-[#11161D] border-[#222B38] text-[#64748B] hover:text-[#CBD5E1]'
                        }`}
                      >
                        {dayName}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Start Time */}
              <div className="lg:col-span-2">
                <label className="block text-[11px] font-medium text-[#94A3B8] mb-1">
                  Start Time (24h)
                </label>
                <input
                  type="time"
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-2.5 py-1.5 font-mono text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              {/* Duration Before Post-Action */}
              <div className="lg:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-[#94A3B8]">Duration (min)</label>
                  <span className="font-mono text-[10px] text-[#38BDF8]">
                    {formatDurationLabel(newDurationMin)}
                  </span>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={newDurationInput}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
                    setNewDurationInput(digits);
                  }}
                  onBlur={() => {
                    const parsed = Number.parseInt(newDurationInput, 10);
                    if (!Number.isFinite(parsed)) {
                      setNewDurationInput('0');
                    } else {
                      setNewDurationInput(String(Math.max(0, Math.min(1440, parsed))));
                    }
                  }}
                  placeholder="60"
                  aria-label="Duration in minutes"
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-2.5 py-1.5 font-mono text-xs text-[#E6EDF3] tabular-nums focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              {/* After-Duration Action */}
              <div className="lg:col-span-3">
                <label className="block text-[11px] font-medium text-[#94A3B8] mb-1">
                  After Duration Expires
                </label>
                <select
                  value={newAfterAction}
                  onChange={(e) => setNewAfterAction(e.target.value as AslScheduleAfterAction)}
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-2.5 py-1.5 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                >
                  <option value="enable_lat">Start Link Activity Timer (cop 45)</option>
                  <option value="disconnect">Disconnect Target Node (*1)</option>
                  <option value="none">Stay Connected (No Action)</option>
                </select>
              </div>
            </div>

            {/* Quick Duration Presets + Live Crontab Preview */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#1E2631]">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-[#64748B] mr-1">Quick duration:</span>
                {[30, 60, 90, 120, 180].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setNewDurationInput(String(mins))}
                    className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${
                      newDurationMin === mins
                        ? 'border-[#38BDF8] bg-[#0284C7]/20 text-[#38BDF8]'
                        : 'border-[#222B38] bg-[#11161D] text-[#94A3B8] hover:text-[#E6EDF3]'
                    }`}
                  >
                    {formatDurationLabel(mins)}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={schedBusy !== null || !newLocalNode || !newTargetNode}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-medium disabled:opacity-40 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {schedBusy === 'create'
                  ? newSiteId !== 'local'
                    ? 'Saving Remote Schedule...'
                    : 'Installing Crontab...'
                  : newSiteId !== 'local'
                  ? 'Push Remote Schedule'
                  : 'Add Crontab Entry'}
              </button>
            </div>

            {/* Draft Crontab Line Preview */}
            <div className="rounded-md bg-[#070A0E] border border-[#1A222E] px-3 py-2 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-[#64748B] font-semibold">
                {newSiteId !== 'local'
                  ? `Remote Satellite Crontab Preview (${
                      remoteSites.find((s) => s.siteId === newSiteId)?.siteName || newSiteId
                    } · `
                  : 'Crontab Entry Preview ('}
                {formatDaysSummary(newDays)} {pad2(parsedHour)}:{pad2(parsedMinute)}
                {newDurationMin > 0 && newAfterAction !== 'none'
                  ? ` → ${formatEndClock(newDays, parsedHour, parsedMinute, newDurationMin)}`
                  : ''}
                )
              </div>
              {draftCronPreview.map((line, i) => (
                <div key={i} className="font-mono text-[11px] text-[#94A3B8] break-all">
                  {line}
                </div>
              ))}
            </div>
          </form>

          {/* Existing Crontab Schedules Table */}
          {schedules.length === 0 ? (
            <div className="text-xs text-[#8B98A5] bg-[#0B0F14] border border-[#1E2631] rounded-lg px-4 py-4 flex items-center gap-2.5">
              <Clock className="w-4 h-4 text-[#64748B] shrink-0" />
              <span>
                No scheduled ASL connections configured yet. Add one above to automatically install recurring{' '}
                <code className="font-mono text-[#CBD5E1]">crontab</code> entries.
              </span>
            </div>
          ) : (
            <div className="space-y-2.5">
              {schedules.map((sched) => {
                const isBusy = schedBusy?.includes(sched.id) ?? false;
                const isToggling = schedBusy === `toggle:${sched.id}`;
                const isDeleting = schedBusy === `delete:${sched.id}`;
                const isConfirmingDelete = confirmDeleteSchedId === sched.id;
                const isRemoteSched = Boolean(sched.siteId && sched.siteId !== 'local');
                const endLabel =
                  sched.durationMinutes > 0 && sched.afterDurationAction !== 'none'
                    ? formatEndClock(sched.daysOfWeek, sched.hour, sched.minute, sched.durationMinutes)
                    : null;

                return (
                  <div
                    key={sched.id}
                    className={`rounded-lg border p-3.5 transition-colors ${
                      sched.enabled
                        ? 'bg-[#0B0F14] border-[#1E2631]'
                        : 'bg-[#0B0F14]/60 border-[#1A222E]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className={`space-y-1 transition-opacity ${sched.enabled ? '' : 'opacity-65'}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          {isRemoteSched && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#38BDF8] border-r border-[#222B38] pr-2">
                              <Globe className="w-3 h-3" />
                              {sched.siteName || sched.siteId}
                            </span>
                          )}
                          {sched.pushedFromPrimary && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase text-[#38BDF8] border-r border-[#222B38] pr-2">
                              Synced from Primary
                            </span>
                          )}
                          <span className="font-mono text-xs font-semibold text-[#E6EDF3] tabular-nums">
                            Node {sched.localNode} → {sched.targetNode}
                          </span>
                          <span className="text-[11px] font-mono text-[#38BDF8]">
                            {formatConnectModeLabel(sched.connectMode)}
                          </span>
                          {sched.label && (
                            <span className="text-xs text-[#CBD5E1] border-l border-[#222B38] pl-2">
                              {sched.label}
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-mono uppercase border-l border-[#222B38] pl-2 ${
                              sched.enabled ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                            }`}
                          >
                            {sched.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <div className="text-xs text-[#94A3B8] flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span>
                            <strong className="text-[#CBD5E1] font-medium">
                              {formatDaysSummary(sched.daysOfWeek)}
                            </strong>{' '}
                            at{' '}
                            <span className="font-mono text-[#E6EDF3]">
                              {pad2(sched.hour)}:{pad2(sched.minute)}
                            </span>
                          </span>
                          <span className="text-[#334155]">•</span>
                          <span>
                            Duration:{' '}
                            <span className="font-mono text-[#E6EDF3]">
                              {formatDurationLabel(sched.durationMinutes)}
                            </span>
                            {endLabel ? (
                              <span className="text-[#64748B]"> (until {endLabel})</span>
                            ) : null}
                          </span>
                          <span className="text-[#334155]">•</span>
                          <span>
                            Then:{' '}
                            <span className="text-[#38BDF8]">
                              {formatAfterActionLabel(sched.afterDurationAction)}
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {/* Enable / Disable Crontab Toggle Switch */}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={sched.enabled}
                          aria-label={`${sched.enabled ? 'Disable' : 'Enable'} scheduled connection Node ${sched.localNode} to ${sched.targetNode}`}
                          disabled={isBusy}
                          onClick={() => void handleToggleSchedule(sched)}
                          title={
                            sched.pushedFromPrimary
                              ? `${sched.enabled ? 'Pause' : 'Enable'} locally in this host's crontab (synced from Primary — edit on Primary to persist across syncs)`
                              : sched.enabled
                              ? 'Pause this scheduled connection (comments out entry in crontab)'
                              : 'Enable this scheduled connection in crontab'
                          }
                          className="inline-flex items-center gap-2 rounded bg-[#151C25] hover:bg-[#1C2532] border border-[#263140] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <span
                            className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                              sched.enabled ? 'bg-[#22C55E]' : 'bg-[#334155]'
                            }`}
                          >
                            <span
                              className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-sm transition-transform ${
                                sched.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                              }`}
                            />
                          </span>
                          <span className={sched.enabled ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}>
                            {isToggling ? 'Saving...' : sched.enabled ? 'Enabled' : 'Paused'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRunScheduleNow(sched, 'connect')}
                          title={
                            isRemoteSched
                              ? `Queue connect phase for ${sched.siteName || sched.siteId} right now`
                              : 'Run the connect phase right now'
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[11px] text-[#E6EDF3] disabled:opacity-50 cursor-pointer"
                        >
                          <Play className="w-3 h-3 text-[#22C55E]" />
                          {isRemoteSched ? 'Push Connect' : 'Test Connect'}
                        </button>
                        {sched.afterDurationAction !== 'none' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRunScheduleNow(sched, 'finish')}
                            title={
                              sched.afterDurationAction === 'enable_lat'
                                ? 'Trigger Link Activity Timer enable (cop 45) right now'
                                : 'Trigger post-duration disconnect right now'
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[11px] text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
                          >
                            <Timer className="w-3 h-3 text-[#38BDF8]" />
                            {sched.afterDurationAction === 'enable_lat' ? 'Test LAT' : 'Test Disc'}
                          </button>
                        )}

                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteSchedule(sched)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#DC2626] hover:bg-[#B91C1C] border border-[#EF4444] text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteSchedId(null)}
                              className="px-2 py-1 rounded bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[11px] text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteSchedId(sched.id)}
                            title={
                              sched.pushedFromPrimary
                                ? 'Remove this scheduled connection from local crontab (edit on Primary to remove permanently across syncs)'
                                : 'Delete this scheduled connection and remove it from crontab'
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#2A1519] hover:bg-[#3A1C22] border border-[#5B212A] text-[11px] text-[#FCA5A5] disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {crontabPreview.length > 0 && (
                <div className="rounded-lg bg-[#070A0E] border border-[#1A222E] p-3">
                  <div className="text-[10px] uppercase tracking-wider text-[#64748B] font-semibold mb-1.5">
                    Installed System Crontab Lines ({crontabPreview.length})
                  </div>
                  <pre className="font-mono text-[11px] text-[#94A3B8] whitespace-pre-wrap break-all leading-relaxed">
                    {crontabPreview.join('\n')}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ===================================================================== */}
      {/* Link Activity Timer (rpt.conf) Configuration                          */}
      {/* ===================================================================== */}
      <section className="bg-[#11161D] border border-[#222B38] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#222B38] bg-[#151C25] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Timer className="w-4 h-4 text-[#38BDF8]" />
              <h3 className="text-sm font-semibold text-[#E6EDF3]">
                Link Activity Timer (<code className="font-mono text-[#38BDF8]">rpt.conf</code>)
              </h3>
            </div>
            <p className="text-xs text-[#8B98A5] mt-1">
              Configure <code className="font-mono text-[#CBD5E1]">lnkactenable</code>,{' '}
              <code className="font-mono text-[#CBD5E1]">lnkacttime</code>,{' '}
              <code className="font-mono text-[#CBD5E1]">lnkactmacro</code>, and{' '}
              <code className="font-mono text-[#CBD5E1]">lnkacttimerwarn</code> for each local AllStarLink node.
            </p>
          </div>

          {configuredNodes.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#8B98A5]">Configure Node:</span>
              <select
                value={activeLatNodeConfig?.nodeNumber ?? ''}
                onChange={(e) => setSelectedLatNode(e.target.value)}
                className="rounded-md border border-[#222B38] bg-[#0B0F14] px-2.5 py-1.5 font-mono text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
              >
                {configuredNodes.map((n) => (
                  <option key={n.id} value={n.nodeNumber}>
                    Node {n.nodeNumber} {n.label ? `(${n.label})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {!activeLatNodeConfig ? (
          <div className="p-5 text-xs text-[#8B98A5]">
            Configure an AllStarLink node under ASL Configuration first to edit its Link Activity Timer settings.
          </div>
        ) : (
          <form onSubmit={handleSaveLatConfig} className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* lnkactenable */}
              <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg p-3.5 flex flex-col justify-between">
                <div>
                  <label className="text-xs font-mono font-semibold text-[#38BDF8]">
                    lnkactenable
                  </label>
                  <p className="text-[11px] text-[#8B98A5] mt-1">
                    Enable timer on Asterisk boot. Even if <span className="font-mono text-[#CBD5E1]">0</span>, crontab schedules can activate it via <span className="font-mono text-[#CBD5E1]">cop 45</span>.
                  </p>
                </div>
                <label className="mt-3 inline-flex items-center gap-2.5 text-xs text-[#E6EDF3] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={latEnable}
                    onChange={(e) => setLatEnable(e.target.checked)}
                    className="h-4 w-4 accent-[#0284C7]"
                  />
                  <span>{latEnable ? 'Enabled at startup (1)' : 'Disabled at startup (0)'}</span>
                </label>
              </div>

              {/* lnkacttime */}
              <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-mono font-semibold text-[#38BDF8]">
                    lnkacttime
                  </label>
                  <span className="font-mono text-[11px] text-[#94A3B8]">
                    {Math.round(latTime / 60)} min
                  </span>
                </div>
                <input
                  type="number"
                  min={60}
                  max={86400}
                  step={60}
                  value={latTime}
                  onChange={(e) =>
                    setLatTime(Math.max(60, Math.min(86400, Number(e.target.value) || 60)))
                  }
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] tabular-nums focus:border-[#38BDF8] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {[
                    { label: '10m', sec: 600 },
                    { label: '15m', sec: 900 },
                    { label: '30m', sec: 1800 },
                    { label: '60m', sec: 3600 },
                  ].map((p) => (
                    <button
                      key={p.sec}
                      type="button"
                      onClick={() => setLatTime(p.sec)}
                      className={`px-1.5 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${
                        latTime === p.sec
                          ? 'border-[#38BDF8] bg-[#0284C7]/20 text-[#38BDF8]'
                          : 'border-[#222B38] bg-[#11161D] text-[#94A3B8] hover:text-[#E6EDF3]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[#8B98A5]">
                  Idle time in seconds (local RF resets timer) before firing macro.
                </p>
              </div>

              {/* lnkactmacro */}
              <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg p-3.5 space-y-2">
                <label className="block text-xs font-mono font-semibold text-[#38BDF8]">
                  lnkactmacro
                </label>
                <input
                  type="text"
                  value={latMacro}
                  onChange={(e) =>
                    setLatMacro(e.target.value.replace(/[\r\n;[\]]/g, '').slice(0, 64))
                  }
                  placeholder="e.g. *52 or *76"
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                />
                <p className="text-[11px] text-[#8B98A5]">
                  DTMF macro or function run on timeout (e.g. <span className="font-mono text-[#CBD5E1]">*52</span> for macro 2, or <span className="font-mono text-[#CBD5E1]">*76</span> to disconnect all).
                </p>
              </div>

              {/* lnkacttimerwarn */}
              <div className="bg-[#0B0F14] border border-[#1E2631] rounded-lg p-3.5 space-y-2">
                <label className="block text-xs font-mono font-semibold text-[#38BDF8]">
                  lnkacttimerwarn
                </label>
                <input
                  type="text"
                  value={latTimerWarn}
                  onChange={(e) =>
                    setLatTimerWarn(e.target.value.replace(/[\r\n;[\]]/g, '').slice(0, 160))
                  }
                  placeholder="e.g. 30seconds (optional)"
                  className="w-full rounded-md border border-[#222B38] bg-[#11161D] px-3 py-2 font-mono text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                />
                <p className="text-[11px] text-[#8B98A5]">
                  Optional sound file (no extension) played 30 seconds before timer expiration.
                </p>
              </div>
            </div>

            {/* Live rpt.conf Preview + Save/Test Actions */}
            <div className="flex flex-wrap items-center justify-between gap-4 bg-[#070A0E] border border-[#1A222E] rounded-lg p-3.5">
              <pre className="font-mono text-[11px] text-[#94A3B8] leading-relaxed">
{`; /etc/asterisk/rpt.d/${getAslNodeFileName(activeLatNodeConfig.nodeNumber)} — [${activeLatNodeConfig.nodeNumber}]
lnkactenable = ${latEnable ? 1 : 0}
lnkacttime = ${Math.max(60, Math.min(86400, Math.round(latTime || 1800)))}
${latMacro.trim() ? `lnkactmacro = ${latMacro.trim()}` : '; lnkactmacro = *52'}
${latTimerWarn.trim() ? `lnkacttimerwarn = ${latTimerWarn.trim()}` : '; lnkacttimerwarn = 30seconds'}`}
              </pre>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleLinkAction(activeLatNodeConfig.nodeNumber, 'lat-enable')}
                  className="px-3 py-2 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-xs font-medium text-[#E6EDF3] disabled:opacity-50 cursor-pointer"
                >
                  Enable Now (cop 45)
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleLinkAction(activeLatNodeConfig.nodeNumber, 'lat-disable')}
                  className="px-3 py-2 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-xs font-medium text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
                >
                  Disable Now (cop 46)
                </button>
                <button
                  type="submit"
                  disabled={savingLat}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingLat ? 'Saving & Reloading...' : 'Save & Reload rpt.conf'}
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* ===================================================================== */}
      {/* Pre-Flight Audio Loop Warning Modal                                   */}
      {/* ===================================================================== */}
      {loopWarning && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="asl-loop-warning-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-xl bg-[#11161D] border border-[#7F1D1D] rounded-xl shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-4 bg-[#2A1519] border-b border-[#5B212A] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#451A1F] border border-[#7F1D1D]">
                  <ShieldAlert className="w-5 h-5 text-[#F87171]" />
                </div>
                <div>
                  <h3
                    id="asl-loop-warning-title"
                    className="text-sm font-semibold text-[#FEE2E2]"
                  >
                    Audio Loop Detected — Connection Blocked
                  </h3>
                  <p className="text-xs text-[#FCA5A5] mt-0.5">
                    Pre-flight <code className="font-mono">xnode</code> check found an overlapping link path between Node{' '}
                    <span className="font-mono font-semibold">{loopWarning.localNode}</span> and Target{' '}
                    <span className="font-mono font-semibold">{loopWarning.targetNode}</span>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => setLoopWarning(null)}
                aria-label="Close loop warning modal"
                className="p-1 rounded text-[#FCA5A5] hover:text-white hover:bg-[#451A1F] disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4">
              {/* Visual Conflicting Chain */}
              <div className="bg-[#0B0F14] border border-[#222B38] rounded-lg p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                    Conflicting Node Path
                  </span>
                  <span className="text-[11px] font-mono text-[#FBBF24]">
                    {loopWarning.reason === 'shared_hub_ring_loop'
                      ? 'Shared Hub / Ring Loop'
                      : loopWarning.reason === 'local_sibling_bridge_loop'
                      ? 'Bridged Local Node Loop'
                      : 'Already Linked (Direct / Indirect)'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 py-1">
                  {loopWarning.chain.map((nodeNum, idx) => {
                    const isFirst = idx === 0;
                    const isLast = idx === loopWarning.chain.length - 1;
                    const isConflictHub =
                      !isFirst && !isLast && nodeNum === loopWarning.conflictingNode;
                    return (
                      <React.Fragment key={`loop-hop-${idx}-${nodeNum}`}>
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-xs font-semibold border ${
                            isConflictHub
                              ? 'bg-[#2B1D0E] border-[#B45309] text-[#FCD34D]'
                              : isFirst
                              ? 'bg-[#0F2438] border-[#1E4B78] text-[#38BDF8]'
                              : isLast
                              ? 'bg-[#2A1519] border-[#7F1D1D] text-[#FCA5A5]'
                              : 'bg-[#151C25] border-[#2D3848] text-[#E6EDF3]'
                          }`}
                        >
                          {isFirst
                            ? `Local ${nodeNum}`
                            : isLast
                            ? `Target ${nodeNum}`
                            : nodeNum}
                        </span>
                        {!isLast && (
                          <ArrowLeftRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>

                <div className="text-xs font-mono text-[#CBD5E1] pt-1 border-t border-[#1E2631]">
                  {loopWarning.chainDisplay}
                </div>
              </div>

              <div className="flex items-start gap-2.5 text-xs text-[#CBD5E1] bg-[#151C25] border border-[#222B38] rounded-lg p-3.5 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                <div>
                  <p>{loopWarning.summary}</p>
                  <p className="text-[#8B98A5] mt-1.5">
                    Connecting in <strong className="text-[#E6EDF3]">Monitor-Only (*2)</strong> lets you listen safely
                    without transmitting audio back into the shared link tree.
                  </p>
                </div>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="px-5 py-3.5 bg-[#0E131A] border-t border-[#222B38] flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => {
                  const lw = loopWarning;
                  setLoopWarning(null);
                  void handleLinkAction(
                    lw.localNode,
                    lw.requestedAction,
                    lw.targetNode,
                    lw.siteId,
                    true
                  );
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#2A1519] hover:bg-[#3A1C22] border border-[#7F1D1D] text-xs font-medium text-[#FCA5A5] disabled:opacity-40 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Force Connect Anyway
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => {
                    const lw = loopWarning;
                    const monitorAction: AslConnectionActionType =
                      lw.requestedAction === 'permanent-connect'
                        ? 'permanent-monitor'
                        : 'monitor';
                    setLoopWarning(null);
                    void handleLinkAction(
                      lw.localNode,
                      monitorAction,
                      lw.targetNode,
                      lw.siteId,
                      false
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A222D] hover:bg-[#222B38] border border-[#38BDF8]/40 text-xs font-medium text-[#E6EDF3] disabled:opacity-40 cursor-pointer"
                >
                  <Headphones className="w-3.5 h-3.5 text-[#38BDF8]" />
                  {loopWarning.requestedAction === 'permanent-connect'
                    ? 'Connect in Perm Monitor (*812)'
                    : 'Connect in Monitor-Only (*2)'}
                </button>
                <button
                  type="button"
                  autoFocus
                  disabled={busyKey !== null}
                  onClick={() => setLoopWarning(null)}
                  className="px-4 py-2 rounded-lg bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B0F14] text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
