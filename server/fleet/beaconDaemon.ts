import crypto from 'crypto';
import dgram from 'dgram';
import express, { type Request, type Response, type Router } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { scrapeHostRadioConfig, type FallbackStationHint } from './configParser.ts';
import { detectFleetConflicts } from './conflictEngine.ts';
import type {
  BeaconNodeStatus,
  BeaconOverrideConfig,
  BeaconTransportInfo,
  ConfigSourceStatus,
  FleetSnapshot,
  NodeBeacon,
  ScrapedHostConfig,
} from './types.ts';

const DEFAULT_MULTICAST_GROUP = '239.255.42.99';
const DEFAULT_UDP_PORT = 49888;
const BROADCAST_ADDRESS = '255.255.255.255';
const HEARTBEAT_INTERVAL_MS = 10_000;
const DELAYED_THRESHOLD_MS = 20_000;
const STALE_THRESHOLD_MS = 30_000;
const EXPIRE_THRESHOLD_MS = 60_000;
const MAX_UDP_PACKET_BYTES = 16_384;
const MAX_PEER_TABLE_SIZE = 256;

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function sanitizeHttpUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().slice(0, 240);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function sanitizeShortString(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeFrequency(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
  if (!Number.isFinite(n) || n < 1 || n > 10000) return null;
  return Math.round(n * 100000) / 100000;
}

function sanitizePortsMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 32) break;
    if (RESERVED_KEYS.has(k)) continue;
    const key = sanitizeShortString(k, 32);
    if (!key) continue;
    const num = typeof v === 'number' ? v : Number.parseInt(String(v), 10);
    if (Number.isInteger(num) && num >= 1 && num <= 65535) {
      out[key] = num;
      count++;
    }
  }
  return out;
}

function sanitizeStringArray(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (unique.size >= maxItems) break;
    const clean = sanitizeShortString(item, maxLen);
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

export function sanitizeInboundBeacon(
  raw: unknown,
  rinfoAddress: string
): NodeBeacon | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const instanceId = sanitizeShortString(obj.instanceId, 64);
  if (!instanceId || !/^[A-Za-z0-9_-]{6,64}$/.test(instanceId)) {
    return null;
  }

  const callsign = sanitizeShortString(obj.callsign, 16, 'N0CALL').toUpperCase();
  const nodeId = sanitizeShortString(obj.nodeId, 24, '');
  const dmrId = sanitizeShortString(obj.dmrId, 12, '') || null;
  const hostname = sanitizeShortString(obj.hostname, 64, rinfoAddress || 'unknown-host');
  const ipAddress = sanitizeShortString(obj.ipAddress, 45, rinfoAddress || '127.0.0.1');
  const software = sanitizeStringArray(obj.software, 8, 28);
  const activeModes = sanitizeStringArray(obj.activeModes, 10, 16);
  const ports = sanitizePortsMap(obj.ports);

  const rfObj = obj.rf && typeof obj.rf === 'object' ? (obj.rf as Record<string, unknown>) : {};
  const rxFreqMhz = sanitizeFrequency(rfObj.rxFreqMhz);
  const txFreqMhz = sanitizeFrequency(rfObj.txFreqMhz);
  const toneOrCc = sanitizeShortString(rfObj.toneOrCc, 24) || null;

  const fallbackUrl = `http://${ipAddress}:3099`;
  const webUiUrl = sanitizeHttpUrl(obj.webUiUrl, fallbackUrl);
  const siteNote = sanitizeShortString(obj.siteNote, 140) || undefined;
  const containerName = sanitizeShortString(obj.containerName, 48) || null;
  const uptimeRaw = Number(obj.uptimeSec);
  const uptimeSec = Number.isFinite(uptimeRaw) && uptimeRaw >= 0 ? Math.floor(uptimeRaw) : 0;

  return {
    instanceId,
    nodeId,
    dmrId,
    callsign,
    hostname,
    ipAddress,
    software: software.length > 0 ? software : ['HamNode'],
    rf: { rxFreqMhz, txFreqMhz, toneOrCc },
    activeModes,
    ports,
    webUiUrl,
    siteNote,
    containerName,
    uptimeSec,
    lastSeen: new Date().toISOString(),
  };
}

function detectLocalLanIp(): string {
  const overrideIp = process.env.BEACON_ADVERTISE_IP?.trim();
  if (overrideIp) return overrideIp;
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    if (/^(lo|docker|veth|br-|virbr)/i.test(name)) continue;
    for (const iface of nets[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  for (const name of Object.keys(nets)) {
    for (const iface of nets[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

export class FleetBeaconDaemon {
  private readonly selfInstanceId = crypto.randomUUID();
  private readonly multicastGroup: string;
  private readonly udpPort: number;
  private readonly preferBroadcast: boolean;
  private readonly overrideFilePath: string;
  private readonly defaultWebPort: number;

  private fallbackProvider: (() => FallbackStationHint) | null = null;
  private socket: dgram.Socket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;

  private peers = new Map<string, NodeBeacon>();
  private simulatedIds = new Set<string>();
  private sseClients = new Set<Response>();
  private lastScraped: ScrapedHostConfig | null = null;
  private override: BeaconOverrideConfig = {};
  private lastSources: ConfigSourceStatus[] = [];

  private transport: BeaconTransportInfo;
  private started = false;

  constructor(options?: { defaultWebPort?: number; overrideFilePath?: string }) {
    this.multicastGroup = process.env.BEACON_MULTICAST_GROUP?.trim() || DEFAULT_MULTICAST_GROUP;
    const envPort = Number.parseInt(process.env.BEACON_UDP_PORT || '', 10);
    this.udpPort = Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535 ? envPort : DEFAULT_UDP_PORT;
    this.preferBroadcast = /^(1|true|yes)$/i.test(process.env.BEACON_USE_BROADCAST || '');
    this.defaultWebPort = options?.defaultWebPort ?? 3000;

    const dataDir = path.resolve(process.cwd(), 'data');
    this.overrideFilePath =
      options?.overrideFilePath ||
      path.resolve(dataDir, 'node-beacon.json');

    this.transport = {
      transport: this.preferBroadcast ? 'broadcast' : 'multicast',
      multicastGroup: this.multicastGroup,
      udpPort: this.udpPort,
      intervalSec: HEARTBEAT_INTERVAL_MS / 1000,
      staleAfterSec: STALE_THRESHOLD_MS / 1000,
      expireAfterSec: EXPIRE_THRESHOLD_MS / 1000,
      listening: false,
      lastBroadcastAt: null,
      lastError: null,
    };

    this.override = this.loadOverrideFromDisk();
  }

  setFallbackProvider(provider: () => FallbackStationHint): void {
    this.fallbackProvider = provider;
  }

  private loadOverrideFromDisk(): BeaconOverrideConfig {
    try {
      if (!fs.existsSync(this.overrideFilePath)) return {};
      const raw = fs.readFileSync(this.overrideFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as BeaconOverrideConfig;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return parsed;
    } catch {
      return {};
    }
  }

  private saveOverrideToDisk(next: BeaconOverrideConfig): void {
    const dir = path.dirname(this.overrideFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
    }
    const tmp = `${this.overrideFilePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, this.overrideFilePath);
  }

  getOverride(): BeaconOverrideConfig {
    return { ...this.override };
  }

  async updateOverride(rawPatch: Record<string, unknown>): Promise<FleetSnapshot> {
    const next: BeaconOverrideConfig = {
      callsign: sanitizeShortString(rawPatch.callsign, 16).toUpperCase() || undefined,
      nodeId: sanitizeShortString(rawPatch.nodeId, 24) || undefined,
      dmrId: sanitizeShortString(rawPatch.dmrId, 12).replace(/\D/g, '') || undefined,
      rxFreqMhz:
        rawPatch.rxFreqMhz === null || rawPatch.rxFreqMhz === ''
          ? null
          : sanitizeFrequency(rawPatch.rxFreqMhz),
      txFreqMhz:
        rawPatch.txFreqMhz === null || rawPatch.txFreqMhz === ''
          ? null
          : sanitizeFrequency(rawPatch.txFreqMhz),
      toneOrCc:
        rawPatch.toneOrCc === null || rawPatch.toneOrCc === ''
          ? null
          : sanitizeShortString(rawPatch.toneOrCc, 24),
      activeModes: Array.isArray(rawPatch.activeModes)
        ? sanitizeStringArray(rawPatch.activeModes, 10, 16)
        : undefined,
      software: Array.isArray(rawPatch.software)
        ? sanitizeStringArray(rawPatch.software, 8, 28)
        : undefined,
      ports:
        rawPatch.ports && typeof rawPatch.ports === 'object'
          ? sanitizePortsMap(rawPatch.ports)
          : undefined,
      webUiUrl:
        typeof rawPatch.webUiUrl === 'string' && rawPatch.webUiUrl.trim()
          ? sanitizeHttpUrl(rawPatch.webUiUrl, '')
          : undefined,
      siteNote: sanitizeShortString(rawPatch.siteNote, 140) || undefined,
      updatedAt: new Date().toISOString(),
    };

    this.override = next;
    this.saveOverrideToDisk(next);
    await this.refreshLocalAndBroadcast();
    return this.getSnapshot();
  }

  private buildLocalBeacons(scraped: ScrapedHostConfig): NodeBeacon[] {
    const ipAddress = detectLocalLanIp();
    const hostname = os.hostname();
    const nowIso = new Date().toISOString();
    const fallbackWebUrl = `http://${ipAddress}:${this.defaultWebPort}`;

    const mergedPorts: Record<string, number> = {
      ...scraped.ports,
      ...(this.override.ports || {}),
    };

    const selfBeacon: NodeBeacon = {
      instanceId: this.selfInstanceId,
      nodeId: this.override.nodeId || scraped.nodeId,
      dmrId: this.override.dmrId !== undefined ? this.override.dmrId || null : scraped.dmrId,
      callsign: this.override.callsign || scraped.callsign,
      hostname,
      ipAddress,
      software:
        this.override.software && this.override.software.length > 0
          ? this.override.software
          : scraped.software,
      rf: {
        rxFreqMhz:
          this.override.rxFreqMhz !== undefined ? this.override.rxFreqMhz : scraped.rf.rxFreqMhz,
        txFreqMhz:
          this.override.txFreqMhz !== undefined ? this.override.txFreqMhz : scraped.rf.txFreqMhz,
        toneOrCc:
          this.override.toneOrCc !== undefined ? this.override.toneOrCc : scraped.rf.toneOrCc,
      },
      activeModes:
        this.override.activeModes && this.override.activeModes.length > 0
          ? this.override.activeModes
          : scraped.activeModes,
      ports: mergedPorts,
      webUiUrl: sanitizeHttpUrl(this.override.webUiUrl, fallbackWebUrl),
      siteNote: this.override.siteNote,
      containerName: null,
      uptimeSec: Math.floor(os.uptime()),
      lastSeen: nowIso,
      isSelf: true,
    };

    const list: NodeBeacon[] = [selfBeacon];

    // Emit individual beacon packets for each detected DockStar / Docker radio container
    for (const c of scraped.containers) {
      const containerInstanceId = `docker-${c.containerId}`;
      list.push({
        instanceId: containerInstanceId,
        nodeId: c.nodeId,
        dmrId: c.dmrId,
        callsign: c.callsign,
        hostname: `${hostname}/${c.containerName}`,
        ipAddress,
        software: c.software,
        rf: c.rf,
        activeModes: c.activeModes,
        ports: c.ports,
        webUiUrl: sanitizeHttpUrl(c.webUiUrl, fallbackWebUrl),
        siteNote: c.siteNote || `Container image: ${c.image}`,
        containerName: c.containerName,
        uptimeSec: Math.floor(os.uptime()),
        lastSeen: nowIso,
        isSelf: false,
      });
    }

    return list;
  }

  async refreshLocalAndBroadcast(): Promise<void> {
    const ipAddress = detectLocalLanIp();
    const fallback = this.fallbackProvider ? this.fallbackProvider() : undefined;
    const scraped = await scrapeHostRadioConfig(ipAddress, fallback);
    this.lastScraped = scraped;
    this.lastSources = scraped.sources;

    const localBeacons = this.buildLocalBeacons(scraped);
    const activeContainerIds = new Set(localBeacons.map((b) => b.instanceId));

    // Prune stale local docker-* beacons if containers stopped
    for (const key of this.peers.keys()) {
      if (key.startsWith('docker-') && !activeContainerIds.has(key)) {
        this.peers.delete(key);
      }
    }

    for (const beacon of localBeacons) {
      this.peers.set(beacon.instanceId, beacon);
      this.sendUdpPacket(beacon);
    }

    // Keep simulated peers fresh unless explicitly simulating a delayed heartbeat
    const nowIso = new Date().toISOString();
    for (const simId of this.simulatedIds) {
      const sim = this.peers.get(simId);
      if (sim && !sim.siteNote?.includes('[Simulated Delayed]')) {
        sim.lastSeen = nowIso;
        sim.uptimeSec += HEARTBEAT_INTERVAL_MS / 1000;
      }
    }

    this.transport.lastBroadcastAt = nowIso;
    this.broadcastSseSnapshot();
  }

  private sendUdpPacket(beacon: NodeBeacon): void {
    if (!this.socket || !this.transport.listening) return;
    const wirePayload = {
      instanceId: beacon.instanceId,
      nodeId: beacon.nodeId,
      dmrId: beacon.dmrId ?? null,
      callsign: beacon.callsign,
      hostname: beacon.hostname,
      ipAddress: beacon.ipAddress,
      software: beacon.software,
      rf: beacon.rf,
      activeModes: beacon.activeModes,
      ports: beacon.ports,
      webUiUrl: beacon.webUiUrl,
      siteNote: beacon.siteNote,
      containerName: beacon.containerName ?? null,
      uptimeSec: beacon.uptimeSec,
      lastSeen: beacon.lastSeen,
    };
    const buf = Buffer.from(JSON.stringify(wirePayload), 'utf-8');
    if (buf.length > MAX_UDP_PACKET_BYTES) return;

    const targetHost =
      this.transport.transport === 'broadcast' ? BROADCAST_ADDRESS : this.multicastGroup;
    this.socket.send(buf, 0, buf.length, this.udpPort, targetHost, (err) => {
      if (err) {
        this.transport.lastError = err.message;
      }
    });
  }

  private handleIncomingUdp(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    if (msg.length === 0 || msg.length > MAX_UDP_PACKET_BYTES) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(msg.toString('utf-8'));
    } catch {
      return;
    }

    const beacon = sanitizeInboundBeacon(parsed, rinfo.address);
    if (!beacon) return;

    // Ignore looped-back packets from our own local host/containers
    if (beacon.instanceId === this.selfInstanceId) return;
    if (beacon.instanceId.startsWith('docker-') && beacon.ipAddress === detectLocalLanIp()) return;

    if (!this.peers.has(beacon.instanceId) && this.peers.size >= MAX_PEER_TABLE_SIZE) {
      return;
    }

    beacon.isSelf = false;
    beacon.isSimulated = false;
    this.peers.set(beacon.instanceId, beacon);
    this.broadcastSseSnapshot();
  }

  private sweepExpiredPeers(): void {
    const now = Date.now();
    let changed = false;

    for (const [id, peer] of this.peers.entries()) {
      if (id === this.selfInstanceId) continue;
      if (this.simulatedIds.has(id)) continue;
      const ageMs = now - Date.parse(peer.lastSeen);
      if (ageMs >= EXPIRE_THRESHOLD_MS) {
        this.peers.delete(id);
        changed = true;
      } else if (ageMs >= DELAYED_THRESHOLD_MS) {
        // Push status update so UI transitions Active -> Delayed -> Stale in real time
        changed = true;
      }
    }

    if (changed) {
      this.broadcastSseSnapshot();
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = sock;

    sock.on('error', (err) => {
      this.transport.lastError = err.message;
      this.transport.listening = false;
    });

    sock.on('message', (msg, rinfo) => {
      this.handleIncomingUdp(msg, rinfo);
    });

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      sock.once('error', () => {
        this.transport.transport = 'local-only';
        this.transport.listening = false;
        done();
      });

      sock.bind(this.udpPort, () => {
        this.transport.listening = true;
        if (this.preferBroadcast) {
          try {
            sock.setBroadcast(true);
            this.transport.transport = 'broadcast';
          } catch (err) {
            this.transport.lastError = err instanceof Error ? err.message : 'Broadcast setup failed';
            this.transport.transport = 'local-only';
          }
        } else {
          try {
            sock.setMulticastTTL(2);
            sock.setMulticastLoopback(false);
            sock.addMembership(this.multicastGroup);
            this.transport.transport = 'multicast';
          } catch (mcErr) {
            // Automatic fallback to subnet broadcast when multicast membership is unavailable
            try {
              sock.setBroadcast(true);
              this.transport.transport = 'broadcast';
              this.transport.lastError = `Multicast unavailable (${mcErr instanceof Error ? mcErr.message : 'fallback'}); using subnet broadcast ${BROADCAST_ADDRESS}`;
            } catch (bcErr) {
              this.transport.transport = 'local-only';
              this.transport.lastError =
                bcErr instanceof Error ? bcErr.message : 'UDP broadcast unavailable';
            }
          }
        }
        done();
      });
    });

    await this.refreshLocalAndBroadcast();

    this.heartbeatTimer = setInterval(() => {
      void this.refreshLocalAndBroadcast();
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();

    this.sweepTimer = setInterval(() => {
      this.sweepExpiredPeers();
    }, 5_000);
    this.sweepTimer.unref();

    this.keepaliveTimer = setInterval(() => {
      for (const res of this.sseClients) {
        try {
          res.write(': keepalive\n\n');
        } catch {
          this.sseClients.delete(res);
        }
      }
    }, 15_000);
    this.keepaliveTimer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.transport.listening = false;
  }

  private decoratePeer(peer: NodeBeacon, nowMs: number): NodeBeacon {
    const seenMs = Date.parse(peer.lastSeen);
    const ageMs = Number.isFinite(seenMs) ? Math.max(0, nowMs - seenMs) : 0;
    let status: BeaconNodeStatus = 'active';
    if (ageMs >= STALE_THRESHOLD_MS) status = 'stale';
    else if (ageMs >= DELAYED_THRESHOLD_MS) status = 'delayed';

    return {
      ...peer,
      status: peer.isSelf ? 'active' : status,
      ageSec: peer.isSelf ? 0 : Math.floor(ageMs / 1000),
    };
  }

  getSnapshot(): FleetSnapshot {
    const nowMs = Date.now();
    const decorated = Array.from(this.peers.values())
      .map((p) => this.decoratePeer(p, nowMs))
      .sort((a, b) => {
        if (a.isSelf && !b.isSelf) return -1;
        if (!a.isSelf && b.isSelf) return 1;
        return a.hostname.localeCompare(b.hostname);
      });

    const localNode =
      decorated.find((n) => n.instanceId === this.selfInstanceId) || {
        instanceId: this.selfInstanceId,
        nodeId: '1999',
        dmrId: null,
        callsign: 'N0CALL',
        hostname: os.hostname(),
        ipAddress: detectLocalLanIp(),
        software: ['OverWatch'],
        rf: { rxFreqMhz: null, txFreqMhz: null, toneOrCc: null },
        activeModes: ['ASL3'],
        ports: {},
        webUiUrl: `http://${detectLocalLanIp()}:${this.defaultWebPort}`,
        uptimeSec: Math.floor(os.uptime()),
        lastSeen: new Date().toISOString(),
        isSelf: true,
        status: 'active' as const,
        ageSec: 0,
      };

    const conflicts = detectFleetConflicts(decorated);

    return {
      generatedAt: new Date(nowMs).toISOString(),
      selfInstanceId: this.selfInstanceId,
      localNode,
      nodes: decorated,
      conflicts,
      transport: { ...this.transport },
      sources: [...this.lastSources],
      override: this.getOverride(),
    };
  }

  addSimulatedPeer(presetOrCustom: {
    preset?: 'host-port' | 'gateway-overlap' | 'rf-proximity' | 'duplicate-id' | 'delayed' | 'healthy';
    custom?: Partial<NodeBeacon>;
  }): FleetSnapshot {
    const snap = this.getSnapshot();
    const local = snap.localNode;
    const suffix = crypto.randomBytes(2).toString('hex');
    const instanceId = `sim-${suffix}`;
    const localIpParts = local.ipAddress.split('.');
    const peerLastOctet =
      localIpParts.length === 4 ? ((Number.parseInt(localIpParts[3], 10) + 15) % 240) + 10 : 52;
    const peerIp =
      localIpParts.length === 4
        ? `${localIpParts[0]}.${localIpParts[1]}.${localIpParts[2]}.${peerLastOctet}`
        : '192.168.1.52';

    const localFirstPort = Object.values(local.ports)[0] || 4569;
    const baseFreq = local.rf.rxFreqMhz || 446.1;

    let peer: NodeBeacon;
    const preset = presetOrCustom.preset || 'gateway-overlap';

    if (preset === 'host-port') {
      peer = {
        instanceId,
        nodeId: '20802',
        dmrId: '310947902',
        callsign: 'K1SIM',
        hostname: `${local.hostname}/dockstar-asl2`,
        ipAddress: local.ipAddress, // Same IP triggers Critical Host Port Collision
        software: ['DockStar', 'ASL3'],
        rf: { rxFreqMhz: 438.925, txFreqMhz: 438.925, toneOrCc: '100.0 Hz' },
        activeModes: ['ASL3', 'FM'],
        ports: { iax2: localFirstPort, usrp_tx: 34002 },
        webUiUrl: `http://${local.ipAddress}:8082`,
        siteNote: 'Simulated DockStar container colliding on local host port',
        containerName: 'dockstar-asl2',
        uptimeSec: 1840,
        lastSeen: new Date().toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    } else if (preset === 'rf-proximity') {
      peer = {
        instanceId,
        nodeId: '44602',
        dmrId: '310888201',
        callsign: 'W1RFX',
        hostname: 'shack-mmdvm-pi',
        ipAddress: peerIp,
        software: ['MMDVMHost'],
        rf: {
          rxFreqMhz: Math.round((baseFreq + 0.0125) * 100000) / 100000, // +12.5 kHz inside ±25 kHz guard
          txFreqMhz: Math.round((baseFreq + 0.0125) * 100000) / 100000,
          toneOrCc: local.rf.toneOrCc || 'CC1',
        },
        activeModes: ['DMR', 'YSF'],
        ports: { dmr_net: 62035, web_ui: 3099 },
        webUiUrl: `http://${peerIp}:3099`,
        siteNote: 'Simulated hotspot within ±25 kHz RF proximity',
        uptimeSec: 9120,
        lastSeen: new Date().toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    } else if (preset === 'duplicate-id') {
      peer = {
        instanceId,
        nodeId: local.nodeId,
        dmrId: local.dmrId || '3109478',
        callsign: local.callsign,
        hostname: 'bench-backup-node',
        ipAddress: peerIp,
        software: ['ASL3', 'DVSwitch'],
        rf: { rxFreqMhz: 145.67, txFreqMhz: 145.67, toneOrCc: '123.0 Hz' },
        activeModes: ['ASL3', 'DMR'],
        ports: { iax2: 4579, ab_tlv: 31103 },
        webUiUrl: `http://${peerIp}:3099`,
        siteNote: 'Simulated duplicate node ID / DMR ID without distinct SSID',
        uptimeSec: 420,
        lastSeen: new Date().toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    } else if (preset === 'delayed') {
      peer = {
        instanceId,
        nodeId: '54120',
        dmrId: '310551201',
        callsign: 'N1DLY',
        hostname: 'attic-hotspot-02',
        ipAddress: peerIp,
        software: ['MMDVMHost'],
        rf: { rxFreqMhz: 434.25, txFreqMhz: 434.25, toneOrCc: 'CC2' },
        activeModes: ['DMR', 'P25'],
        ports: { web_ui: 3099 },
        webUiUrl: `http://${peerIp}:3099`,
        siteNote: '[Simulated Delayed] Heartbeat delayed >20s test peer',
        uptimeSec: 42310,
        lastSeen: new Date(Date.now() - 24_000).toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    } else if (preset === 'healthy') {
      peer = {
        instanceId,
        nodeId: '51904',
        dmrId: '310947809',
        callsign: 'W1RPT',
        hostname: 'hilltop-asl3-02',
        ipAddress: peerIp,
        software: ['ASL3', 'DVSwitch'],
        rf: { rxFreqMhz: 444.85, txFreqMhz: 449.85, toneOrCc: '141.3 Hz' },
        activeModes: ['ASL3', 'FM', 'YSF'],
        ports: { iax2: 4571, usrp_tx: 50011, usrp_rx: 50012 },
        webUiUrl: `http://${peerIp}:3099`,
        siteNote: 'Simulated clean hilltop repeater peer (no conflicts)',
        uptimeSec: 172840,
        lastSeen: new Date().toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    } else {
      // gateway-overlap (default): LAN NAT port overlap on IAX2 4569
      peer = {
        instanceId,
        nodeId: '20802',
        dmrId: '310947802',
        callsign: 'W1LAN',
        hostname: 'garage-asl-node',
        ipAddress: peerIp,
        software: ['ASL3'],
        rf: { rxFreqMhz: 446.5, txFreqMhz: 446.5, toneOrCc: '114.8 Hz' },
        activeModes: ['ASL3', 'FM'],
        ports: { iax2: 4569, web_ui: 3099 },
        webUiUrl: `http://${peerIp}:3099`,
        siteNote: 'Simulated LAN peer overlapping IAX2 gateway port 4569',
        uptimeSec: 14500,
        lastSeen: new Date().toISOString(),
        isSelf: false,
        isSimulated: true,
      };
    }

    if (presetOrCustom.custom) {
      const c = presetOrCustom.custom;
      if (c.callsign) peer.callsign = sanitizeShortString(c.callsign, 16, peer.callsign).toUpperCase();
      if (c.nodeId) peer.nodeId = sanitizeShortString(c.nodeId, 24, peer.nodeId);
      if (c.hostname) peer.hostname = sanitizeShortString(c.hostname, 64, peer.hostname);
      if (c.ipAddress) peer.ipAddress = sanitizeShortString(c.ipAddress, 45, peer.ipAddress);
      if (c.ports) peer.ports = sanitizePortsMap(c.ports);
      if (c.rf) {
        peer.rf = {
          rxFreqMhz: sanitizeFrequency(c.rf.rxFreqMhz),
          txFreqMhz: sanitizeFrequency(c.rf.txFreqMhz),
          toneOrCc: sanitizeShortString(c.rf.toneOrCc, 24) || null,
        };
      }
    }

    this.simulatedIds.add(instanceId);
    this.peers.set(instanceId, peer);
    this.broadcastSseSnapshot();
    return this.getSnapshot();
  }

  removeSimulatedPeer(instanceId?: string): FleetSnapshot {
    if (instanceId) {
      if (this.simulatedIds.has(instanceId)) {
        this.simulatedIds.delete(instanceId);
        this.peers.delete(instanceId);
      }
    } else {
      for (const id of this.simulatedIds) {
        this.peers.delete(id);
      }
      this.simulatedIds.clear();
    }
    this.broadcastSseSnapshot();
    return this.getSnapshot();
  }

  private broadcastSseSnapshot(): void {
    if (this.sseClients.size === 0) return;
    const data = `event: snapshot\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(data);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  createRouter(): Router {
    const router = express.Router();

    router.get('/state', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(this.getSnapshot());
    });

    router.get('/stream', (req: Request, res: Response) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      this.sseClients.add(res);
      res.write(`event: snapshot\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`);

      req.on('close', () => {
        this.sseClients.delete(res);
      });
    });

    router.get('/override', (_req: Request, res: Response) => {
      res.json(this.getOverride());
    });

    router.put('/override', async (req: Request, res: Response) => {
      try {
        const snapshot = await this.updateOverride(
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}
        );
        res.json(snapshot);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to save node-beacon.json override.',
        });
      }
    });

    router.post('/rescan', async (_req: Request, res: Response) => {
      try {
        await this.refreshLocalAndBroadcast();
        res.json(this.getSnapshot());
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to rescan host configs.',
        });
      }
    });

    router.post('/simulate', (req: Request, res: Response) => {
      const body = (req.body || {}) as {
        preset?: 'host-port' | 'gateway-overlap' | 'rf-proximity' | 'duplicate-id' | 'delayed' | 'healthy';
        custom?: Partial<NodeBeacon>;
      };
      const snapshot = this.addSimulatedPeer(body);
      res.status(201).json(snapshot);
    });

    router.delete('/simulate/:instanceId', (req: Request, res: Response) => {
      const snapshot = this.removeSimulatedPeer(req.params.instanceId);
      res.json(snapshot);
    });

    router.delete('/simulate', (_req: Request, res: Response) => {
      const snapshot = this.removeSimulatedPeer();
      res.json(snapshot);
    });

    return router;
  }
}

export const fleetBeaconDaemon = new FleetBeaconDaemon({ defaultWebPort: 3000 });
