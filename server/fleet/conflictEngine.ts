import type { ConflictAlert, NodeBeacon } from './types.ts';

/**
 * Standard external/gateway radio ports that commonly collide on a shared
 * LAN router NAT / port-forwarding table when two hosts bind the same port.
 */
const LAN_GATEWAY_PORTS: Record<number, string> = {
  4569: 'AllStarLink IAX2',
  4570: 'AllStarLink IAX2 Alt',
  5060: 'SIP Signaling',
  20001: 'D-Star ircDDB / Ref',
  30001: 'D-Star DCS/XRF',
  41000: 'P25 Gateway',
  41400: 'NXDN Gateway',
  42000: 'YSF Gateway',
  5198: 'EchoLink UDP',
  5199: 'EchoLink UDP Control',
  62030: 'DMR BrandMeister / MMDVM',
  62031: 'DMR Master / TGIF',
};

const RF_PROXIMITY_THRESHOLD_MHZ = 0.025; // ±25 kHz

function nodeDisplayLabel(node: NodeBeacon): string {
  const idPart = node.nodeId ? `Node ${node.nodeId}` : node.hostname;
  return `${idPart} (${node.callsign}@${node.hostname})`;
}

function normalizeToneOrCc(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

function extractBaseDmrId(raw: string | null | undefined): { base: string; hasSsid: boolean } | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 7) {
    return { base: digits, hasSsid: false };
  }
  if (digits.length >= 8 && digits.length <= 9) {
    return { base: digits.slice(0, 7), hasSsid: true };
  }
  return null;
}

function isAslNodeNumber(node: NodeBeacon): boolean {
  const numeric = /^\d{4,6}$/.test(node.nodeId.trim());
  if (!numeric) return false;
  return (
    node.software.some((s) => /asl|allstar|asterisk|overwatch/i.test(s)) ||
    node.activeModes.some((m) => /asl/i.test(m))
  );
}

/**
 * Runs real-time collision and conflict detection across all active fleet beacons.
 * Detects:
 * 1. Host/Container Port Collision (Critical)
 * 2. LAN Gateway Port Overlap (Warning)
 * 3. RF Frequency Proximity ±25 kHz / Co-Channel Tone/CC Collision (Critical / Warning)
 * 4. Duplicate AllStarLink Node ID or Duplicate DMR ID without distinct SSIDs (Warning)
 */
export function detectFleetConflicts(nodes: NodeBeacon[]): ConflictAlert[] {
  const alerts: ConflictAlert[] = [];
  const seenKeys = new Set<string>();

  const pushAlert = (alert: ConflictAlert) => {
    if (seenKeys.has(alert.id)) return;
    seenKeys.add(alert.id);
    alerts.push(alert);
  };

  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const pairKey = [a.instanceId, b.instanceId].sort().join('__');

      // ------------------------------------------------------------------
      // 1. Host / Container Port Collision (Critical) — Same IP, Same Port
      // ------------------------------------------------------------------
      const sameIp = a.ipAddress.trim() !== '' && a.ipAddress.trim() === b.ipAddress.trim();
      const entriesA = Object.entries(a.ports || {});
      const entriesB = Object.entries(b.ports || {});

      if (sameIp) {
        const portMapA = new Map<number, string>();
        for (const [label, port] of entriesA) {
          if (Number.isInteger(port) && port > 0) portMapA.set(port, label);
        }
        for (const [labelB, port] of entriesB) {
          if (!Number.isInteger(port) || port <= 0) continue;
          const labelA = portMapA.get(port);
          if (labelA !== undefined) {
            pushAlert({
              id: `host-port:${pairKey}:${port}`,
              severity: 'critical',
              kind: 'host-port-collision',
              title: `Host Port ${port} Collision on ${a.ipAddress}`,
              message: `${nodeDisplayLabel(a)} (${labelA}) and ${nodeDisplayLabel(b)} (${labelB}) both bind port ${port} on ${a.ipAddress}.`,
              fixHint: `Change port ${port} on one of these services or containers (e.g., move IAX2 to ${port + 1} or reassign the Docker host port mapping).`,
              involvedInstanceIds: [a.instanceId, b.instanceId],
              involvedLabels: [nodeDisplayLabel(a), nodeDisplayLabel(b)],
              port,
            });
          }
        }
      } else {
        // ------------------------------------------------------------------
        // 2. LAN Gateway Port Overlap (Warning) — Different IPs, Same Gateway Port
        // ------------------------------------------------------------------
        const portsA = new Set(entriesA.map(([, p]) => p).filter((p) => Number.isInteger(p) && p > 0));
        const portsB = new Set(entriesB.map(([, p]) => p).filter((p) => Number.isInteger(p) && p > 0));
        for (const port of portsA) {
          if (!portsB.has(port)) continue;
          const serviceName = LAN_GATEWAY_PORTS[port];
          if (!serviceName) continue;
          pushAlert({
            id: `gateway-port:${pairKey}:${port}`,
            severity: 'warning',
            kind: 'lan-gateway-port-overlap',
            title: `LAN Gateway Port ${port} Overlap (${serviceName})`,
            message: `${nodeDisplayLabel(a)} (${a.ipAddress}) and ${nodeDisplayLabel(b)} (${b.ipAddress}) both advertise ${serviceName} port ${port} on this LAN.`,
            fixHint: `Only one LAN host can receive router NAT port-forwarding for UDP/TCP ${port}. Assign an alternate port (such as ${port + 1}) on one node and update your router forwarding rule.`,
            involvedInstanceIds: [a.instanceId, b.instanceId],
            involvedLabels: [nodeDisplayLabel(a), nodeDisplayLabel(b)],
            port,
          });
        }
      }

      // ------------------------------------------------------------------
      // 3. RF Frequency Proximity (±25 kHz / 0.025 MHz) & Co-Channel Tone/CC
      // ------------------------------------------------------------------
      const freqsA = [a.rf?.rxFreqMhz, a.rf?.txFreqMhz].filter(
        (f): f is number => typeof f === 'number' && Number.isFinite(f) && f > 0
      );
      const freqsB = [b.rf?.rxFreqMhz, b.rf?.txFreqMhz].filter(
        (f): f is number => typeof f === 'number' && Number.isFinite(f) && f > 0
      );

      if (freqsA.length > 0 && freqsB.length > 0) {
        let closestDiff = Infinity;
        let closestFreqA = 0;
        let closestFreqB = 0;
        for (const fa of freqsA) {
          for (const fb of freqsB) {
            const diff = Math.abs(fa - fb);
            if (diff < closestDiff) {
              closestDiff = diff;
              closestFreqA = fa;
              closestFreqB = fb;
            }
          }
        }

        if (closestDiff <= RF_PROXIMITY_THRESHOLD_MHZ + 1e-9) {
          const toneA = normalizeToneOrCc(a.rf?.toneOrCc);
          const toneB = normalizeToneOrCc(b.rf?.toneOrCc);
          const exactSameChannel = closestDiff <= 0.0005;
          const sameToneOrUnprotected = !toneA || !toneB || toneA === toneB;

          const severity = exactSameChannel && sameToneOrUnprotected ? 'critical' : 'warning';
          const deltaKhz = Math.round(closestDiff * 1000 * 10) / 10;

          pushAlert({
            id: `rf-prox:${pairKey}`,
            severity,
            kind: 'rf-frequency-proximity',
            title: exactSameChannel
              ? `Co-Channel RF Collision on ${closestFreqA.toFixed(4)} MHz`
              : `RF Frequency Proximity (${deltaKhz} kHz separation)`,
            message: exactSameChannel
              ? `${nodeDisplayLabel(a)} and ${nodeDisplayLabel(b)} both operate on ${closestFreqA.toFixed(4)} MHz${
                  toneA && toneB && toneA === toneB
                    ? ` with identical Tone/CC (${toneA})`
                    : !toneA || !toneB
                    ? ' without distinct PL Tone / Color Code isolation'
                    : ` (${toneA} vs ${toneB})`
                }.`
              : `${nodeDisplayLabel(a)} (${closestFreqA.toFixed(4)} MHz) and ${nodeDisplayLabel(b)} (${closestFreqB.toFixed(4)} MHz) are within ${deltaKhz} kHz (±25 kHz guard band), risking receiver desense or adjacent-channel interference.`,
            fixHint: exactSameChannel
              ? `Retune one hotspot/radio by at least 25–50 kHz and configure a distinct DMR Color Code or CTCSS PL tone.`
              : `Separate simplex/duplex RF frequencies by at least 50 kHz (0.050 MHz) and keep antennas physically separated.`,
            involvedInstanceIds: [a.instanceId, b.instanceId],
            involvedLabels: [nodeDisplayLabel(a), nodeDisplayLabel(b)],
            frequencyMhz: closestFreqA,
          });
        }
      }

      // ------------------------------------------------------------------
      // 4. Duplicate Node ID / Bridge Loop (Warning)
      // ------------------------------------------------------------------
      if (isAslNodeNumber(a) && isAslNodeNumber(b) && a.nodeId.trim() === b.nodeId.trim()) {
        pushAlert({
          id: `dup-asl:${pairKey}:${a.nodeId.trim()}`,
          severity: 'warning',
          kind: 'duplicate-node-id',
          title: `Duplicate AllStarLink Node ${a.nodeId.trim()}`,
          message: `${nodeDisplayLabel(a)} and ${nodeDisplayLabel(b)} are both advertising AllStarLink node ${a.nodeId.trim()}, which causes registration flapping or audio bridge loops.`,
          fixHint: `Verify only one active host registers node ${a.nodeId.trim()} (or change one instance to a distinct private node number such as 1998/1999).`,
          involvedInstanceIds: [a.instanceId, b.instanceId],
          involvedLabels: [nodeDisplayLabel(a), nodeDisplayLabel(b)],
        });
      }

      const dmrA = extractBaseDmrId(a.dmrId);
      const dmrB = extractBaseDmrId(b.dmrId);
      if (dmrA && dmrB && dmrA.base === dmrB.base) {
        const rawA = (a.dmrId || '').replace(/\D/g, '');
        const rawB = (b.dmrId || '').replace(/\D/g, '');
        if (rawA === rawB) {
          pushAlert({
            id: `dup-dmr:${pairKey}:${rawA}`,
            severity: 'warning',
            kind: 'duplicate-node-id',
            title: `Duplicate DMR ID ${rawA} Without Distinct SSID`,
            message: `${nodeDisplayLabel(a)} and ${nodeDisplayLabel(b)} both use DMR ID ${rawA} with no distinct 2-digit SSID suffix.`,
            fixHint: `Append unique 2-digit SSIDs to each hotspot/bridge (e.g. ${dmrA.base}01 and ${dmrA.base}02) in MMDVM.ini / Analog_Bridge.ini to prevent BrandMeister disconnect loops.`,
            involvedInstanceIds: [a.instanceId, b.instanceId],
            involvedLabels: [nodeDisplayLabel(a), nodeDisplayLabel(b)],
          });
        }
      }
    }
  }

  return alerts.sort((x, y) => {
    if (x.severity !== y.severity) return x.severity === 'critical' ? -1 : 1;
    return x.id.localeCompare(y.id);
  });
}
