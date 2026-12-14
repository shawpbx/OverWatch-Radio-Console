import { execFileSync } from 'child_process';
import fs from 'fs';
import type { HostSocket, PortConflict, PortLease, PortPool, Protocol } from './types.ts';
import { store } from './store.ts';
import { eventBus } from './eventBus.ts';

function parseHexIpv4(hex: string): string {
  if (hex.length !== 8) return hex;
  const octets = [
    Number.parseInt(hex.slice(6, 8), 16),
    Number.parseInt(hex.slice(4, 6), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(0, 2), 16),
  ];
  return octets.join('.');
}

function parseHexIpv6(hex: string): string {
  if (hex === '00000000000000000000000000000000') return '::';
  if (hex === '00000000000000000000000001000000') return '::1';
  return `[${hex.slice(0, 8)}..]`;
}

function mapProcState(protocol: Protocol, stateHex: string): string {
  if (protocol === 'tcp') {
    const map: Record<string, string> = {
      '01': 'ESTABLISHED',
      '0A': 'LISTEN',
      '06': 'TIME_WAIT',
      '08': 'CLOSE_WAIT',
    };
    return map[stateHex.toUpperCase()] || `TCP_${stateHex}`;
  }
  return stateHex === '07' ? 'UNCONN' : stateHex === '01' ? 'ESTABLISHED' : `UDP_${stateHex}`;
}

function parseProcNetFile(
  filePath: string,
  protocol: Protocol,
  family: 'ipv4' | 'ipv6'
): HostSocket[] {
  if (!fs.existsSync(filePath)) return [];
  const results: HostSocket[] = [];
  try {
    const lines = fs.readFileSync(filePath, 'utf-8').split('\n').slice(1);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 4) continue;
      const localField = parts[1];
      const stateHex = parts[3];
      // For TCP, only count LISTEN (0A) sockets as bound service ports; for UDP, include bound sockets (07 / 01)
      if (protocol === 'tcp' && stateHex.toUpperCase() !== '0A') continue;
      if (protocol === 'udp' && stateHex.toUpperCase() !== '07' && stateHex.toUpperCase() !== '01') continue;

      const [addrHex, portHex] = localField.split(':');
      if (!addrHex || !portHex) continue;
      const port = Number.parseInt(portHex, 16);
      if (!Number.isFinite(port) || port <= 0) continue;

      const localAddress = family === 'ipv4' ? parseHexIpv4(addrHex) : parseHexIpv6(addrHex);
      results.push({
        protocol,
        localAddress,
        port,
        state: mapProcState(protocol, stateHex),
        family,
      });
    }
  } catch {
    return [];
  }
  return results;
}

function tryScanWithSs(): HostSocket[] | null {
  try {
    const output = execFileSync('ss', ['-tulnH'], {
      encoding: 'utf-8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const sockets: HostSocket[] = [];
    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(/\s+/);
      if (cols.length < 5) continue;
      const protoRaw = cols[0].toLowerCase();
      const protocol: Protocol | null = protoRaw.startsWith('tcp')
        ? 'tcp'
        : protoRaw.startsWith('udp')
        ? 'udp'
        : null;
      if (!protocol) continue;
      const state = cols[1];
      const local = cols[4];
      const lastColon = local.lastIndexOf(':');
      if (lastColon === -1) continue;
      const addr = local.slice(0, lastColon);
      const port = Number.parseInt(local.slice(lastColon + 1), 10);
      if (!Number.isFinite(port) || port <= 0) continue;
      sockets.push({
        protocol,
        localAddress: addr,
        port,
        state,
        family: addr.includes(':') ? 'ipv6' : 'ipv4',
      });
    }
    return sockets;
  } catch {
    return null;
  }
}

class CentralPortBroker {
  private lastScanSockets: HostSocket[] = [];
  private lastScanAt: string | null = null;
  private scanSource: 'proc-net' | 'ss' = 'proc-net';

  scanHostSockets(): { sockets: HostSocket[]; scannedAt: string; source: 'proc-net' | 'ss' } {
    const ssSockets = tryScanWithSs();
    let sockets: HostSocket[];
    if (ssSockets && ssSockets.length > 0) {
      sockets = ssSockets;
      this.scanSource = 'ss';
    } else {
      sockets = [
        ...parseProcNetFile('/proc/net/tcp', 'tcp', 'ipv4'),
        ...parseProcNetFile('/proc/net/tcp6', 'tcp', 'ipv6'),
        ...parseProcNetFile('/proc/net/udp', 'udp', 'ipv4'),
        ...parseProcNetFile('/proc/net/udp6', 'udp', 'ipv6'),
      ];
      this.scanSource = 'proc-net';
    }

    // Deduplicate by protocol + family + address + port
    const seen = new Set<string>();
    const deduped: HostSocket[] = [];
    for (const s of sockets) {
      const key = `${s.protocol}:${s.family}:${s.localAddress}:${s.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(s);
    }

    deduped.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
    this.lastScanSockets = deduped;
    this.lastScanAt = new Date().toISOString();
    return {
      sockets: deduped,
      scannedAt: this.lastScanAt,
      source: this.scanSource,
    };
  }

  getPools(): PortPool[] {
    return store.get().portPools;
  }

  getLeases(): PortLease[] {
    return store.get().portLeases;
  }

  createPool(pool: Omit<PortPool, 'id'> & { id: string }): PortPool {
    const cleanId = pool.id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(cleanId)) {
      throw new Error('Pool ID must be 2–32 lowercase letters, digits, or hyphens.');
    }
    if (pool.protocol !== 'udp' && pool.protocol !== 'tcp') {
      throw new Error('Protocol must be udp or tcp.');
    }
    if (!Number.isInteger(pool.startPort) || !Number.isInteger(pool.endPort)) {
      throw new Error('Port range bounds must be integers.');
    }
    if (pool.startPort < 1024 || pool.endPort > 65535 || pool.startPort >= pool.endPort) {
      throw new Error('Port range must be within 1024–65535 with startPort < endPort.');
    }
    const state = store.get();
    if (state.portPools.some((p) => p.id === cleanId)) {
      throw new Error(`Port pool "${cleanId}" already exists.`);
    }
    const created: PortPool = {
      id: cleanId,
      name: pool.name.trim(),
      protocol: pool.protocol,
      startPort: pool.startPort,
      endPort: pool.endPort,
      description: pool.description.trim(),
    };
    state.portPools.push(created);
    store.save();
    this.broadcastUpdate();
    return created;
  }

  detectConflicts(rescan = false): PortConflict[] {
    if (rescan || !this.lastScanAt) {
      this.scanHostSockets();
    }
    const leases = store.get().portLeases;
    const conflicts: PortConflict[] = [];

    // 1. Duplicate lease conflicts (same protocol + port)
    const byKey = new Map<string, PortLease[]>();
    for (const lease of leases) {
      const key = `${lease.protocol}:${lease.port}`;
      const list = byKey.get(key) || [];
      list.push(lease);
      byKey.set(key, list);
    }

    for (const [key, list] of byKey.entries()) {
      if (list.length > 1) {
        conflicts.push({
          id: `dup-${key}`,
          port: list[0].port,
          protocol: list[0].protocol,
          kind: 'duplicate-lease',
          leaseIds: list.map((l) => l.id),
          ownerPlugins: list.map((l) => l.ownerPlugin),
          detail: `Multiple leases claim ${list[0].protocol.toUpperCase()} ${list[0].port}: ${list
            .map((l) => `${l.ownerPlugin} (${l.label})`)
            .join(', ')}`,
        });
      }
    }

    // 2. Host socket conflicts (non-core lease collides with an active host socket)
    const hostPortSet = new Set(this.lastScanSockets.map((s) => `${s.protocol}:${s.port}`));
    for (const lease of leases) {
      // OverWatch Core owns its own port 3000 TCP listener
      if (lease.ownerPlugin === 'core' && lease.protocol === 'tcp' && lease.port === 3000) {
        continue;
      }
      const key = `${lease.protocol}:${lease.port}`;
      if (hostPortSet.has(key)) {
        const sock = this.lastScanSockets.find((s) => s.protocol === lease.protocol && s.port === lease.port);
        conflicts.push({
          id: `host-${lease.id}`,
          port: lease.port,
          protocol: lease.protocol,
          kind: 'host-socket',
          leaseIds: [lease.id],
          ownerPlugins: [lease.ownerPlugin],
          detail: `Live host socket listening on ${sock?.localAddress || '0.0.0.0'}:${lease.port} (${lease.protocol.toUpperCase()}) conflicts with lease "${lease.label}" (${lease.ownerPlugin}).`,
        });
      }
    }

    return conflicts;
  }

  allocateFromPool(params: {
    poolId: string;
    ownerPlugin: string;
    label: string;
    instanceSlug?: string | null;
    preferredPort?: number;
  }): PortLease {
    const state = store.get();
    const pool = state.portPools.find((p) => p.id === params.poolId);
    if (!pool) {
      throw new Error(`Port pool "${params.poolId}" not found.`);
    }

    this.scanHostSockets();
    const occupied = new Set<number>();
    for (const lease of state.portLeases) {
      if (lease.protocol === pool.protocol) {
        occupied.add(lease.port);
      }
    }
    for (const sock of this.lastScanSockets) {
      if (sock.protocol === pool.protocol) {
        occupied.add(sock.port);
      }
    }

    let chosenPort: number | null = null;
    if (
      params.preferredPort &&
      params.preferredPort >= pool.startPort &&
      params.preferredPort <= pool.endPort &&
      !occupied.has(params.preferredPort)
    ) {
      chosenPort = params.preferredPort;
    } else {
      for (let p = pool.startPort; p <= pool.endPort; p++) {
        if (!occupied.has(p)) {
          chosenPort = p;
          break;
        }
      }
    }

    if (chosenPort === null) {
      throw new Error(`No free ${pool.protocol.toUpperCase()} ports left in pool "${pool.id}" (${pool.startPort}–${pool.endPort}).`);
    }

    const lease: PortLease = {
      id: `lease-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      port: chosenPort,
      protocol: pool.protocol,
      poolId: pool.id,
      ownerPlugin: params.ownerPlugin,
      instanceSlug: params.instanceSlug || null,
      label: params.label.trim(),
      createdAt: new Date().toISOString(),
    };
    state.portLeases.push(lease);
    store.save();
    this.broadcastUpdate();
    return lease;
  }

  createManualLease(params: {
    port: number;
    protocol: Protocol;
    ownerPlugin: string;
    label: string;
    instanceSlug?: string | null;
    allowConflict?: boolean;
  }): PortLease {
    if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535) {
      throw new Error('Port must be an integer between 1 and 65535.');
    }
    if (params.protocol !== 'udp' && params.protocol !== 'tcp') {
      throw new Error('Protocol must be udp or tcp.');
    }

    const state = store.get();
    const duplicate = state.portLeases.find(
      (l) => l.port === params.port && l.protocol === params.protocol
    );
    if (duplicate && !params.allowConflict) {
      throw new Error(
        `${params.protocol.toUpperCase()} ${params.port} is already leased by "${duplicate.ownerPlugin}" (${duplicate.label}).`
      );
    }

    const matchingPool = state.portPools.find(
      (p) => p.protocol === params.protocol && params.port >= p.startPort && params.port <= p.endPort
    );

    const lease: PortLease = {
      id: `lease-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      port: params.port,
      protocol: params.protocol,
      poolId: matchingPool ? matchingPool.id : null,
      ownerPlugin: params.ownerPlugin.trim() || 'manual',
      instanceSlug: params.instanceSlug || null,
      label: params.label.trim() || 'Manual Port Lease',
      createdAt: new Date().toISOString(),
    };
    state.portLeases.push(lease);
    store.save();
    this.broadcastUpdate();
    return lease;
  }

  releaseLease(leaseId: string): boolean {
    const state = store.get();
    const lease = state.portLeases.find((l) => l.id === leaseId);
    if (!lease) return false;
    if (lease.id === 'lease-core-webui') {
      throw new Error('Cannot release the core OverWatch HTTP listener lease.');
    }
    state.portLeases = state.portLeases.filter((l) => l.id !== leaseId);
    store.save();
    this.broadcastUpdate();
    return true;
  }

  releasePluginLeases(pluginId: string): void {
    const state = store.get();
    const before = state.portLeases.length;
    state.portLeases = state.portLeases.filter((l) => l.ownerPlugin !== pluginId);
    if (state.portLeases.length !== before) {
      store.save();
      this.broadcastUpdate();
    }
  }

  getSummary() {
    const scan = this.scanHostSockets();
    const conflicts = this.detectConflicts(false);
    return {
      pools: this.getPools(),
      leases: this.getLeases(),
      hostSockets: scan.sockets,
      scannedAt: scan.scannedAt,
      scanSource: scan.source,
      conflicts,
    };
  }

  private broadcastUpdate(): void {
    eventBus.emit('ports:updated', {
      leaseCount: store.get().portLeases.length,
      conflictCount: this.detectConflicts(false).length,
    });
  }
}

export const portBroker = new CentralPortBroker();
