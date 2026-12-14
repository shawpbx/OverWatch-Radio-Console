import crypto from 'crypto';
import type { OverWatchPersistedState } from './types.ts';
import { store } from './store.ts';
import { pluginRegistry } from './pluginRegistry.ts';
import { eventBus } from './eventBus.ts';

export interface OverWatchBackupSnapshot {
  format: 'overwatch-core-snapshot';
  schemaVersion: number;
  exportedAt: string;
  checksumSha256: string;
  data: {
    station: OverWatchPersistedState['station'];
    systemdPolicy: OverWatchPersistedState['systemdPolicy'];
    portPools: OverWatchPersistedState['portPools'];
    portLeases: OverWatchPersistedState['portLeases'];
    plugins: OverWatchPersistedState['plugins'];
    pluginStates: Record<string, Record<string, unknown>>;
    instances: OverWatchPersistedState['instances'];
    jobs: OverWatchPersistedState['jobs'];
  };
}

function stripDangerousKeys<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((v) => stripDangerousKeys(v)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = stripDangerousKeys(v);
    }
    return out as T;
  }
  return input;
}

function computeChecksum(data: OverWatchBackupSnapshot['data']): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function redactPluginSecrets(
  states: Record<string, Record<string, unknown>>
): Record<string, Record<string, unknown>> {
  const cloned = JSON.parse(JSON.stringify(states)) as Record<string, Record<string, unknown>>;
  const asl = cloned.allstarlink3;
  if (asl && Array.isArray(asl.nodes)) {
    asl.nodes = asl.nodes.map((node) => {
      if (node && typeof node === 'object') {
        const copy = { ...(node as Record<string, unknown>) };
        delete copy.registrationPassword;
        return copy;
      }
      return node;
    });
  }
  return cloned;
}

export function exportSnapshot(): OverWatchBackupSnapshot {
  const state = store.get();
  const data: OverWatchBackupSnapshot['data'] = {
    station: state.station,
    systemdPolicy: state.systemdPolicy,
    portPools: state.portPools,
    portLeases: state.portLeases,
    plugins: state.plugins,
    pluginStates: redactPluginSecrets(pluginRegistry.exportAllPluginStates()),
    instances: state.instances,
    jobs: state.jobs,
  };

  return {
    format: 'overwatch-core-snapshot',
    schemaVersion: state.schemaVersion,
    exportedAt: new Date().toISOString(),
    checksumSha256: computeChecksum(data),
    data,
  };
}

export async function importSnapshot(raw: unknown): Promise<{
  restoredPools: number;
  restoredLeases: number;
  restoredPlugins: number;
  restoredJobs: number;
}> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Snapshot payload must be a JSON object.');
  }
  const clean = stripDangerousKeys(raw as Partial<OverWatchBackupSnapshot>);
  if (clean.format !== 'overwatch-core-snapshot' || !clean.data) {
    throw new Error('Invalid snapshot format: expected format "overwatch-core-snapshot".');
  }

  const expectedChecksum = computeChecksum(clean.data);
  if (clean.checksumSha256 && clean.checksumSha256 !== expectedChecksum) {
    throw new Error('Snapshot integrity check failed (SHA-256 checksum mismatch).');
  }

  const d = clean.data;
  if (!d.station || typeof d.station.callsign !== 'string' || !/^\d{7}$/.test(d.station.dmrId || '')) {
    throw new Error('Snapshot station identity is invalid (callsign or 7-digit DMR ID missing).');
  }
  if (!Array.isArray(d.portPools) || !Array.isArray(d.portLeases)) {
    throw new Error('Snapshot portPools and portLeases must be arrays.');
  }
  for (const lease of d.portLeases) {
    if (!Number.isInteger(lease.port) || lease.port < 1 || lease.port > 65535) {
      throw new Error(`Invalid port lease number in snapshot: ${String(lease.port)}`);
    }
  }

  const current = store.get();
  // Preserve existing ASL3 node registration passwords if snapshot omitted them
  const existingPasswords = new Map<string, string>();
  const existingStates = pluginRegistry.exportAllPluginStates();
  const existingAslNodes = (
    existingStates.allstarlink3 as
      | { nodes?: Array<{ nodeNumber?: string; registrationPassword?: string }> }
      | undefined
  )?.nodes;
  if (Array.isArray(existingAslNodes)) {
    for (const n of existingAslNodes) {
      if (n.nodeNumber && n.registrationPassword) {
        existingPasswords.set(n.nodeNumber, n.registrationPassword);
      }
    }
  }

  const nextState: OverWatchPersistedState = {
    ...current,
    // Never overwrite existing admin auth credentials from a backup file
    auth: current.auth,
    station: d.station,
    systemdPolicy: d.systemdPolicy || current.systemdPolicy,
    portPools: d.portPools,
    portLeases: d.portLeases,
    plugins: d.plugins || current.plugins,
    instances: d.instances || {},
    jobs: d.jobs || {},
    lastHeard: current.lastHeard,
  };

  store.replaceState(nextState);

  if (d.pluginStates && typeof d.pluginStates === 'object') {
    const importedStates = JSON.parse(JSON.stringify(d.pluginStates)) as Record<string, Record<string, unknown>>;
    const aslState = importedStates.allstarlink3;
    if (aslState && Array.isArray(aslState.nodes)) {
      aslState.nodes = aslState.nodes.map((node) => {
        if (node && typeof node === 'object') {
          const entry = node as Record<string, unknown>;
          const nodeNum = typeof entry.nodeNumber === 'string' ? entry.nodeNumber : '';
          if (!entry.registrationPassword && nodeNum && existingPasswords.has(nodeNum)) {
            entry.registrationPassword = existingPasswords.get(nodeNum);
          }
          return entry;
        }
        return node;
      });
    }
    pluginRegistry.importAllPluginStates(importedStates);
  }

  await pluginRegistry.resyncAfterRestore();

  eventBus.emit('system:restored', {
    restoredAt: new Date().toISOString(),
    station: nextState.station,
  });

  return {
    restoredPools: nextState.portPools.length,
    restoredLeases: nextState.portLeases.length,
    restoredPlugins: Object.values(nextState.plugins).filter((p) => p.installed).length,
    restoredJobs: Object.keys(nextState.jobs).length,
  };
}
