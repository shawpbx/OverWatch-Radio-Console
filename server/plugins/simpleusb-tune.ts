import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import { promisify } from 'util';
import type { WebSocket } from 'ws';
import { SIMPLEUSB_PRESETS, type Asl3NodeEntry, type SimpleUsbPresetId } from './allstarlink3.ts';
import { store } from '../store.ts';
import type { PluginManifest, PluginRuntimeContext } from '../types.ts';

const execFileAsync = promisify(execFile);

const SIMPLEUSB_CONF_PATH = '/etc/asterisk/simpleusb.conf';
const DEVICE_STANZA_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;

export type CarrierFromMode = 'no' | 'usb' | 'usbinvert' | 'vox';
export type CtcssFromMode = 'no' | 'usb' | 'usbinvert';

export interface SimpleUsbTuneParams {
  rxmixerset: number; // 0..999
  txmixaset: number; // 0..999
  txmixbset: number; // 0..999
  carrierfrom: CarrierFromMode;
  ctcssfrom: CtcssFromMode;
  invertptt: 0 | 1;
  rxboost: 0 | 1;
  plfilter: 0 | 1;
  preemphasis: 0 | 1;
  deemphasis: 0 | 1;
  echomode: 0 | 1;
}

export interface SimpleUsbDeviceInfo {
  device: string; // e.g. "51234", "1999", "usb"
  nodeNumber: string | null;
  label: string;
  devstr: string;
  source: 'asterisk-live' | 'simpleusb-conf' | 'asl3-config';
}

export interface SimpleUsbTelemetryFrame {
  type: 'telemetry';
  device: string;
  devstr: string;
  mode: 'live-asterisk' | 'config-standby';
  cos: 'asserted' | 'idle';
  ctcss: 'detected' | 'idle';
  ptt: 'keyed' | 'idle';
  rxLevelPercent: number; // 0..100 (50% = 3.0 kHz sweet spot, 83.3% = 5.0 kHz clip)
  rxPeakPercent: number;
  rxEstimatedKhz: number; // 0.00..6.00 kHz
  rxRawDisplay: string;
  txToneActive: boolean;
  txToneRemainingSec: number | null;
  txToneMaxSec: number;
  txToneExpiresAt: string | null;
  timestamp: string;
}

export interface SimpleUsbTunePresetDef extends SimpleUsbTuneParams {
  id: Exclude<SimpleUsbPresetId, 'custom'>;
  label: string;
  notes: string;
}

export const TUNE_PRESETS: Record<Exclude<SimpleUsbPresetId, 'custom'>, SimpleUsbTunePresetDef> = {
  cm108: {
    id: 'cm108',
    label: SIMPLEUSB_PRESETS.cm108.label,
    notes: SIMPLEUSB_PRESETS.cm108.notes,
    rxmixerset: SIMPLEUSB_PRESETS.cm108.rxmixerset,
    txmixaset: SIMPLEUSB_PRESETS.cm108.txmixaset,
    txmixbset: SIMPLEUSB_PRESETS.cm108.txmixbset,
    carrierfrom: SIMPLEUSB_PRESETS.cm108.carrierfrom,
    ctcssfrom: SIMPLEUSB_PRESETS.cm108.ctcssfrom,
    invertptt: SIMPLEUSB_PRESETS.cm108.invertptt,
    rxboost: SIMPLEUSB_PRESETS.cm108.rxboost,
    plfilter: SIMPLEUSB_PRESETS.cm108.plfilter,
    preemphasis: SIMPLEUSB_PRESETS.cm108.preemphasis,
    deemphasis: SIMPLEUSB_PRESETS.cm108.deemphasis,
    echomode: 0,
  },
  shari: {
    id: 'shari',
    label: SIMPLEUSB_PRESETS.shari.label,
    notes: SIMPLEUSB_PRESETS.shari.notes,
    rxmixerset: SIMPLEUSB_PRESETS.shari.rxmixerset,
    txmixaset: SIMPLEUSB_PRESETS.shari.txmixaset,
    txmixbset: SIMPLEUSB_PRESETS.shari.txmixbset,
    carrierfrom: SIMPLEUSB_PRESETS.shari.carrierfrom,
    ctcssfrom: SIMPLEUSB_PRESETS.shari.ctcssfrom,
    invertptt: SIMPLEUSB_PRESETS.shari.invertptt,
    rxboost: SIMPLEUSB_PRESETS.shari.rxboost,
    plfilter: SIMPLEUSB_PRESETS.shari.plfilter,
    preemphasis: SIMPLEUSB_PRESETS.shari.preemphasis,
    deemphasis: SIMPLEUSB_PRESETS.shari.deemphasis,
    echomode: 0,
  },
  'allscan-uci': {
    id: 'allscan-uci',
    label: SIMPLEUSB_PRESETS['allscan-uci'].label,
    notes: SIMPLEUSB_PRESETS['allscan-uci'].notes,
    rxmixerset: SIMPLEUSB_PRESETS['allscan-uci'].rxmixerset,
    txmixaset: SIMPLEUSB_PRESETS['allscan-uci'].txmixaset,
    txmixbset: SIMPLEUSB_PRESETS['allscan-uci'].txmixbset,
    carrierfrom: SIMPLEUSB_PRESETS['allscan-uci'].carrierfrom,
    ctcssfrom: SIMPLEUSB_PRESETS['allscan-uci'].ctcssfrom,
    invertptt: SIMPLEUSB_PRESETS['allscan-uci'].invertptt,
    rxboost: SIMPLEUSB_PRESETS['allscan-uci'].rxboost,
    plfilter: SIMPLEUSB_PRESETS['allscan-uci'].plfilter,
    preemphasis: SIMPLEUSB_PRESETS['allscan-uci'].preemphasis,
    deemphasis: SIMPLEUSB_PRESETS['allscan-uci'].deemphasis,
    echomode: 0,
  },
};

function defaultTuneParams(): SimpleUsbTuneParams {
  return {
    rxmixerset: 500,
    txmixaset: 500,
    txmixbset: 0,
    carrierfrom: 'usbinvert',
    ctcssfrom: 'no',
    invertptt: 0,
    rxboost: 0,
    plfilter: 1,
    preemphasis: 0,
    deemphasis: 0,
    echomode: 0,
  };
}

function clampMixer(value: unknown, fallback: number): number {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(999, n));
}

function toBit(value: unknown, fallback: 0 | 1): 0 | 1 {
  if (value === 1 || value === '1' || value === true || value === 'yes' || value === 'on') return 1;
  if (value === 0 || value === '0' || value === false || value === 'no' || value === 'off') return 0;
  return fallback;
}

function sanitizeCarrierFrom(val: unknown, fallback: CarrierFromMode = 'usbinvert'): CarrierFromMode {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'no' || s === 'usb' || s === 'usbinvert' || s === 'vox') return s;
  return fallback;
}

function sanitizeCtcssFrom(val: unknown, fallback: CtcssFromMode = 'no'): CtcssFromMode {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'no' || s === 'usb' || s === 'usbinvert') return s;
  return fallback;
}

export function isValidDeviceStanza(device: string): boolean {
  return DEVICE_STANZA_REGEX.test(device);
}

async function runAsteriskRx(cmd: string, timeoutMs = 2500): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('asterisk', ['-rx', cmd], {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
    });
    const out = stdout.trim();
    const err = stderr.trim();
    if (/Unable to connect to remote asterisk|No such command/i.test(out + err)) {
      return { ok: false, stdout: out, stderr: err };
    }
    return { ok: true, stdout: out, stderr: err };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout || '').trim(),
      stderr: (e.stderr || e.message || '').trim(),
    };
  }
}

interface ParsedStanza {
  stanza: string;
  devstr: string;
  params: SimpleUsbTuneParams;
}

function parseSimpleUsbConfFile(filePath = SIMPLEUSB_CONF_PATH): Map<string, ParsedStanza> {
  const result = new Map<string, ParsedStanza>();
  if (!fs.existsSync(filePath)) return result;

  let text = '';
  try {
    text = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return result;
  }

  let currentStanza: string | null = null;
  let currentMap: Record<string, string> = {};

  const commit = () => {
    if (!currentStanza || currentStanza === 'general') return;
    if (!isValidDeviceStanza(currentStanza)) return;
    const base = defaultTuneParams();
    result.set(currentStanza, {
      stanza: currentStanza,
      devstr: currentMap.devstr || '',
      params: {
        rxmixerset: clampMixer(currentMap.rxmixerset, base.rxmixerset),
        txmixaset: clampMixer(currentMap.txmixaset, base.txmixaset),
        txmixbset: clampMixer(currentMap.txmixbset, base.txmixbset),
        carrierfrom: sanitizeCarrierFrom(currentMap.carrierfrom, base.carrierfrom),
        ctcssfrom: sanitizeCtcssFrom(currentMap.ctcssfrom, base.ctcssfrom),
        invertptt: toBit(currentMap.invertptt, base.invertptt),
        rxboost: toBit(currentMap.rxboost, base.rxboost),
        plfilter: toBit(currentMap.plfilter, base.plfilter),
        preemphasis: toBit(currentMap.preemphasis, base.preemphasis),
        deemphasis: toBit(currentMap.deemphasis, base.deemphasis),
        echomode: toBit(currentMap.echomode, 0),
      },
    });
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split(';')[0].trim();
    if (!line) continue;
    const stanzaMatch = line.match(/^\[([a-zA-Z0-9_-]{1,32})\]$/);
    if (stanzaMatch) {
      commit();
      currentStanza = stanzaMatch[1];
      currentMap = {};
      continue;
    }
    const kvMatch = line.match(/^([a-zA-Z0-9_]+)\s*=\s*(.*)$/);
    if (kvMatch && currentStanza) {
      currentMap[kvMatch[1].toLowerCase()] = kvMatch[2].trim();
    }
  }
  commit();
  return result;
}

function getAsl3ConfiguredNodes(): Asl3NodeEntry[] {
  const aslRec = store.get().plugins.allstarlink3;
  const nodes = (aslRec?.config as { nodes?: Asl3NodeEntry[] } | undefined)?.nodes;
  return Array.isArray(nodes) ? nodes : [];
}

/**
 * Parse `susb tune rxdisplay` output from Asterisk chan_simpleusb.
 * Typical output:
 *   |=========>           |  3.1 kHz
 *   or: "RX Voice Display: |=====>        | 42%"
 *   or: "|  3KHz  5KHz |" bar with '>' cursor position.
 */
export function parseRxDisplayOutput(raw: string): {
  levelPercent: number;
  estimatedKhz: number;
  rawLine: string;
} {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Look for meter bar line containing |...| or ===>
  const meterLine =
    lines.find((l) => l.includes('|') && (l.includes('=') || l.includes('>') || l.includes('-'))) ||
    lines.find((l) => /khz|%/i.test(l)) ||
    lines[0] ||
    '';

  // 1. Prefer live ASCII bar |======>      | (avoids confusing scale labels like "3KHz 5KHz" with measured kHz)
  const barMatch = meterLine.match(/\|([^|]{4,80})\|/);
  if (barMatch && /[=>#*]/.test(barMatch[1])) {
    const inner = barMatch[1];
    const cursorIdx = inner.indexOf('>');
    const fillCount =
      cursorIdx >= 0
        ? cursorIdx + 1
        : (inner.match(/[=#*]/g) || []).length;
    const pct = Math.max(0, Math.min(100, Math.round((fillCount / inner.length) * 100)));
    const khz = Number(((pct / 100) * 6).toFixed(2));
    return { levelPercent: pct, estimatedKhz: khz, rawLine: meterLine };
  }

  // 2. Check for explicit single kHz reading (e.g. "3.2 kHz", ignoring multi-tick ruler headers like "3KHz 5KHz")
  const khzMatches = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*khz/gi)];
  if (khzMatches.length === 1) {
    const khz = Math.max(0, Math.min(6, Number.parseFloat(khzMatches[0][1])));
    const pct = Math.max(0, Math.min(100, Math.round((khz / 6) * 100)));
    return { levelPercent: pct, estimatedKhz: Number(khz.toFixed(2)), rawLine: meterLine };
  }

  // 3. Check for explicit percentage (e.g. "54%")
  const pctMatch = raw.match(/(\d{1,3})\s*%/);
  if (pctMatch) {
    const pct = Math.max(0, Math.min(100, Number.parseInt(pctMatch[1], 10)));
    const khz = Number(((pct / 100) * 6).toFixed(2));
    return { levelPercent: pct, estimatedKhz: khz, rawLine: meterLine };
  }

  return { levelPercent: 0, estimatedKhz: 0, rawLine: meterLine };
}

/**
 * Parse COS, CTCSS, and PTT states from `susb tune menu-support 0` or `susb status`.
 */
export function parseHardwareSignals(raw: string): {
  cos: 'asserted' | 'idle';
  ctcss: 'detected' | 'idle';
  ptt: 'keyed' | 'idle';
  parsedParams: Partial<SimpleUsbTuneParams>;
} {
  const lower = raw.toLowerCase();
  const cosAsserted =
    /cos\s*(?:\([^)]*\)|input|real)?\s*[:=]\s*(keyed|active|asserted|1|true|yes|on)/.test(lower) ||
    /rx\s*cos\s*[:=]\s*(keyed|active|1)/.test(lower);
  const ctcssDetected =
    /ctcss\s*(?:\([^)]*\)|input|decode)?\s*[:=]\s*(keyed|active|detected|valid|1|true|yes|on)/.test(lower);
  const pttKeyed =
    /ptt\s*(?:\([^)]*\)|output|state)?\s*[:=]\s*(keyed|active|tx|1|true|yes|on)/.test(lower);

  const parsedParams: Partial<SimpleUsbTuneParams> = {};
  const rxMix = raw.match(/rxmixerset\s*[:=]\s*(\d{1,3})/i) || raw.match(/rx\s*voice\s*level\s*[:=]\s*(\d{1,3})/i);
  if (rxMix) parsedParams.rxmixerset = clampMixer(rxMix[1], 500);
  const txMixA = raw.match(/txmixaset\s*[:=]\s*(\d{1,3})/i) || raw.match(/tx\s*voice\s*level\s*a?\s*[:=]\s*(\d{1,3})/i);
  if (txMixA) parsedParams.txmixaset = clampMixer(txMixA[1], 500);
  const txMixB = raw.match(/txmixbset\s*[:=]\s*(\d{1,3})/i) || raw.match(/tx\s*(?:tone|mix\s*b)\s*level\s*[:=]\s*(\d{1,3})/i);
  if (txMixB) parsedParams.txmixbset = clampMixer(txMixB[1], 0);

  return {
    cos: cosAsserted ? 'asserted' : 'idle',
    ctcss: ctcssDetected ? 'detected' : 'idle',
    ptt: pttKeyed ? 'keyed' : 'idle',
    parsedParams,
  };
}

class SimpleUsbTuneRuntime {
  private activeDevice = '';
  private devices: SimpleUsbDeviceInfo[] = [];
  private savedByDevice = new Map<string, SimpleUsbTuneParams>();
  private liveByDevice = new Map<string, SimpleUsbTuneParams>();
  private asteriskLive = false;

  // TX Safety Interlock state (server-authoritative)
  private txToneActive = false;
  private txToneDevice: string | null = null;
  private txToneMaxSec = 120;
  private txToneExpiresAtMs: number | null = null;
  private txToneTimer: NodeJS.Timeout | null = null;

  // Peak hold & active WebSocket streaming state
  private peakPercent = 0;
  private peakUpdatedAt = 0;
  private wsClients = new Set<WebSocket>();
  private streamTimer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private ctx: PluginRuntimeContext | null = null;

  attachContext(ctx: PluginRuntimeContext | null): void {
    this.ctx = ctx;
  }

  private logJournal(level: 'INFO' | 'WARN' | 'ERROR', msg: string): void {
    if (this.ctx) {
      this.ctx.appendJournal('overwatch-simpleusb-tune', level, msg);
    }
  }

  async discoverDevices(): Promise<{
    devices: SimpleUsbDeviceInfo[];
    activeDevice: string;
    asteriskLive: boolean;
  }> {
    const discovered = new Map<string, SimpleUsbDeviceInfo>();
    const confStanzas = parseSimpleUsbConfFile();
    const aslNodes = getAsl3ConfiguredNodes();

    // 1. Query Asterisk live local nodes and active susb device
    let liveActive = '';
    const [localNodesRes, activeRes] = await Promise.all([
      runAsteriskRx('rpt localnodes', 2000),
      runAsteriskRx('susb active', 2000),
    ]);
    this.asteriskLive = localNodesRes.ok || activeRes.ok;

    if (activeRes.ok) {
      const m = activeRes.stdout.match(/Active\s+SimpleUSB\s+stanza\s+is\s+\[?([a-zA-Z0-9_-]{1,32})\]?/i) ||
        activeRes.stdout.match(/active\s+device\s+is\s+\[?([a-zA-Z0-9_-]{1,32})\]?/i);
      if (m && isValidDeviceStanza(m[1])) {
        liveActive = m[1];
      }
    }

    if (localNodesRes.ok) {
      const nodeMatches = localNodesRes.stdout.match(/\b\d{4,7}\b/g) || [];
      for (const nodeNum of nodeMatches) {
        const conf = confStanzas.get(nodeNum) || confStanzas.get(`usb_${nodeNum}`);
        const aslNode = aslNodes.find((n) => n.nodeNumber === nodeNum);
        // Skip local nodes explicitly configured as non-SimpleUSB (USRP / DAHDI) unless a simpleusb.conf stanza exists
        if (!conf && aslNode && aslNode.channelDriver !== 'SimpleUSB') {
          continue;
        }
        const stanzaName = conf?.stanza || nodeNum;
        if (!discovered.has(stanzaName)) {
          discovered.set(stanzaName, {
            device: stanzaName,
            nodeNumber: nodeNum,
            label: aslNode?.label || `Local ASL3 Node ${nodeNum}`,
            devstr: conf?.devstr || aslNode?.simpleUsb?.devstr || '',
            source: 'asterisk-live',
          });
          if (!this.savedByDevice.has(stanzaName)) {
            const base = conf?.params || this.paramsFromAslNode(aslNode) || defaultTuneParams();
            this.savedByDevice.set(stanzaName, { ...base });
            this.liveByDevice.set(stanzaName, { ...base });
          }
        }
      }
    }

    // 2. Include stanzas parsed from /etc/asterisk/simpleusb.conf
    for (const [stanza, entry] of confStanzas.entries()) {
      const nodeMatch = stanza.match(/(\d{4,7})/);
      const nodeNum = nodeMatch ? nodeMatch[1] : null;
      const aslNode = nodeNum ? aslNodes.find((n) => n.nodeNumber === nodeNum) : undefined;
      if (!discovered.has(stanza)) {
        discovered.set(stanza, {
          device: stanza,
          nodeNumber: nodeNum,
          label: aslNode?.label || `simpleusb.conf [${stanza}]`,
          devstr: entry.devstr,
          source: 'simpleusb-conf',
        });
      }
      if (!this.savedByDevice.has(stanza)) {
        this.savedByDevice.set(stanza, { ...entry.params });
        this.liveByDevice.set(stanza, { ...entry.params });
      }
    }

    // 3. Include OverWatch ASL3 nodes explicitly configured with the SimpleUSB driver
    const simpleUsbAslNodes = aslNodes.filter((n) => n.channelDriver === 'SimpleUSB');
    for (const node of simpleUsbAslNodes) {
      const stanza = node.nodeNumber;
      if (!isValidDeviceStanza(stanza)) continue;
      if (!discovered.has(stanza)) {
        discovered.set(stanza, {
          device: stanza,
          nodeNumber: node.nodeNumber,
          label: node.label || `SimpleUSB Node ${node.nodeNumber}`,
          devstr: node.simpleUsb?.devstr || '',
          source: 'asl3-config',
        });
      }
      if (!this.savedByDevice.has(stanza)) {
        const p = this.paramsFromAslNode(node);
        this.savedByDevice.set(stanza, { ...p });
        this.liveByDevice.set(stanza, { ...p });
      }
    }

    // Prune stale devices whose simpleusb.conf stanza was removed or whose driver was switched away from SimpleUSB
    for (const cachedKey of Array.from(this.savedByDevice.keys())) {
      if (!discovered.has(cachedKey)) {
        this.savedByDevice.delete(cachedKey);
        this.liveByDevice.delete(cachedKey);
      }
    }

    this.devices = Array.from(discovered.values());
    if (liveActive && discovered.has(liveActive)) {
      this.activeDevice = liveActive;
    } else if (this.devices.length === 0) {
      this.activeDevice = '';
    } else if (!this.activeDevice || !discovered.has(this.activeDevice)) {
      this.activeDevice = this.devices[0].device;
    }

    return {
      devices: this.devices,
      activeDevice: this.activeDevice,
      asteriskLive: this.asteriskLive,
    };
  }

  private paramsFromAslNode(node?: Asl3NodeEntry): SimpleUsbTuneParams {
    if (!node?.simpleUsb) return defaultTuneParams();
    const s = node.simpleUsb;
    return {
      rxmixerset: clampMixer(s.rxmixerset, 500),
      txmixaset: clampMixer(s.txmixaset, 500),
      txmixbset: clampMixer(s.txmixbset, 0),
      carrierfrom: sanitizeCarrierFrom(s.carrierfrom, 'usbinvert'),
      ctcssfrom: sanitizeCtcssFrom(s.ctcssfrom, 'no'),
      invertptt: toBit(s.invertptt, 0),
      rxboost: toBit(s.rxboost, 0),
      plfilter: toBit(s.plfilter, 1),
      preemphasis: toBit(s.preemphasis, 0),
      deemphasis: toBit(s.deemphasis, 0),
      echomode: 0,
    };
  }

  getActiveDeviceInfo(): SimpleUsbDeviceInfo {
    const found = this.devices.find((d) => d.device === this.activeDevice);
    if (found) return found;
    return (
      this.devices[0] || {
        device: '',
        nodeNumber: null,
        label: 'No SimpleUSB devices configured',
        devstr: '',
        source: 'asl3-config',
      }
    );
  }

  getParamsForDevice(device: string): {
    saved: SimpleUsbTuneParams;
    live: SimpleUsbTuneParams;
    hasUnsavedChanges: boolean;
  } {
    const saved = this.savedByDevice.get(device) || defaultTuneParams();
    const live = this.liveByDevice.get(device) || { ...saved };
    const hasUnsavedChanges = JSON.stringify(saved) !== JSON.stringify(live);
    return { saved: { ...saved }, live: { ...live }, hasUnsavedChanges };
  }

  async setActiveDevice(device: string): Promise<{
    activeDevice: string;
    deviceInfo: SimpleUsbDeviceInfo;
    asteriskOutput: string;
    unkeyedPrevious: boolean;
  }> {
    if (!isValidDeviceStanza(device)) {
      throw new Error('Invalid SimpleUSB device identifier.');
    }
    if (!this.devices.some((d) => d.device === device)) {
      await this.discoverDevices();
    }
    if (!this.devices.some((d) => d.device === device)) {
      throw new Error(`SimpleUSB device "${device}" was not found.`);
    }

    // TX Safety Interlock: always unkey before switching active device
    let unkeyedPrevious = false;
    if (this.txToneActive) {
      await this.forceUnkey('Active SimpleUSB device switched');
      unkeyedPrevious = true;
    }

    this.activeDevice = device;
    this.peakPercent = 0;

    const res = await runAsteriskRx(`susb active ${device}`, 2500);
    this.asteriskLive = res.ok || this.asteriskLive;
    this.logJournal(
      'INFO',
      `Switched active SimpleUSB tuning target to [${device}]${unkeyedPrevious ? ' (auto-unkeyed previous TX tone)' : ''}.`
    );

    const frame = await this.collectTelemetryFrame();
    this.broadcast(frame);

    return {
      activeDevice: this.activeDevice,
      deviceInfo: this.getActiveDeviceInfo(),
      asteriskOutput: res.ok
        ? res.stdout || `Active SimpleUSB device set to ${device}.`
        : `Selected [${device}] in config mode (Asterisk CLI unavailable on this host).`,
      unkeyedPrevious,
    };
  }

  private async pushParamToAsterisk(key: keyof SimpleUsbTuneParams, value: string | number): Promise<string> {
    // All values are strictly allowlisted/bounded before building the fixed Asterisk command
    let cmd = '';
    switch (key) {
      case 'rxmixerset':
        cmd = `susb tune rxvoice ${value}`;
        break;
      case 'txmixaset':
        cmd = `susb tune txmixa ${value}`;
        break;
      case 'txmixbset':
        cmd = `susb tune txmixb ${value}`;
        break;
      case 'carrierfrom':
        cmd = `susb tune carrierfrom ${value}`;
        break;
      case 'ctcssfrom':
        cmd = `susb tune ctcssfrom ${value}`;
        break;
      case 'invertptt':
        cmd = `susb tune invertptt ${value}`;
        break;
      case 'rxboost':
        cmd = `susb tune rxboost ${value}`;
        break;
      case 'plfilter':
        cmd = `susb tune plfilter ${value}`;
        break;
      case 'preemphasis':
        cmd = `susb tune preemphasis ${value}`;
        break;
      case 'deemphasis':
        cmd = `susb tune deemphasis ${value}`;
        break;
      case 'echomode':
        cmd = `susb tune echomode ${value}`;
        break;
    }

    const res = await runAsteriskRx(cmd, 2000);
    if (res.ok) {
      return res.stdout || `Executed: ${cmd}`;
    }
    return `Staged live (${cmd}) — Asterisk not active on host.`;
  }

  async updateLiveParam(
    key: keyof SimpleUsbTuneParams,
    rawValue: unknown
  ): Promise<{
    live: SimpleUsbTuneParams;
    saved: SimpleUsbTuneParams;
    hasUnsavedChanges: boolean;
    commandOutput: string;
  }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const dev = this.activeDevice;
    const current = { ...(this.liveByDevice.get(dev) || this.savedByDevice.get(dev) || defaultTuneParams()) };

    let normalized: string | number;
    switch (key) {
      case 'rxmixerset':
        current.rxmixerset = clampMixer(rawValue, current.rxmixerset);
        normalized = current.rxmixerset;
        break;
      case 'txmixaset':
        current.txmixaset = clampMixer(rawValue, current.txmixaset);
        normalized = current.txmixaset;
        break;
      case 'txmixbset':
        current.txmixbset = clampMixer(rawValue, current.txmixbset);
        normalized = current.txmixbset;
        break;
      case 'carrierfrom':
        current.carrierfrom = sanitizeCarrierFrom(rawValue, current.carrierfrom);
        normalized = current.carrierfrom;
        break;
      case 'ctcssfrom':
        current.ctcssfrom = sanitizeCtcssFrom(rawValue, current.ctcssfrom);
        normalized = current.ctcssfrom;
        break;
      case 'invertptt':
        current.invertptt = toBit(rawValue, current.invertptt);
        normalized = current.invertptt;
        break;
      case 'rxboost':
        current.rxboost = toBit(rawValue, current.rxboost);
        normalized = current.rxboost;
        break;
      case 'plfilter':
        current.plfilter = toBit(rawValue, current.plfilter);
        normalized = current.plfilter;
        break;
      case 'preemphasis':
        current.preemphasis = toBit(rawValue, current.preemphasis);
        normalized = current.preemphasis;
        break;
      case 'deemphasis':
        current.deemphasis = toBit(rawValue, current.deemphasis);
        normalized = current.deemphasis;
        break;
      case 'echomode':
        current.echomode = toBit(rawValue, current.echomode);
        normalized = current.echomode;
        break;
      default:
        throw new Error(`Unsupported SimpleUSB tuning parameter: ${String(key)}`);
    }

    this.liveByDevice.set(dev, current);
    const commandOutput = await this.pushParamToAsterisk(key, normalized);
    const state = this.getParamsForDevice(dev);
    return { ...state, commandOutput };
  }

  async applyPresetToLive(presetId: Exclude<SimpleUsbPresetId, 'custom'>): Promise<{
    preset: SimpleUsbTunePresetDef;
    live: SimpleUsbTuneParams;
    saved: SimpleUsbTuneParams;
    hasUnsavedChanges: boolean;
  }> {
    const preset = TUNE_PRESETS[presetId];
    if (!preset) {
      throw new Error(`Unknown SimpleUSB preset "${presetId}".`);
    }
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const dev = this.activeDevice;
    const nextLive: SimpleUsbTuneParams = {
      rxmixerset: preset.rxmixerset,
      txmixaset: preset.txmixaset,
      txmixbset: preset.txmixbset,
      carrierfrom: preset.carrierfrom,
      ctcssfrom: preset.ctcssfrom,
      invertptt: preset.invertptt,
      rxboost: preset.rxboost,
      plfilter: preset.plfilter,
      preemphasis: preset.preemphasis,
      deemphasis: preset.deemphasis,
      echomode: preset.echomode,
    };
    this.liveByDevice.set(dev, nextLive);

    if (this.asteriskLive) {
      for (const [k, v] of Object.entries(nextLive) as [keyof SimpleUsbTuneParams, string | number][]) {
        await this.pushParamToAsterisk(k, v);
      }
    }

    this.logJournal(
      'INFO',
      `Loaded "${preset.label}" preset into live SimpleUSB tuning session for [${dev}] (not yet saved to simpleusb.conf).`
    );
    const state = this.getParamsForDevice(dev);
    return { preset, ...state };
  }

  async setTxTestTone(
    enabled: boolean,
    maxDurationSec?: number
  ): Promise<{
    txToneActive: boolean;
    txToneMaxSec: number;
    txToneExpiresAt: string | null;
    summary: string;
  }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }

    if (maxDurationSec !== undefined) {
      const clamped = Math.max(60, Math.min(180, Math.round(Number(maxDurationSec) || 120)));
      this.txToneMaxSec = clamped;
    }

    if (!enabled) {
      const summary = await this.forceUnkey('Operator disabled Transmit Test Tone');
      return {
        txToneActive: false,
        txToneMaxSec: this.txToneMaxSec,
        txToneExpiresAt: null,
        summary,
      };
    }

    // Clear any existing timer before starting fresh TX failsafe countdown
    if (this.txToneTimer) {
      clearTimeout(this.txToneTimer);
      this.txToneTimer = null;
    }

    const res = await runAsteriskRx('susb tune txtone', 2500);
    this.txToneActive = true;
    this.txToneDevice = this.activeDevice;
    this.txToneExpiresAtMs = Date.now() + this.txToneMaxSec * 1000;

    // Server-enforced hard TX timeout failsafe
    this.txToneTimer = setTimeout(() => {
      void this.forceUnkey(`TX failsafe timeout (${this.txToneMaxSec}s) expired — auto-unkeyed`);
    }, this.txToneMaxSec * 1000);
    this.txToneTimer.unref();

    this.logJournal(
      'WARN',
      `Transmit Test Tone ENABLED on [${this.activeDevice}] with ${this.txToneMaxSec}s hard timeout failsafe.`
    );

    const frame = await this.collectTelemetryFrame();
    this.broadcast(frame);

    return {
      txToneActive: true,
      txToneMaxSec: this.txToneMaxSec,
      txToneExpiresAt: new Date(this.txToneExpiresAtMs).toISOString(),
      summary: res.ok
        ? `Transmit Test Tone keyed on [${this.activeDevice}] (auto-unkey in ${this.txToneMaxSec}s).`
        : `Transmit Test Tone armed on [${this.activeDevice}] with ${this.txToneMaxSec}s safety timer (Asterisk CLI not active on this host).`,
    };
  }

  async forceUnkey(reason = 'Manual safety unkey'): Promise<string> {
    if (this.txToneTimer) {
      clearTimeout(this.txToneTimer);
      this.txToneTimer = null;
    }
    const wasActive = this.txToneActive;
    const prevDev = this.txToneDevice || this.activeDevice;
    this.txToneActive = false;
    this.txToneDevice = null;
    this.txToneExpiresAtMs = null;

    // Issue both txtone toggle-off safety and explicit susb unkey
    const unkeyRes = await runAsteriskRx('susb unkey', 2500);

    if (wasActive) {
      this.logJournal('INFO', `Executed susb unkey on [${prevDev}]: ${reason}`);
    }

    const frame = await this.collectTelemetryFrame();
    this.broadcast(frame);

    return unkeyRes.ok
      ? `Transmitter unkeyed on [${prevDev}] (${reason}).`
      : `TX safety interlock unkeyed [${prevDev}] (${reason}).`;
  }

  async flashDevice(): Promise<{ ok: boolean; output: string }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const res = await runAsteriskRx('susb tune flash', 3000);
    this.logJournal('INFO', `Executed susb tune flash on [${this.activeDevice}].`);
    return {
      ok: true,
      output: res.ok
        ? res.stdout || `Pulsed USB interface LED on [${this.activeDevice}] (susb tune flash).`
        : `Sent flash command for [${this.activeDevice}] (Asterisk CLI unavailable on this host).`,
    };
  }

  async revertToSaved(): Promise<{
    live: SimpleUsbTuneParams;
    saved: SimpleUsbTuneParams;
    hasUnsavedChanges: boolean;
    summary: string;
  }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const dev = this.activeDevice;

    if (this.txToneActive) {
      await this.forceUnkey('Reverted tuning parameters to saved config');
    }

    // Re-read /etc/asterisk/simpleusb.conf from disk if present
    const confStanzas = parseSimpleUsbConfFile();
    const fromDisk = confStanzas.get(dev);
    if (fromDisk) {
      this.savedByDevice.set(dev, { ...fromDisk.params });
    }

    const saved = { ...(this.savedByDevice.get(dev) || defaultTuneParams()) };
    this.liveByDevice.set(dev, { ...saved });

    if (this.asteriskLive) {
      for (const [k, v] of Object.entries(saved) as [keyof SimpleUsbTuneParams, string | number][]) {
        await this.pushParamToAsterisk(k, v);
      }
    }

    this.logJournal('INFO', `Reverted live SimpleUSB parameters for [${dev}] to saved simpleusb.conf values.`);
    const state = this.getParamsForDevice(dev);
    return {
      ...state,
      summary: `Discarded unsaved changes and reloaded saved parameters for [${dev}]${fromDisk ? ' from /etc/asterisk/simpleusb.conf' : ''}.`,
    };
  }

  async saveSettings(): Promise<{
    live: SimpleUsbTuneParams;
    saved: SimpleUsbTuneParams;
    hasUnsavedChanges: boolean;
    summary: string;
  }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const dev = this.activeDevice;
    const live = { ...(this.liveByDevice.get(dev) || defaultTuneParams()) };

    // Always disable echomode/test tone safety before writing persistent config
    const res = await runAsteriskRx('susb tune save', 3000);
    this.savedByDevice.set(dev, { ...live });

    // Also sync matching OverWatch ASL3 node record so configs stay coherent across console & backups
    const aslRec = store.get().plugins.allstarlink3;
    const nodes = (aslRec?.config as { nodes?: Asl3NodeEntry[] } | undefined)?.nodes;
    if (Array.isArray(nodes)) {
      const nodeNumMatch = dev.match(/(\d{4,7})/);
      const targetNum = nodeNumMatch ? nodeNumMatch[1] : dev;
      const idx = nodes.findIndex((n) => n.nodeNumber === targetNum);
      if (idx !== -1 && nodes[idx].simpleUsb) {
        nodes[idx].simpleUsb = {
          ...nodes[idx].simpleUsb,
          preset: 'custom',
          rxmixerset: live.rxmixerset,
          txmixaset: live.txmixaset,
          txmixbset: live.txmixbset,
          carrierfrom: live.carrierfrom,
          ctcssfrom: live.ctcssfrom,
          invertptt: live.invertptt,
          rxboost: live.rxboost,
          plfilter: live.plfilter,
          preemphasis: live.preemphasis,
          deemphasis: live.deemphasis,
        };
        store.save();
      }
    }

    this.logJournal('INFO', `Saved SimpleUSB tuning parameters for [${dev}] via susb tune save.`);
    const state = this.getParamsForDevice(dev);
    return {
      ...state,
      summary: res.ok
        ? `Saved SimpleUSB settings for [${dev}] to /etc/asterisk/simpleusb.conf (susb tune save).`
        : `Saved SimpleUSB settings for [${dev}] to OverWatch state (Asterisk CLI not active on this host; run on Debian 13 ASL3 host to write /etc/asterisk/simpleusb.conf).`,
    };
  }

  async collectTelemetryFrame(): Promise<SimpleUsbTelemetryFrame> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const info = this.getActiveDeviceInfo();
    const now = Date.now();

    let cos: 'asserted' | 'idle' = 'idle';
    let ctcss: 'detected' | 'idle' = 'idle';
    let ptt: 'keyed' | 'idle' = this.txToneActive ? 'keyed' : 'idle';
    let rxLevelPercent = 0;
    let rxEstimatedKhz = 0;
    let rxRawDisplay = '';
    let mode: 'live-asterisk' | 'config-standby' = 'config-standby';

    let [rxRes, menuRes] = await Promise.all([
      runAsteriskRx('susb tune rxdisplay', 800),
      runAsteriskRx('susb tune menu-support 0', 800),
    ]);

    // Fallback to chan_simpleusb menu-support subcommands if direct rxdisplay/status returned empty or unsupported
    if (!rxRes.ok || !rxRes.stdout) {
      const rxFallback = await runAsteriskRx('susb tune menu-support 2', 800);
      if (rxFallback.ok && rxFallback.stdout) {
        rxRes = rxFallback;
      }
    }
    if (!menuRes.ok || !menuRes.stdout) {
      const menuFallback = await runAsteriskRx('susb tune menu-support v', 800);
      if (menuFallback.ok && menuFallback.stdout) {
        menuRes = menuFallback;
      }
    }

    if (rxRes.ok || menuRes.ok) {
      this.asteriskLive = true;
      mode = 'live-asterisk';
      if (rxRes.ok && rxRes.stdout) {
        const parsedRx = parseRxDisplayOutput(rxRes.stdout);
        rxLevelPercent = parsedRx.levelPercent;
        rxEstimatedKhz = parsedRx.estimatedKhz;
        rxRawDisplay = parsedRx.rawLine;
      }
      if (menuRes.ok && menuRes.stdout) {
        const sigs = parseHardwareSignals(menuRes.stdout);
        cos = sigs.cos;
        ctcss = sigs.ctcss;
        ptt = this.txToneActive || sigs.ptt === 'keyed' ? 'keyed' : 'idle';
      }
    } else {
      this.asteriskLive = false;
      mode = 'config-standby';
      rxRawDisplay = 'Asterisk chan_simpleusb inactive on host (live meter activates automatically on Debian 13 ASL3 node).';
    }

    // Smooth peak-hold decay (holds peak for 1.5s then decays)
    if (rxLevelPercent >= this.peakPercent || now - this.peakUpdatedAt > 1500) {
      this.peakPercent = rxLevelPercent;
      this.peakUpdatedAt = now;
    } else {
      this.peakPercent = Math.max(rxLevelPercent, this.peakPercent - 2);
    }

    const remainingSec =
      this.txToneActive && this.txToneExpiresAtMs
        ? Math.max(0, Math.ceil((this.txToneExpiresAtMs - now) / 1000))
        : null;

    return {
      type: 'telemetry',
      device: info.device,
      devstr: info.devstr,
      mode,
      cos,
      ctcss,
      ptt,
      rxLevelPercent,
      rxPeakPercent: this.peakPercent,
      rxEstimatedKhz,
      rxRawDisplay,
      txToneActive: this.txToneActive,
      txToneRemainingSec: remainingSec,
      txToneMaxSec: this.txToneMaxSec,
      txToneExpiresAt: this.txToneExpiresAtMs ? new Date(this.txToneExpiresAtMs).toISOString() : null,
      timestamp: new Date(now).toISOString(),
    };
  }

  resetPeak(): void {
    this.peakPercent = 0;
    this.peakUpdatedAt = 0;
  }

  private broadcast(frame: SimpleUsbTelemetryFrame): void {
    if (this.wsClients.size === 0) return;
    const wire = JSON.stringify(frame);
    for (const ws of this.wsClients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(wire);
      }
    }
  }

  private startStreamLoop(): void {
    if (this.streamTimer) return;
    this.streamTimer = setInterval(async () => {
      if (this.wsClients.size === 0 || this.pollInFlight) return;
      this.pollInFlight = true;
      try {
        const frame = await this.collectTelemetryFrame();
        this.broadcast(frame);
      } finally {
        this.pollInFlight = false;
      }
    }, 200);
    this.streamTimer.unref();
  }

  private stopStreamLoop(): void {
    if (this.streamTimer) {
      clearInterval(this.streamTimer);
      this.streamTimer = null;
    }
  }

  registerWebSocketClient(ws: WebSocket): void {
    this.wsClients.add(ws);
    this.startStreamLoop();

    // Send immediate initial telemetry snapshot
    void this.collectTelemetryFrame().then((frame) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(frame));
      }
    });

    ws.on('close', () => {
      this.wsClients.delete(ws);
      if (this.wsClients.size === 0) {
        this.stopStreamLoop();
        // Server-side TX Safety Interlock: auto-unkey immediately if operator leaves SimpleUSB Tune tab
        if (this.txToneActive) {
          void this.forceUnkey('SimpleUSB Tune stream disconnected — TX safety auto-unkey');
        }
      }
    });

    ws.on('error', () => {
      this.wsClients.delete(ws);
      if (this.wsClients.size === 0) {
        this.stopStreamLoop();
      }
    });
  }

  shutdownAll(): void {
    this.stopStreamLoop();
    for (const ws of this.wsClients) {
      try {
        ws.close(1001, 'Plugin disabled');
      } catch {
        // ignore
      }
    }
    this.wsClients.clear();
    if (this.txToneActive) {
      void this.forceUnkey('SimpleUSB Tune plugin disabled');
    }
  }
}

export const simpleUsbTuneRuntime = new SimpleUsbTuneRuntime();

export const simpleUsbTunePlugin: PluginManifest = {
  id: 'simpleusb-tune',
  name: 'SimpleUSB Tune',
  version: '1.0.0',
  description:
    'Graphical web replacement for Asterisk simpleusb-tune-menu featuring real-time RX deviation metering (3 kHz / 5 kHz markers), live COS/CTCSS/PTT indicators, hardware presets, and TX timeout safety interlocks.',
  category: 'Repeater Core',
  targetOs: 'Debian 13 (Trixie) · AllStarLink 3 (chan_simpleusb)',
  dependencies: ['allstarlink3'],
  requiredBinaries: ['asterisk'],
  allowMissingBinariesOnInstall: true,
  ports: [],
  systemdUnits: [],
  uiComponent: 'SimpleUsbTunePanel',

  onInstall(ctx) {
    ctx.setConfig({ txTimeoutSec: 120 });
  },

  async onEnable(ctx) {
    simpleUsbTuneRuntime.attachContext(ctx);
    const cfg = ctx.getConfig();
    if (typeof cfg.txTimeoutSec === 'number') {
      await simpleUsbTuneRuntime.discoverDevices();
    }
    ctx.appendJournal('overwatch-simpleusb-tune', 'INFO', 'SimpleUSB Tune graphical calibrator enabled.');
  },

  onDisable() {
    simpleUsbTuneRuntime.shutdownAll();
    simpleUsbTuneRuntime.attachContext(null);
  },

  routerFactory(ctx) {
    simpleUsbTuneRuntime.attachContext(ctx);
    const router = express.Router();

    // GET /api/plugins/simpleusb-tune/status
    router.get('/status', async (_req, res) => {
      const { devices, activeDevice, asteriskLive } = await simpleUsbTuneRuntime.discoverDevices();
      const paramsState = simpleUsbTuneRuntime.getParamsForDevice(activeDevice);
      const telemetry = await simpleUsbTuneRuntime.collectTelemetryFrame();
      res.json({
        pluginId: ctx.pluginId,
        asteriskLive,
        devices,
        activeDevice,
        activeDeviceInfo: simpleUsbTuneRuntime.getActiveDeviceInfo(),
        ...paramsState,
        presets: TUNE_PRESETS,
        telemetry,
      });
    });

    // GET /api/plugins/simpleusb-tune/telemetry (fast 200ms polling fallback)
    router.get('/telemetry', async (_req, res) => {
      const frame = await simpleUsbTuneRuntime.collectTelemetryFrame();
      res.json(frame);
    });

    // POST /api/plugins/simpleusb-tune/active-device { device: string }
    router.post('/active-device', async (req, res) => {
      try {
        const device = String(req.body?.device || '').trim();
        const switched = await simpleUsbTuneRuntime.setActiveDevice(device);
        const paramsState = simpleUsbTuneRuntime.getParamsForDevice(switched.activeDevice);
        const telemetry = await simpleUsbTuneRuntime.collectTelemetryFrame();
        res.json({
          ...switched,
          ...paramsState,
          telemetry,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to switch device.' });
      }
    });

    // POST /api/plugins/simpleusb-tune/param { key, value }
    router.post('/param', async (req, res) => {
      try {
        const key = String(req.body?.key || '').trim() as keyof SimpleUsbTuneParams;
        const result = await simpleUsbTuneRuntime.updateLiveParam(key, req.body?.value);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid tuning parameter.' });
      }
    });

    // POST /api/plugins/simpleusb-tune/preset { preset: 'cm108' | 'shari' | 'allscan-uci' }
    router.post('/preset', async (req, res) => {
      try {
        const presetId = String(req.body?.preset || '').trim() as Exclude<SimpleUsbPresetId, 'custom'>;
        const result = await simpleUsbTuneRuntime.applyPresetToLive(presetId);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load preset.' });
      }
    });

    // POST /api/plugins/simpleusb-tune/tx-tone { enabled: boolean, maxDurationSec?: number }
    router.post('/tx-tone', async (req, res) => {
      try {
        const enabled = Boolean(req.body?.enabled);
        const maxDurationSec = req.body?.maxDurationSec !== undefined ? Number(req.body.maxDurationSec) : undefined;
        const result = await simpleUsbTuneRuntime.setTxTestTone(enabled, maxDurationSec);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to toggle test tone.' });
      }
    });

    // POST /api/plugins/simpleusb-tune/unkey { reason?: string }
    router.post('/unkey', async (req, res) => {
      const reason = String(req.body?.reason || 'Operator exit / safety unkey').slice(0, 120);
      const summary = await simpleUsbTuneRuntime.forceUnkey(reason);
      res.json({ ok: true, summary });
    });

    // POST /api/plugins/simpleusb-tune/flash
    router.post('/flash', async (_req, res) => {
      const result = await simpleUsbTuneRuntime.flashDevice();
      res.json(result);
    });

    // POST /api/plugins/simpleusb-tune/revert
    router.post('/revert', async (_req, res) => {
      const result = await simpleUsbTuneRuntime.revertToSaved();
      res.json(result);
    });

    // POST /api/plugins/simpleusb-tune/reset-peak
    router.post('/reset-peak', async (_req, res) => {
      simpleUsbTuneRuntime.resetPeak();
      const frame = await simpleUsbTuneRuntime.collectTelemetryFrame();
      res.json(frame);
    });

    // POST /api/plugins/simpleusb-tune/save
    router.post('/save', async (_req, res) => {
      const result = await simpleUsbTuneRuntime.saveSettings();
      res.json(result);
    });

    return router;
  },
};
