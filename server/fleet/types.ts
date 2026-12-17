export type BeaconNodeStatus = 'active' | 'delayed' | 'stale';

export interface RfConfig {
  rxFreqMhz: number | null;
  txFreqMhz: number | null;
  toneOrCc: string | null;
}

export interface NodeBeacon {
  instanceId: string;
  nodeId: string;
  dmrId?: string | null;
  callsign: string;
  hostname: string;
  ipAddress: string;
  software: string[];
  rf: RfConfig;
  activeModes: string[];
  ports: Record<string, number>;
  webUiUrl: string;
  siteNote?: string;
  containerName?: string | null;
  uptimeSec: number;
  lastSeen: string; // ISO-8601 timestamp
  isSelf?: boolean;
  isSimulated?: boolean;
  status?: BeaconNodeStatus;
  ageSec?: number;
}

export type ConflictSeverity = 'critical' | 'warning';

export type ConflictKind =
  | 'host-port-collision'
  | 'lan-gateway-port-overlap'
  | 'rf-frequency-proximity'
  | 'duplicate-node-id';

export interface ConflictAlert {
  id: string;
  severity: ConflictSeverity;
  kind: ConflictKind;
  title: string;
  message: string;
  fixHint: string;
  involvedInstanceIds: string[];
  involvedLabels: string[];
  port?: number;
  frequencyMhz?: number;
}

export interface BeaconOverrideConfig {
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

export interface ConfigSourceStatus {
  path: string;
  label: string;
  found: boolean;
  detail: string;
}

export interface ScrapedHostConfig {
  callsign: string;
  nodeId: string;
  dmrId: string | null;
  software: string[];
  rf: RfConfig;
  activeModes: string[];
  ports: Record<string, number>;
  sources: ConfigSourceStatus[];
  containers: DockerContainerBeaconSource[];
}

export interface DockerContainerBeaconSource {
  containerId: string;
  containerName: string;
  image: string;
  callsign: string;
  nodeId: string;
  dmrId: string | null;
  software: string[];
  rf: RfConfig;
  activeModes: string[];
  ports: Record<string, number>;
  webUiUrl: string;
  siteNote?: string;
}

export interface BeaconTransportInfo {
  transport: 'multicast' | 'broadcast' | 'local-only';
  multicastGroup: string;
  udpPort: number;
  intervalSec: number;
  staleAfterSec: number;
  expireAfterSec: number;
  listening: boolean;
  lastBroadcastAt: string | null;
  lastError: string | null;
}

export interface FleetSnapshot {
  generatedAt: string;
  selfInstanceId: string;
  localNode: NodeBeacon;
  nodes: NodeBeacon[];
  conflicts: ConflictAlert[];
  transport: BeaconTransportInfo;
  sources: ConfigSourceStatus[];
  override: BeaconOverrideConfig;
}
