import type { Router } from 'express';

export type Protocol = 'udp' | 'tcp';

export interface StationIdentity {
  callsign: string;
  dmrId: string; // 7-digit DMR ID
  nxdnId: string; // 1–5 digit NXDN ID (1–65535) or empty string
  repeaterSuffix: string; // e.g., "-R", "/R", "A", "B", "C", or ""
  locationName: string;
  county: string;
  nwsCountyZone?: string; // e.g., "CTC003" for NWS Weather Alerts
  state: string;
  zipCode: string;
  gridSquare: string;
  timezone: string; // IANA timezone, e.g., "America/New_York"
  autoDetectTimezone: boolean;
}

export interface PortPool {
  id: string;
  name: string;
  protocol: Protocol;
  startPort: number;
  endPort: number;
  description: string;
  reservedBy?: string;
}

export interface PortLease {
  id: string;
  port: number;
  protocol: Protocol;
  poolId: string | null;
  ownerPlugin: string; // 'core' or plugin id
  instanceSlug: string | null;
  label: string;
  createdAt: string;
}

export interface HostSocket {
  protocol: Protocol;
  localAddress: string;
  port: number;
  state: string;
  family: 'ipv4' | 'ipv6';
  processName?: string;
}

export interface PortConflict {
  id: string;
  port: number;
  protocol: Protocol;
  kind: 'host-socket' | 'duplicate-lease';
  leaseIds: string[];
  ownerPlugins: string[];
  detail: string;
}

export interface SystemdPolicy {
  instanceRoot: string;
  disabledAtBootByDefault: boolean;
}

export type UnitRuntimeState = 'active' | 'inactive' | 'failed' | 'activating';

export interface ManagedInstance {
  slug: string;
  pluginId: string;
  unitTemplate: string; // e.g. overwatch-diag@.service
  unitName: string; // e.g. overwatch-diag@loopback.service
  instanceDir: string;
  enabledAtBoot: boolean;
  state: UnitRuntimeState;
  pid: number | null;
  startedAt: string | null;
  lastError: string | null;
  description: string;
}

export interface JournalEntry {
  timestamp: string;
  unit: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
}

export type AudioTargetMode = 'ASL3' | 'DVSwitch' | 'Diagnostic' | 'Local';

export interface AudioTarget {
  id: string;
  pluginId: string;
  name: string;
  mode: AudioTargetMode;
  channel: string;
  sampleRate: number;
  busy: boolean;
  activeKeySource: string | null;
  activeMessage: string | null;
  lastKeyedAt: string | null;
  txCount: number;
}

export type ScheduleKind = 'interval' | 'cron';

export interface ScheduledJob {
  id: string;
  name: string;
  pluginId: string;
  kind: ScheduleKind;
  schedule: string; // e.g. "60s" or "0 * * * *"
  enabled: boolean;
  actionType: 'announcement' | 'weather-check' | 'asl-macro' | 'diagnostic-ping';
  targetAudioId: string | null;
  payload: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'ok' | 'error' | 'never';
  lastOutput: string | null;
  runCount: number;
}

export interface RadioActivityState {
  active: boolean;
  state: 'IDLE' | 'TX' | 'RX';
  sourcePlugin: string | null;
  targetId: string | null;
  callsign: string | null;
  dmrId: string | null;
  talkgroup: string | null;
  mode: string | null;
  startedAt: string | null;
}

export interface LastHeardEntry {
  id: string;
  timestamp: string;
  sourcePlugin: string;
  targetId: string;
  callsign: string;
  dmrId: string;
  talkgroup: string;
  mode: string;
  direction: 'TX' | 'RX';
  durationSec: number;
  note?: string;
}

export interface PluginPortRequirement {
  poolId?: string;
  preferredPort?: number;
  protocol: Protocol;
  label: string;
  instanceSlug?: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  category: 'Diagnostic' | 'Voice Bridge' | 'Repeater Core' | 'Automation';
  targetOs?: string;
  dependencies: string[];
  requiredBinaries: string[];
  allowMissingBinariesOnInstall?: boolean;
  ports: PluginPortRequirement[];
  systemdUnits: string[];
  uiComponent: string | null;
  routerFactory?: (ctx: PluginRuntimeContext) => Router;
  onInstall?: (ctx: PluginRuntimeContext) => Promise<void> | void;
  onEnable?: (ctx: PluginRuntimeContext) => Promise<void> | void;
  onDisable?: (ctx: PluginRuntimeContext) => Promise<void> | void;
  onRemove?: (ctx: PluginRuntimeContext) => Promise<void> | void;
  exportState?: (ctx: PluginRuntimeContext) => Record<string, unknown>;
  importState?: (ctx: PluginRuntimeContext, data: Record<string, unknown>) => void;
}

export interface PluginRecord {
  id: string;
  installed: boolean;
  enabled: boolean;
  installedAt: string | null;
  enabledAt: string | null;
  config: Record<string, unknown>;
}

export interface PluginSnapshotView {
  id: string;
  name: string;
  version: string;
  description: string;
  category: PluginManifest['category'];
  targetOs?: string;
  dependencies: string[];
  requiredBinaries: { name: string; available: boolean; path: string | null }[];
  allowMissingBinariesOnInstall?: boolean;
  ports: PluginPortRequirement[];
  systemdUnits: string[];
  uiComponent: string | null;
  installed: boolean;
  enabled: boolean;
  installedAt: string | null;
  enabledAt: string | null;
  dependents: string[];
  allocatedLeases: PortLease[];
  instances: ManagedInstance[];
  config: Record<string, unknown>;
}

export interface PluginRuntimeContext {
  pluginId: string;
  getConfig: () => Record<string, unknown>;
  setConfig: (patch: Record<string, unknown>) => void;
  getStation: () => StationIdentity;
  allocatePort: (req: PluginPortRequirement) => PortLease;
  releasePluginPorts: () => void;
  registerInstance: (params: {
    slug: string;
    unitTemplate: string;
    description: string;
    autoStart?: boolean;
  }) => ManagedInstance;
  removePluginInstances: () => void;
  registerAudioTarget: (target: Omit<AudioTarget, 'busy' | 'activeKeySource' | 'activeMessage' | 'lastKeyedAt' | 'txCount'>) => AudioTarget;
  unregisterPluginAudioTargets: () => void;
  keyUpAudio: (targetId: string, source: string, message: string, durationMs?: number) => Promise<void>;
  registerJob: (job: Omit<ScheduledJob, 'lastRunAt' | 'nextRunAt' | 'lastStatus' | 'lastOutput' | 'runCount'>) => ScheduledJob;
  unregisterPluginJobs: () => void;
  emitLastHeard: (entry: Omit<LastHeardEntry, 'id' | 'timestamp'>) => LastHeardEntry;
  emitEvent: (type: string, payload: unknown) => void;
  appendJournal: (unitName: string, level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}

export interface HostHealth {
  timestamp: string;
  cpuPercent: number;
  loadAvg: [number, number, number];
  ramUsedMb: number;
  ramTotalMb: number;
  ramPercent: number;
  diskUsedGb: number;
  diskTotalGb: number;
  diskPercent: number;
  tempC: number | null;
  uptimeSec: number;
  runningServices: number;
  totalServices: number;
  portConflicts: number;
  hostMode: 'systemd' | 'sandbox-managed';
  hostname: string;
}

export type UserRole = 'admin' | 'operator';

export interface ConsoleUserAccount {
  id: string;
  username: string;
  role: UserRole;
  passwordHash: string; // "salt:scryptHex"
  createdAt: string;
}

export interface AuthState {
  username: string;
  passwordHash: string | null; // "salt:scryptHex"
  createdAt: string | null;
  users: ConsoleUserAccount[];
}

export interface OverWatchPersistedState {
  schemaVersion: number;
  auth: AuthState;
  station: StationIdentity;
  systemdPolicy: SystemdPolicy;
  portPools: PortPool[];
  portLeases: PortLease[];
  plugins: Record<string, PluginRecord>;
  instances: Record<string, ManagedInstance>;
  jobs: Record<string, ScheduledJob>;
  lastHeard: LastHeardEntry[];
}
