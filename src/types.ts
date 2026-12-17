export type Protocol = 'udp' | 'tcp';
export type UserRole = 'admin' | 'operator';

export interface SessionInfo {
  initialized: boolean;
  authenticated: boolean;
  username: string | null;
  role: UserRole | null;
  csrfToken: string | null;
  envOverride: boolean;
  stationCallsign: string;
}

export interface ConsoleUserSummary {
  id: string;
  username: string;
  role: UserRole;
  primary: boolean;
  createdAt: string | null;
}

export interface SystemActionResult {
  ok: boolean;
  action: 'stop-all' | 'reboot' | 'shutdown';
  hostMode: 'systemd' | 'sandbox-managed';
  scheduled?: boolean;
  stoppedUnits?: string[];
  failedUnits?: { unitName: string; error: string }[];
  asteriskStopped?: boolean;
  releasedAudioTargets?: string[];
  message: string;
}

export interface StationIdentity {
  callsign: string;
  dmrId: string;
  nxdnId: string;
  repeaterSuffix: string;
  locationName: string;
  county: string;
  nwsCountyZone?: string;
  state: string;
  zipCode: string;
  gridSquare: string;
  timezone: string;
  autoDetectTimezone: boolean;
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

export interface PortPool {
  id: string;
  name: string;
  protocol: Protocol;
  startPort: number;
  endPort: number;
  description: string;
}

export interface PortLease {
  id: string;
  port: number;
  protocol: Protocol;
  poolId: string | null;
  ownerPlugin: string;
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

export interface PortBrokerSummary {
  pools: PortPool[];
  leases: PortLease[];
  hostSockets: HostSocket[];
  scannedAt: string;
  scanSource: 'proc-net' | 'ss';
  conflicts: PortConflict[];
}

export interface SystemdPolicy {
  instanceRoot: string;
  disabledAtBootByDefault: boolean;
}

export interface ManagedInstance {
  slug: string;
  pluginId: string;
  unitTemplate: string;
  unitName: string;
  instanceDir: string;
  enabledAtBoot: boolean;
  state: 'active' | 'inactive' | 'failed' | 'activating';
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

export interface PluginSnapshotView {
  id: string;
  name: string;
  version: string;
  description: string;
  category: 'Diagnostic' | 'Voice Bridge' | 'Repeater Core' | 'Automation';
  targetOs?: string;
  dependencies: string[];
  requiredBinaries: { name: string; available: boolean; path: string | null }[];
  allowMissingBinariesOnInstall?: boolean;
  ports: {
    poolId?: string;
    preferredPort?: number;
    protocol: Protocol;
    label: string;
    instanceSlug?: string;
  }[];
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

export interface AudioTarget {
  id: string;
  pluginId: string;
  name: string;
  mode: 'ASL3' | 'DVSwitch' | 'Diagnostic' | 'Local';
  channel: string;
  sampleRate: number;
  busy: boolean;
  activeKeySource: string | null;
  activeMessage: string | null;
  lastKeyedAt: string | null;
  txCount: number;
}

export interface ScheduledJob {
  id: string;
  name: string;
  pluginId: string;
  kind: 'interval' | 'cron';
  schedule: string;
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

export interface CoreBootstrapPayload {
  station: StationIdentity;
  health: HostHealth;
  radioState: RadioActivityState;
  lastHeard: LastHeardEntry[];
  ports: PortBrokerSummary;
  plugins: PluginSnapshotView[];
  systemdPolicy: SystemdPolicy;
  instances: ManagedInstance[];
  jobs: ScheduledJob[];
  audioTargets: AudioTarget[];
}

export interface SSEFeedItem {
  id: number;
  type: string;
  timestamp: string;
  summary: string;
}

export type ConsoleNavId =
  | 'overview'
  | 'station'
  | 'ports'
  | 'plugins'
  | 'systemd'
  | 'scheduler'
  | 'backup'
  | 'fleet'
  | 'about'
  | `plugin:${string}`;

export interface PublicConnectedNodeView {
  nodeNumber: string;
  nodeType: 'public' | 'private';
  callsign: string | null;
  frequency: string | null;
  description: string | null;
  location: string | null;
  mode: 'transceive' | 'monitor' | 'connecting';
  direction: 'IN' | 'OUT' | null;
  connectedDuration: string | null;
  connectState: string | null;
  isLocalNode: boolean;
  metadataSource: 'astdb' | 'rpt_extnodes' | 'local-config' | 'unknown';
}

export interface PublicLocalNodeView {
  nodeNumber: string;
  nodeType: 'public' | 'private';
  label: string;
  callsign: string;
  frequency: string | null;
  description: string | null;
  location: string | null;
  channelDriver: string | null;
  duplexMode: number | null;
  rxActive: boolean;
  txActive: boolean;
  uptime: string | null;
  asteriskLive: boolean;
  connectedCount: number;
  connectedNodes: PublicConnectedNodeView[];
}

export interface PublicAsl3DashboardPayload {
  generatedAt: string;
  dataSource: 'asterisk-live' | 'overwatch-state';
  station: {
    callsign: string;
    repeaterSuffix: string;
    fullCallsign: string;
    locationName: string;
    state: string;
    gridSquare: string;
    timezone: string;
  };
  nodelist: {
    available: boolean;
    entryCount: number;
    hasRichMetadata: boolean;
    updatedAt: string | null;
  };
  summary: {
    localNodeCount: number;
    totalConnectedLinks: number;
    activeTxNodes: number;
    activeRxNodes: number;
  };
  nodes: PublicLocalNodeView[];
}

export interface FleetRfConfig {
  rxFreqMhz: number | null;
  txFreqMhz: number | null;
  toneOrCc: string | null;
}

export interface FleetNodeBeacon {
  instanceId: string;
  nodeId: string;
  dmrId?: string | null;
  callsign: string;
  hostname: string;
  ipAddress: string;
  software: string[];
  rf: FleetRfConfig;
  activeModes: string[];
  ports: Record<string, number>;
  webUiUrl: string;
  siteNote?: string;
  containerName?: string | null;
  uptimeSec: number;
  lastSeen: string;
  isSelf?: boolean;
  isSimulated?: boolean;
  status?: 'active' | 'delayed' | 'stale';
  ageSec?: number;
}

export interface FleetConflictAlert {
  id: string;
  severity: 'critical' | 'warning';
  kind:
    | 'host-port-collision'
    | 'lan-gateway-port-overlap'
    | 'rf-frequency-proximity'
    | 'duplicate-node-id';
  title: string;
  message: string;
  fixHint: string;
  involvedInstanceIds: string[];
  involvedLabels: string[];
  port?: number;
  frequencyMhz?: number;
}

export interface FleetOverrideConfig {
  callsign?: string;
  nodeId?: string;
  dmrId?: string;
  rxFreqMhz?: number | null;
  txFreqMhz?: number | null;
  toneOrCc?: string | null;
  activeModes?: string[];
  software?: string[];
  ports?: Record<string, number>;
  webUiUrl?: string;
  siteNote?: string;
  updatedAt?: string;
}

export interface FleetConfigSourceStatus {
  path: string;
  label: string;
  found: boolean;
  detail: string;
}

export interface FleetSnapshot {
  generatedAt: string;
  selfInstanceId: string;
  localNode: FleetNodeBeacon;
  nodes: FleetNodeBeacon[];
  conflicts: FleetConflictAlert[];
  transport: {
    transport: 'multicast' | 'broadcast' | 'local-only';
    multicastGroup: string;
    udpPort: number;
    intervalSec: number;
    staleAfterSec: number;
    expireAfterSec: number;
    listening: boolean;
    lastBroadcastAt: string | null;
    lastError: string | null;
  };
  sources: FleetConfigSourceStatus[];
  override: FleetOverrideConfig;
}
