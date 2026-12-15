import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Bookmark,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Edit3,
  ExternalLink,
  Headphones,
  Link2,
  Link2Off,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Terminal,
  Timer,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { apiRequest, getCsrfToken } from '../api';

type AslConnectionActionType =
  | 'connect'
  | 'permanent-connect'
  | 'monitor'
  | 'permanent-monitor'
  | 'disconnect'
  | 'permanent-disconnect'
  | 'disconnect-all'
  | 'lat-enable'
  | 'lat-disable';

type AslScheduleConnectMode =
  | 'connect'
  | 'permanent-connect'
  | 'monitor'
  | 'permanent-monitor';

type AslScheduleAfterAction = 'enable_lat' | 'disconnect' | 'none';

interface AslConnectedPeer {
  nodeNumber: string;
  linkType: 'AllStar' | 'EchoLink' | 'Private' | 'USRP';
  ipAddress: string;
  direction: 'IN' | 'OUT' | 'LOCAL';
  mode: string;
  elapsed: string;
  isKeyed: boolean;
}

interface AslNodeConnectionStatus {
  nodeNumber: string;
  label: string;
  isPrivate: boolean;
  rxChannel: string;
  startupMacro?: string;
  lnkActEnable: boolean;
  lnkActTime: number;
  lnkActMacro: string;
  lnkActTimerWarn: string;
  connectedNodes: AslConnectedPeer[];
  queryError?: string | null;
}

interface AslFavoriteNode {
  id: string;
  nodeNumber: string;
  label: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

interface AslSavedCommand {
  id: string;
  label: string;
  command: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

interface AslScheduledConnection {
  id: string;
  label: string;
  localNode: string;
  targetNode: string;
  connectMode: AslScheduleConnectMode;
  daysOfWeek: number[];
  hour: number;
  minute: number;
  durationMinutes: number;
  afterDurationAction: AslScheduleAfterAction;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface AslLoopConflictInfo {
  loopDetected: true;
  localNode: string;
  targetNode: string;
  requestedAction: AslConnectionActionType;
  reason: 'already_linked' | 'local_sibling_bridge_loop' | 'shared_hub_ring_loop';
  conflictingNode: string;
  chain: string[];
  chainDisplay: string;
  summary: string;
  localTreeCount: number;
  targetTreeCount: number;
  targetQueryStatus: 'ok' | 'unavailable';
}

interface AslConnectionsResponse {
  available: boolean;
  isLiveHost: boolean;
  asteriskLive: boolean;
  message?: string | null;
  nodes: AslNodeConnectionStatus[];
  favorites: AslFavoriteNode[];
  savedCommands: AslSavedCommand[];
  schedulesCount: number;
  queriedAt: string;
}

interface SchedulesApiResponse {
  mode: 'live-debian' | 'workbench';
  scriptPath: string;
  schedules: AslScheduledConnection[];
  crontabPreview: string[];
}

export interface AslConnectionsPanelProps {
  embedded?: boolean;
  onNavigateAsl?: () => void;
  onRefreshCore?: () => Promise<void>;
}

const API_BASE = '/api/plugins/asl-connections';
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const STARTER_COMMAND_TEMPLATES: { label: string; command: string; description: string }[] = [
  {
    label: 'Play Time / Custom Function (*722)',
    command: 'rpt fun <node> *722',
    description: 'Send DTMF function *722 to the selected local node',
  },
  {
    label: 'Show Node Link Status (lstats)',
    command: 'rpt lstats <node>',
    description: 'Display currently linked AllStar nodes for <node>',
  },
  {
    label: 'Show Node Statistics (stats)',
    command: 'rpt stats <node>',
    description: 'Display detailed app_rpt telemetry and status for <node>',
  },
  {
    label: 'Reload app_rpt Module',
    command: 'module reload app_rpt',
    description: 'Reload AllStarLink rpt.conf configuration without restarting Asterisk',
  },
  {
    label: 'Show Active Channels',
    command: 'core show channels',
    description: 'List active Asterisk audio/IAX/USRP channels',
  },
];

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
  const connectPhase =
    durationMinutes === 0 && afterAction === 'enable_lat' ? 'connect_and_lat' : 'connect';
  const lines = [
    `${minute} ${hour} * * ${startDow} ${scriptPath} ${connectPhase} <id> ${cleanLocal} ${cleanTarget} ${connectMode} ${afterAction}`,
  ];
  if (durationMinutes > 0 && afterAction !== 'none') {
    const total = hour * 60 + minute + durationMinutes;
    const dayOffset = Math.floor(total / 1440);
    const rem = total % 1440;
    const endH = Math.floor(rem / 60);
    const endM = rem % 60;
    const shifted = Array.from(
      new Set(sortedDays.map((d) => (d + dayOffset) % 7))
    ).sort((a, b) => a - b);
    const endDow = shifted.length === 0 || shifted.length === 7 ? '*' : shifted.join(',');
    lines.push(
      `${endM} ${endH} * * ${endDow} ${scriptPath} finish <id> ${cleanLocal} ${cleanTarget} ${connectMode} ${afterAction}`
    );
  }
  return lines;
}

export const AslConnectionsPanel: React.FC<AslConnectionsPanelProps> = ({
  embedded = false,
  onNavigateAsl,
  onRefreshCore,
}) => {
  const [activeTab, setActiveTab] = useState<'connections' | 'favorites' | 'commands'>('connections');

  // Live Connections state
  const [data, setData] = useState<AslConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [targetInputs, setTargetInputs] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [loopWarning, setLoopWarning] = useState<AslLoopConflictInfo | null>(null);

  // Favorites & Saved Commands
  const [favoriteNodes, setFavoriteNodes] = useState<AslFavoriteNode[]>([]);
  const [savedCommands, setSavedCommands] = useState<AslSavedCommand[]>([]);

  // Per-node Command List & Execute state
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

  // Scheduled Node Connections (Crontab)
  const [schedules, setSchedules] = useState<AslScheduledConnection[]>([]);
  const [cronScriptPath, setCronScriptPath] = useState('/etc/asterisk/local/asl_scheduled_link.sh');
  const [crontabPreview, setCrontabPreview] = useState<string[]>([]);
  const [schedBusy, setSchedBusy] = useState<string | null>(null);
  const [confirmDeleteSchedId, setConfirmDeleteSchedId] = useState<string | null>(null);

  const [newLabel, setNewLabel] = useState('');
  const [newLocalNode, setNewLocalNode] = useState('');
  const [newTargetNode, setNewTargetNode] = useState('');
  const [newConnectMode, setNewConnectMode] = useState<AslScheduleConnectMode>('connect');
  const [newDays, setNewDays] = useState<number[]>([5]); // Friday default
  const [newTime, setNewTime] = useState('20:00');
  const [newDurationInput, setNewDurationInput] = useState('60');
  const newDurationMin = Math.max(0, Math.min(1440, Number.parseInt(newDurationInput, 10) || 0));
  const [newAfterAction, setNewAfterAction] = useState<AslScheduleAfterAction>('enable_lat');

  // Link Activity Timer (rpt.d/<node>.conf)
  const [selectedLatNode, setSelectedLatNode] = useState('');
  const [latEnable, setLatEnable] = useState(false);
  const [latTime, setLatTime] = useState(1800);
  const [latMacro, setLatMacro] = useState('*52');
  const [latTimerWarn, setLatTimerWarn] = useState('');
  const [savingLat, setSavingLat] = useState(false);

  // Favorites Manager tab state
  const [favNodeNumber, setFavNodeNumber] = useState('');
  const [favLabel, setFavLabel] = useState('');
  const [favDescription, setFavDescription] = useState('');
  const [favEditingId, setFavEditingId] = useState<string | null>(null);
  const [favConfirmDeleteId, setFavConfirmDeleteId] = useState<string | null>(null);
  const [favSearch, setFavSearch] = useState('');
  const [favSaving, setFavSaving] = useState(false);
  const [favDeletingId, setFavDeletingId] = useState<string | null>(null);
  const [favError, setFavError] = useState<string | null>(null);

  // Command List Manager tab state
  const [cmdLabel, setCmdLabel] = useState('');
  const [cmdText, setCmdText] = useState('');
  const [cmdDescription, setCmdDescription] = useState('');
  const [cmdEditingId, setCmdEditingId] = useState<string | null>(null);
  const [cmdConfirmDeleteId, setCmdConfirmDeleteId] = useState<string | null>(null);
  const [cmdSearch, setCmdSearch] = useState('');
  const [cmdSaving, setCmdSaving] = useState(false);
  const [cmdDeletingId, setCmdDeletingId] = useState<string | null>(null);
  const [cmdFormError, setCmdFormError] = useState<string | null>(null);

  const allNodes = useMemo(() => data?.nodes ?? [], [data]);
  const isLiveHost = Boolean(data?.isLiveHost);

  const fetchConnections = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const payload = await apiRequest<AslConnectionsResponse>(`${API_BASE}/connections`);
      setData(payload);
      if (Array.isArray(payload.favorites)) setFavoriteNodes(payload.favorites);
      if (Array.isArray(payload.savedCommands)) setSavedCommands(payload.savedCommands);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to query ASL connections.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const fetchSchedules = useCallback(async () => {
    try {
      const payload = await apiRequest<SchedulesApiResponse>(`${API_BASE}/schedules`);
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
  }, [fetchConnections, fetchSchedules]);

  useEffect(() => {
    if (!autoRefresh || activeTab !== 'connections') return;
    const id = window.setInterval(() => {
      void fetchConnections(true);
    }, 10000);
    return () => window.clearInterval(id);
  }, [autoRefresh, activeTab, fetchConnections]);

  useEffect(() => {
    if (allNodes.length === 0) return;
    if (!allNodes.some((n) => n.nodeNumber === newLocalNode)) {
      setNewLocalNode(allNodes[0].nodeNumber);
    }
    if (!allNodes.some((n) => n.nodeNumber === selectedLatNode)) {
      setSelectedLatNode(allNodes[0].nodeNumber);
    }
  }, [allNodes, newLocalNode, selectedLatNode]);

  const activeLatNode = useMemo(
    () => allNodes.find((n) => n.nodeNumber === selectedLatNode) ?? allNodes[0],
    [allNodes, selectedLatNode]
  );

  useEffect(() => {
    if (!activeLatNode) return;
    setLatEnable(Boolean(activeLatNode.lnkActEnable));
    setLatTime(
      typeof activeLatNode.lnkActTime === 'number' && activeLatNode.lnkActTime >= 60
        ? activeLatNode.lnkActTime
        : 1800
    );
    setLatMacro(activeLatNode.lnkActMacro ?? '');
    setLatTimerWarn(activeLatNode.lnkActTimerWarn ?? '');
  }, [
    activeLatNode?.nodeNumber,
    activeLatNode?.lnkActEnable,
    activeLatNode?.lnkActTime,
    activeLatNode?.lnkActMacro,
    activeLatNode?.lnkActTimerWarn,
  ]);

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

  const resolveCommandForNode = (rawCommand: string, nodeNumber: string): string => {
    const cleanNum = nodeNumber.replace(/\D/g, '').trim();
    const trimmed = rawCommand.trim();
    if (!trimmed) return '';
    return cleanNum ? trimmed.replace(/<node>/gi, cleanNum) : trimmed;
  };

  // =========================================================================
  // Live Link Actions (with 409 Audio Loop Detection handling)
  // =========================================================================
  const handleLinkAction = async (
    localNode: string,
    action: AslConnectionActionType,
    targetNode?: string,
    force = false
  ) => {
    const needsTarget =
      action === 'connect' ||
      action === 'permanent-connect' ||
      action === 'monitor' ||
      action === 'permanent-monitor' ||
      action === 'disconnect' ||
      action === 'permanent-disconnect';

    const cleanTarget = (targetNode ?? targetInputs[localNode] ?? '').replace(/\D/g, '').trim();
    if (needsTarget && !cleanTarget) {
      setActionFeedback({ tone: 'error', text: 'Enter a target ASL node number first.' });
      return;
    }

    const opKey = `${localNode}:${action}:${cleanTarget}`;
    setBusyKey(opKey);
    setActionFeedback(null);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      const csrf = getCsrfToken();
      if (csrf) headers['X-CSRF-Token'] = csrf;

      const res = await fetch(`${API_BASE}/connections/action`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          localNode,
          targetNode: needsTarget ? cleanTarget : undefined,
          action,
          ...(force ? { force: true } : {}),
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as Partial<AslLoopConflictInfo> & {
        ok?: boolean;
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
        });
        setActionFeedback({
          tone: 'error',
          text: `Connection blocked to prevent an audio loop: ${payload.chainDisplay}`,
        });
        return;
      }

      if (!res.ok) {
        throw new Error(payload.error || `ASL link action failed (HTTP ${res.status})`);
      }

      setLoopWarning(null);
      setActionFeedback({
        tone: 'success',
        text: payload.message || 'Command sent to Asterisk.',
      });

      if (
        action === 'connect' ||
        action === 'permanent-connect' ||
        action === 'monitor' ||
        action === 'permanent-monitor'
      ) {
        setTargetInputs((prev) => ({ ...prev, [localNode]: '' }));
      }
      window.setTimeout(() => {
        void fetchConnections(true);
      }, 800);
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'ASL link action failed.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  // =========================================================================
  // Per-Node Asterisk CLI Execute
  // =========================================================================
  const handleExecuteNodeCommand = async (nodeNumber: string, overrideCommand?: string) => {
    const raw = overrideCommand ?? nodeCmdInputs[nodeNumber] ?? '';
    const cmdToRun = resolveCommandForNode(raw, nodeNumber);
    if (!cmdToRun) {
      setNodeCmdErrors((prev) => ({
        ...prev,
        [nodeNumber]: 'Select a saved command or enter an Asterisk CLI command to execute.',
      }));
      return;
    }

    setNodeCmdRunningKey(nodeNumber);
    setNodeCmdErrors((prev) => ({ ...prev, [nodeNumber]: null }));
    try {
      const payload = await apiRequest<{
        ok: boolean;
        mode?: string;
        command: string;
        output: string;
        executedAt: string;
      }>(`${API_BASE}/asterisk-cli`, {
        method: 'POST',
        body: { command: cmdToRun },
      });

      setNodeCmdResults((prev) => ({
        ...prev,
        [nodeNumber]: {
          ok: true,
          command: payload.command || cmdToRun,
          output: payload.output ?? '(Command completed with no output)',
          executedAt: payload.executedAt || new Date().toISOString(),
          mode: payload.mode,
        },
      }));

      if (/^rpt\s+/i.test(cmdToRun)) {
        window.setTimeout(() => {
          void fetchConnections(true);
        }, 700);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to execute Asterisk CLI command.';
      setNodeCmdErrors((prev) => ({ ...prev, [nodeNumber]: msg }));
      setNodeCmdResults((prev) => ({
        ...prev,
        [nodeNumber]: {
          ok: false,
          command: cmdToRun,
          output: msg,
          executedAt: new Date().toISOString(),
        },
      }));
    } finally {
      setNodeCmdRunningKey(null);
    }
  };

  // =========================================================================
  // Scheduled Node Connections (Crontab) Handlers
  // =========================================================================
  const toggleDay = (dayIndex: number) => {
    setNewDays((prev) => {
      if (prev.includes(dayIndex)) {
        const next = prev.filter((d) => d !== dayIndex);
        return next.length > 0 ? next : prev;
      }
      return [...prev, dayIndex].sort((a, b) => a - b);
    });
  };

  const handleAddSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLocal = newLocalNode.replace(/\D/g, '').slice(0, 7);
    const cleanTarget = newTargetNode.replace(/\D/g, '').slice(0, 7);
    if (!cleanLocal || !cleanTarget) {
      setActionFeedback({
        tone: 'error',
        text: 'Select a local ASL node and enter a numeric target ASL node.',
      });
      return;
    }
    if (cleanLocal === cleanTarget) {
      setActionFeedback({
        tone: 'error',
        text: 'Local node and target node cannot be the same.',
      });
      return;
    }
    const [hStr, mStr] = newTime.split(':');
    const hour = Math.max(0, Math.min(23, Number.parseInt(hStr ?? '20', 10) || 0));
    const minute = Math.max(0, Math.min(59, Number.parseInt(mStr ?? '0', 10) || 0));

    setSchedBusy('create');
    try {
      const payload = await apiRequest<{
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        scriptPath?: string;
        message?: string;
        warning?: string;
      }>(`${API_BASE}/schedules`, {
        method: 'POST',
        body: {
          label: newLabel.trim(),
          localNode: cleanLocal,
          targetNode: cleanTarget,
          connectMode: newConnectMode,
          daysOfWeek: newDays,
          hour,
          minute,
          durationMinutes: newDurationMin,
          afterDurationAction: newAfterAction,
          enabled: true,
        },
      });
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      if (payload.scriptPath) setCronScriptPath(payload.scriptPath);
      setNewLabel('');
      setNewTargetNode('');
      setActionFeedback({
        tone: payload.warning ? 'info' : 'success',
        text: payload.message || 'Scheduled connection added.',
      });
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to add schedule.',
      });
    } finally {
      setSchedBusy(null);
    }
  };

  const handleToggleSchedule = async (sched: AslScheduledConnection) => {
    setSchedBusy(`toggle:${sched.id}`);
    try {
      const payload = await apiRequest<{
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        message?: string;
        warning?: string;
      }>(`${API_BASE}/schedules/${encodeURIComponent(sched.id)}`, {
        method: 'PUT',
        body: { enabled: !sched.enabled },
      });
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      setActionFeedback({
        tone: payload.warning ? 'info' : 'success',
        text: payload.message || 'Schedule updated.',
      });
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update schedule.',
      });
    } finally {
      setSchedBusy(null);
    }
  };

  const handleDeleteSchedule = async (sched: AslScheduledConnection) => {
    setSchedBusy(`delete:${sched.id}`);
    try {
      const payload = await apiRequest<{
        schedules?: AslScheduledConnection[];
        crontabPreview?: string[];
        message?: string;
      }>(`${API_BASE}/schedules/${encodeURIComponent(sched.id)}`, {
        method: 'DELETE',
      });
      if (Array.isArray(payload.schedules)) setSchedules(payload.schedules);
      if (Array.isArray(payload.crontabPreview)) setCrontabPreview(payload.crontabPreview);
      setConfirmDeleteSchedId(null);
      setActionFeedback({
        tone: 'info',
        text: payload.message || 'Scheduled connection deleted.',
      });
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete schedule.',
      });
    } finally {
      setSchedBusy(null);
    }
  };

  const handleRunScheduleNow = async (
    sched: AslScheduledConnection,
    phase: 'connect' | 'finish'
  ) => {
    setSchedBusy(`run:${sched.id}:${phase}`);
    try {
      const payload = await apiRequest<{ message?: string }>(
        `${API_BASE}/schedules/${encodeURIComponent(sched.id)}/run`,
        {
          method: 'POST',
          body: { phase },
        }
      );
      setActionFeedback({
        tone: 'success',
        text: payload.message || 'Executed scheduled action.',
      });
      window.setTimeout(() => {
        void fetchConnections(true);
      }, 900);
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to run schedule.',
      });
    } finally {
      setSchedBusy(null);
    }
  };

  // =========================================================================
  // Link Activity Timer Handler
  // =========================================================================
  const handleSaveLatConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLatNode) return;
    setSavingLat(true);
    try {
      const payload = await apiRequest<{ message?: string; warning?: string }>(
        `${API_BASE}/nodes/${encodeURIComponent(activeLatNode.nodeNumber)}/link-activity-timer`,
        {
          method: 'PUT',
          body: {
            lnkActEnable: latEnable,
            lnkActTime: Math.max(60, Math.min(86400, Math.round(latTime || 1800))),
            lnkActMacro: latMacro.trim(),
            lnkActTimerWarn: latTimerWarn.trim(),
          },
        }
      );
      setActionFeedback({
        tone: payload.warning ? 'info' : 'success',
        text: payload.message || 'Link Activity Timer saved.',
      });
      await fetchConnections(true);
      await onRefreshCore?.();
    } catch (err) {
      setActionFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save Link Activity Timer settings.',
      });
    } finally {
      setSavingLat(false);
    }
  };

  // =========================================================================
  // Favorites Manager Handlers
  // =========================================================================
  const resetFavForm = () => {
    setFavNodeNumber('');
    setFavLabel('');
    setFavDescription('');
    setFavEditingId(null);
    setFavError(null);
  };

  const handleSaveFavorite = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNum = favNodeNumber.replace(/\D/g, '').trim();
    const cleanLabel = favLabel.trim();
    const cleanDesc = favDescription.trim();
    if (!cleanNum) {
      setFavError('Please enter a valid numeric AllStarLink node number.');
      return;
    }
    if (!cleanLabel) {
      setFavError('Please enter a label or name for this node.');
      return;
    }

    setFavSaving(true);
    setFavError(null);
    try {
      const isEdit = Boolean(favEditingId);
      const url = isEdit
        ? `${API_BASE}/favorites/${encodeURIComponent(favEditingId!)}`
        : `${API_BASE}/favorites`;
      const res = await apiRequest<{ favorites: AslFavoriteNode[] }>(url, {
        method: isEdit ? 'PUT' : 'POST',
        body: {
          nodeNumber: cleanNum,
          label: cleanLabel,
          description: cleanDesc || undefined,
        },
      });
      setFavoriteNodes(res.favorites);
      setActionFeedback({
        tone: 'success',
        text: isEdit
          ? `Updated favorite node ${cleanNum} (${cleanLabel}).`
          : `Added node ${cleanNum} (${cleanLabel}) to ASL Connections List.`,
      });
      resetFavForm();
    } catch (err) {
      setFavError(err instanceof Error ? err.message : 'Failed to save favorite node.');
    } finally {
      setFavSaving(false);
    }
  };

  const handleDeleteFavorite = async (item: AslFavoriteNode) => {
    setFavDeletingId(item.id);
    setFavError(null);
    try {
      const res = await apiRequest<{ favorites: AslFavoriteNode[] }>(
        `${API_BASE}/favorites/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      setFavoriteNodes(res.favorites);
      if (favEditingId === item.id) resetFavForm();
      setFavConfirmDeleteId(null);
      setActionFeedback({
        tone: 'info',
        text: `Removed node ${item.nodeNumber} (${item.label}) from ASL Connections List.`,
      });
    } catch (err) {
      setFavError(err instanceof Error ? err.message : 'Failed to delete favorite node.');
    } finally {
      setFavDeletingId(null);
    }
  };

  // =========================================================================
  // Command List Manager Handlers
  // =========================================================================
  const resetCmdForm = () => {
    setCmdLabel('');
    setCmdText('');
    setCmdDescription('');
    setCmdEditingId(null);
    setCmdFormError(null);
  };

  const handleSaveCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = cmdLabel.trim();
    const cleanCommand = cmdText.trim();
    const cleanDesc = cmdDescription.trim();
    if (!cleanLabel) {
      setCmdFormError('Please enter a label for this Asterisk CLI command.');
      return;
    }
    if (!cleanCommand) {
      setCmdFormError('Please enter the Asterisk CLI command to save.');
      return;
    }
    if (cleanCommand.startsWith('!')) {
      setCmdFormError('Shell-escape commands starting with "!" are not permitted.');
      return;
    }

    setCmdSaving(true);
    setCmdFormError(null);
    try {
      const isEdit = Boolean(cmdEditingId);
      const url = isEdit
        ? `${API_BASE}/commands/${encodeURIComponent(cmdEditingId!)}`
        : `${API_BASE}/commands`;
      const res = await apiRequest<{ commands: AslSavedCommand[] }>(url, {
        method: isEdit ? 'PUT' : 'POST',
        body: {
          label: cleanLabel,
          command: cleanCommand,
          description: cleanDesc || undefined,
        },
      });
      setSavedCommands(res.commands);
      setActionFeedback({
        tone: 'success',
        text: isEdit
          ? `Updated saved command "${cleanLabel}".`
          : `Added "${cleanLabel}" to Command List.`,
      });
      resetCmdForm();
    } catch (err) {
      setCmdFormError(err instanceof Error ? err.message : 'Failed to save command.');
    } finally {
      setCmdSaving(false);
    }
  };

  const handleDeleteCommand = async (item: AslSavedCommand) => {
    setCmdDeletingId(item.id);
    setCmdFormError(null);
    try {
      const res = await apiRequest<{ commands: AslSavedCommand[] }>(
        `${API_BASE}/commands/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      setSavedCommands(res.commands);
      if (cmdEditingId === item.id) resetCmdForm();
      setCmdConfirmDeleteId(null);
      setActionFeedback({
        tone: 'info',
        text: `Removed "${item.label}" from Command List.`,
      });
    } catch (err) {
      setCmdFormError(err instanceof Error ? err.message : 'Failed to delete command.');
    } finally {
      setCmdDeletingId(null);
    }
  };

  // Derived metrics & previews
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

  const totalConnectedPeers = allNodes.reduce((sum, n) => sum + n.connectedNodes.length, 0);
  const privateCount = allNodes.filter((n) => n.isPrivate).length;
  const publicCount = allNodes.length - privateCount;

  const filteredFavorites = favoriteNodes.filter((item) => {
    const q = favSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      item.nodeNumber.toLowerCase().includes(q) ||
      item.label.toLowerCase().includes(q) ||
      (item.description ?? '').toLowerCase().includes(q)
    );
  });

  const filteredCommands = savedCommands.filter((item) => {
    const q = cmdSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.command.toLowerCase().includes(q) ||
      (item.description ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {/* Header & Breadcrumb */}
      {!embedded && (
        <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-[#8B98A9] mb-1">
              {onNavigateAsl ? (
                <button
                  type="button"
                  onClick={onNavigateAsl}
                  className="hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                >
                  AllStarLink 3 (ASL3)
                </button>
              ) : (
                <span>AllStarLink 3 (ASL3)</span>
              )}
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="font-medium text-slate-800 dark:text-[#E6EDF3]">
                ASL Connections
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3] flex items-center gap-2">
              <Link2 className="w-5 h-5 text-amber-500" />
              <span>ASL Connections</span>
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
              Live AllStarLink 3 node links, pre-flight audio loop protection, Favorites Quick-Pick, Asterisk CLI execution, crontab schedules, and per-node Link Activity Timer configuration.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] text-xs text-slate-700 dark:text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="accent-amber-500"
              />
              Auto-refresh (10s)
            </label>
            <button
              type="button"
              onClick={() => {
                void fetchConnections(false);
                void fetchSchedules();
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>
      )}

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-[#1E2736]">
        <div className="flex flex-wrap items-center gap-1">
          {[
            {
              id: 'connections' as const,
              label: 'Live Connections & Schedules',
              icon: <Link2 className="w-3.5 h-3.5" />,
              count: totalConnectedPeers,
            },
            {
              id: 'favorites' as const,
              label: 'ASL Connections List',
              icon: <Bookmark className="w-3.5 h-3.5" />,
              count: favoriteNodes.length,
            },
            {
              id: 'commands' as const,
              label: 'Command List',
              icon: <Terminal className="w-3.5 h-3.5" />,
              count: savedCommands.length,
            },
          ].map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'border-amber-500 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'border-transparent text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                <span className="font-mono text-[11px] text-slate-400 dark:text-[#667489] tabular-nums">
                  ({t.count})
                </span>
              </button>
            );
          })}
        </div>

        {embedded && (
          <div className="flex items-center gap-2 pb-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-[#8B98A9] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="accent-amber-500"
              />
              Auto-refresh
            </label>
            <button
              type="button"
              onClick={() => {
                void fetchConnections(false);
                void fetchSchedules();
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        )}
      </div>

      {/* Global Feedback / Errors */}
      {actionFeedback && (
        <div
          className={`px-3.5 py-2.5 rounded-md border text-xs flex items-center justify-between gap-2 ${
            actionFeedback.tone === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400'
              : actionFeedback.tone === 'info'
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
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
        <div className="px-3.5 py-2.5 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-400">
          {errorMsg}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 1: LIVE CONNECTIONS, CRONTAB SCHEDULES & LINK ACTIVITY TIMER    */}
      {/* =================================================================== */}
      {activeTab === 'connections' && (
        <div className="space-y-6">
          {/* Metrics Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg px-4 py-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9] uppercase tracking-wide">
                Local ASL3 Nodes
              </div>
              <div className="text-xl font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums mt-0.5">
                {allNodes.length}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg px-4 py-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9] uppercase tracking-wide">
                Public / Private
              </div>
              <div className="text-xl font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums mt-0.5">
                {publicCount}{' '}
                <span className="text-xs font-normal text-slate-400">/</span> {privateCount}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg px-4 py-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9] uppercase tracking-wide">
                Active Peer Links
              </div>
              <div className="text-xl font-semibold text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
                {totalConnectedPeers}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg px-4 py-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9] uppercase tracking-wide">
                Scheduled Links
              </div>
              <div className="text-xl font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums mt-0.5">
                {schedules.filter((s) => s.enabled).length}{' '}
                <span className="text-xs font-normal text-slate-400">/ {schedules.length}</span>
              </div>
            </div>
          </div>

          {!isLiveHost && data && (
            <div className="text-xs text-slate-600 dark:text-[#9AA7B8] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-lg px-3.5 py-2.5">
              Standby preview mode — on your Debian 13 ASL3 host, connected nodes are polled live via Asterisk{' '}
              <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">rpt lstats</code> /{' '}
              <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">rpt nodes</code> /{' '}
              <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">rpt xnode</code> and commands run via{' '}
              <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">rpt cmd &lt;node&gt; ilink</code>.
            </div>
          )}

          {isLiveHost && data && !data.available && data.message && (
            <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3.5 py-2.5">
              {data.message}
            </div>
          )}

          {/* Live Nodes Cards */}
          {allNodes.length === 0 ? (
            <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-8 text-center">
              <Server className="w-8 h-8 text-slate-400 mx-auto mb-2.5" />
              <p className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">
                No AllStarLink 3 nodes configured yet
              </p>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-1">
                Add a public or private ASL3 node under AllStarLink 3 (ASL3) to manage live links and schedules here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {allNodes.map((node) => {
                const targetVal = targetInputs[node.nodeNumber] ?? '';
                const isDisconnectingAll = busyKey === `${node.nodeNumber}:disconnect-all:`;
                const statsUrl = node.isPrivate ? null : getPublicAslStatsUrl(node.nodeNumber);

                const favoritePickCandidates = favoriteNodes.filter(
                  (fav) => fav.nodeNumber !== node.nodeNumber
                );
                const favoriteNumSet = new Set(favoritePickCandidates.map((f) => f.nodeNumber));
                const localPickCandidates = allNodes.filter(
                  (cn) => cn.nodeNumber !== node.nodeNumber && !favoriteNumSet.has(cn.nodeNumber)
                );
                const hasQuickPickOptions =
                  favoritePickCandidates.length > 0 || localPickCandidates.length > 0;

                const cmdSelectVal = nodeCmdSelects[node.nodeNumber] ?? '';
                const cmdInputVal = nodeCmdInputs[node.nodeNumber] ?? '';
                const resolvedCmd = resolveCommandForNode(cmdInputVal, node.nodeNumber);
                const isRunningCmd = nodeCmdRunningKey === node.nodeNumber;
                const cmdErr = nodeCmdErrors[node.nodeNumber] ?? null;
                const cmdRes = nodeCmdResults[node.nodeNumber] ?? null;

                return (
                  <section
                    key={node.nodeNumber}
                    className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden"
                  >
                    {/* Node Header */}
                    <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Radio className="w-4 h-4 text-amber-500" />
                          <span className="font-mono text-base font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums">
                            Node {node.nodeNumber}
                          </span>
                          {statsUrl && (
                            <a
                              href={statsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`Open AllStarLink stats for node ${node.nodeNumber}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#0D1117] hover:border-amber-500 text-[11px] font-medium text-amber-700 dark:text-amber-400 transition-colors"
                            >
                              <span>Stats</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <span className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                          {node.label}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-[#8B98A9] border-l border-slate-200 dark:border-[#243044] pl-3">
                          {node.isPrivate ? 'Private (Local)' : 'Public (Registered)'}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-[#8B98A9] border-l border-slate-200 dark:border-[#243044] pl-3">
                          {node.rxChannel}
                        </span>
                        {node.startupMacro && (
                          <span className="text-[11px] font-mono text-slate-500 dark:text-[#8B98A9] border-l border-slate-200 dark:border-[#243044] pl-3">
                            startup_macro={node.startupMacro}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9] tabular-nums">
                          {node.connectedNodes.length} connected
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'lat-enable')}
                          disabled={busyKey !== null}
                          title={`Enable Link Activity Timer now (rpt cmd ${node.nodeNumber} cop 45 0)`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                        >
                          <Timer className="w-3 h-3 text-amber-500" />
                          LAT On
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'lat-disable')}
                          disabled={busyKey !== null}
                          title={`Disable Link Activity Timer now (rpt cmd ${node.nodeNumber} cop 46 0)`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] disabled:opacity-50 cursor-pointer"
                        >
                          LAT Off
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'disconnect-all')}
                          disabled={isDisconnectingAll || busyKey !== null}
                          title="Disconnect all connected nodes on this ASL node (*76 / ilink 6)"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-medium text-rose-700 dark:text-rose-300 disabled:opacity-50 cursor-pointer"
                        >
                          <Unlink className="w-3 h-3" />
                          Disconnect All
                        </button>
                      </div>
                    </div>

                    {/* Connected Peers Table + Quick Connect + Command Execute */}
                    <div className="p-4 space-y-3">
                      {node.queryError && (
                        <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
                          Query warning: {node.queryError}
                        </div>
                      )}

                      {node.connectedNodes.length === 0 ? (
                        <div className="text-xs text-slate-500 dark:text-[#8B98A9] py-3 px-3.5 bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-md flex items-center justify-between">
                          <span>
                            No remote or local nodes currently linked to Node {node.nodeNumber}.
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">Idle</span>
                        </div>
                      ) : (
                        <div className="overflow-x-auto border border-slate-200 dark:border-[#1E2736] rounded-md">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="bg-slate-50 dark:bg-[#0D1117] text-slate-500 dark:text-[#8B98A9] border-b border-slate-200 dark:border-[#1E2736]">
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
                            <tbody className="divide-y divide-slate-200 dark:divide-[#1E2736]">
                              {node.connectedNodes.map((peer) => {
                                const isDisconnecting =
                                  busyKey === `${node.nodeNumber}:disconnect:${peer.nodeNumber}`;
                                const isPermDisconnecting =
                                  busyKey ===
                                  `${node.nodeNumber}:permanent-disconnect:${peer.nodeNumber}`;
                                const peerStatsUrl = getPublicAslStatsUrl(
                                  peer.nodeNumber,
                                  peer.linkType
                                );
                                return (
                                  <tr
                                    key={`${node.nodeNumber}-${peer.nodeNumber}`}
                                    className="hover:bg-slate-50 dark:hover:bg-[#131924]"
                                  >
                                    <td className="py-2 px-3 font-mono font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums">
                                      <div className="inline-flex items-center gap-2">
                                        <span>{peer.nodeNumber}</span>
                                        {peerStatsUrl && (
                                          <a
                                            href={peerStatsUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            title={`Open AllStarLink stats for node ${peer.nodeNumber}`}
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#0D1117] hover:border-amber-500 text-[10px] font-sans font-medium text-amber-700 dark:text-amber-400"
                                          >
                                            <span>Stats</span>
                                            <ExternalLink className="w-2.5 h-2.5" />
                                          </a>
                                        )}
                                      </div>
                                    </td>
                                    <td className="py-2 px-3 text-slate-600 dark:text-[#9AA7B8]">
                                      {peer.linkType}
                                    </td>
                                    <td className="py-2 px-3 font-mono text-slate-500 dark:text-[#8B98A9] tabular-nums">
                                      {peer.ipAddress || '—'}
                                    </td>
                                    <td className="py-2 px-3 font-mono text-slate-800 dark:text-[#E6EDF3]">
                                      {peer.direction}
                                    </td>
                                    <td className="py-2 px-3 text-slate-800 dark:text-[#E6EDF3]">
                                      {peer.mode}
                                    </td>
                                    <td className="py-2 px-3 font-mono text-slate-500 dark:text-[#8B98A9] tabular-nums">
                                      {peer.elapsed || '—'}
                                    </td>
                                    <td className="py-2 px-3">
                                      {peer.isKeyed ? (
                                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                          <Activity className="w-3 h-3" />
                                          Keyed
                                        </span>
                                      ) : (
                                        <span className="text-slate-500 dark:text-[#8B98A9]">
                                          Linked
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2 px-3 text-right whitespace-nowrap">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleLinkAction(
                                              node.nodeNumber,
                                              'disconnect',
                                              peer.nodeNumber
                                            )
                                          }
                                          disabled={
                                            isDisconnecting ||
                                            isPermDisconnecting ||
                                            busyKey !== null
                                          }
                                          title={`Disconnect node ${peer.nodeNumber} via ilink 1 (auto-falls back to ilink 11 if permanent)`}
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:border-rose-500/60 text-[11px] text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-300 disabled:opacity-50 cursor-pointer"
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
                                              peer.nodeNumber
                                            )
                                          }
                                          disabled={
                                            isDisconnecting ||
                                            isPermDisconnecting ||
                                            busyKey !== null
                                          }
                                          title={`Permanent disconnect node ${peer.nodeNumber} via ilink 11`}
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] text-rose-700 dark:text-rose-300 disabled:opacity-50 cursor-pointer"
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
                      <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736] flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9]">
                          Link Node {node.nodeNumber} to:
                        </span>
                        <select
                          value=""
                          onChange={(e) => {
                            if (!e.target.value) return;
                            setTargetInputs((prev) => ({
                              ...prev,
                              [node.nodeNumber]: e.target.value,
                            }));
                          }}
                          disabled={!hasQuickPickOptions}
                          aria-label={`Quick-pick node for Node ${node.nodeNumber}`}
                          className="px-2.5 py-1.5 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-xs font-mono text-slate-700 dark:text-slate-200 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                        >
                          <option value="">
                            {hasQuickPickOptions
                              ? 'Quick-pick favorite / node…'
                              : 'Quick-pick (add favorites in Connections List)…'}
                          </option>
                          {favoritePickCandidates.length > 0 && (
                            <optgroup label="ASL Connections List (Favorites)">
                              {favoritePickCandidates.map((fav) => (
                                <option key={`fav-${node.nodeNumber}-${fav.id}`} value={fav.nodeNumber}>
                                  ★ {fav.nodeNumber} — {fav.label}
                                  {fav.description ? ` (${fav.description})` : ''}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {localPickCandidates.length > 0 && (
                            <optgroup label="Local Configured Nodes">
                              {localPickCandidates.map((cn) => (
                                <option
                                  key={`local-${node.nodeNumber}-${cn.nodeNumber}`}
                                  value={cn.nodeNumber}
                                >
                                  {cn.nodeNumber} — {cn.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <button
                          type="button"
                          onClick={() => setActiveTab('favorites')}
                          title="Manage saved favorite nodes in ASL Connections List"
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#0D1117] hover:border-amber-500 text-[11px] text-slate-600 dark:text-[#9AA7B8] hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                        >
                          <Bookmark className="w-3 h-3" />
                          Favorites
                        </button>
                        <input
                          type="text"
                          value={targetVal}
                          onChange={(e) =>
                            setTargetInputs((prev) => ({
                              ...prev,
                              [node.nodeNumber]: e.target.value.replace(/\D/g, '').slice(0, 7),
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && targetVal && busyKey === null) {
                              e.preventDefault();
                              void handleLinkAction(node.nodeNumber, 'connect');
                            }
                          }}
                          placeholder="Target node (e.g. 55553)"
                          className="w-44 px-2.5 py-1.5 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-xs font-mono text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'connect')}
                          disabled={!targetVal || busyKey !== null}
                          title={`Transceive connect via rpt cmd ${node.nodeNumber} ilink 3 <target>`}
                          className="px-2.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                        >
                          Connect
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLinkAction(node.nodeNumber, 'permanent-connect')
                          }
                          disabled={!targetVal || busyKey !== null}
                          title={`Permanent Transceive via rpt cmd ${node.nodeNumber} ilink 13 <target>`}
                          className="px-2.5 py-1.5 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Perm Transceive
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'monitor')}
                          disabled={!targetVal || busyKey !== null}
                          title={`Monitor only via rpt cmd ${node.nodeNumber} ilink 2 <target>`}
                          className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-slate-700 dark:text-slate-200 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Monitor
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLinkAction(node.nodeNumber, 'permanent-monitor')
                          }
                          disabled={!targetVal || busyKey !== null}
                          title={`Permanent Monitor Only via rpt cmd ${node.nodeNumber} ilink 12 <target>`}
                          className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-slate-700 dark:text-slate-200 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Perm Monitor
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLinkAction(node.nodeNumber, 'disconnect')}
                          disabled={!targetVal || busyKey !== null}
                          title={`Disconnect target node via rpt cmd ${node.nodeNumber} ilink 1 <target>`}
                          className="px-2.5 py-1.5 rounded-md border border-rose-500/40 bg-white dark:bg-[#161E2B] hover:bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Disconnect
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLinkAction(node.nodeNumber, 'permanent-disconnect')
                          }
                          disabled={!targetVal || busyKey !== null}
                          title={`Permanent Disconnect via rpt cmd ${node.nodeNumber} ilink 11 <target>`}
                          className="px-2.5 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Perm Disconnect
                        </button>
                      </div>

                      {/* Per-Node Command List & Execute Bar */}
                      <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736] space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-[#8B98A9]">
                            <Terminal className="w-3.5 h-3.5 text-amber-500" />
                            <span>Command List (Node {node.nodeNumber}):</span>
                          </span>
                          <select
                            value={cmdSelectVal}
                            onChange={(e) => {
                              const id = e.target.value;
                              setNodeCmdSelects((prev) => ({ ...prev, [node.nodeNumber]: id }));
                              const found = savedCommands.find((c) => c.id === id);
                              if (found) {
                                const substituted = resolveCommandForNode(
                                  found.command,
                                  node.nodeNumber
                                );
                                setNodeCmdInputs((prev) => ({
                                  ...prev,
                                  [node.nodeNumber]: substituted,
                                }));
                                setNodeCmdErrors((prev) => ({ ...prev, [node.nodeNumber]: null }));
                              }
                            }}
                            aria-label={`Command list for Node ${node.nodeNumber}`}
                            className="px-2.5 py-1.5 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-amber-500 max-w-xs"
                          >
                            <option value="">
                              {savedCommands.length > 0
                                ? 'Select saved command…'
                                : 'No saved commands (manage in Command List)…'}
                            </option>
                            {savedCommands.map((cmd) => (
                              <option key={`cmd-${node.nodeNumber}-${cmd.id}`} value={cmd.id}>
                                {cmd.label} — {resolveCommandForNode(cmd.command, node.nodeNumber)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setActiveTab('commands')}
                            title="Manage saved Asterisk CLI commands"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#0D1117] hover:border-amber-500 text-[11px] text-slate-600 dark:text-[#9AA7B8] hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                          >
                            <Settings className="w-3 h-3" />
                            Commands
                          </button>
                          <div className="flex-1 min-w-[220px] flex items-center rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] focus-within:border-amber-500 overflow-hidden">
                            <span className="px-2 py-1.5 text-[11px] font-mono text-slate-500 dark:text-[#667489] bg-slate-100 dark:bg-[#131924] border-r border-slate-200 dark:border-[#243044] select-none whitespace-nowrap">
                              asterisk -rx
                            </span>
                            <input
                              type="text"
                              value={cmdInputVal}
                              onChange={(e) => {
                                setNodeCmdInputs((prev) => ({
                                  ...prev,
                                  [node.nodeNumber]: e.target.value.slice(0, 240),
                                }));
                                setNodeCmdErrors((prev) => ({ ...prev, [node.nodeNumber]: null }));
                              }}
                              onKeyDown={(e) => {
                                if (
                                  e.key === 'Enter' &&
                                  cmdInputVal.trim() &&
                                  nodeCmdRunningKey === null
                                ) {
                                  e.preventDefault();
                                  void handleExecuteNodeCommand(node.nodeNumber);
                                }
                              }}
                              placeholder={`rpt fun ${node.nodeNumber} *722`}
                              className="w-full px-2.5 py-1.5 bg-transparent text-xs font-mono text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleExecuteNodeCommand(node.nodeNumber)}
                            disabled={!cmdInputVal.trim() || nodeCmdRunningKey !== null}
                            title={
                              resolvedCmd
                                ? `Run: asterisk -rx "${resolvedCmd}"`
                                : `Run Asterisk CLI command for Node ${node.nodeNumber}`
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            {isRunningCmd ? 'Executing…' : 'Execute'}
                          </button>
                        </div>

                        {cmdInputVal.trim() && /<node>/i.test(cmdInputVal) && (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-[#8B98A9] bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-md px-2.5 py-1">
                            Will run:{' '}
                            <span className="text-amber-600 dark:text-amber-400">
                              asterisk -rx &quot;{resolvedCmd}&quot;
                            </span>
                          </div>
                        )}

                        {cmdErr && (
                          <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-1.5">
                            {cmdErr}
                          </div>
                        )}

                        {cmdRes && (
                          <div className="bg-slate-950 border border-slate-800 rounded-md overflow-hidden">
                            <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-[11px] font-mono">
                                <span
                                  className={`w-2 h-2 rounded-full ${
                                    cmdRes.ok ? 'bg-emerald-500' : 'bg-rose-500'
                                  }`}
                                />
                                <span className="text-slate-200">
                                  $ asterisk -rx &quot;{cmdRes.command}&quot;
                                </span>
                              </div>
                              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                                <span className="font-mono">
                                  {new Date(cmdRes.executedAt).toLocaleTimeString()}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNodeCmdResults((prev) => ({
                                      ...prev,
                                      [node.nodeNumber]: null,
                                    }));
                                    setNodeCmdErrors((prev) => ({
                                      ...prev,
                                      [node.nodeNumber]: null,
                                    }));
                                  }}
                                  className="text-slate-400 hover:text-white cursor-pointer"
                                >
                                  Clear
                                </button>
                              </div>
                            </div>
                            <pre
                              className={`p-3 text-xs font-mono whitespace-pre-wrap break-words max-h-56 overflow-y-auto ${
                                cmdRes.ok ? 'text-slate-200' : 'text-rose-300'
                              }`}
                            >
                              {cmdRes.output}
                            </pre>
                          </div>
                        )}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          {/* =============================================================== */}
          {/* Scheduled Node Connections (Crontab)                            */}
          {/* =============================================================== */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-amber-500" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Scheduled Node Connections (Crontab)
                  </h2>
                </div>
                <p className="text-xs text-slate-600 dark:text-[#8B98A9] mt-1">
                  Schedule recurring Asterisk links via system{' '}
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">crontab</code> — e.g., connect to a net hub every Friday at 20:00 for 1 hour, then start the Link Activity Timer (
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">cop 45</code>).
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-[#8B98A9]">
                {cronScriptPath}
              </span>
            </div>

            <div className="p-5 space-y-5">
              {/* Add Schedule Form */}
              <form
                onSubmit={handleAddSchedule}
                className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg p-4 space-y-4"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] mb-1">
                      Local ASL Node
                    </label>
                    {allNodes.length > 0 ? (
                      <select
                        value={newLocalNode}
                        onChange={(e) => setNewLocalNode(e.target.value)}
                        className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] focus:border-amber-500 focus:outline-none"
                      >
                        {allNodes.map((n) => (
                          <option key={n.nodeNumber} value={n.nodeNumber}>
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
                        placeholder="No local nodes configured"
                        className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                      />
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8]">
                        Target ASL Node
                      </label>
                      {favoriteNodes.length > 0 && (
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value) setNewTargetNode(e.target.value);
                          }}
                          aria-label="Pick target node from favorites"
                          className="text-[10px] font-mono bg-transparent text-amber-600 dark:text-amber-400 focus:outline-none cursor-pointer"
                        >
                          <option value="">Pick favorite…</option>
                          {favoriteNodes.map((f) => (
                            <option key={f.id} value={f.nodeNumber}>
                              {f.nodeNumber} — {f.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input
                      type="text"
                      required
                      value={newTargetNode}
                      onChange={(e) =>
                        setNewTargetNode(e.target.value.replace(/\D/g, '').slice(0, 7))
                      }
                      placeholder="e.g. 55553 or 2060"
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] mb-1">
                      Link Mode
                    </label>
                    <select
                      value={newConnectMode}
                      onChange={(e) => setNewConnectMode(e.target.value as AslScheduleConnectMode)}
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 text-xs text-slate-900 dark:text-[#E6EDF3] focus:border-amber-500 focus:outline-none"
                    >
                      <option value="connect">Connect (*3)</option>
                      <option value="permanent-connect">Permanent Transceive (*813)</option>
                      <option value="monitor">Monitor Only (*2)</option>
                      <option value="permanent-monitor">Permanent Monitor Only (*812)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] mb-1">
                      Label (Optional)
                    </label>
                    <input
                      type="text"
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value.slice(0, 80))}
                      placeholder="e.g. Friday Night Net"
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
                  {/* Days of week */}
                  <div className="lg:col-span-5">
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8]">
                        Days of Week
                      </label>
                      <div className="flex items-center gap-1.5 text-[10px]">
                        <button
                          type="button"
                          onClick={() => setNewDays([0, 1, 2, 3, 4, 5, 6])}
                          className="text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          Every Day
                        </button>
                        <span className="text-slate-400">·</span>
                        <button
                          type="button"
                          onClick={() => setNewDays([1, 2, 3, 4, 5])}
                          className="text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          Weekdays
                        </button>
                        <span className="text-slate-400">·</span>
                        <button
                          type="button"
                          onClick={() => setNewDays([5])}
                          className="text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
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
                            className={`py-1.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                              active
                                ? 'bg-amber-500/20 border-amber-500 text-amber-800 dark:text-amber-300 font-semibold'
                                : 'bg-white dark:bg-[#10151E] border-slate-300 dark:border-[#243044] text-slate-500 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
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
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] mb-1">
                      Start Time (24h)
                    </label>
                    <input
                      type="time"
                      value={newTime}
                      onChange={(e) => setNewTime(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] focus:border-amber-500 focus:outline-none"
                    />
                  </div>

                  {/* Duration */}
                  <div className="lg:col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8]">
                        Duration (min)
                      </label>
                      <span className="font-mono text-[10px] text-amber-600 dark:text-amber-400">
                        {formatDurationLabel(newDurationMin)}
                      </span>
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={newDurationInput}
                      onChange={(e) =>
                        setNewDurationInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                      }
                      onBlur={() => {
                        const parsed = Number.parseInt(newDurationInput, 10);
                        setNewDurationInput(
                          Number.isFinite(parsed)
                            ? String(Math.max(0, Math.min(1440, parsed)))
                            : '0'
                        );
                      }}
                      placeholder="60"
                      aria-label="Duration in minutes"
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] tabular-nums focus:border-amber-500 focus:outline-none"
                    />
                  </div>

                  {/* After Duration Action */}
                  <div className="lg:col-span-3">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9AA7B8] mb-1">
                      After Duration Expires
                    </label>
                    <select
                      value={newAfterAction}
                      onChange={(e) =>
                        setNewAfterAction(e.target.value as AslScheduleAfterAction)
                      }
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-2.5 py-1.5 text-xs text-slate-900 dark:text-[#E6EDF3] focus:border-amber-500 focus:outline-none"
                    >
                      <option value="enable_lat">Start Link Activity Timer (cop 45)</option>
                      <option value="disconnect">Disconnect Target Node (*1)</option>
                      <option value="none">Stay Connected (No Action)</option>
                    </select>
                  </div>
                </div>

                {/* Quick Duration Presets + Submit */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500 dark:text-[#8B98A9] mr-1">Quick duration:</span>
                    {[30, 60, 90, 120, 180].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => setNewDurationInput(String(mins))}
                        className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${
                          newDurationMin === mins
                            ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                            : 'border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
                        }`}
                      >
                        {formatDurationLabel(mins)}
                      </button>
                    ))}
                  </div>

                  <button
                    type="submit"
                    disabled={schedBusy !== null || !newLocalNode || !newTargetNode}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {schedBusy === 'create' ? 'Installing Crontab...' : 'Add Crontab Entry'}
                  </button>
                </div>

                {/* Draft Crontab Line Preview */}
                <div className="rounded-md bg-slate-950 border border-slate-800 px-3 py-2 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Crontab Entry Preview ({formatDaysSummary(newDays)} {pad2(parsedHour)}:
                    {pad2(parsedMinute)}
                    {newDurationMin > 0 && newAfterAction !== 'none'
                      ? ` → ${formatEndClock(newDays, parsedHour, parsedMinute, newDurationMin)}`
                      : ''}
                    )
                  </div>
                  {draftCronPreview.map((line, i) => (
                    <div key={i} className="font-mono text-[11px] text-slate-300 break-all">
                      {line}
                    </div>
                  ))}
                </div>
              </form>

              {/* Existing Schedules List */}
              {schedules.length === 0 ? (
                <div className="text-xs text-slate-500 dark:text-[#8B98A9] bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg px-4 py-4 flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    No scheduled ASL connections configured yet. Add one above to install recurring{' '}
                    <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">crontab</code> entries.
                  </span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {schedules.map((sched) => {
                    const isBusy = schedBusy?.includes(sched.id) ?? false;
                    const isToggling = schedBusy === `toggle:${sched.id}`;
                    const isDeleting = schedBusy === `delete:${sched.id}`;
                    const isConfirmingDelete = confirmDeleteSchedId === sched.id;
                    const endLabel =
                      sched.durationMinutes > 0 && sched.afterDurationAction !== 'none'
                        ? formatEndClock(
                            sched.daysOfWeek,
                            sched.hour,
                            sched.minute,
                            sched.durationMinutes
                          )
                        : null;

                    return (
                      <div
                        key={sched.id}
                        className={`rounded-lg border p-3.5 transition-colors ${
                          sched.enabled
                            ? 'bg-slate-50 dark:bg-[#0B0F14] border-slate-200 dark:border-[#1E2736]'
                            : 'bg-slate-50/50 dark:bg-[#0B0F14]/50 border-slate-200/70 dark:border-[#1E2736]/70'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className={`space-y-1 ${sched.enabled ? '' : 'opacity-65'}`}>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-slate-900 dark:text-[#E6EDF3] tabular-nums">
                                Node {sched.localNode} → {sched.targetNode}
                              </span>
                              <span className="text-[11px] font-mono text-amber-600 dark:text-amber-400">
                                {formatConnectModeLabel(sched.connectMode)}
                              </span>
                              {sched.label && (
                                <span className="text-xs text-slate-700 dark:text-slate-300 border-l border-slate-200 dark:border-[#243044] pl-2">
                                  {sched.label}
                                </span>
                              )}
                              <span
                                className={`text-[10px] font-mono uppercase border-l border-slate-200 dark:border-[#243044] pl-2 ${
                                  sched.enabled
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {sched.enabled ? 'Active' : 'Paused'}
                              </span>
                            </div>
                            <div className="text-xs text-slate-600 dark:text-[#9AA7B8] flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span>
                                <strong className="text-slate-800 dark:text-slate-200 font-medium">
                                  {formatDaysSummary(sched.daysOfWeek)}
                                </strong>{' '}
                                at{' '}
                                <span className="font-mono text-slate-900 dark:text-[#E6EDF3]">
                                  {pad2(sched.hour)}:{pad2(sched.minute)}
                                </span>
                              </span>
                              <span className="text-slate-400">·</span>
                              <span>
                                Duration:{' '}
                                <span className="font-mono text-slate-900 dark:text-[#E6EDF3]">
                                  {formatDurationLabel(sched.durationMinutes)}
                                </span>
                                {endLabel && (
                                  <span className="text-slate-500"> (until {endLabel})</span>
                                )}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span>
                                Then:{' '}
                                <span className="text-amber-700 dark:text-amber-400">
                                  {formatAfterActionLabel(sched.afterDurationAction)}
                                </span>
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={sched.enabled}
                              aria-label={`${sched.enabled ? 'Pause' : 'Enable'} scheduled connection Node ${sched.localNode} to ${sched.targetNode}`}
                              disabled={isBusy}
                              onClick={() => void handleToggleSchedule(sched)}
                              className="inline-flex items-center gap-2 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                            >
                              <span
                                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                                  sched.enabled ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
                                }`}
                              >
                                <span
                                  className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-sm transition-transform ${
                                    sched.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                                  }`}
                                />
                              </span>
                              <span>
                                {isToggling ? 'Saving...' : sched.enabled ? 'Enabled' : 'Paused'}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRunScheduleNow(sched, 'connect')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-[11px] text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                            >
                              <Play className="w-3 h-3 text-emerald-500" />
                              Test Connect
                            </button>

                            {sched.afterDurationAction !== 'none' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRunScheduleNow(sched, 'finish')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-[11px] text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                              >
                                <Timer className="w-3 h-3 text-amber-500" />
                                {sched.afterDurationAction === 'enable_lat'
                                  ? 'Test LAT'
                                  : 'Test Disc'}
                              </button>
                            )}

                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDeleteSchedule(sched)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-[11px] font-semibold text-white disabled:opacity-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDeleteSchedId(null)}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-[#2A3648] bg-white dark:bg-[#161E2B] text-[11px] text-slate-600 dark:text-slate-300 disabled:opacity-50 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteSchedId(sched.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] text-rose-700 dark:text-rose-300 disabled:opacity-50 cursor-pointer"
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
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
                        Installed System Crontab Lines ({crontabPreview.length})
                      </div>
                      <pre className="font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-all leading-relaxed">
                        {crontabPreview.join('\n')}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* =============================================================== */}
          {/* Link Activity Timer (rpt.d/<node>.conf)                         */}
          {/* =============================================================== */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Timer className="w-4 h-4 text-amber-500" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Link Activity Timer (
                    <code className="font-mono text-amber-600 dark:text-amber-400">
                      rpt.d/&lt;node&gt;.conf
                    </code>
                    )
                  </h2>
                </div>
                <p className="text-xs text-slate-600 dark:text-[#8B98A9] mt-1">
                  Configure{' '}
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">lnkactenable</code>,{' '}
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">lnkacttime</code>,{' '}
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">lnkactmacro</code>, and{' '}
                  <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">
                    lnkacttimerwarn
                  </code>{' '}
                  for each local AllStarLink node.
                </p>
              </div>

              {allNodes.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-[#8B98A9]">
                    Configure Node:
                  </span>
                  <select
                    value={activeLatNode?.nodeNumber ?? ''}
                    onChange={(e) => setSelectedLatNode(e.target.value)}
                    className="rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#0D1117] px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] focus:border-amber-500 focus:outline-none"
                  >
                    {allNodes.map((n) => (
                      <option key={n.nodeNumber} value={n.nodeNumber}>
                        Node {n.nodeNumber} {n.label ? `(${n.label})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {!activeLatNode ? (
              <div className="p-5 text-xs text-slate-500 dark:text-[#8B98A9]">
                Configure an AllStarLink 3 node first to edit its Link Activity Timer settings.
              </div>
            ) : (
              <form onSubmit={handleSaveLatConfig} className="p-5 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  {/* lnkactenable */}
                  <div className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg p-3.5 flex flex-col justify-between">
                    <div>
                      <label className="text-xs font-mono font-semibold text-amber-600 dark:text-amber-400">
                        lnkactenable
                      </label>
                      <p className="text-[11px] text-slate-500 dark:text-[#8B98A9] mt-1">
                        Enable timer on Asterisk boot. Even if <span className="font-mono">0</span>, crontab schedules can activate it via <span className="font-mono">cop 45</span>.
                      </p>
                    </div>
                    <label className="mt-3 inline-flex items-center gap-2.5 text-xs text-slate-900 dark:text-[#E6EDF3] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={latEnable}
                        onChange={(e) => setLatEnable(e.target.checked)}
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>{latEnable ? 'Enabled at startup (1)' : 'Disabled at startup (0)'}</span>
                    </label>
                  </div>

                  {/* lnkacttime */}
                  <div className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-mono font-semibold text-amber-600 dark:text-amber-400">
                        lnkacttime
                      </label>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-[#9AA7B8]">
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
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] tabular-nums focus:border-amber-500 focus:outline-none"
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
                              ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400 font-semibold'
                              : 'border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] text-slate-600 dark:text-[#9AA7B8]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-[#8B98A9]">
                      Idle time in seconds (local RF resets timer) before firing macro.
                    </p>
                  </div>

                  {/* lnkactmacro */}
                  <div className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg p-3.5 space-y-2">
                    <label className="block text-xs font-mono font-semibold text-amber-600 dark:text-amber-400">
                      lnkactmacro
                    </label>
                    <input
                      type="text"
                      value={latMacro}
                      onChange={(e) =>
                        setLatMacro(e.target.value.replace(/[\r\n;[\]]/g, '').slice(0, 64))
                      }
                      placeholder="e.g. *52 or *76"
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-[#8B98A9]">
                      DTMF macro or function run on timeout (e.g. <span className="font-mono">*52</span> or <span className="font-mono">*76</span>).
                    </p>
                  </div>

                  {/* lnkacttimerwarn */}
                  <div className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-lg p-3.5 space-y-2">
                    <label className="block text-xs font-mono font-semibold text-amber-600 dark:text-amber-400">
                      lnkacttimerwarn
                    </label>
                    <input
                      type="text"
                      value={latTimerWarn}
                      onChange={(e) =>
                        setLatTimerWarn(e.target.value.replace(/[\r\n;[\]]/g, '').slice(0, 160))
                      }
                      placeholder="e.g. 30seconds (optional)"
                      className="w-full rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] px-3 py-2 font-mono text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-[#8B98A9]">
                      Optional sound file (no extension) played 30 seconds before timer expiration.
                    </p>
                  </div>
                </div>

                {/* Live rpt.d Preview + Actions */}
                <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-950 border border-slate-800 rounded-lg p-3.5">
                  <pre className="font-mono text-[11px] text-slate-300 leading-relaxed">
{`; /etc/asterisk/rpt.d/${activeLatNode.nodeNumber}.conf — [${activeLatNode.nodeNumber}]
lnkactenable = ${latEnable ? 1 : 0}
lnkacttime = ${Math.max(60, Math.min(86400, Math.round(latTime || 1800)))}
${latMacro.trim() ? `lnkactmacro = ${latMacro.trim()}` : '; lnkactmacro = *52'}
${latTimerWarn.trim() ? `lnkacttimerwarn = ${latTimerWarn.trim()}` : '; lnkacttimerwarn = 30seconds'}`}
                  </pre>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleLinkAction(activeLatNode.nodeNumber, 'lat-enable')}
                      className="px-3 py-2 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 disabled:opacity-50 cursor-pointer"
                    >
                      Enable Now (cop 45)
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleLinkAction(activeLatNode.nodeNumber, 'lat-disable')}
                      className="px-3 py-2 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-300 disabled:opacity-50 cursor-pointer"
                    >
                      Disable Now (cop 46)
                    </button>
                    <button
                      type="submit"
                      disabled={savingLat}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingLat ? 'Saving & Reloading...' : 'Save & Reload rpt.conf'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: ASL CONNECTIONS LIST (FAVORITES)                             */}
      {/* =================================================================== */}
      {activeTab === 'favorites' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveFavorite}
            className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                {favEditingId ? (
                  <>
                    <Edit3 className="w-4 h-4 text-amber-500" />
                    <span>Edit Favorite Node</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4 text-amber-500" />
                    <span>Add Favorite Node</span>
                  </>
                )}
              </div>
              {favEditingId && (
                <button
                  type="button"
                  onClick={resetFavForm}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Node Number <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={favNodeNumber}
                    onChange={(e) =>
                      setFavNodeNumber(e.target.value.replace(/\D/g, '').slice(0, 7))
                    }
                    placeholder="e.g. 55553 or 2060"
                    required
                    className="w-full px-3 py-2 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-sm font-mono text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div className="md:col-span-4">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Label / Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={favLabel}
                    onChange={(e) => setFavLabel(e.target.value.slice(0, 80))}
                    placeholder="e.g. East Coast Reflector"
                    required
                    className="w-full px-3 py-2 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-sm text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div className="md:col-span-5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Description{' '}
                    <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={favDescription}
                    onChange={(e) => setFavDescription(e.target.value.slice(0, 160))}
                    placeholder="e.g. Weekly tech net Fridays 20:00"
                    className="w-full px-3 py-2 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-sm text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              {favError && (
                <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
                  {favError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                {favEditingId && (
                  <button
                    type="button"
                    onClick={resetFavForm}
                    className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#161E2B] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={favSaving || !favNodeNumber.trim() || !favLabel.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  {favEditingId ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                  {favSaving ? 'Saving…' : favEditingId ? 'Save Changes' : 'Add Favorite Node'}
                </button>
              </div>
            </div>
          </form>

          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                <Radio className="w-4 h-4 text-amber-500" />
                <span>Saved Favorite Nodes ({favoriteNodes.length})</span>
              </div>
              {favoriteNodes.length > 0 && (
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={favSearch}
                    onChange={(e) => setFavSearch(e.target.value)}
                    placeholder="Filter by node or label…"
                    className="w-full pl-8 pr-3 py-1.5 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
              )}
            </div>

            {favoriteNodes.length === 0 ? (
              <div className="p-8 text-center">
                <Bookmark className="w-8 h-8 text-slate-400 mx-auto mb-2.5" />
                <p className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">
                  No favorite nodes saved yet
                </p>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-1 max-w-md mx-auto">
                  Add frequently used AllStarLink hubs, repeaters, or private nodes above. They automatically populate the Quick-Pick dropdown in Live Connections.
                </p>
              </div>
            ) : filteredFavorites.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-[#8B98A9]">
                No saved nodes match &ldquo;{favSearch}&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0D1117] text-[11px] uppercase tracking-wider text-slate-500 dark:text-[#8B98A9]">
                      <th className="py-2.5 px-4 font-semibold w-32">Node</th>
                      <th className="py-2.5 px-4 font-semibold">Label</th>
                      <th className="py-2.5 px-4 font-semibold">Description</th>
                      <th className="py-2.5 px-4 font-semibold text-right w-44">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1E2736] text-xs">
                    {filteredFavorites.map((item) => {
                      const isEditing = favEditingId === item.id;
                      const isConfirming = favConfirmDeleteId === item.id;
                      return (
                        <tr
                          key={item.id}
                          className={
                            isEditing
                              ? 'bg-amber-500/10'
                              : 'hover:bg-slate-50 dark:hover:bg-[#131924]'
                          }
                        >
                          <td className="py-3 px-4 font-mono font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                            {item.nodeNumber}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900 dark:text-[#E6EDF3]">
                            {item.label}
                          </td>
                          <td className="py-3 px-4 text-slate-500 dark:text-[#8B98A9]">
                            {item.description || '—'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {isConfirming ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteFavorite(item)}
                                  disabled={favDeletingId === item.id}
                                  className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                                >
                                  {favDeletingId === item.id ? 'Removing…' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFavConfirmDeleteId(null)}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-[#243044] text-slate-600 dark:text-slate-300 text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFavEditingId(item.id);
                                    setFavNodeNumber(item.nodeNumber);
                                    setFavLabel(item.label);
                                    setFavDescription(item.description ?? '');
                                    setFavConfirmDeleteId(null);
                                    setFavError(null);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFavConfirmDeleteId(item.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] font-medium cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Remove
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: ASTERISK COMMAND LIST                                        */}
      {/* =================================================================== */}
      {activeTab === 'commands' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveCommand}
            className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                {cmdEditingId ? (
                  <>
                    <Edit3 className="w-4 h-4 text-amber-500" />
                    <span>Edit Asterisk Command</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4 text-amber-500" />
                    <span>Add Asterisk CLI Command</span>
                  </>
                )}
              </div>
              {cmdEditingId && (
                <button
                  type="button"
                  onClick={resetCmdForm}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600 dark:text-[#8B98A9]">
                Save Asterisk CLI commands executed via{' '}
                <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">
                  asterisk -rx &quot;&lt;command&gt;&quot;
                </code>
                . Use{' '}
                <code className="font-mono text-amber-600 dark:text-amber-400">&lt;node&gt;</code>{' '}
                as an optional placeholder (e.g.{' '}
                <code className="font-mono text-slate-900 dark:text-[#E6EDF3]">
                  rpt fun &lt;node&gt; *722
                </code>
                ) to substitute the selected local node automatically.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-4">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Command Label <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={cmdLabel}
                    onChange={(e) => setCmdLabel(e.target.value.slice(0, 80))}
                    placeholder="e.g. Trigger DTMF *722"
                    required
                    className="w-full px-3 py-2 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-sm text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div className="md:col-span-8">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Asterisk CLI Command <span className="text-rose-500">*</span>
                  </label>
                  <div className="flex items-center rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] focus-within:border-amber-500 overflow-hidden">
                    <span className="px-3 py-2 text-xs font-mono text-slate-500 dark:text-[#667489] bg-slate-100 dark:bg-[#131924] border-r border-slate-200 dark:border-[#243044] select-none whitespace-nowrap">
                      asterisk -rx
                    </span>
                    <input
                      type="text"
                      value={cmdText}
                      onChange={(e) => setCmdText(e.target.value.slice(0, 240))}
                      placeholder="rpt fun <node> *722"
                      required
                      className="w-full px-3 py-2 bg-transparent text-sm font-mono text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="md:col-span-12">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Description / Notes{' '}
                    <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={cmdDescription}
                    onChange={(e) => setCmdDescription(e.target.value.slice(0, 160))}
                    placeholder="e.g. Plays custom macro or toggles link function on the selected node"
                    className="w-full px-3 py-2 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-sm text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              {!cmdEditingId && (
                <div className="pt-1">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9] mb-2">
                    Quick-fill examples:
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {STARTER_COMMAND_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.command}
                        type="button"
                        onClick={() => {
                          setCmdEditingId(null);
                          setCmdLabel(tpl.label);
                          setCmdText(tpl.command);
                          setCmdDescription(tpl.description);
                          setCmdFormError(null);
                        }}
                        title={tpl.description}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#243044] bg-slate-50 dark:bg-[#0D1117] hover:border-amber-500 text-[11px] font-mono text-slate-700 dark:text-slate-300 cursor-pointer transition-colors"
                      >
                        {tpl.command}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {cmdFormError && (
                <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
                  {cmdFormError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                {cmdEditingId && (
                  <button
                    type="button"
                    onClick={resetCmdForm}
                    className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#161E2B] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={cmdSaving || !cmdLabel.trim() || !cmdText.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  {cmdEditingId ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                  {cmdSaving ? 'Saving…' : cmdEditingId ? 'Save Changes' : 'Save Command'}
                </button>
              </div>
            </div>
          </form>

          <div className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#131924] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                <Terminal className="w-4 h-4 text-amber-500" />
                <span>Saved Asterisk Commands ({savedCommands.length})</span>
              </div>
              {savedCommands.length > 0 && (
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={cmdSearch}
                    onChange={(e) => setCmdSearch(e.target.value)}
                    placeholder="Filter commands…"
                    className="w-full pl-8 pr-3 py-1.5 rounded-md bg-white dark:bg-[#0D1117] border border-slate-300 dark:border-[#243044] text-xs text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>
              )}
            </div>

            {savedCommands.length === 0 ? (
              <div className="p-8 text-center">
                <Terminal className="w-8 h-8 text-slate-400 mx-auto mb-2.5" />
                <p className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">
                  No Asterisk commands saved yet
                </p>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-1 max-w-md mx-auto">
                  Save frequently used commands such as{' '}
                  <code className="font-mono">rpt fun &lt;node&gt; *722</code> above to run them directly from each node card.
                </p>
              </div>
            ) : filteredCommands.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-[#8B98A9]">
                No saved commands match &ldquo;{cmdSearch}&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0D1117] text-[11px] uppercase tracking-wider text-slate-500 dark:text-[#8B98A9]">
                      <th className="py-2.5 px-4 font-semibold">Label</th>
                      <th className="py-2.5 px-4 font-semibold">Command</th>
                      <th className="py-2.5 px-4 font-semibold">Description</th>
                      <th className="py-2.5 px-4 font-semibold text-right w-44">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1E2736] text-xs">
                    {filteredCommands.map((item) => {
                      const isEditing = cmdEditingId === item.id;
                      const isConfirming = cmdConfirmDeleteId === item.id;
                      return (
                        <tr
                          key={item.id}
                          className={
                            isEditing
                              ? 'bg-amber-500/10'
                              : 'hover:bg-slate-50 dark:hover:bg-[#131924]'
                          }
                        >
                          <td className="py-3 px-4 font-medium text-slate-900 dark:text-[#E6EDF3]">
                            {item.label}
                          </td>
                          <td className="py-3 px-4 font-mono text-amber-600 dark:text-amber-400 break-all">
                            {item.command}
                          </td>
                          <td className="py-3 px-4 text-slate-500 dark:text-[#8B98A9]">
                            {item.description || '—'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {isConfirming ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteCommand(item)}
                                  disabled={cmdDeletingId === item.id}
                                  className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                                >
                                  {cmdDeletingId === item.id ? 'Removing…' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCmdConfirmDeleteId(null)}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-[#243044] text-slate-600 dark:text-slate-300 text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCmdEditingId(item.id);
                                    setCmdLabel(item.label);
                                    setCmdText(item.command);
                                    setCmdDescription(item.description ?? '');
                                    setCmdConfirmDeleteId(null);
                                    setCmdFormError(null);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#161E2B] hover:bg-slate-100 dark:hover:bg-[#1D2736] text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCmdConfirmDeleteId(item.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] font-medium cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Remove
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* Pre-Flight Audio Loop Warning Modal                                 */}
      {/* =================================================================== */}
      {loopWarning && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="asl-loop-warning-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-xl bg-white dark:bg-[#10151E] border border-rose-500/60 rounded-lg shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-rose-500/10 border-b border-rose-500/30 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-rose-500/20 border border-rose-500/40">
                  <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                </div>
                <div>
                  <h3
                    id="asl-loop-warning-title"
                    className="text-sm font-semibold text-rose-900 dark:text-rose-100"
                  >
                    Audio Loop Detected — Connection Blocked
                  </h3>
                  <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">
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
                className="p-1 rounded text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-[#1E2736] rounded-md p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-[#8B98A9]">
                    Conflicting Node Path
                  </span>
                  <span className="text-[11px] font-mono text-amber-600 dark:text-amber-400">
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
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded font-mono text-xs font-semibold border ${
                            isConflictHub
                              ? 'bg-amber-500/15 border-amber-500/60 text-amber-800 dark:text-amber-300'
                              : isFirst
                              ? 'bg-slate-100 dark:bg-[#161E2B] border-slate-300 dark:border-[#2A3648] text-slate-900 dark:text-[#E6EDF3]'
                              : isLast
                              ? 'bg-rose-500/15 border-rose-500/50 text-rose-700 dark:text-rose-300'
                              : 'bg-slate-100 dark:bg-[#161E2B] border-slate-300 dark:border-[#2A3648] text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {isFirst
                            ? `Local ${nodeNum}`
                            : isLast
                            ? `Target ${nodeNum}`
                            : nodeNum}
                        </span>
                        {!isLast && (
                          <ArrowLeftRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>

                <div className="text-xs font-mono text-slate-700 dark:text-slate-300 pt-1 border-t border-slate-200 dark:border-[#1E2736]">
                  {loopWarning.chainDisplay}
                </div>
              </div>

              <div className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#131924] border border-slate-200 dark:border-[#1E2736] rounded-md p-3.5 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <p>{loopWarning.summary}</p>
                  <p className="text-slate-500 dark:text-[#8B98A9] mt-1.5">
                    Connecting in <strong className="text-slate-900 dark:text-[#E6EDF3]">Monitor-Only (*2)</strong> lets you listen safely without transmitting audio back into the shared link tree.
                  </p>
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#0D1117] border-t border-slate-200 dark:border-[#1E2736] flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => {
                  const lw = loopWarning;
                  setLoopWarning(null);
                  void handleLinkAction(lw.localNode, lw.requestedAction, lw.targetNode, true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-medium text-rose-700 dark:text-rose-300 disabled:opacity-40 cursor-pointer"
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
                    void handleLinkAction(lw.localNode, monitorAction, lw.targetNode, false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-800 dark:text-amber-300 disabled:opacity-40 cursor-pointer"
                >
                  <Headphones className="w-3.5 h-3.5" />
                  {loopWarning.requestedAction === 'permanent-connect'
                    ? 'Connect in Perm Monitor (*812)'
                    : 'Connect in Monitor-Only (*2)'}
                </button>
                <button
                  type="button"
                  autoFocus
                  disabled={busyKey !== null}
                  onClick={() => setLoopWarning(null)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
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
