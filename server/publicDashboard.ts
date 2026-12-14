import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { store } from './store.ts';
import type { Asl3LinkedNode, Asl3NodeEntry } from './plugins/allstarlink3.ts';
import { SA818_CTCSS_TABLE, type Sa818RadioProfile } from './plugins/sa818.ts';

const execFileAsync = promisify(execFile);

const ALLOWLISTED_ASTDB_PATHS = [
  '/var/lib/asterisk/astdb.txt',
  '/etc/asterisk/astdb.txt',
  '/usr/share/asterisk/astdb.txt',
  '/var/www/html/allmon3/astdb.txt',
] as const;

const ALLOWLISTED_EXTNODES_PATHS = [
  '/var/lib/asterisk/rpt_extnodes',
  '/etc/asterisk/rpt_extnodes',
] as const;

const HOST_RPT_CONF_PATH = '/etc/asterisk/rpt.conf';
const HOST_RPT_D_DIR = '/etc/asterisk/rpt.d';

export interface NodelistRecord {
  nodeNumber: string;
  callsign: string | null;
  frequency: string | null;
  description: string | null;
  location: string | null;
  source: 'astdb' | 'rpt_extnodes';
}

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

interface ParsedLstatEntry {
  nodeNumber: string;
  direction: 'IN' | 'OUT' | null;
  connectedDuration: string | null;
  connectState: string | null;
}

interface ParsedRptNodeEntry {
  nodeNumber: string;
  mode: 'transceive' | 'monitor' | 'connecting';
}

interface ParsedRptStats {
  rxActive: boolean;
  txActive: boolean;
  uptime: string | null;
}

// ============================================================================
// Pure Parsers (Asterisk CLI & ASL3 Nodelist Databases)
// ============================================================================

function classifyNodeType(nodeNumber: string): 'public' | 'private' {
  const num = Number.parseInt(nodeNumber, 10);
  if (num >= 1001 && num <= 1999) return 'private';
  return 'public';
}

/**
 * Splits an astdb.txt info field (column 2) into an optional frequency/tone string
 * and human description when frequency patterns (e.g. "146.940- PL 103.5", "446.0250 MHz") appear.
 */
export function splitFrequencyAndDescription(rawInfo: string): {
  frequency: string | null;
  description: string | null;
} {
  const cleaned = rawInfo.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { frequency: null, description: null };

  // Detect amateur radio frequency patterns (e.g., 146.520, 444.500+ PL 100.0, 224.820-, 52.525 MHz)
  const hasFreq = /\b(?:[2-9]\d|[1-9]\d{2,3})\.\d{2,4}(?:\s*(?:MHz|kHz))?(?:\s*[+-](?:\d+(?:\.\d+)?)?)?/i.test(
    cleaned
  );
  if (!hasFreq) {
    return { frequency: null, description: cleaned };
  }

  // Check if info is primarily frequency/tone (short) or frequency + extra description separated by comma/dash/slash
  const freqToneMatch = cleaned.match(
    /^((?:[2-9]\d|[1-9]\d{2,3})\.\d{2,4}(?:\s*(?:MHz|kHz))?(?:\s*[+-](?:\s*\d+(?:\.\d+)?)?)?(?:\s*(?:PL|CTCSS|DCS|Tone|T|CSQ)?\s*(?:\d{2,3}\.\d|D\d{3}[NI]?|None|CSQ))?)(?:\s*[,/-]\s*(.+))?$/i
  );
  if (freqToneMatch) {
    const freqPart = freqToneMatch[1].trim();
    const rest = freqToneMatch[2]?.trim() || null;
    return {
      frequency: freqPart,
      description: rest,
    };
  }

  // Fallback: extract matched frequency token while keeping full string as description
  const token = cleaned.match(
    /\b(?:[2-9]\d|[1-9]\d{2,3})\.\d{2,4}(?:\s*(?:MHz|kHz))?(?:\s*[+-])?(?:\s*(?:PL|CTCSS|DCS|Tone)\s*\d{2,3}(?:\.\d)?)?/i
  );
  return {
    frequency: token ? token[0].trim() : null,
    description: cleaned,
  };
}

/**
 * Parses AllStarLink astdb.txt lines:
 *   <node>|<callsign>|<freq_or_desc>|<location>
 */
export function parseAstDbText(content: string): Map<string, NodelistRecord> {
  const map = new Map<string, NodelistRecord>();
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const parts = line.split('|');
    if (parts.length < 2) continue;

    const nodeNumber = parts[0].trim();
    if (!/^\d{4,7}$/.test(nodeNumber)) continue;

    const callsign = parts[1]?.trim() || null;
    const rawInfo = parts[2]?.trim() || '';
    const location = parts[3]?.trim() || null;
    const { frequency, description } = splitFrequencyAndDescription(rawInfo);

    map.set(nodeNumber, {
      nodeNumber,
      callsign: callsign ? callsign.slice(0, 32) : null,
      frequency: frequency ? frequency.slice(0, 64) : null,
      description: description ? description.slice(0, 120) : null,
      location: location ? location.slice(0, 120) : null,
      source: 'astdb',
    });
  }

  return map;
}

/**
 * Parses /var/lib/asterisk/rpt_extnodes lines produced by asl3-update-nodelist.
 * Strips IP/IAX routing addresses (never exposes peer IPs) and captures optional inline comments
 * or presence in the official public nodelist.
 */
export function parseRptExtnodesText(content: string): {
  records: Map<string, NodelistRecord>;
  generatedAtHint: string | null;
} {
  const records = new Map<string, NodelistRecord>();
  let generatedAtHint: string | null = null;
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith(';')) {
      if (!generatedAtHint && /(?:generated|updated|date)/i.test(line)) {
        generatedAtHint = line.replace(/^;+\s*/, '').slice(0, 80);
      }
      continue;
    }

    // Standard entry: 55553=radio@1.2.3.4:4569/55553,1.2.3.4  (; optional comment)
    const match = line.match(/^(\d{4,7})\s*=\s*[^;]+(?:;\s*(.*))?$/);
    if (!match) continue;

    const nodeNumber = match[1];
    const comment = (match[2] || '').trim();
    let callsign: string | null = null;
    let frequency: string | null = null;
    let description: string | null = null;
    let location: string | null = null;

    if (comment.includes('|')) {
      const parts = comment.split('|').map((p) => p.trim());
      callsign = parts[0] || null;
      const split = splitFrequencyAndDescription(parts[1] || '');
      frequency = split.frequency;
      description = split.description;
      location = parts[2] || null;
    } else if (comment) {
      description = comment.slice(0, 120);
    }

    records.set(nodeNumber, {
      nodeNumber,
      callsign: callsign ? callsign.slice(0, 32) : null,
      frequency: frequency ? frequency.slice(0, 64) : null,
      description,
      location: location ? location.slice(0, 120) : null,
      source: 'rpt_extnodes',
    });
  }

  return { records, generatedAtHint };
}

/**
 * Parses `asterisk -rx "rpt lstats <node>"` output while stripping peer IP addresses.
 */
export function parseRptLstatsOutput(output: string): ParsedLstatEntry[] {
  const results: ParsedLstatEntry[] = [];
  const seen = new Set<string>();
  const lines = output.split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(NODE|----|===|No\s+connections|Unable\s+to\s+connect)/i.test(line)) continue;

    // Example: 55553     45.33.12.34:4569    0           OUT        00:14:22            ESTABLISHED
    const cols = line.split(/\s+/);
    if (cols.length < 4) continue;

    const nodeCandidate = cols[0].replace(/^[TRC*]+/i, '');
    if (!/^\d{4,7}$/.test(nodeCandidate) || seen.has(nodeCandidate)) continue;
    seen.add(nodeCandidate);

    let direction: 'IN' | 'OUT' | null = null;
    let connectedDuration: string | null = null;
    let connectState: string | null = null;

    for (let idx = 1; idx < cols.length; idx++) {
      const token = cols[idx].toUpperCase();
      if (token === 'IN' || token === 'OUT') {
        direction = token;
      } else if (/^\d{1,3}:\d{2}:\d{2}$/.test(token)) {
        connectedDuration = cols[idx];
      } else if (
        /^(ESTABLISHED|CONNECTING|CONNECTED|DISCONNECTED|WAIT|KEYED|IDLE)$/i.test(token)
      ) {
        connectState = token;
      }
    }

    results.push({
      nodeNumber: nodeCandidate,
      direction,
      connectedDuration,
      connectState,
    });
  }

  return results;
}

/**
 * Parses `asterisk -rx "rpt nodes <node>"` output, extracting mode flags:
 *   T<node> = transceive, R<node> = monitor (receive-only), C<node> = connecting.
 */
export function parseRptNodesOutput(output: string, localNodeNumber: string): ParsedRptNodeEntry[] {
  const results: ParsedRptNodeEntry[] = [];
  const seen = new Set<string>();
  const lines = output.split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^\*+$/.test(line)) continue;
    if (/^(Connected\s+Nodes|Node\s+\d+|Unable\s+to\s+connect|No\s+nodes)/i.test(line)) continue;

    const tokens = line.split(/[\s,]+/).filter(Boolean);
    for (const token of tokens) {
      const m = token.match(/^([TRC])?(\d{4,7})$/i);
      if (!m) continue;
      const flag = (m[1] || 'T').toUpperCase();
      const nodeNumber = m[2];
      if (nodeNumber === localNodeNumber || seen.has(nodeNumber)) continue;
      seen.add(nodeNumber);

      const mode: 'transceive' | 'monitor' | 'connecting' =
        flag === 'R' ? 'monitor' : flag === 'C' ? 'connecting' : 'transceive';
      results.push({ nodeNumber, mode });
    }
  }

  return results;
}

/**
 * Parses `asterisk -rx "rpt stats <node>"` for live RX/TX carrier and uptime state.
 */
export function parseRptStatsOutput(output: string): ParsedRptStats {
  let rxActive = false;
  let txActive = false;
  let uptime: string | null = null;

  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    const rxMatch = line.match(/Signal\s+on\s+input[^:]*:\s*(YES|NO|1|0)/i);
    if (rxMatch) {
      rxActive = rxMatch[1].toUpperCase() === 'YES' || rxMatch[1] === '1';
    }
    const txMatch = line.match(/Transmitter\s+keyed[^:]*:\s*(YES|NO|1|0)/i);
    if (txMatch) {
      txActive = txMatch[1].toUpperCase() === 'YES' || txMatch[1] === '1';
    }
    const upMatch = line.match(/^Uptime[^:]*:\s*(.+)$/i);
    if (upMatch) {
      uptime = upMatch[1].trim().slice(0, 48);
    }
  }

  return { rxActive, txActive, uptime };
}

/**
 * Parses `asterisk -rx "rpt localnodes"` output into valid 4–7 digit node numbers.
 */
export function parseRptLocalNodesOutput(output: string): string[] {
  const nodes: string[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (/^\d{4,7}$/.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      nodes.push(trimmed);
    }
  }
  return nodes;
}

/**
 * Parses configured numeric node stanzas from /etc/asterisk/rpt.conf and /etc/asterisk/rpt.d/*.conf
 * (read-only fallback when Asterisk CLI is not active).
 */
function parseLocalNodesFromHostRptConf(): { nodeNumber: string; channelDriver: string | null; duplexMode: number | null }[] {
  const filesToRead: string[] = [];
  if (fs.existsSync(HOST_RPT_CONF_PATH)) {
    filesToRead.push(HOST_RPT_CONF_PATH);
  }
  if (fs.existsSync(HOST_RPT_D_DIR)) {
    try {
      const resolvedDir = path.resolve(HOST_RPT_D_DIR);
      for (const name of fs.readdirSync(resolvedDir).sort()) {
        if (!name.endsWith('.conf')) continue;
        const full = path.resolve(resolvedDir, name);
        if (full.startsWith(resolvedDir + path.sep)) {
          filesToRead.push(full);
        }
      }
    } catch {
      // ignore unreadable rpt.d
    }
  }
  if (filesToRead.length === 0) return [];

  const foundMap = new Map<string, { nodeNumber: string; channelDriver: string | null; duplexMode: number | null }>();

  for (const filePath of filesToRead) {
    try {
      const text = fs.readFileSync(filePath, 'utf-8');
      const lines = text.split(/\r?\n/);
      let current: { nodeNumber: string; channelDriver: string | null; duplexMode: number | null; hasRxChannel: boolean } | null = null;

      const flush = () => {
        if (current && current.hasRxChannel) {
          foundMap.set(current.nodeNumber, {
            nodeNumber: current.nodeNumber,
            channelDriver: current.channelDriver,
            duplexMode: current.duplexMode,
          });
        }
        current = null;
      };

      for (const raw of lines) {
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith(';')) continue;
        const headerMatch = trimmed.match(/^\[([a-zA-Z0-9_-]{1,48})\]/);
        if (headerMatch) {
          flush();
          if (/^\d{4,7}$/.test(headerMatch[1])) {
            current = { nodeNumber: headerMatch[1], channelDriver: null, duplexMode: null, hasRxChannel: false };
          }
          continue;
        }
        if (!current) continue;
        const rxMatch = trimmed.match(/^rxchannel\s*=\s*([^;\s]+)/i);
        if (rxMatch) {
          current.hasRxChannel = true;
          const val = rxMatch[1];
          if (/^SimpleUSB\//i.test(val)) current.channelDriver = 'SimpleUSB';
          else if (/^USRP\//i.test(val)) current.channelDriver = 'USRP';
          else if (/^dahdi\//i.test(val)) current.channelDriver = 'DAHDI/pseudo';
          else current.channelDriver = val.split('/')[0].slice(0, 24);
        }
        const dupMatch = trimmed.match(/^duplex\s*=\s*(\d)/i);
        if (dupMatch) {
          current.duplexMode = Number.parseInt(dupMatch[1], 10);
        }
      }
      flush();
    } catch {
      // ignore unreadable file
    }
  }

  return Array.from(foundMap.values());
}

// ============================================================================
// Cached Nodelist Loader (mtime + size invalidation)
// ============================================================================

interface CachedNodelistState {
  fingerprint: string;
  records: Map<string, NodelistRecord>;
  hasRichMetadata: boolean;
  updatedAt: string | null;
}

let nodelistCache: CachedNodelistState = {
  fingerprint: '',
  records: new Map(),
  hasRichMetadata: false,
  updatedAt: null,
};

function loadNodelistDatabase(): {
  records: Map<string, NodelistRecord>;
  available: boolean;
  hasRichMetadata: boolean;
  updatedAt: string | null;
} {
  let astdbPath: string | null = null;
  let astdbStat: fs.Stats | null = null;
  for (const candidate of ALLOWLISTED_ASTDB_PATHS) {
    try {
      if (fs.existsSync(candidate)) {
        astdbStat = fs.statSync(candidate);
        if (astdbStat.isFile() && astdbStat.size > 0) {
          astdbPath = candidate;
          break;
        }
      }
    } catch {
      // ignore unreadable path
    }
  }

  let extPath: string | null = null;
  let extStat: fs.Stats | null = null;
  for (const candidate of ALLOWLISTED_EXTNODES_PATHS) {
    try {
      if (fs.existsSync(candidate)) {
        extStat = fs.statSync(candidate);
        if (extStat.isFile() && extStat.size > 0) {
          extPath = candidate;
          break;
        }
      }
    } catch {
      // ignore unreadable path
    }
  }

  if (!astdbPath && !extPath) {
    return {
      records: new Map(),
      available: false,
      hasRichMetadata: false,
      updatedAt: null,
    };
  }

  const fingerprint = `${astdbPath || ''}:${astdbStat?.mtimeMs || 0}:${astdbStat?.size || 0}|${extPath || ''}:${extStat?.mtimeMs || 0}:${extStat?.size || 0}`;
  if (fingerprint === nodelistCache.fingerprint) {
    return {
      records: nodelistCache.records,
      available: nodelistCache.records.size > 0,
      hasRichMetadata: nodelistCache.hasRichMetadata,
      updatedAt: nodelistCache.updatedAt,
    };
  }

  const merged = new Map<string, NodelistRecord>();
  let hasRichMetadata = false;
  let latestMtimeMs = 0;

  if (extPath && extStat) {
    latestMtimeMs = Math.max(latestMtimeMs, extStat.mtimeMs);
    try {
      const content = fs.readFileSync(extPath, 'utf-8');
      const parsed = parseRptExtnodesText(content);
      for (const [k, v] of parsed.records.entries()) {
        merged.set(k, v);
        if (v.callsign || v.location) hasRichMetadata = true;
      }
    } catch {
      // ignore read failure
    }
  }

  if (astdbPath && astdbStat) {
    latestMtimeMs = Math.max(latestMtimeMs, astdbStat.mtimeMs);
    try {
      const content = fs.readFileSync(astdbPath, 'utf-8');
      const parsed = parseAstDbText(content);
      for (const [k, v] of parsed.entries()) {
        merged.set(k, v);
        if (v.callsign || v.location || v.frequency) hasRichMetadata = true;
      }
    } catch {
      // ignore read failure
    }
  }

  const updatedAt = latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString() : null;
  nodelistCache = {
    fingerprint,
    records: merged,
    hasRichMetadata,
    updatedAt,
  };

  return {
    records: merged,
    available: merged.size > 0,
    hasRichMetadata,
    updatedAt,
  };
}

// ============================================================================
// Safe Fixed-Arg Asterisk CLI Runner
// ============================================================================

function findAsteriskBinary(): string | null {
  const candidates = ['/usr/sbin/asterisk', '/usr/bin/asterisk', '/sbin/asterisk'];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // continue
    }
  }
  return null;
}

async function runAsteriskRx(asteriskBin: string, command: string): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(asteriskBin, ['-rx', command], {
      timeout: 2500,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    const out = `${stdout || ''}\n${stderr || ''}`.trim();
    if (/Unable to connect to remote asterisk/i.test(out) || /No such command/i.test(out)) {
      return { ok: false, output: out };
    }
    return { ok: true, output: out };
  } catch {
    return { ok: false, output: '' };
  }
}

function formatDurationFromIso(iso: string | undefined): string | null {
  if (!iso) return null;
  const started = Date.parse(iso);
  if (!Number.isFinite(started)) return null;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - started) / 1000));
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatSa818FrequencySummary(profile: Sa818RadioProfile): string | null {
  const rx = profile.rxFrequency?.trim();
  const tx = profile.txFrequency?.trim();
  if (!rx) return null;
  const freqStr = tx && tx !== rx ? `${rx}/${tx} MHz` : `${rx} MHz`;

  const decodeCtcss = (code: string | undefined): string | null => {
    if (!code || code === '0000') return null;
    const hit = SA818_CTCSS_TABLE.find((entry) => entry.code === code);
    return hit && hit.hz !== 'None' ? hit.hz : null;
  };

  let toneLabel: string | null = null;
  if (profile.rxToneType === 'ctcss') {
    const hz = decodeCtcss(profile.rxTone);
    if (hz) toneLabel = `PL ${hz}`;
  } else if (profile.rxToneType === 'dcs' && profile.rxTone && profile.rxTone !== '0000') {
    toneLabel = `DCS ${profile.rxTone}`;
  } else if (profile.txToneType === 'ctcss') {
    const hz = decodeCtcss(profile.txTone);
    if (hz) toneLabel = `PL ${hz}`;
  } else if (profile.txToneType === 'dcs' && profile.txTone && profile.txTone !== '0000') {
    toneLabel = `DCS ${profile.txTone}`;
  }

  return toneLabel ? `${freqStr} · ${toneLabel}` : freqStr;
}

// ============================================================================
// Main Public Dashboard Collector (2s cache + in-flight dedupe)
// ============================================================================

const PUBLIC_CACHE_TTL_MS = 2000;
let cachedPayload: PublicAsl3DashboardPayload | null = null;
let cachedAtMs = 0;
let inFlightRefresh: Promise<PublicAsl3DashboardPayload> | null = null;

async function collectFreshPublicAsl3Status(): Promise<PublicAsl3DashboardPayload> {
  const state = store.get();
  const station = state.station;
  const fullCallsign = `${station.callsign}${station.repeaterSuffix || ''}`.trim();
  const stationLocation = [station.locationName, station.state].filter(Boolean).join(', ');
  const stationLocationWithGrid =
    stationLocation && station.gridSquare
      ? `${stationLocation} (${station.gridSquare})`
      : stationLocation || station.gridSquare || null;

  const aslCfg = (state.plugins['allstarlink3']?.config || {}) as {
    activeNodeNumber?: string;
    nodes?: Asl3NodeEntry[];
    linkedNodes?: Asl3LinkedNode[];
  };
  const sa818Cfg = (state.plugins['sa818']?.config || {}) as {
    radios?: Sa818RadioProfile[];
  };

  const configuredNodes: Asl3NodeEntry[] = Array.isArray(aslCfg.nodes) ? aslCfg.nodes : [];
  const configuredMap = new Map<string, Asl3NodeEntry>();
  for (const n of configuredNodes) {
    if (n && typeof n.nodeNumber === 'string' && /^\d{4,7}$/.test(n.nodeNumber)) {
      configuredMap.set(n.nodeNumber, n);
    }
  }

  // Map optional SA818 RF frequency/tone by linkedAslNode for clean public frequency display
  const sa818ByNode = new Map<string, string>();
  if (Array.isArray(sa818Cfg.radios)) {
    for (const radio of sa818Cfg.radios) {
      if (radio?.linkedAslNode && /^\d{4,7}$/.test(radio.linkedAslNode)) {
        const summary = formatSa818FrequencySummary(radio);
        if (summary) sa818ByNode.set(radio.linkedAslNode, summary);
      }
    }
  }

  const nodelist = loadNodelistDatabase();

  // Discover live local nodes from Asterisk if available
  const asteriskBin = findAsteriskBinary();
  let asteriskLive = false;
  let liveLocalNodeNumbers: string[] = [];

  if (asteriskBin) {
    const localRes = await runAsteriskRx(asteriskBin, 'rpt localnodes');
    if (localRes.ok) {
      asteriskLive = true;
      liveLocalNodeNumbers = parseRptLocalNodesOutput(localRes.output);
    }
  }

  // Build unified ordered list of local node numbers: OverWatch configured + Asterisk live + /etc/asterisk/rpt.conf
  const localNodeOrder: string[] = [];
  const seenLocal = new Set<string>();
  const addLocal = (num: string) => {
    if (/^\d{4,7}$/.test(num) && !seenLocal.has(num)) {
      seenLocal.add(num);
      localNodeOrder.push(num);
    }
  };

  for (const n of configuredNodes) addLocal(n.nodeNumber);
  for (const num of liveLocalNodeNumbers) addLocal(num);

  const hostRptConfMap = new Map<string, { channelDriver: string | null; duplexMode: number | null }>();
  for (const entry of parseLocalNodesFromHostRptConf()) {
    hostRptConfMap.set(entry.nodeNumber, {
      channelDriver: entry.channelDriver,
      duplexMode: entry.duplexMode,
    });
    if (localNodeOrder.length === 0 || liveLocalNodeNumbers.includes(entry.nodeNumber)) {
      addLocal(entry.nodeNumber);
    }
  }

  // Helper to resolve metadata for any connected node number (local private/public or nodelist)
  const enrichConnectedNode = (
    nodeNumber: string,
    mode: 'transceive' | 'monitor' | 'connecting',
    direction: 'IN' | 'OUT' | null,
    connectedDuration: string | null,
    connectState: string | null
  ): PublicConnectedNodeView => {
    const localCfg = configuredMap.get(nodeNumber);
    const dbRec = nodelist.records.get(nodeNumber);
    const isLocal = seenLocal.has(nodeNumber);
    const nodeType = localCfg?.nodeType || classifyNodeType(nodeNumber);

    if (localCfg) {
      return {
        nodeNumber,
        nodeType,
        callsign: dbRec?.callsign || fullCallsign || null,
        frequency: sa818ByNode.get(nodeNumber) || dbRec?.frequency || null,
        description: localCfg.label || dbRec?.description || null,
        location: dbRec?.location || stationLocationWithGrid,
        mode,
        direction,
        connectedDuration,
        connectState,
        isLocalNode: true,
        metadataSource: dbRec ? dbRec.source : 'local-config',
      };
    }

    if (dbRec) {
      return {
        nodeNumber,
        nodeType,
        callsign: dbRec.callsign,
        frequency: dbRec.frequency,
        description: dbRec.description,
        location: dbRec.location,
        mode,
        direction,
        connectedDuration,
        connectState,
        isLocalNode: isLocal,
        metadataSource: dbRec.source,
      };
    }

    return {
      nodeNumber,
      nodeType,
      callsign: isLocal ? fullCallsign || null : null,
      frequency: null,
      description:
        nodeType === 'private'
          ? 'Private AllStarLink Node'
          : null,
      location: isLocal ? stationLocationWithGrid : null,
      mode,
      direction,
      connectedDuration,
      connectState,
      isLocalNode: isLocal,
      metadataSource: isLocal ? 'local-config' : 'unknown',
    };
  };

  // Query live connections & TX/RX state for each local node in parallel when Asterisk is active
  const storedLinkedNodes: Asl3LinkedNode[] = Array.isArray(aslCfg.linkedNodes) ? aslCfg.linkedNodes : [];
  const activeNodeNumber = aslCfg.activeNodeNumber || localNodeOrder[0] || '';

  const nodeViews: PublicLocalNodeView[] = await Promise.all(
    localNodeOrder.map(async (nodeNumber) => {
      const cfg = configuredMap.get(nodeNumber);
      const rptFallback = hostRptConfMap.get(nodeNumber);
      const dbRec = nodelist.records.get(nodeNumber);
      const nodeType = cfg?.nodeType || classifyNodeType(nodeNumber);

      let connectedNodes: PublicConnectedNodeView[] = [];
      let rxActive = false;
      let txActive = false;
      let uptime: string | null = null;
      let nodeAsteriskLive = false;

      if (asteriskLive && asteriskBin) {
        const [lstatsRes, nodesRes, statsRes] = await Promise.all([
          runAsteriskRx(asteriskBin, `rpt lstats ${nodeNumber}`),
          runAsteriskRx(asteriskBin, `rpt nodes ${nodeNumber}`),
          runAsteriskRx(asteriskBin, `rpt stats ${nodeNumber}`),
        ]);

        if (lstatsRes.ok || nodesRes.ok || statsRes.ok) {
          nodeAsteriskLive = true;
          const lstats = lstatsRes.ok ? parseRptLstatsOutput(lstatsRes.output) : [];
          const rptNodes = nodesRes.ok ? parseRptNodesOutput(nodesRes.output, nodeNumber) : [];
          const stats = statsRes.ok ? parseRptStatsOutput(statsRes.output) : { rxActive: false, txActive: false, uptime: null };

          rxActive = stats.rxActive;
          txActive = stats.txActive;
          uptime = stats.uptime;

          const modeByNode = new Map<string, 'transceive' | 'monitor' | 'connecting'>();
          for (const rn of rptNodes) {
            modeByNode.set(rn.nodeNumber, rn.mode);
          }

          const mergedIds = new Set<string>();
          for (const ls of lstats) {
            mergedIds.add(ls.nodeNumber);
            connectedNodes.push(
              enrichConnectedNode(
                ls.nodeNumber,
                modeByNode.get(ls.nodeNumber) || (ls.connectState === 'CONNECTING' ? 'connecting' : 'transceive'),
                ls.direction,
                ls.connectedDuration,
                ls.connectState
              )
            );
          }
          for (const rn of rptNodes) {
            if (mergedIds.has(rn.nodeNumber)) continue;
            mergedIds.add(rn.nodeNumber);
            connectedNodes.push(
              enrichConnectedNode(rn.nodeNumber, rn.mode, null, null, 'ESTABLISHED')
            );
          }
        }
      }

      // Fallback to OverWatch managed link state when Asterisk CLI is not active on this host
      if (!nodeAsteriskLive && nodeNumber === activeNodeNumber && storedLinkedNodes.length > 0) {
        connectedNodes = storedLinkedNodes
          .filter((l) => l && /^\d{4,7}$/.test(l.nodeNumber) && l.nodeNumber !== nodeNumber)
          .map((l) =>
            enrichConnectedNode(
              l.nodeNumber,
              l.mode === 'monitor' ? 'monitor' : 'transceive',
              'OUT',
              formatDurationFromIso(l.connectedAt),
              'ESTABLISHED'
            )
          );
      }

      return {
        nodeNumber,
        nodeType,
        label:
          cfg?.label ||
          dbRec?.description ||
          (nodeType === 'private' ? `Private Node ${nodeNumber}` : `AllStarLink Node ${nodeNumber}`),
        callsign: dbRec?.callsign || fullCallsign || 'UNSET',
        frequency: sa818ByNode.get(nodeNumber) || dbRec?.frequency || null,
        description: cfg?.label || dbRec?.description || null,
        location: dbRec?.location || stationLocationWithGrid,
        channelDriver: cfg?.channelDriver || rptFallback?.channelDriver || null,
        duplexMode: cfg?.duplexMode ?? rptFallback?.duplexMode ?? null,
        rxActive,
        txActive,
        uptime,
        asteriskLive: nodeAsteriskLive,
        connectedCount: connectedNodes.length,
        connectedNodes,
      };
    })
  );

  const totalConnectedLinks = nodeViews.reduce((sum, n) => sum + n.connectedCount, 0);
  const activeTxNodes = nodeViews.filter((n) => n.txActive).length;
  const activeRxNodes = nodeViews.filter((n) => n.rxActive).length;

  return {
    generatedAt: new Date().toISOString(),
    dataSource: asteriskLive ? 'asterisk-live' : 'overwatch-state',
    station: {
      callsign: station.callsign,
      repeaterSuffix: station.repeaterSuffix || '',
      fullCallsign,
      locationName: station.locationName || '',
      state: station.state || '',
      gridSquare: station.gridSquare || '',
      timezone: station.timezone || 'UTC',
    },
    nodelist: {
      available: nodelist.available,
      entryCount: nodelist.records.size,
      hasRichMetadata: nodelist.hasRichMetadata,
      updatedAt: nodelist.updatedAt,
    },
    summary: {
      localNodeCount: nodeViews.length,
      totalConnectedLinks,
      activeTxNodes,
      activeRxNodes,
    },
    nodes: nodeViews,
  };
}

export async function getPublicAsl3DashboardStatus(): Promise<PublicAsl3DashboardPayload> {
  const now = Date.now();
  if (cachedPayload && now - cachedAtMs < PUBLIC_CACHE_TTL_MS) {
    return cachedPayload;
  }
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = collectFreshPublicAsl3Status()
    .then((payload) => {
      cachedPayload = payload;
      cachedAtMs = Date.now();
      return payload;
    })
    .finally(() => {
      inFlightRefresh = null;
    });

  return inFlightRefresh;
}
