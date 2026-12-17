import fs from 'fs';
import http from 'http';
import path from 'path';
import type {
  ConfigSourceStatus,
  DockerContainerBeaconSource,
  RfConfig,
  ScrapedHostConfig,
} from './types.ts';

const ASTERISK_RPT_PATH = '/etc/asterisk/rpt.conf';
const ASTERISK_RPT_D_DIR = '/etc/asterisk/rpt.d';
const ASTERISK_IAX_PATH = '/etc/asterisk/iax.conf';
const MMDVM_INI_PATH = '/etc/MMDVM.ini';
const ANALOG_BRIDGE_INI_PATH = '/opt/Analog_Bridge/Analog_Bridge.ini';
const DOCKER_SOCKET_PATH = '/var/run/docker.sock';

export interface ParsedAsteriskData {
  found: boolean;
  nodes: string[];
  iaxBindPort: number | null;
  usrpPorts: Record<string, number>;
  hasSimpleUsb: boolean;
  callsignHint: string | null;
}

export interface ParsedMmdvmData {
  found: boolean;
  callsign: string | null;
  dmrId: string | null;
  rxFreqMhz: number | null;
  txFreqMhz: number | null;
  colorCode: string | null;
  activeModes: string[];
}

export interface ParsedAnalogBridgeData {
  found: boolean;
  ports: Record<string, number>;
}

export interface FallbackStationHint {
  callsign?: string;
  dmrId?: string;
  aslNodes?: { nodeNumber: string; usrpPort?: number; channelDriver?: string }[];
  portLeases?: { label: string; port: number; protocol: string; ownerPlugin: string }[];
  webPort?: number;
}

async function readTextIfPresent(filePath: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function stripInlineComment(line: string): string {
  const semiIdx = line.indexOf(';');
  const hashIdx = line.indexOf('#');
  let end = line.length;
  if (semiIdx !== -1 && semiIdx < end) end = semiIdx;
  if (hashIdx !== -1 && hashIdx < end) end = hashIdx;
  return line.slice(0, end).trim();
}

function parsePortNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function hzToMhz(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  if (!Number.isFinite(val) || val <= 0) return null;
  // MMDVM.ini stores frequencies in Hz (e.g. 438800000); handle MHz if already < 10000
  const mhz = val > 10000 ? val / 1_000_000 : val;
  if (mhz < 1 || mhz > 10000) return null;
  return Math.round(mhz * 100000) / 100000;
}

/**
 * Pure parser for Asterisk rpt.conf (+ rpt.d/*.conf) & iax.conf text.
 */
export function parseAsteriskConfigTexts(rptTexts: string[], iaxText: string | null): ParsedAsteriskData {
  const nodes = new Set<string>();
  const usrpPorts: Record<string, number> = {};
  let hasSimpleUsb = false;
  let callsignHint: string | null = null;
  let iaxBindPort: number | null = null;

  for (const text of rptTexts) {
    let currentStanza = '';
    for (const rawLine of text.split(/\r?\n/)) {
      const line = stripInlineComment(rawLine);
      if (!line) continue;

      const stanzaMatch = line.match(/^\[([A-Za-z0-9_-]{1,40})\]/);
      if (stanzaMatch) {
        currentStanza = stanzaMatch[1];
        if (/^\d{4,7}$/.test(currentStanza)) {
          nodes.add(currentStanza);
        }
        continue;
      }

      const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=>?\s*(.+)$/);
      if (!kvMatch) continue;
      const key = kvMatch[1].trim().toLowerCase();
      const val = kvMatch[2].trim();

      if (key === 'rxchannel') {
        // USRP/127.0.0.1:34001:32001 -> txPort=34001, rxPort=32001
        const usrpMatch = val.match(/^USRP\/[^:\s]+:(\d{2,5}):(\d{2,5})/i);
        if (usrpMatch) {
          const txP = parsePortNumber(usrpMatch[1]);
          const rxP = parsePortNumber(usrpMatch[2]);
          const prefix = /^\d{4,7}$/.test(currentStanza) ? `asl_${currentStanza}_` : 'asl_';
          if (txP) usrpPorts[`${prefix}usrp_tx`] = txP;
          if (rxP) usrpPorts[`${prefix}usrp_rx`] = rxP;
        } else if (/^SimpleUSB\//i.test(val)) {
          hasSimpleUsb = true;
        }
      } else if (key === 'idrecording' && !callsignHint) {
        const cwMatch = val.match(/\|i([A-Z0-9]{3,10})/i);
        if (cwMatch) {
          callsignHint = cwMatch[1].toUpperCase();
        }
      }
    }
  }

  if (iaxText) {
    let inGeneral = false;
    for (const rawLine of iaxText.split(/\r?\n/)) {
      const line = stripInlineComment(rawLine);
      if (!line) continue;
      const stanzaMatch = line.match(/^\[([A-Za-z0-9_-]{1,40})\]/);
      if (stanzaMatch) {
        inGeneral = stanzaMatch[1].toLowerCase() === 'general';
        continue;
      }
      const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=>?\s*(.+)$/);
      if (!kvMatch) continue;
      const key = kvMatch[1].trim().toLowerCase();
      const val = kvMatch[2].trim();
      if (key === 'bindport' && (inGeneral || iaxBindPort === null)) {
        const parsed = parsePortNumber(val);
        if (parsed) iaxBindPort = parsed;
      }
    }
  }

  const found = rptTexts.length > 0 || iaxText !== null;
  if (found && iaxBindPort === null && nodes.size > 0) {
    iaxBindPort = 4569;
  }

  return {
    found,
    nodes: Array.from(nodes).sort(),
    iaxBindPort,
    usrpPorts,
    hasSimpleUsb,
    callsignHint,
  };
}

/**
 * Pure parser for /etc/MMDVM.ini.
 */
export function parseMmdvmIniText(text: string | null): ParsedMmdvmData {
  if (!text) {
    return {
      found: false,
      callsign: null,
      dmrId: null,
      rxFreqMhz: null,
      txFreqMhz: null,
      colorCode: null,
      activeModes: [],
    };
  }

  let section = '';
  let callsign: string | null = null;
  let dmrId: string | null = null;
  let rxFreqMhz: number | null = null;
  let txFreqMhz: number | null = null;
  let colorCode: string | null = null;
  const activeModes = new Set<string>();

  const modeSectionMap: Record<string, string> = {
    dmr: 'DMR',
    'system fusion': 'YSF',
    p25: 'P25',
    nxdn: 'NXDN',
    'd-star': 'D-Star',
    fm: 'FM',
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine);
    if (!line) continue;

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1].trim().toLowerCase();
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = line.slice(eqIdx + 1).trim();

    if (section === 'general') {
      if (key === 'callsign' && val) callsign = val.toUpperCase().slice(0, 12);
      if (key === 'id' && /^\d{4,10}$/.test(val)) dmrId = val;
    } else if (section === 'info') {
      if (key === 'rxfrequency') rxFreqMhz = hzToMhz(val);
      if (key === 'txfrequency') txFreqMhz = hzToMhz(val);
    } else if (section === 'dmr') {
      if (key === 'enable' && val === '1') activeModes.add('DMR');
      if (key === 'colorcode' && /^\d{1,2}$/.test(val)) colorCode = `CC${val}`;
    } else if (section in modeSectionMap) {
      if (key === 'enable' && val === '1') {
        activeModes.add(modeSectionMap[section]);
      }
    }
  }

  return {
    found: true,
    callsign,
    dmrId,
    rxFreqMhz,
    txFreqMhz,
    colorCode,
    activeModes: Array.from(activeModes),
  };
}

/**
 * Pure parser for /opt/Analog_Bridge/Analog_Bridge.ini.
 */
export function parseAnalogBridgeIniText(text: string | null): ParsedAnalogBridgeData {
  if (!text) {
    return { found: false, ports: {} };
  }

  let section = '';
  const ports: Record<string, number> = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine);
    if (!line) continue;

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1].trim().toLowerCase();
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = line.slice(eqIdx + 1).trim();
    const port = parsePortNumber(val);
    if (!port) continue;

    if (key === 'txport') {
      const label = section === 'usrp' ? 'ab_usrp_tx' : section === 'ambe_audio' ? 'ab_tlv_tx' : 'ab_txPort';
      ports[label] = port;
    } else if (key === 'rxport') {
      const label = section === 'usrp' ? 'ab_usrp_rx' : section === 'ambe_audio' ? 'ab_tlv_rx' : 'ab_rxPort';
      ports[label] = port;
    } else if (key === 'usrpport') {
      ports.ab_usrpPort = port;
    } else if (key === 'tlvport') {
      ports.ab_tlvPort = port;
    }
  }

  return { found: true, ports };
}

interface RawDockerContainer {
  Id?: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Ports?: { PrivatePort?: number; PublicPort?: number; Type?: string }[];
  Labels?: Record<string, string>;
}

const RADIO_CONTAINER_HINT_REGEX =
  /(dockstar|allstar|asl3?|asterisk|mmdvm|dvswitch|analog[_-]?bridge|md380|ysf|p25|nxdn|dstar|xlx|svxlink|ham|radio)/i;

/**
 * Safely queries the local Docker daemon via Unix domain socket (read-only GET /containers/json).
 * Gracefully returns [] if /var/run/docker.sock is absent or inaccessible.
 */
export async function inspectDockerContainers(
  hostIp: string
): Promise<{ available: boolean; containers: DockerContainerBeaconSource[]; detail: string }> {
  try {
    await fs.promises.access(DOCKER_SOCKET_PATH, fs.constants.R_OK);
  } catch {
    return {
      available: false,
      containers: [],
      detail: 'Docker socket not present or not readable',
    };
  }

  const rawList = await new Promise<RawDockerContainer[] | null>((resolve) => {
    const req = http.request(
      {
        socketPath: DOCKER_SOCKET_PATH,
        path: '/containers/json',
        method: 'GET',
        timeout: 1500,
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 1024 * 1024) {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as unknown;
            resolve(Array.isArray(parsed) ? (parsed as RawDockerContainer[]) : []);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });

  if (!rawList) {
    return {
      available: false,
      containers: [],
      detail: 'Docker socket did not return container inventory',
    };
  }

  const results: DockerContainerBeaconSource[] = [];
  for (const c of rawList) {
    if (c.State && c.State.toLowerCase() !== 'running') continue;
    const rawName = (c.Names?.[0] || c.Id?.slice(0, 12) || 'container').replace(/^\//, '');
    const image = String(c.Image || '');
    const labels = c.Labels || {};
    const hasRadioLabel = Object.keys(labels).some((k) => k.startsWith('com.radio.'));
    if (!hasRadioLabel && !RADIO_CONTAINER_HINT_REGEX.test(`${rawName} ${image}`)) {
      continue;
    }

    const ports: Record<string, number> = {};
    let httpPortCandidate: number | null = null;
    for (const p of c.Ports || []) {
      const exposed = p.PublicPort || p.PrivatePort;
      if (!exposed || exposed < 1 || exposed > 65535) continue;
      const proto = (p.Type || 'tcp').toLowerCase();
      const labelKey = `docker_${p.PrivatePort || exposed}_${proto}`;
      ports[labelKey] = exposed;
      if (proto === 'tcp' && (exposed === 80 || exposed === 3000 || exposed === 3099 || exposed === 8080 || exposed === 8081)) {
        httpPortCandidate = exposed;
      }
    }

    const softwareSet = new Set<string>(['DockStar']);
    if (labels['com.radio.software']) {
      for (const s of labels['com.radio.software'].split(',')) {
        const clean = s.trim();
        if (clean) softwareSet.add(clean.slice(0, 28));
      }
    } else {
      if (/asl|allstar|asterisk/i.test(`${rawName} ${image}`)) softwareSet.add('ASL3');
      if (/mmdvm/i.test(`${rawName} ${image}`)) softwareSet.add('MMDVMHost');
      if (/dvswitch|analog/i.test(`${rawName} ${image}`)) softwareSet.add('DVSwitch');
    }

    const modes = labels['com.radio.modes']
      ? labels['com.radio.modes']
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];
    if (modes.length === 0 && softwareSet.has('ASL3')) modes.push('ASL3');
    if (modes.length === 0 && softwareSet.has('MMDVMHost')) modes.push('DMR');

    const rxFreqMhz = hzToMhz(labels['com.radio.rx_mhz'] || labels['com.radio.rx_freq']);
    const txFreqMhz = hzToMhz(labels['com.radio.tx_mhz'] || labels['com.radio.tx_freq']);
    const toneOrCc = labels['com.radio.tone'] || labels['com.radio.cc'] || null;

    const webUiUrl =
      labels['com.radio.web_url'] ||
      (httpPortCandidate ? `http://${hostIp}:${httpPortCandidate}` : `http://${hostIp}:3099`);

    results.push({
      containerId: String(c.Id || rawName).slice(0, 12),
      containerName: rawName.slice(0, 48),
      image: image.slice(0, 80),
      callsign: (labels['com.radio.callsign'] || rawName).toUpperCase().slice(0, 16),
      nodeId: (labels['com.radio.node_id'] || rawName).slice(0, 24),
      dmrId: labels['com.radio.dmr_id'] ? labels['com.radio.dmr_id'].trim().slice(0, 12) : null,
      software: Array.from(softwareSet),
      rf: { rxFreqMhz, txFreqMhz, toneOrCc },
      activeModes: modes,
      ports,
      webUiUrl,
      siteNote: labels['com.radio.site_note']?.slice(0, 120),
    });
  }

  return {
    available: true,
    containers: results,
    detail: `Docker daemon reachable (${results.length} radio container${results.length === 1 ? '' : 's'} detected)`,
  };
}

/**
 * Non-blocking host scraper inspecting standard Linux amateur radio paths
 * plus Docker/DockStar containers and OverWatch Core fallback state.
 */
export async function scrapeHostRadioConfig(
  hostIp: string,
  fallback?: FallbackStationHint
): Promise<ScrapedHostConfig> {
  // 1. Read Asterisk rpt.conf, rpt.d/*.conf, and iax.conf
  const rptTexts: string[] = [];
  const mainRpt = await readTextIfPresent(ASTERISK_RPT_PATH);
  if (mainRpt !== null) rptTexts.push(mainRpt);

  try {
    const rptDirEntries = await fs.promises.readdir(ASTERISK_RPT_D_DIR);
    for (const file of rptDirEntries.sort()) {
      if (!file.endsWith('.conf')) continue;
      const content = await readTextIfPresent(path.join(ASTERISK_RPT_D_DIR, file));
      if (content !== null) rptTexts.push(content);
    }
  } catch {
    // /etc/asterisk/rpt.d absent — ignore gracefully
  }

  const [iaxText, mmdvmText, analogBridgeText, dockerScan] = await Promise.all([
    readTextIfPresent(ASTERISK_IAX_PATH),
    readTextIfPresent(MMDVM_INI_PATH),
    readTextIfPresent(ANALOG_BRIDGE_INI_PATH),
    inspectDockerContainers(hostIp),
  ]);

  const asl = parseAsteriskConfigTexts(rptTexts, iaxText);
  const mmdvm = parseMmdvmIniText(mmdvmText);
  const ab = parseAnalogBridgeIniText(analogBridgeText);

  const software = new Set<string>();
  const activeModes = new Set<string>();
  const ports: Record<string, number> = {};

  if (asl.found) {
    software.add('ASL3');
    activeModes.add('ASL3');
    if (asl.hasSimpleUsb) activeModes.add('FM');
    if (asl.iaxBindPort) ports.iax2 = asl.iaxBindPort;
    Object.assign(ports, asl.usrpPorts);
  }

  if (mmdvm.found) {
    software.add('MMDVMHost');
    for (const m of mmdvm.activeModes) activeModes.add(m);
  }

  if (ab.found) {
    software.add('DVSwitch');
    Object.assign(ports, ab.ports);
  }

  // Enrich with OverWatch Core configured station/ASL3/PortBroker state when present
  if (fallback) {
    if (fallback.aslNodes && fallback.aslNodes.length > 0 && !asl.found) {
      software.add('ASL3');
      activeModes.add('ASL3');
      if (fallback.aslNodes.some((n) => n.channelDriver === 'SimpleUSB')) {
        activeModes.add('FM');
      }
      if (!ports.iax2) ports.iax2 = 4569;
      for (const node of fallback.aslNodes) {
        if (node.usrpPort && node.usrpPort > 0) {
          ports[`asl_${node.nodeNumber}_usrp`] = node.usrpPort;
        }
      }
    }
    if (fallback.portLeases) {
      for (const lease of fallback.portLeases) {
        const key = lease.label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_|_$/g, '')
          .slice(0, 28);
        if (key && !(key in ports)) {
          ports[key] = lease.port;
        }
      }
    }
  }

  if (software.size === 0) {
    software.add('OverWatch');
  }
  if (activeModes.size === 0) {
    activeModes.add('ASL3');
  }

  const callsign = (
    mmdvm.callsign ||
    asl.callsignHint ||
    fallback?.callsign ||
    'N0CALL'
  )
    .trim()
    .toUpperCase();

  const nodeId =
    asl.nodes[0] ||
    fallback?.aslNodes?.[0]?.nodeNumber ||
    mmdvm.dmrId ||
    fallback?.dmrId ||
    '1999';

  const dmrId = mmdvm.dmrId || fallback?.dmrId || null;

  const rf: RfConfig = {
    rxFreqMhz: mmdvm.rxFreqMhz,
    txFreqMhz: mmdvm.txFreqMhz,
    toneOrCc: mmdvm.colorCode,
  };

  const sources: ConfigSourceStatus[] = [
    {
      path: '/etc/asterisk/rpt.conf + iax.conf',
      label: 'AllStarLink 3 (Asterisk)',
      found: asl.found,
      detail: asl.found
        ? `Nodes: ${asl.nodes.join(', ') || 'none'} · IAX2 ${asl.iaxBindPort ?? 'n/a'}`
        : fallback?.aslNodes?.length
        ? `Host files absent; using OverWatch ASL3 state (${fallback.aslNodes.map((n) => n.nodeNumber).join(', ')})`
        : 'Not found on host',
    },
    {
      path: MMDVM_INI_PATH,
      label: 'MMDVMHost',
      found: mmdvm.found,
      detail: mmdvm.found
        ? `${mmdvm.callsign || 'N/A'} · Modes: ${mmdvm.activeModes.join(', ') || 'none'}`
        : 'Not found on host',
    },
    {
      path: ANALOG_BRIDGE_INI_PATH,
      label: 'DVSwitch Analog_Bridge',
      found: ab.found,
      detail: ab.found
        ? `Ports: ${Object.entries(ab.ports)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ') || 'none'}`
        : 'Not found on host',
    },
    {
      path: DOCKER_SOCKET_PATH,
      label: 'DockStar / Docker',
      found: dockerScan.available,
      detail: dockerScan.detail,
    },
  ];

  return {
    callsign,
    nodeId,
    dmrId,
    software: Array.from(software),
    rf,
    activeModes: Array.from(activeModes),
    ports,
    sources,
    containers: dockerScan.containers,
  };
}
