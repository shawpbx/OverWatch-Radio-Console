import { execFile, spawn, type ChildProcess } from 'child_process';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { WebSocket } from 'ws';
import { SIMPLEUSB_PRESETS, type Asl3NodeEntry, type SimpleUsbPresetId } from './allstarlink3.ts';
import { store } from '../store.ts';
import type { PluginManifest, PluginRuntimeContext } from '../types.ts';

const execFileAsync = promisify(execFile);

const SIMPLEUSB_CONF_PATH = '/etc/asterisk/simpleusb.conf';
const DEVICE_STANZA_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;
const SIMPLEUSB_TUNE_MENU_CANDIDATES = [
  '/usr/sbin/simpleusb-tune-menu',
  '/usr/bin/simpleusb-tune-menu',
  '/usr/local/sbin/simpleusb-tune-menu',
  '/usr/local/bin/simpleusb-tune-menu',
];

const PTY_BRIDGE_SCRIPT = [
  'import fcntl, os, pty, select, signal, struct, sys, termios',
  'argv = sys.argv[1:]',
  'pid, fd = pty.fork()',
  'if pid == 0:',
  '    os.execvp(argv[0], argv)',
  'try:',
  '    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))',
  'except OSError:',
  '    pass',
  'def _cleanup(signum, frame):',
  '    try:',
  '        os.kill(pid, signal.SIGTERM)',
  '    except OSError:',
  '        pass',
  '    sys.exit(0)',
  'signal.signal(signal.SIGTERM, _cleanup)',
  'signal.signal(signal.SIGINT, _cleanup)',
  'stdin_open = True',
  'try:',
  '    while True:',
  '        rlist = [fd] + ([0] if stdin_open else [])',
  '        r, _, _ = select.select(rlist, [], [], 0.2)',
  '        if fd in r:',
  '            try:',
  '                data = os.read(fd, 4096)',
  '            except OSError:',
  '                break',
  '            if not data:',
  '                break',
  '            os.write(1, data)',
  '        if 0 in r:',
  '            data = os.read(0, 4096)',
  '            if not data:',
  '                stdin_open = False',
  '            else:',
  '                try:',
  '                    os.write(fd, data)',
  '                except OSError:',
  '                    break',
  '        wpid, _ = os.waitpid(pid, os.WNOHANG)',
  '        if wpid == pid:',
  '            while True:',
  '                rr, _, _ = select.select([fd], [], [], 0.05)',
  '                if not rr:',
  '                    break',
  '                try:',
  '                    rem = os.read(fd, 4096)',
  '                except OSError:',
  '                    break',
  '                if not rem:',
  '                    break',
  '                os.write(1, rem)',
  '            break',
  'finally:',
  '    try:',
  '        os.close(fd)',
  '    except OSError:',
  '        pass',
  '    try:',
  '        os.kill(pid, signal.SIGTERM)',
  '    except OSError:',
  '        pass',
].join('\n');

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
  device: string; // e.g. "20803", "1999", "usb"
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
  rxLevelPercent: number; // 0..100 mapped on 0..6.0 kHz bar (50% = 3.0 kHz sweet spot, 83.3% = 5.0 kHz clip)
  rxPeakPercent: number;
  rxEstimatedKhz: number; // 0.00..6.00 kHz
  rxRawDisplay: string;
  hardwareError?: string | null;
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

const CARRIERFROM_INT_TO_STR: Record<number, CarrierFromMode> = {
  0: 'no',
  2: 'vox',
  3: 'usb',
  4: 'usbinvert',
};

const CARRIERFROM_STR_TO_INT: Record<CarrierFromMode, number> = {
  no: 0,
  vox: 2,
  usb: 3,
  usbinvert: 4,
};

const CTCSSFROM_INT_TO_STR: Record<number, CtcssFromMode> = {
  0: 'no',
  1: 'usb',
  2: 'usbinvert',
};

const CTCSSFROM_STR_TO_INT: Record<CtcssFromMode, number> = {
  no: 0,
  usb: 1,
  usbinvert: 2,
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
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(999, Math.round(n)));
}

function toBit(value: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value !== 0 ? 1 : 0;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (['1', 'yes', 'true', 'on', 'enabled', 'enable'].includes(low)) return 1;
    if (['0', 'no', 'false', 'off', 'disabled', 'disable'].includes(low)) return 0;
  }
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

function stripAnsi(raw: string): string {
  return raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

function isCliCommandError(output: string): boolean {
  const low = output.toLowerCase();
  return (
    low.includes('no such command') ||
    low.includes('no such node') ||
    low.includes('node not found') ||
    low.includes('was not found') ||
    /device\s+\S+\s+not found/i.test(output) ||
    low.includes('usage:') ||
    low.includes('unable to connect to remote asterisk') ||
    low.includes('permission denied') ||
    low.includes('invalid')
  );
}

function extractSimpleUsbHardwareError(rawText: string): string | null {
  const cleaned = stripAnsi(rawText);
  for (const rawLine of cleaned.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      /associated usb device string .* was not found/i.test(line) ||
      /device\s+\S+\s+not found/i.test(line) ||
      /no active simple usb/i.test(line) ||
      /error opening usb/i.test(line)
    ) {
      return line;
    }
  }
  return null;
}

async function runAsteriskRx(cmd: string, timeoutMs = 4000): Promise<{ ok: boolean; stdout: string; stderr: string; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('asterisk', ['-rx', cmd], {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
    });
    const out = (stdout || '').trim();
    const err = (stderr || '').trim();
    const combined = `${out}${err ? `\n${err}` : ''}`.trim();
    if (!/unable to connect|permission denied/i.test(combined)) {
      const ok = !/No such command/i.test(combined);
      return { ok, stdout: out, stderr: err, output: combined };
    }
    // Graceful non-interactive sudo fallback if direct asterisk.ctl socket access was denied
    try {
      const sudoRes = await execFileAsync('sudo', ['-n', 'asterisk', '-rx', cmd], {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
      });
      const sOut = (sudoRes.stdout || '').trim();
      const sErr = (sudoRes.stderr || '').trim();
      const sCombined = `${sOut}${sErr ? `\n${sErr}` : ''}`.trim();
      const ok = !/unable to connect|permission denied|No such command/i.test(sCombined);
      return { ok, stdout: sOut, stderr: sErr, output: sCombined || combined };
    } catch {
      return { ok: false, stdout: out, stderr: err, output: combined };
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    const out = (e.stdout || '').trim();
    const errText = (e.stderr || e.message || '').trim();
    const combined = `${out}${errText ? `\n${errText}` : ''}`.trim();
    try {
      const sudoRes = await execFileAsync('sudo', ['-n', 'asterisk', '-rx', cmd], {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
      });
      const sOut = (sudoRes.stdout || '').trim();
      const sErr = (sudoRes.stderr || '').trim();
      const sCombined = `${sOut}${sErr ? `\n${sErr}` : ''}`.trim();
      const ok = !/unable to connect|permission denied|No such command/i.test(sCombined);
      return { ok, stdout: sOut, stderr: sErr, output: sCombined };
    } catch {
      return { ok: false, stdout: out, stderr: errText, output: combined };
    }
  }
}

interface ParsedStanza {
  stanza: string;
  devstr: string;
  params: SimpleUsbTuneParams;
}

/**
 * Parses all concrete (non-general, non-template) stanzas in `/etc/asterisk/simpleusb.conf`,
 * resolving Asterisk template inheritance such as `[20803](node-main)` from `[node-main](!)`.
 */
export function parseSimpleUsbConfFile(filePath = SIMPLEUSB_CONF_PATH): Map<string, ParsedStanza> {
  const result = new Map<string, ParsedStanza>();
  if (!fs.existsSync(filePath)) return result;

  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return result;
  }

  const templates = new Map<string, Record<string, string>>();
  const rawStanzas: Array<{ name: string; parents: string[]; kv: Record<string, string> }> = [];
  let currentKv: Record<string, string> | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const noComment = rawLine.replace(/;.*$/, '').trim();
    if (!noComment) continue;
    const secMatch = noComment.match(/^\[([^\]]+)\](?:\(([^)]*)\))?/);
    if (secMatch) {
      const secName = secMatch[1].trim();
      const paren = (secMatch[2] ?? '').trim();
      const isTemplate = paren === '!' || paren.split(',').map((s) => s.trim()).includes('!');
      const parents = paren
        ? paren
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s && s !== '!' && s !== '+')
        : [];
      const kv: Record<string, string> = {};
      if (isTemplate) {
        templates.set(secName, kv);
        currentKv = kv;
      } else if (secName.toLowerCase() === 'general') {
        currentKv = null;
      } else {
        const existing = rawStanzas.find((s) => s.name === secName);
        if (existing) {
          for (const p of parents) {
            if (!existing.parents.includes(p)) existing.parents.push(p);
          }
          currentKv = existing.kv;
        } else {
          rawStanzas.push({ name: secName, parents, kv });
          currentKv = kv;
        }
      }
      continue;
    }
    if (!currentKv) continue;
    const eqIdx = noComment.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = noComment.slice(0, eqIdx).trim().toLowerCase();
    const val = noComment.slice(eqIdx + 1).trim();
    if (key) currentKv[key] = val;
  }

  for (const stanza of rawStanzas) {
    if (!isValidDeviceStanza(stanza.name)) continue;
    const mergedKv: Record<string, string> = {};
    for (const parentName of stanza.parents) {
      const tpl = templates.get(parentName);
      if (tpl) Object.assign(mergedKv, tpl);
    }
    Object.assign(mergedKv, stanza.kv);
    const base = defaultTuneParams();
    result.set(stanza.name, {
      stanza: stanza.name,
      devstr: mergedKv.devstr || '',
      params: {
        rxmixerset: clampMixer(mergedKv.rxmixerset, base.rxmixerset),
        txmixaset: clampMixer(mergedKv.txmixaset, base.txmixaset),
        txmixbset: clampMixer(mergedKv.txmixbset, base.txmixbset),
        carrierfrom: sanitizeCarrierFrom(mergedKv.carrierfrom, base.carrierfrom),
        ctcssfrom: sanitizeCtcssFrom(mergedKv.ctcssfrom, base.ctcssfrom),
        invertptt: toBit(mergedKv.invertptt, base.invertptt),
        rxboost: toBit(mergedKv.rxboost, base.rxboost),
        plfilter: toBit(mergedKv.plfilter, base.plfilter),
        preemphasis: toBit(mergedKv.preemphasis, base.preemphasis),
        deemphasis: toBit(mergedKv.deemphasis, base.deemphasis),
        echomode: toBit(mergedKv.echomode, 0),
      },
    });
  }

  return result;
}

/**
 * Surgically updates ONLY the tunable keys inside stanza `[device]` of `/etc/asterisk/simpleusb.conf`.
 * Never alters `devstr`, comments, `[general]`, `[node-main](!)`, or any other node's stanza.
 * Preserves existing file group ownership (e.g. `asterisk`) and `0660` permissions on atomic write.
 */
export function updateSimpleUsbConfStanzaInPlace(
  device: string,
  params: SimpleUsbTuneParams,
  filePath = SIMPLEUSB_CONF_PATH
): { ok: boolean; updatedKeys: string[]; warning?: string } {
  try {
    if (!isValidDeviceStanza(device)) {
      return { ok: false, updatedKeys: [], warning: 'Invalid SimpleUSB stanza name.' };
    }
    if (!fs.existsSync(filePath)) {
      return { ok: false, updatedKeys: [], warning: `${filePath} does not exist.` };
    }

    const formatted = new Map<string, string>([
      ['rxmixerset', String(clampMixer(params.rxmixerset, 500))],
      ['txmixaset', String(clampMixer(params.txmixaset, 500))],
      ['txmixbset', String(clampMixer(params.txmixbset, 0))],
      ['carrierfrom', sanitizeCarrierFrom(params.carrierfrom, 'usbinvert')],
      ['ctcssfrom', sanitizeCtcssFrom(params.ctcssfrom, 'no')],
      ['invertptt', String(toBit(params.invertptt, 0))],
      ['rxboost', String(toBit(params.rxboost, 0))],
      ['plfilter', String(toBit(params.plfilter, 1))],
      ['preemphasis', String(toBit(params.preemphasis, 0))],
      ['deemphasis', String(toBit(params.deemphasis, 0))],
    ]);

    const prevStat = fs.statSync(filePath);
    const original = fs.readFileSync(filePath, 'utf-8');
    const newline = original.includes('\r\n') ? '\r\n' : '\n';
    const lines = original.split(/\r?\n/);

    let sectionStart = -1;
    let sectionEnd = lines.length;
    for (let i = 0; i < lines.length; i++) {
      const noComment = lines[i].replace(/;.*$/, '').trim();
      const secMatch = noComment.match(/^\[([^\]]+)\]/);
      if (!secMatch) continue;
      const secName = secMatch[1].trim();
      if (sectionStart < 0) {
        if (secName === device) {
          sectionStart = i;
        }
      } else {
        sectionEnd = i;
        break;
      }
    }

    if (sectionStart < 0) {
      return {
        ok: false,
        updatedKeys: [],
        warning: `Stanza [${device}] was not found in ${filePath}.`,
      };
    }

    const seenKeys = new Set<string>();
    const updatedKeys: string[] = [];

    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      const rawLine = lines[i];
      const commentIdx = rawLine.indexOf(';');
      const codePart = commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
      const commentPart = commentIdx >= 0 ? rawLine.slice(commentIdx) : '';
      const trimmedCode = codePart.trim();
      if (!trimmedCode) continue;
      const eqIdx = trimmedCode.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmedCode.slice(0, eqIdx).trim().toLowerCase();
      if (!formatted.has(key)) continue;

      const nextVal = formatted.get(key)!;
      lines[i] = commentPart ? `${key} = ${nextVal} ${commentPart}` : `${key} = ${nextVal}`;
      seenKeys.add(key);
      updatedKeys.push(key);
    }

    const missingLines: string[] = [];
    for (const [key, val] of formatted.entries()) {
      if (!seenKeys.has(key)) {
        missingLines.push(`${key} = ${val}`);
        updatedKeys.push(key);
      }
    }

    if (missingLines.length > 0) {
      let insertAt = sectionEnd;
      while (insertAt > sectionStart + 1 && lines[insertAt - 1].trim() === '') {
        insertAt -= 1;
      }
      lines.splice(insertAt, 0, ...missingLines);
    }

    const nextContent = lines.join(newline);
    const tmpPath = path.join(path.dirname(filePath), `.simpleusb.conf.tmp.${process.pid}.${Date.now()}`);
    fs.writeFileSync(tmpPath, nextContent, { encoding: 'utf-8', mode: 0o660 });
    try {
      fs.chmodSync(tmpPath, prevStat.mode & 0o777);
    } catch {
      // ignore chmod errors
    }
    try {
      fs.chownSync(tmpPath, -1, prevStat.gid);
    } catch {
      // ignore gid preservation errors (setgid directory handles it)
    }
    fs.renameSync(tmpPath, filePath);

    return { ok: true, updatedKeys };
  } catch (err) {
    return { ok: false, updatedKeys: [], warning: err instanceof Error ? err.message : String(err) };
  }
}

function getAsl3ConfiguredNodes(): Asl3NodeEntry[] {
  const aslRec = store.get().plugins.allstarlink3;
  const nodes = (aslRec?.config as { nodes?: Asl3NodeEntry[] } | undefined)?.nodes;
  return Array.isArray(nodes) ? nodes : [];
}

// ---------------------------------------------------------------------------
// Real-time RX Deviation Meter Calibration & Parsing
// ---------------------------------------------------------------------------

interface RxScaleCalibration {
  col3k: number;
  col5k: number;
}

interface ParsedRxReading {
  levelPercent: number; // 0..100 mapped on 0..6.0 kHz UI scale (50% = 3.0 kHz, 83.3% = 5.0 kHz)
  estimatedKhz: number; // 0.00..6.00 kHz
  rawLine: string;
}

function khzToReading(khzRaw: number, rawLine: string): ParsedRxReading {
  const khz = Math.max(0, Math.min(6, Number.isFinite(khzRaw) ? khzRaw : 0));
  const levelPercent = Math.max(0, Math.min(100, Math.round((khz / 6) * 100)));
  return {
    levelPercent,
    estimatedKhz: Number(khz.toFixed(2)),
    rawLine,
  };
}

function raw8000ToReading(rawVal: number, rawLine: string): ParsedRxReading {
  const clamped = Math.max(0, Math.min(8000, Math.round(rawVal)));
  // In chan_simpleusb, 3000 = 3.0 kHz nominal, 5000 = 5.0 kHz clip
  return khzToReading(clamped / 1000, rawLine);
}

export function detectRxScaleCalibration(rawText: string): RxScaleCalibration | null {
  const cleaned = stripAnsi(rawText);
  for (const line of cleaned.split(/[\r\n]+/)) {
    if (!/3\s*k?hz/i.test(line) || !/5\s*k?hz/i.test(line)) continue;
    const m3 = line.match(/(v\s*[-–]+\s*3\s*k?hz|3\s*k?hz)/i);
    const m5 = line.match(/(v\s*[-–]+\s*5\s*k?hz|5\s*k?hz)/i);
    if (m3 && m5 && typeof m3.index === 'number' && typeof m5.index === 'number') {
      const col3k = m3.index;
      const col5k = m5.index;
      if (col3k >= 4 && col5k > col3k + 2) {
        return { col3k, col5k };
      }
    }
  }
  return null;
}

function calibratedBarToReading(
  rightmost: number,
  barInnerLength: number,
  barStartCol: number,
  rawLine: string,
  calibration?: RxScaleCalibration | null
): ParsedRxReading {
  if (calibration) {
    const c3 = calibration.col3k - barStartCol;
    const c5 = calibration.col5k - barStartCol;
    if (c3 >= 4 && c5 > c3 + 2) {
      const khz =
        rightmost <= c3
          ? (rightmost / c3) * 3.0
          : 3.0 + ((rightmost - c3) / (c5 - c3)) * 2.0;
      return khzToReading(khz, rawLine);
    }
  }
  const ratio = (rightmost + 1) / Math.max(1, barInnerLength);
  return raw8000ToReading(Math.round(ratio * 8000), rawLine);
}

/**
 * Parses live RX deviation bargraph or numeric output from `simpleusb-tune-menu` Option 2
 * or `susb tune rxd` / `susb tune menu-support 2`.
 */
export function parseRxDisplayOutput(
  rawText: string,
  calibration?: RxScaleCalibration | null
): ParsedRxReading | null {
  const cleaned = stripAnsi(rawText);
  if (!cleaned.trim()) return null;

  const frames = cleaned
    .split(/[\r\n]+/)
    .filter((line) => line.trim().length > 0)
    .reverse();

  for (const rawLine of frames) {
    const line = rawLine.trim();
    // Skip ruler/header/menu prompt lines
    if (/^[0-9\s]{12,}$/.test(line)) continue;
    if (/3\s*k?hz/i.test(line) && !/[|[\]=>#*+]/.test(line)) continue;
    if (
      /current setting|rx channel is|active simple usb|enter new value|please enter|rx voice display/i.test(line)
    ) {
      continue;
    }

    // 1) Enclosed ASCII bargraph: "|=========>          |" or "[=====>   ]"
    const barMatch = rawLine.match(/[|\[]([^|\[\]]{4,160})[|\]]/);
    if (barMatch) {
      const inner = barMatch[1];
      const barStartCol = (barMatch.index ?? 0) + 1;
      const hasBarChars = /[=>#*+]/.test(inner);
      const isEmptyBar = /^[\s.\-_0-9kKhHzZ]+$/.test(inner) && !/[a-zA-Z]{5,}/.test(inner);
      if (hasBarChars) {
        let rightmost = -1;
        for (let i = 0; i < inner.length; i++) {
          const ch = inner[i];
          if (ch === '=' || ch === '>' || ch === '#' || ch === '*' || ch === '+') {
            rightmost = i;
          }
        }
        if (rightmost >= 0) {
          return calibratedBarToReading(rightmost, inner.length, barStartCol, line, calibration);
        }
      } else if (isEmptyBar) {
        return khzToReading(0, line);
      }
    }

    // 1b) Leading-pipe open bargraph: "|=========>   "
    const openBarMatch = rawLine.match(/\|([=>#*+\s.\-_]{4,160})$/);
    if (openBarMatch) {
      const inner = openBarMatch[1];
      const barStartCol = (openBarMatch.index ?? 0) + 1;
      let rightmost = -1;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch === '=' || ch === '>' || ch === '#' || ch === '*' || ch === '+') {
          rightmost = i;
        }
      }
      if (rightmost >= 0) {
        return calibratedBarToReading(rightmost, Math.max(inner.length, 50), barStartCol, line, calibration);
      }
      if (/^[\s.\-_]+$/.test(inner)) {
        return khzToReading(0, line);
      }
    }

    // 1c) Bare ASCII bargraph: "==========>"
    const bareBarMatch = line.match(/^([=>#*+]{2,120})\s*$/);
    if (bareBarMatch) {
      const barLen = bareBarMatch[1].length;
      const width = Math.max(barLen, 50);
      return raw8000ToReading(Math.round((barLen / width) * 8000), line);
    }

    // 2) Explicit decimal kHz reading (ignoring scale ruler headers)
    const khzMatches = [...line.matchAll(/(\d+(?:\.\d+)?)\s*khz\b/gi)];
    if (khzMatches.length === 1 && !/target|nominal|peak\s*5/i.test(line)) {
      const khz = Number(khzMatches[0][1]);
      if (Number.isFinite(khz) && khz >= 0 && khz <= 12) {
        return khzToReading(khz, line);
      }
    }

    // 3) Key-value numeric level: "rxvoice=3250", "Level: 3250", "Peak: 12000"
    const kvMatch = line.match(/(?:level|rxvoice|rxpeak|voice|peak|meter|rxdisplay|rxd)\s*[:=]\s*(\d+(?:\.\d+)?)/i);
    if (kvMatch) {
      const val = Number(kvMatch[1]);
      if (Number.isFinite(val)) {
        return raw8000ToReading(val > 8500 ? Math.round((val / 32767) * 8000) : val, line);
      }
    }

    // 4) Standalone numeric meter value
    if (/^\d{1,5}$/.test(line)) {
      const val = Number(line);
      if (Number.isFinite(val)) {
        return raw8000ToReading(val > 8500 ? Math.round((val / 32767) * 8000) : val, line);
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// ASL3 `susb tune menu-support 0` CSV, `simpleusb-tune-menu` Screen, and Signal Parsers
// ---------------------------------------------------------------------------

interface ParsedMenuSupport0Csv {
  rawInts: number[];
  patch: Partial<SimpleUsbTuneParams>;
}

/**
 * Parses `susb tune menu-support 0` 12-field CSV from ASL3 chan_simpleusb.so:
 * [0] txmixaset, [1] txmixbset, [2] rxboost, [3] preemphasis, [4] deemphasis,
 * [5] echomode, [6] plfilter, [7] invertptt, [8] carrierfrom, [9] ctcssfrom,
 * [10] rxondelay, [11] txoffdelay
 */
export function parseMenuSupport0Csv(rawText: string): ParsedMenuSupport0Csv | null {
  const cleaned = stripAnsi(rawText);
  for (const rawLine of cleaned.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!/^-?\d+(?:,-?\d+){9,}$/.test(line)) continue;
    const nums = line.split(',').map((s) => Number(s));
    if (nums.length < 10 || nums.some((n) => !Number.isFinite(n))) continue;
    const patch: Partial<SimpleUsbTuneParams> = {
      txmixaset: clampMixer(nums[0], 500),
      txmixbset: clampMixer(nums[1], 0),
      rxboost: nums[2] !== 0 ? 1 : 0,
      preemphasis: nums[3] !== 0 ? 1 : 0,
      deemphasis: nums[4] !== 0 ? 1 : 0,
      echomode: nums[5] !== 0 ? 1 : 0,
      plfilter: nums[6] !== 0 ? 1 : 0,
      invertptt: nums[7] !== 0 ? 1 : 0,
    };
    const carrierStr = CARRIERFROM_INT_TO_STR[nums[8]];
    if (carrierStr) patch.carrierfrom = carrierStr;
    const ctcssStr = CTCSSFROM_INT_TO_STR[nums[9]];
    if (ctcssStr) patch.ctcssfrom = ctcssStr;
    return { rawInts: nums, patch };
  }
  return null;
}

function parseTuneLevelValue(rawText: string): number | null {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned || isCliCommandError(cleaned)) return null;
  for (const rawLine of cleaned.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match =
      line.match(
        /(?:current(?:ly)?\s+(?:setting|set\s+to)|changed\s+setting[^0-9]*to|(?:rx|tx\s*[ab]?)[^0-9:=]*[:=]\s*|is\s+)(\d{1,3})\b/i
      ) ||
      line.match(/(?:Set Rx Voice Level|Set Transmit [AB] Level).*currently\s+'(\d{1,3})'/i) ||
      line.match(/^(\d{1,3})$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 999) return n;
    }
  }
  return null;
}

/**
 * Parses the human-readable menu screen printed by `simpleusb-tune-menu`.
 * Scans top-to-bottom so the last rendered menu state wins.
 */
export function parseSimpleUsbTuneMenuText(rawText: string): {
  found: boolean;
  patch: Partial<SimpleUsbTuneParams>;
} {
  const cleaned = stripAnsi(rawText);
  const patch: Partial<SimpleUsbTuneParams> = {};
  let found = false;

  for (const rawLine of cleaned.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line) continue;

    let m = line.match(/^2\)\s+.*?\(currently\s+'(\d{1,3})'\)/i);
    if (m) {
      patch.rxmixerset = clampMixer(m[1], 500);
      found = true;
      continue;
    }
    m = line.match(/^3\)\s+.*?\(currently\s+'(\d{1,3})'\)/i);
    if (m) {
      patch.txmixaset = clampMixer(m[1], 500);
      found = true;
      continue;
    }
    m = line.match(/^4\)\s+.*?\(currently\s+'(\d{1,3})'\)/i);
    if (m) {
      patch.txmixbset = clampMixer(m[1], 0);
      found = true;
      continue;
    }
    m = line.match(/^B\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      patch.rxboost = toBit(m[1], 0);
      found = true;
      continue;
    }
    m = line.match(/^C\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      patch.preemphasis = toBit(m[1], 0);
      found = true;
      continue;
    }
    m = line.match(/^D\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      patch.deemphasis = toBit(m[1], 0);
      found = true;
      continue;
    }
    m = line.match(/^E\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      patch.echomode = toBit(m[1], 0);
      found = true;
      continue;
    }
    m = line.match(/^G\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      patch.plfilter = toBit(m[1], 1);
      found = true;
      continue;
    }
    m = line.match(/^H\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      const low = m[1].trim().toLowerCase();
      patch.invertptt = low === 'open' || low === 'inverted' || toBit(low, 0) === 1 ? 1 : 0;
      found = true;
      continue;
    }
    m = line.match(/^I\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      const low = m[1].trim().toLowerCase();
      if (low === 'no' || low === 'usb' || low === 'usbinvert' || low === 'vox') {
        patch.carrierfrom = low;
        found = true;
      }
      continue;
    }
    m = line.match(/^J\)\s+.*?\(currently\s+'([^']+)'\)/i);
    if (m) {
      const low = m[1].trim().toLowerCase();
      if (low === 'no' || low === 'usb' || low === 'usbinvert') {
        patch.ctcssfrom = low;
        found = true;
      }
      continue;
    }
  }

  return { found, patch };
}

function parseSusbStatusOutput(rawText: string, base: SimpleUsbTuneParams): SimpleUsbTuneParams {
  const next: SimpleUsbTuneParams = { ...base };
  const text = stripAnsi(rawText);

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const rxCurrently = line.match(/rx\s+(?:voice\s+)?level\s+currently\s+set\s+to\s+(\d{1,3})\b/i);
    if (rxCurrently) {
      next.rxmixerset = clampMixer(rxCurrently[1], next.rxmixerset);
      continue;
    }
    const txACurrently = line.match(/tx\s+a\s+level\s+currently\s+set\s+to\s+(\d{1,3})\b/i);
    if (txACurrently) {
      next.txmixaset = clampMixer(txACurrently[1], next.txmixaset);
      continue;
    }
    const txBCurrently = line.match(/tx\s+b\s+level\s+currently\s+set\s+to\s+(\d{1,3})\b/i);
    if (txBCurrently) {
      next.txmixbset = clampMixer(txBCurrently[1], next.txmixbset);
      continue;
    }

    const sepMatch = line.match(/^([^:=]+?)\s*[:=]\s*(.+)$/);
    if (!sepMatch) continue;
    const key = sepMatch[1].trim().toLowerCase().replace(/[\s_-]+/g, '');
    const val = sepMatch[2].trim();

    if (key === 'rxmixerset' || key === 'rxvoicelevel' || key === 'rxlevel') {
      next.rxmixerset = clampMixer(val, next.rxmixerset);
    } else if (key === 'txmixaset' || key === 'txalevel' || key === 'txmixalevel' || key === 'txvoicealevel') {
      next.txmixaset = clampMixer(val, next.txmixaset);
    } else if (key === 'txmixbset' || key === 'txblevel' || key === 'txmixblevel' || key === 'txvoiceblevel') {
      next.txmixbset = clampMixer(val, next.txmixbset);
    } else if (key === 'rxboost' || key === 'rxboost20db') {
      next.rxboost = toBit(val, next.rxboost);
    } else if (key === 'preemphasis') {
      next.preemphasis = toBit(val, next.preemphasis);
    } else if (key === 'deemphasis') {
      next.deemphasis = toBit(val, next.deemphasis);
    } else if (key === 'plfilter') {
      next.plfilter = toBit(val, next.plfilter);
    } else if (key === 'invertptt') {
      next.invertptt = toBit(val, next.invertptt);
    } else if (key === 'pttmode') {
      next.invertptt = val.toLowerCase().includes('open') ? 1 : toBit(val, next.invertptt);
    } else if (key === 'carrierfrom' || key === 'cosfrom') {
      const low = val.toLowerCase();
      if (low === 'no' || low === 'usb' || low === 'usbinvert' || low === 'vox') {
        next.carrierfrom = low;
      }
    } else if (key === 'ctcssfrom') {
      const low = val.toLowerCase();
      if (low === 'no' || low === 'usb' || low === 'usbinvert') {
        next.ctcssfrom = low;
      }
    } else if (key === 'echomode' || key === 'echo') {
      next.echomode = toBit(val, next.echomode);
    }
  }

  const csv = parseMenuSupport0Csv(text);
  if (csv) {
    Object.assign(next, csv.patch);
  }

  return next;
}

/**
 * Parses COS, CTCSS, and PTT states from `susb tune status`, `susb show settings`,
 * `susb tune menu-support v`, or `simpleusb-tune-menu` Option V tabular/CSV output.
 */
export function parseHardwareSignals(raw: string): {
  found: boolean;
  cos: 'asserted' | 'idle';
  ctcss: 'detected' | 'idle';
  ptt: 'keyed' | 'idle';
} {
  const text = stripAnsi(raw);
  let found = false;
  let cos: 'asserted' | 'idle' = 'idle';
  let ctcss: 'detected' | 'idle' = 'idle';
  let ptt: 'keyed' | 'idle' = 'idle';

  const isHigh = (v: string) => {
    const u = v.trim().toUpperCase();
    return u.includes('KEYED') || u.includes('ACTIVE') || u.includes('ASSERT') || u.includes('DETECT') || u === '1' || u === 'HIGH' || u === 'TRUE';
  };
  const isKnown = (v: string) => {
    const u = v.trim().toUpperCase();
    return isHigh(u) || u.includes('CLEAR') || u.includes('IDLE') || u === '0' || u === 'LOW' || u === 'FALSE';
  };

  for (const rawLine of text.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const cosIn = line.match(/COS\s*(?:\(?\s*(?:INPUT|COMPOSITE|REAL)\s*\)?|IN|COMP)?\s*[:=]\s*([A-Za-z0-9]+)/i);
    if (cosIn && isKnown(cosIn[1])) {
      found = true;
      if (isHigh(cosIn[1])) cos = 'asserted';
      continue;
    }
    const rxKeyed = line.match(/\bRXKEYED\s*[:=]\s*([A-Za-z0-9]+)/i);
    if (rxKeyed && isKnown(rxKeyed[1])) {
      found = true;
      if (isHigh(rxKeyed[1])) cos = 'asserted';
      continue;
    }
    const ctcssM = line.match(/CTCSS\s*(?:\(?\s*(?:INPUT|DECODE)\s*\)?|IN)?\s*[:=]\s*([A-Za-z0-9]+)/i);
    if (ctcssM && isKnown(ctcssM[1])) {
      found = true;
      if (isHigh(ctcssM[1])) ctcss = 'detected';
      continue;
    }
    const pttM = line.match(/\b(?:PTT|TXKEYED)\s*(?:OUT(?:PUT)?|STATE)?\s*[:=]\s*([A-Za-z0-9]+)/i);
    if (pttM && isKnown(pttM[1])) {
      found = true;
      if (isHigh(pttM[1])) ptt = 'keyed';
      continue;
    }

    // Tabular or CSV row from `simpleusb-tune-menu` Option V:
    // "   KEYED          KEYED          CLEAR          CLEAR"
    // or "CLEAR,CLEAR,CLEAR,CLEAR"
    const cols = line.split(/[\s,]+/).filter(Boolean);
    if (cols.length >= 4 && cols.slice(0, 4).every((c) => /^(CLEAR|KEYED|ACTIVE|IDLE)$/i.test(c))) {
      found = true;
      cos = isHigh(cols[0]) || isHigh(cols[1]) ? 'asserted' : 'idle';
      ctcss = isHigh(cols[2]) ? 'detected' : 'idle';
      ptt = isHigh(cols[3]) ? 'keyed' : 'idle';
    }
  }

  return { found, cos, ctcss, ptt };
}

interface MenuStep {
  expect: RegExp;
  send: string | ((matchedText: string, fullOutput: string) => string);
  timeoutMs?: number;
  delayBeforeSendMs?: number;
  stopAfterSendIfMatch?: RegExp;
  stopAfterSendIf?: (matchedText: string, fullOutput: string) => boolean;
}

class SimpleUsbTuneRuntime {
  private activeDevice = '';
  private devices: SimpleUsbDeviceInfo[] = [];
  private savedByDevice = new Map<string, SimpleUsbTuneParams>();
  private liveByDevice = new Map<string, SimpleUsbTuneParams>();
  private memoryOverrides = new Map<string, Partial<SimpleUsbTuneParams>>();
  private asteriskLive = false;
  private moduleLoaded = false;
  private lastHardwareError: string | null = null;

  // TX Safety Interlock state (server-authoritative)
  private txToneActive = false;
  private txToneDevice: string | null = null;
  private txToneMethod: 'cop4' | 'susb-t' = 'cop4';
  private txToneMaxSec = 60;
  private txToneExpiresAtMs: number | null = null;
  private txToneTimer: NodeJS.Timeout | null = null;

  // Live RX Audio Meter PTY stream state
  private rxStreamProc: ChildProcess | null = null;
  private rxStreamMode: 'menu-pty' | 'rxd' | null = null;
  private rxStreamInOption2 = false;
  private rxStreamDevice: string | null = null;
  private rxStreamWatchdog: NodeJS.Timeout | null = null;
  private rxStreamBuffer = '';
  private rxStreamScaleCal: RxScaleCalibration | null = null;
  private rxStreamLatest: ParsedRxReading | null = null;
  private rxStreamLatestAt = 0;
  private rxStreamLatestRaw = '';
  private rxStreamUnsupported = false;
  private rxStreamSingleShot = false;
  private rxStreamStartedAt = 0;
  private preferredPollCmd: string | null = null;
  private preferredSignalsCmd: string | null = null;
  private signalsDirectFailed = false;
  private cachedMenuBinPath: string | null | undefined = undefined;
  private cachedHasPython3: boolean | undefined = undefined;
  private menuOpChain: Promise<unknown> = Promise.resolve();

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

  private withMenuLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.menuOpChain.then(fn, fn);
    this.menuOpChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async findSimpleUsbTuneMenuBinary(): Promise<string | null> {
    if (this.cachedMenuBinPath !== undefined) return this.cachedMenuBinPath;
    for (const p of SIMPLEUSB_TUNE_MENU_CANDIDATES) {
      if (fs.existsSync(p)) {
        this.cachedMenuBinPath = p;
        return p;
      }
    }
    try {
      const { stdout } = await execFileAsync('which', ['simpleusb-tune-menu'], { timeout: 2000 });
      const found = stdout.trim();
      if (found && fs.existsSync(found)) {
        this.cachedMenuBinPath = found;
        return found;
      }
    } catch {
      // not on PATH
    }
    this.cachedMenuBinPath = null;
    return null;
  }

  private async hasPython3(): Promise<boolean> {
    if (this.cachedHasPython3 !== undefined) return this.cachedHasPython3;
    try {
      await execFileAsync('python3', ['--version'], { timeout: 2000 });
      this.cachedHasPython3 = true;
    } catch {
      this.cachedHasPython3 = false;
    }
    return this.cachedHasPython3;
  }

  private async spawnSimpleUsbMenuProcess(binPath: string): Promise<ChildProcess> {
    const usePty = await this.hasPython3();
    if (usePty) {
      return spawn('python3', ['-u', '-c', PTY_BRIDGE_SCRIPT, binPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
    return spawn(binPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  private async ensureAsteriskActiveDevice(device: string): Promise<{
    ok: boolean;
    activeDevice: string | null;
    output: string;
    error?: string;
  }> {
    if (!device || !isValidDeviceStanza(device)) {
      return { ok: false, activeDevice: null, output: '', error: 'Invalid SimpleUSB device name.' };
    }
    const parseActive = (text: string): string | null => {
      for (const line of stripAnsi(text).split(/\r?\n/)) {
        const m =
          line.match(/(?:set to|is)\s+\[?([0-9A-Za-z_-]{1,32})\]?/i) ||
          line.match(/Active\s+SimpleUSB\s+(?:stanza|device)\s+is\s+\[?([0-9A-Za-z_-]{1,32})\]?/i);
        if (m && isValidDeviceStanza(m[1])) return m[1];
      }
      return null;
    };

    const currentRes = await runAsteriskRx('susb active', 3000);
    if (!currentRes.ok && /unable to connect|permission denied/i.test(currentRes.output)) {
      this.asteriskLive = false;
      return {
        ok: false,
        activeDevice: null,
        output: currentRes.output,
        error: 'Unable to connect to Asterisk (/var/run/asterisk/asterisk.ctl).',
      };
    }

    let currentActive = parseActive(currentRes.output);
    if (currentActive === device) {
      this.asteriskLive = true;
      return { ok: true, activeDevice: device, output: currentRes.output };
    }

    const switchRes = await runAsteriskRx(`susb active ${device}`, 3500);
    const hwErr = extractSimpleUsbHardwareError(switchRes.output);
    if (hwErr) {
      this.lastHardwareError = hwErr;
      return { ok: false, activeDevice: currentActive, output: switchRes.output, error: hwErr };
    }

    const switched = parseActive(switchRes.output);
    if (switched === device || (switchRes.ok && !isCliCommandError(switchRes.output))) {
      this.asteriskLive = true;
      this.lastHardwareError = null;
      return { ok: true, activeDevice: device, output: switchRes.output };
    }

    // Re-verify active stanza
    const verifyRes = await runAsteriskRx('susb active', 2500);
    currentActive = parseActive(verifyRes.output);
    if (currentActive === device) {
      this.asteriskLive = true;
      this.lastHardwareError = null;
      return { ok: true, activeDevice: device, output: verifyRes.output };
    }

    return {
      ok: false,
      activeDevice: currentActive,
      output: [switchRes.output, verifyRes.output].filter(Boolean).join('\n'),
      error: `Asterisk could not select SimpleUSB stanza [${device}] (active is [${currentActive || 'none'}]). Verify [${device}] is in /etc/asterisk/simpleusb.conf and chan_simpleusb.so is loaded.`,
    };
  }

  private async runSimpleUsbMenuSteps(
    device: string,
    steps: MenuStep[],
    overallTimeoutMs = 15_000
  ): Promise<{ ok: boolean; output: string; binPath: string | null; hardwareError?: string | null }> {
    const binPath = await this.findSimpleUsbTuneMenuBinary();
    if (!binPath) {
      return { ok: false, output: 'simpleusb-tune-menu binary not found on host.', binPath: null };
    }

    return this.withMenuLock(async () => {
      // Stop live RX meter PTY if running so two menu sessions never collide
      this.stopRxDisplayStream();
      const act = await this.ensureAsteriskActiveDevice(device);
      if (!act.ok) {
        return {
          ok: false,
          output: act.output || act.error || '',
          binPath,
          hardwareError: act.error || null,
        };
      }

      return new Promise<{ ok: boolean; output: string; binPath: string | null; hardwareError?: string | null }>(
        (resolve) => {
          void this.spawnSimpleUsbMenuProcess(binPath)
            .then((proc) => {
              let cleanOutput = '';
              let cursor = 0;
              let stepIdx = 0;
              let waitingDelay = false;
              let settled = false;
              let stepTimer: NodeJS.Timeout | null = null;
              let overallTimer: NodeJS.Timeout | null = null;

              const finish = (ok: boolean, explicitHwErr?: string | null) => {
                if (settled) return;
                settled = true;
                if (stepTimer) clearTimeout(stepTimer);
                if (overallTimer) clearTimeout(overallTimer);
                try {
                  proc.stdin?.end();
                } catch {
                  // ignore
                }
                try {
                  proc.kill('SIGTERM');
                } catch {
                  // ignore
                }
                const hwErr = explicitHwErr ?? extractSimpleUsbHardwareError(cleanOutput);
                resolve({ ok: hwErr ? false : ok, output: cleanOutput.trim(), binPath, hardwareError: hwErr });
              };

              const armStepTimeout = () => {
                if (stepTimer) clearTimeout(stepTimer);
                const cur = steps[stepIdx];
                if (!cur) return;
                stepTimer = setTimeout(() => {
                  if (stepIdx >= steps.length - 1) {
                    try {
                      proc.stdin?.write('\n0\n');
                    } catch {
                      // ignore
                    }
                    setTimeout(() => finish(stepIdx > 0), 300);
                  } else {
                    finish(false);
                  }
                }, cur.timeoutMs ?? 6000);
              };

              const checkSteps = () => {
                if (settled || waitingDelay) return;

                const hwErr = extractSimpleUsbHardwareError(cleanOutput.slice(cursor));
                if (hwErr) {
                  try {
                    proc.stdin?.write('0\n');
                  } catch {
                    // ignore
                  }
                  setTimeout(() => finish(false, hwErr), 150);
                  return;
                }

                if (stepIdx >= steps.length) return;
                const cur = steps[stepIdx];
                const slice = cleanOutput.slice(cursor);
                const m = slice.match(cur.expect);
                if (!m || typeof m.index !== 'number') return;

                const matchedText = m[0];
                cursor += m.index + matchedText.length;
                stepIdx += 1;
                if (stepTimer) {
                  clearTimeout(stepTimer);
                  stepTimer = null;
                }

                const toSend = typeof cur.send === 'function' ? cur.send(matchedText, cleanOutput) : cur.send;
                const shouldFinishNow =
                  Boolean(cur.stopAfterSendIfMatch?.test(matchedText)) ||
                  Boolean(cur.stopAfterSendIf?.(matchedText, cleanOutput));

                const sendNow = () => {
                  if (settled) return;
                  waitingDelay = false;
                  try {
                    proc.stdin?.write(toSend);
                  } catch {
                    finish(false);
                    return;
                  }
                  if (shouldFinishNow || stepIdx >= steps.length) {
                    stepIdx = steps.length;
                    stepTimer = setTimeout(() => finish(true), 1800);
                  } else {
                    armStepTimeout();
                    checkSteps();
                  }
                };

                if (cur.delayBeforeSendMs && cur.delayBeforeSendMs > 0) {
                  waitingDelay = true;
                  setTimeout(sendNow, cur.delayBeforeSendMs);
                } else {
                  sendNow();
                }
              };

              overallTimer = setTimeout(() => finish(stepIdx >= steps.length), overallTimeoutMs);
              armStepTimeout();

              const onData = (chunk: Buffer) => {
                const text = stripAnsi(chunk.toString('utf8'));
                cleanOutput = (cleanOutput + text).slice(-16_384);
                checkSteps();
              };

              proc.stdout?.on('data', onData);
              proc.stderr?.on('data', onData);
              proc.on('error', () => finish(false));
              proc.on('close', () => finish(stepIdx >= steps.length));
            })
            .catch((err) => {
              resolve({ ok: false, output: err instanceof Error ? err.message : String(err), binPath });
            });
        }
      );
    });
  }

  stopRxDisplayStream(): void {
    if (this.rxStreamWatchdog) {
      clearTimeout(this.rxStreamWatchdog);
      this.rxStreamWatchdog = null;
    }
    if (this.rxStreamProc) {
      const proc = this.rxStreamProc;
      const mode = this.rxStreamMode;
      this.rxStreamProc = null;
      this.rxStreamMode = null;
      this.rxStreamInOption2 = false;
      try {
        if (mode === 'menu-pty') {
          proc.stdin?.write('\n0\n');
          proc.stdin?.end();
        }
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }, mode === 'menu-pty' ? 180 : 0);
    }
    this.rxStreamBuffer = '';
    this.rxStreamScaleCal = null;
    this.rxStreamLatest = null;
    this.rxStreamLatestAt = 0;
  }

  private touchRxStreamWatchdog(): void {
    if (this.rxStreamWatchdog) clearTimeout(this.rxStreamWatchdog);
    this.rxStreamWatchdog = setTimeout(() => {
      this.stopRxDisplayStream();
    }, 8000);
    this.rxStreamWatchdog.unref();
  }

  private async startRxDisplayStream(device: string): Promise<void> {
    if (this.rxStreamProc && this.rxStreamDevice === device) {
      this.touchRxStreamWatchdog();
      return;
    }
    this.stopRxDisplayStream();
    this.rxStreamDevice = device;
    this.rxStreamLatest = null;
    this.rxStreamLatestAt = 0;
    this.rxStreamLatestRaw = '';
    this.rxStreamScaleCal = null;
    this.rxStreamInOption2 = false;
    this.rxStreamStartedAt = Date.now();

    // Ensure Asterisk active device matches before spawning Option 2 PTY
    const act = await this.ensureAsteriskActiveDevice(device);
    if (!act.ok) {
      if (act.error) this.rxStreamLatestRaw = act.error;
      return;
    }

    const menuBin = await this.findSimpleUsbTuneMenuBinary();

    // 1) Primary live meter engine: run host's native `simpleusb-tune-menu` Option 2 inside a real PTY
    if (menuBin) {
      try {
        const proc = await this.spawnSimpleUsbMenuProcess(menuBin);
        this.rxStreamProc = proc;
        this.rxStreamMode = 'menu-pty';
        this.touchRxStreamWatchdog();

        let sentOption2 = false;
        let startupBuf = '';

        const handleMenuChunk = (chunk: Buffer) => {
          const clean = stripAnsi(chunk.toString('utf8'));
          const hwErr = extractSimpleUsbHardwareError(clean);
          if (hwErr) {
            this.lastHardwareError = hwErr;
            this.rxStreamLatestRaw = hwErr;
            this.stopRxDisplayStream();
            return;
          }

          if (!sentOption2) {
            startupBuf = (startupBuf + clean).slice(-4096);
            if (/selection now/i.test(startupBuf)) {
              sentOption2 = true;
              try {
                proc.stdin?.write('2\n');
              } catch {
                // ignore
              }
            }
            return;
          }

          this.rxStreamBuffer = (this.rxStreamBuffer + clean).slice(-4096);
          const bufHwErr = extractSimpleUsbHardwareError(this.rxStreamBuffer);
          if (bufHwErr) {
            this.lastHardwareError = bufHwErr;
            this.rxStreamLatestRaw = bufHwErr;
            this.stopRxDisplayStream();
            return;
          }
          if (!this.rxStreamScaleCal) {
            const cal = detectRxScaleCalibration(this.rxStreamBuffer);
            if (cal) this.rxStreamScaleCal = cal;
          }
          if (/rx voice display|enter new value|\|[^|]{4,}\|/i.test(this.rxStreamBuffer)) {
            this.rxStreamInOption2 = true;
          }

          const parts = this.rxStreamBuffer.split(/[\r\n]+/);
          const tail = parts.pop() ?? '';
          this.rxStreamBuffer = tail.slice(-512);
          const candidates = [...parts, tail].filter((p) => p.trim().length > 0);
          for (let i = candidates.length - 1; i >= 0; i--) {
            const line = candidates[i];
            const parsed = parseRxDisplayOutput(line, this.rxStreamScaleCal);
            if (parsed) {
              this.rxStreamLatest = parsed;
              this.rxStreamLatestAt = Date.now();
              this.rxStreamLatestRaw = line.trim().slice(0, 140);
              this.lastHardwareError = null;
              break;
            }
          }
        };

        proc.stdout?.on('data', handleMenuChunk);
        proc.stderr?.on('data', handleMenuChunk);
        proc.on('error', () => {
          if (this.rxStreamProc === proc) {
            this.rxStreamProc = null;
            this.rxStreamMode = null;
            this.rxStreamInOption2 = false;
          }
        });
        proc.on('close', () => {
          if (this.rxStreamProc === proc) {
            this.rxStreamProc = null;
            this.rxStreamMode = null;
            this.rxStreamInOption2 = false;
          }
        });
        return;
      } catch {
        this.rxStreamProc = null;
        this.rxStreamMode = null;
      }
    }

    // 2) Fallback when `simpleusb-tune-menu` binary isn't installed: `asterisk -rx "susb tune rxd"`
    if (this.rxStreamUnsupported || this.rxStreamSingleShot) return;
    try {
      const proc = spawn('asterisk', ['-rx', 'susb tune rxd'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.rxStreamProc = proc;
      this.rxStreamMode = 'rxd';
      this.touchRxStreamWatchdog();

      const handleChunk = (chunk: Buffer) => {
        const str = chunk.toString('utf8');
        if (isCliCommandError(str)) {
          this.rxStreamUnsupported = true;
          this.rxStreamLatestRaw = stripAnsi(str).trim().slice(0, 140);
          this.stopRxDisplayStream();
          return;
        }
        this.rxStreamBuffer = (this.rxStreamBuffer + str).slice(-4096);
        const parts = this.rxStreamBuffer.split(/[\r\n]+/);
        const tail = parts.pop() ?? '';
        this.rxStreamBuffer = tail.slice(-512);
        const candidates = [...parts, tail].filter((p) => p.trim().length > 0);
        for (let i = candidates.length - 1; i >= 0; i--) {
          const line = candidates[i];
          const parsed = parseRxDisplayOutput(line);
          if (parsed) {
            this.rxStreamLatest = parsed;
            this.rxStreamLatestAt = Date.now();
            this.rxStreamLatestRaw = stripAnsi(line).trim().slice(0, 140);
            break;
          }
        }
      };

      proc.stdout?.on('data', handleChunk);
      proc.stderr?.on('data', handleChunk);
      proc.on('error', () => {
        if (this.rxStreamProc === proc) {
          this.rxStreamProc = null;
          this.rxStreamMode = null;
        }
      });
      proc.on('close', () => {
        if (this.rxStreamProc === proc) {
          this.rxStreamProc = null;
          this.rxStreamMode = null;
          if (!this.rxStreamUnsupported && Date.now() - this.rxStreamStartedAt < 1200) {
            this.rxStreamSingleShot = true;
          }
        }
      });
    } catch {
      this.rxStreamProc = null;
      this.rxStreamMode = null;
    }
  }

  private async tryAsteriskCommands(commands: string[]): Promise<{ applied: boolean; output: string }> {
    let lastOutput = '';
    for (const cmd of commands) {
      const res = await runAsteriskRx(cmd, 3500);
      lastOutput = res.output || res.stderr || '';
      if (res.ok && !isCliCommandError(res.output)) {
        return { applied: true, output: res.output || `Executed: ${cmd}` };
      }
    }
    return { applied: false, output: lastOutput };
  }

  private async readMenuSupport0Csv(): Promise<{ csv: ParsedMenuSupport0Csv | null; raw: string }> {
    const res = await runAsteriskRx('susb tune menu-support 0', 3000);
    return { csv: parseMenuSupport0Csv(res.output), raw: res.output };
  }

  /**
   * Reads live `chan_simpleusb.so` parameters from Asterisk RAM for `device`
   * using `susb show settings`, `susb tune rx/txa/txb`, `menu-support 0` CSV,
   * and (when RX meter isn't running) a quick `simpleusb-tune-menu` screen read.
   */
  private async readLiveParametersFromAsterisk(device: string, base: SimpleUsbTuneParams): Promise<SimpleUsbTuneParams> {
    if (!device || !this.asteriskLive) return { ...base };

    const act = await this.ensureAsteriskActiveDevice(device);
    if (!act.ok) return { ...base };

    const [showRes, rxRes, txaRes, txbRes] = await Promise.all([
      runAsteriskRx('susb show settings', 3000),
      runAsteriskRx('susb tune rx', 3000),
      runAsteriskRx('susb tune txa', 3000),
      runAsteriskRx('susb tune txb', 3000),
    ]);

    let menuOutput = '';
    if (!this.rxStreamProc) {
      const snap = await this.runSimpleUsbMenuSteps(
        device,
        [{ expect: /selection now/i, send: '0\n', timeoutMs: 3500 }],
        5500
      );
      if (snap.binPath && snap.output) {
        menuOutput = snap.output;
      }
    }

    const menuParsed = menuOutput ? parseSimpleUsbTuneMenuText(menuOutput) : { found: false, patch: {} };

    let csvOutput = '';
    if (!menuParsed.found) {
      const zRes = await runAsteriskRx('susb tune menu-support 0', 3000);
      csvOutput = zRes.output;
    }

    const combined = [showRes.output, rxRes.output, txaRes.output, txbRes.output, csvOutput, menuOutput]
      .filter(Boolean)
      .join('\n')
      .trim();

    const parsed = parseSusbStatusOutput(combined, base);

    const rxVal = parseTuneLevelValue(rxRes.output);
    if (rxVal !== null) parsed.rxmixerset = rxVal;
    const txaVal = parseTuneLevelValue(txaRes.output);
    if (txaVal !== null) parsed.txmixaset = txaVal;
    const txbVal = parseTuneLevelValue(txbRes.output);
    if (txbVal !== null) parsed.txmixbset = txbVal;

    if (menuParsed.found) {
      Object.assign(parsed, menuParsed.patch);
    }

    return parsed;
  }

  private async readLiveSignals(allowMenuSnapshot: boolean, device: string): Promise<{
    found: boolean;
    cos: 'asserted' | 'idle';
    ctcss: 'detected' | 'idle';
    ptt: 'keyed' | 'idle';
  }> {
    if (!this.asteriskLive || !device) {
      return { found: false, cos: 'idle', ctcss: 'idle', ptt: this.txToneActive ? 'keyed' : 'idle' };
    }

    // 1) Fast direct Asterisk CLI checks — NEVER call `susb tune menu-support c` (toggles Pre-emphasis!)
    if (!this.signalsDirectFailed || allowMenuSnapshot) {
      const defaultOrder = ['susb tune status', 'susb show settings', 'susb tune menu-support v'];
      const candidates = this.preferredSignalsCmd
        ? [this.preferredSignalsCmd, ...defaultOrder.filter((c) => c !== this.preferredSignalsCmd)]
        : defaultOrder;

      for (const cmd of candidates) {
        const res = await runAsteriskRx(cmd, 650);
        if (!res.output || isCliCommandError(res.output)) continue;
        const parsed = parseHardwareSignals(res.output);
        if (parsed.found) {
          this.preferredSignalsCmd = cmd;
          this.signalsDirectFailed = false;
          return {
            found: true,
            cos: parsed.cos,
            ctcss: parsed.ctcss,
            ptt: this.txToneActive || parsed.ptt === 'keyed' ? 'keyed' : 'idle',
          };
        }
      }
      this.signalsDirectFailed = true;
    }

    // 2) On explicit status/refresh (when live RX meter PTY isn't active), grab Option V snapshot
    if (allowMenuSnapshot && !this.rxStreamProc) {
      const snap = await this.runSimpleUsbMenuSteps(
        device,
        [
          { expect: /selection now/i, send: 'v\n', timeoutMs: 3500 },
          { expect: /(?:CLEAR|KEYED|COS\s+INPUT)/i, send: '\n', delayBeforeSendMs: 220, timeoutMs: 2500 },
          { expect: /selection now/i, send: '0\n', timeoutMs: 2500 },
        ],
        7500
      );
      if (snap.output) {
        const parsed = parseHardwareSignals(snap.output);
        return {
          found: parsed.found,
          cos: parsed.cos,
          ctcss: parsed.ctcss,
          ptt: this.txToneActive || parsed.ptt === 'keyed' ? 'keyed' : 'idle',
        };
      }
    }

    return { found: false, cos: 'idle', ctcss: 'idle', ptt: this.txToneActive ? 'keyed' : 'idle' };
  }

  private async readLiveRxMeter(device: string): Promise<{
    reading: ParsedRxReading;
    rawDisplay: string;
    hardwareError: string | null;
  }> {
    if (!this.asteriskLive || !device) {
      return {
        reading: { levelPercent: 0, estimatedKhz: 0, rawLine: '' },
        rawDisplay: 'Asterisk chan_simpleusb inactive on host (live meter activates automatically on Debian 13 ASL3 node).',
        hardwareError: this.lastHardwareError,
      };
    }

    // 1) Primary: persistent `simpleusb-tune-menu` Option 2 PTY stream (or `susb tune rxd` stream)
    await this.startRxDisplayStream(device);
    if (this.rxStreamMode === 'menu-pty' && this.rxStreamProc) {
      if (!this.rxStreamLatest) {
        const deadline = Date.now() + 800;
        while (!this.rxStreamLatest && this.rxStreamProc && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      }
      if (this.rxStreamLatest && Date.now() - this.rxStreamLatestAt < 2500) {
        return {
          reading: this.rxStreamLatest,
          rawDisplay: `simpleusb-tune-menu(2): ${this.rxStreamLatestRaw}`,
          hardwareError: null,
        };
      }
      return {
        reading: { levelPercent: 0, estimatedKhz: 0, rawLine: '' },
        rawDisplay: this.rxStreamLatestRaw
          ? `simpleusb-tune-menu(2): ${this.rxStreamLatestRaw}`
          : this.rxStreamInOption2
          ? 'simpleusb-tune-menu(2): live meter listening (key up a radio on RX frequency)'
          : 'simpleusb-tune-menu(2): starting live RX meter...',
        hardwareError: extractSimpleUsbHardwareError(this.rxStreamLatestRaw),
      };
    }

    if (this.rxStreamLatest && Date.now() - this.rxStreamLatestAt < 3000) {
      return {
        reading: this.rxStreamLatest,
        rawDisplay: `susb tune rxd: ${this.rxStreamLatestRaw}`,
        hardwareError: null,
      };
    }

    // 2) Fallback single-shot CLI commands when `simpleusb-tune-menu` binary isn't present
    const defaultOrder = ['susb tune rxd', 'susb tune menu-support 2'];
    const candidates = this.preferredPollCmd
      ? [this.preferredPollCmd, ...defaultOrder.filter((c) => c !== this.preferredPollCmd)]
      : defaultOrder;

    let lastOut = this.rxStreamLatestRaw;
    for (const cmd of candidates) {
      const res = await runAsteriskRx(cmd, 650);
      if (!res.output || isCliCommandError(res.output)) continue;
      const tailLine = stripAnsi(res.output)
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      lastOut = `${cmd}: ${(tailLine || res.output).slice(0, 120)}`;
      const parsed = parseRxDisplayOutput(res.output);
      if (parsed) {
        this.preferredPollCmd = cmd;
        return { reading: parsed, rawDisplay: lastOut, hardwareError: null };
      }
    }

    const hwErr = extractSimpleUsbHardwareError(lastOut) || this.lastHardwareError;
    return {
      reading: { levelPercent: 0, estimatedKhz: 0, rawLine: '' },
      rawDisplay: lastOut || 'Connected to chan_simpleusb (key up a radio on RX frequency to drive the meter).',
      hardwareError: hwErr,
    };
  }

  async discoverDevices(): Promise<{
    devices: SimpleUsbDeviceInfo[];
    activeDevice: string;
    asteriskLive: boolean;
    moduleLoaded: boolean;
    hardwareError: string | null;
  }> {
    const discovered = new Map<string, SimpleUsbDeviceInfo>();
    const confStanzas = parseSimpleUsbConfFile();
    const aslNodes = getAsl3ConfiguredNodes();

    // 1. Check Asterisk reachability, chan_simpleusb module, local nodes, and active susb stanza
    const [modRes, localNodesRes, activeRes] = await Promise.all([
      runAsteriskRx('module show like chan_simpleusb', 3000),
      runAsteriskRx('rpt localnodes', 3000),
      runAsteriskRx('susb active', 3000),
    ]);

    const reachable =
      (modRes.ok || localNodesRes.ok || activeRes.ok) &&
      !/unable to connect/i.test(modRes.output);
    const modLoaded =
      reachable &&
      /chan_simpleusb\.so/i.test(modRes.output) &&
      !/0 modules loaded/i.test(modRes.output);

    this.asteriskLive = reachable && modLoaded;
    this.moduleLoaded = modLoaded;

    if (!reachable) {
      this.lastHardwareError =
        'Unable to connect to Asterisk (/var/run/asterisk/asterisk.ctl). Ensure asterisk.service is running and run "sudo bash /opt/overwatch/app/install.sh --update" to grant asterisk socket access.';
    } else if (!modLoaded) {
      this.lastHardwareError =
        'chan_simpleusb.so is not loaded in Asterisk. Verify "load = chan_simpleusb.so" in /etc/asterisk/modules.conf and restart asterisk.service.';
    } else {
      this.lastHardwareError = extractSimpleUsbHardwareError(activeRes.output);
    }

    let liveActive = '';
    if (activeRes.ok) {
      const m =
        activeRes.output.match(/(?:set to|is)\s+\[([a-zA-Z0-9_-]{1,32})\]/i) ||
        activeRes.output.match(/Active\s+SimpleUSB\s+(?:stanza|device)\s+is\s+\[?([a-zA-Z0-9_-]{1,32})\]?/i);
      if (m && isValidDeviceStanza(m[1])) {
        liveActive = m[1];
      }
    }

    // Parse local nodes from `rpt localnodes`
    const localNodes: string[] = [];
    if (localNodesRes.ok) {
      for (const rawLine of stripAnsi(localNodesRes.output).split(/[\r\n]+/)) {
        const line = rawLine.trim();
        if (!line || /^(no such|usage:|unable to connect|error|warning|node\b)/i.test(line)) continue;
        const m = line.match(/^(\d{3,8})(?:\s|$)/);
        if (m && !localNodes.includes(m[1])) {
          localNodes.push(m[1]);
        }
      }
    }

    for (const nodeNum of localNodes) {
      const conf = confStanzas.get(nodeNum) || confStanzas.get(`usb_${nodeNum}`);
      const aslNode = aslNodes.find((n) => n.nodeNumber === nodeNum);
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
      }
      const base = conf?.params || this.paramsFromAslNode(aslNode) || defaultTuneParams();
      this.savedByDevice.set(stanzaName, { ...base });
      if (!this.liveByDevice.has(stanzaName)) {
        this.liveByDevice.set(stanzaName, { ...base, ...(this.memoryOverrides.get(stanzaName) || {}) });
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
      this.savedByDevice.set(stanza, { ...entry.params });
      if (!this.liveByDevice.has(stanza)) {
        this.liveByDevice.set(stanza, { ...entry.params, ...(this.memoryOverrides.get(stanza) || {}) });
      }
    }

    // 3. Include OverWatch ASL3 nodes explicitly configured with SimpleUSB driver
    for (const node of aslNodes.filter((n) => n.channelDriver === 'SimpleUSB')) {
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
        this.liveByDevice.set(stanza, { ...p, ...(this.memoryOverrides.get(stanza) || {}) });
      }
    }

    // Prune stale devices
    for (const cachedKey of Array.from(this.savedByDevice.keys())) {
      if (!discovered.has(cachedKey)) {
        this.savedByDevice.delete(cachedKey);
        this.liveByDevice.delete(cachedKey);
        this.memoryOverrides.delete(cachedKey);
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

    // Hydrate live RAM parameters from Asterisk for the active device
    if (this.asteriskLive && this.activeDevice) {
      const base = this.savedByDevice.get(this.activeDevice) || defaultTuneParams();
      const liveFromAst = await this.readLiveParametersFromAsterisk(this.activeDevice, base);
      this.liveByDevice.set(this.activeDevice, {
        ...liveFromAst,
        ...(this.memoryOverrides.get(this.activeDevice) || {}),
      });
    }

    return {
      devices: this.devices,
      activeDevice: this.activeDevice,
      asteriskLive: this.asteriskLive,
      moduleLoaded: this.moduleLoaded,
      hardwareError: this.lastHardwareError,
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

    // Stop any running PTY stream bound to the previous device
    this.stopRxDisplayStream();

    this.activeDevice = device;
    this.peakPercent = 0;

    const act = await this.ensureAsteriskActiveDevice(device);
    if (act.ok) {
      const base = this.savedByDevice.get(device) || defaultTuneParams();
      const liveFromAst = await this.readLiveParametersFromAsterisk(device, base);
      this.liveByDevice.set(device, { ...liveFromAst, ...(this.memoryOverrides.get(device) || {}) });
    }

    this.logJournal(
      'INFO',
      `Switched active SimpleUSB tuning target to [${device}]${unkeyedPrevious ? ' (auto-unkeyed previous TX tone)' : ''}.`
    );

    const frame = await this.collectTelemetryFrame(true);
    this.broadcast(frame);

    return {
      activeDevice: this.activeDevice,
      deviceInfo: this.getActiveDeviceInfo(),
      asteriskOutput: act.ok
        ? act.output || `Active SimpleUSB device set to [${device}].`
        : act.error || `Selected [${device}] in config standby (Asterisk CLI unavailable on host).`,
      unkeyedPrevious,
    };
  }

  /**
   * Applies a single live parameter change to ASL3 `chan_simpleusb.so` RAM using the
   * exact multi-tier strategy proven on Debian 13 ASL3:
   *  1) Direct Asterisk CLI (`susb tune rxvoice/rx`, `txvoicea/txa`, `txb/txvoiceb`, `echo`, etc.)
   *  2) Self-verifying `susb tune menu-support <flag>` checked against `menu-support 0` CSV
   *  3) Active Option 2 PTY (for `rxmixerset`) or atomic `simpleusb-tune-menu` PTY step
   */
  private async pushParamToAsterisk(
    device: string,
    key: keyof SimpleUsbTuneParams,
    value: string | number
  ): Promise<{ applied: boolean; output: string; hardwareError?: string | null }> {
    const act = await this.ensureAsteriskActiveDevice(device);
    if (!act.ok) {
      return {
        applied: false,
        output: act.error || `Staged ${key}=${value} in memory (Asterisk not active on host).`,
        hardwareError: extractSimpleUsbHardwareError(act.output),
      };
    }

    // 1) RX Voice Level (`rxmixerset`)
    if (key === 'rxmixerset') {
      const v = clampMixer(value, 500);
      const direct = await this.tryAsteriskCommands([`susb tune rxvoice ${v}`, `susb tune rx ${v}`]);
      const hwErr = extractSimpleUsbHardwareError(direct.output);
      if (hwErr) return { applied: false, output: direct.output, hardwareError: hwErr };

      const checkRx = await runAsteriskRx('susb tune rx', 2500);
      const directParsed = parseTuneLevelValue(direct.output);
      const verifyParsed = parseTuneLevelValue(checkRx.output);
      if (direct.applied && (verifyParsed === null || verifyParsed === v || directParsed === v)) {
        return { applied: true, output: direct.output || `susb tune rxvoice ${v}` };
      }

      // If live RX meter PTY is open in Option 2, write new value directly into prompt
      if (this.rxStreamMode === 'menu-pty' && this.rxStreamProc && this.rxStreamInOption2) {
        try {
          this.rxStreamProc.stdin?.write(`${v}\n`);
          await new Promise((resolve) => setTimeout(resolve, 200));
          const ptyCheck = await runAsteriskRx('susb tune rx', 2500);
          if (parseTuneLevelValue(ptyCheck.output) === v) {
            return { applied: true, output: `simpleusb-tune-menu(2): set rxmixerset=${v}` };
          }
        } catch {
          // fall through to atomic menu step
        }
      }

      const menuRes = await this.runSimpleUsbMenuSteps(device, [
        { expect: /selection now/i, send: '2\n', timeoutMs: 4000 },
        { expect: /enter new value|0-999/i, send: `${v}\n`, timeoutMs: 4000 },
        {
          expect: /selection now|enter new value|0-999/i,
          send: (matched) => (/selection now/i.test(matched) ? '0\n' : '\n'),
          stopAfterSendIfMatch: /selection now/i,
          delayBeforeSendMs: 120,
          timeoutMs: 4000,
        },
        { expect: /selection now/i, send: '0\n', timeoutMs: 4000 },
      ]);
      const verifyRx = await runAsteriskRx('susb tune rx', 2500);
      const menuHwErr = menuRes.hardwareError || extractSimpleUsbHardwareError(menuRes.output);
      return {
        applied: !menuHwErr && (parseTuneLevelValue(verifyRx.output) === v || menuRes.ok),
        output: [direct.output, menuRes.output].filter(Boolean).join('\n'),
        hardwareError: menuHwErr,
      };
    }

    // 2) TX Voice Level A (`txmixaset`)
    if (key === 'txmixaset') {
      const v = clampMixer(value, 500);
      const direct = await this.tryAsteriskCommands([`susb tune txvoicea ${v}`, `susb tune txa ${v}`]);
      const hwErr = extractSimpleUsbHardwareError(direct.output);
      if (hwErr) return { applied: false, output: direct.output, hardwareError: hwErr };

      const checkTxA = await runAsteriskRx('susb tune txa', 2500);
      const directParsed = parseTuneLevelValue(direct.output);
      const verifyParsed = parseTuneLevelValue(checkTxA.output);
      if (direct.applied && (verifyParsed === null || verifyParsed === v || directParsed === v)) {
        return { applied: true, output: direct.output || `susb tune txvoicea ${v}` };
      }

      const menuRes = await this.runSimpleUsbMenuSteps(device, [
        { expect: /selection now/i, send: '3\n', timeoutMs: 4000 },
        { expect: /enter|level|value|0-999|:/i, send: `${v}\n`, timeoutMs: 4000 },
        { expect: /selection now/i, send: '0\n', timeoutMs: 4000 },
      ]);
      const parsedMenu = parseSimpleUsbTuneMenuText(menuRes.output);
      const verifyTxA = await runAsteriskRx('susb tune txa', 2500);
      return {
        applied: !menuRes.hardwareError && (parsedMenu.patch.txmixaset === v || parseTuneLevelValue(verifyTxA.output) === v),
        output: [direct.output, menuRes.output].filter(Boolean).join('\n'),
        hardwareError: menuRes.hardwareError,
      };
    }

    // 3) TX Voice / Tone Level B (`txmixbset`)
    if (key === 'txmixbset') {
      const v = clampMixer(value, 0);
      const direct = await this.tryAsteriskCommands([`susb tune txb ${v}`, `susb tune txvoiceb ${v}`]);
      const hwErr = extractSimpleUsbHardwareError(direct.output);
      if (hwErr) return { applied: false, output: direct.output, hardwareError: hwErr };

      const checkTxB = await runAsteriskRx('susb tune txb', 2500);
      const directParsed = parseTuneLevelValue(direct.output);
      const verifyParsed = parseTuneLevelValue(checkTxB.output);
      if (direct.applied && (verifyParsed === null || verifyParsed === v || directParsed === v)) {
        return { applied: true, output: direct.output || `susb tune txb ${v}` };
      }

      const menuRes = await this.runSimpleUsbMenuSteps(device, [
        { expect: /selection now/i, send: '4\n', timeoutMs: 4000 },
        { expect: /enter|level|value|0-999|:/i, send: `${v}\n`, timeoutMs: 4000 },
        { expect: /selection now/i, send: '0\n', timeoutMs: 4000 },
      ]);
      const parsedMenu = parseSimpleUsbTuneMenuText(menuRes.output);
      const verifyTxB = await runAsteriskRx('susb tune txb', 2500);
      return {
        applied: !menuRes.hardwareError && (parsedMenu.patch.txmixbset === v || parseTuneLevelValue(verifyTxB.output) === v),
        output: [direct.output, menuRes.output].filter(Boolean).join('\n'),
        hardwareError: menuRes.hardwareError,
      };
    }

    // 4) Boolean flags (`rxboost`, `preemphasis`, `deemphasis`, `invertptt`, `plfilter`, `echomode`)
    const boolMetaMap: Partial<
      Record<
        keyof SimpleUsbTuneParams,
        { menuSupportFlag: string; menuOption: string; csvIndex: number; directCmd: (v: number) => string }
      >
    > = {
      rxboost: { menuSupportFlag: 'b', menuOption: 'b', csvIndex: 2, directCmd: (v) => `susb tune rxboost ${v}` },
      preemphasis: { menuSupportFlag: 'd', menuOption: 'c', csvIndex: 3, directCmd: (v) => `susb tune preemphasis ${v}` },
      deemphasis: { menuSupportFlag: 'g', menuOption: 'd', csvIndex: 4, directCmd: (v) => `susb tune deemphasis ${v}` },
      echomode: { menuSupportFlag: 'k', menuOption: 'e', csvIndex: 5, directCmd: (v) => `susb tune echo ${v}` },
      plfilter: { menuSupportFlag: 'l', menuOption: 'g', csvIndex: 6, directCmd: (v) => `susb tune plfilter ${v}` },
      invertptt: { menuSupportFlag: 'h', menuOption: 'h', csvIndex: 7, directCmd: (v) => `susb tune invertptt ${v}` },
    };

    const boolMeta = boolMetaMap[key];
    if (boolMeta) {
      const desiredInt = toBit(value, 0);

      // Check current live CSV first to prevent double-toggling
      const before = await this.readMenuSupport0Csv();
      if (before.csv && before.csv.rawInts[boolMeta.csvIndex] === desiredInt) {
        return { applied: true, output: `${key} already set to ${desiredInt} in Asterisk RAM.` };
      }

      // Try direct CLI command first
      const direct = await this.tryAsteriskCommands([boolMeta.directCmd(desiredInt)]);
      const hwErr = extractSimpleUsbHardwareError(direct.output);
      if (hwErr) return { applied: false, output: direct.output, hardwareError: hwErr };
      if (direct.applied) {
        return { applied: true, output: direct.output };
      }

      // Try verified `susb tune menu-support <flag>` (toggles only once and verifies against CSV)
      const msRes = await runAsteriskRx(`susb tune menu-support ${boolMeta.menuSupportFlag}`, 3000);
      const msHwErr = extractSimpleUsbHardwareError(msRes.output);
      if (msHwErr) return { applied: false, output: msRes.output, hardwareError: msHwErr };
      if (msRes.ok && !isCliCommandError(msRes.output)) {
        const after = await this.readMenuSupport0Csv();
        if (!after.csv || after.csv.rawInts[boolMeta.csvIndex] === desiredInt) {
          return { applied: true, output: msRes.output || `Executed susb tune menu-support ${boolMeta.menuSupportFlag}` };
        }
      }

      // Final fallback: atomic `simpleusb-tune-menu` screen-verified toggle
      const menuRes = await this.runSimpleUsbMenuSteps(device, [
        {
          expect: /selection now/i,
          send: (_matched, fullOutput) => {
            const initial = parseSimpleUsbTuneMenuText(fullOutput);
            if (initial.found && initial.patch[key] === desiredInt) {
              return '0\n';
            }
            return `${boolMeta.menuOption}\n`;
          },
          stopAfterSendIf: (_matched, fullOutput) => {
            const initial = parseSimpleUsbTuneMenuText(fullOutput);
            return Boolean(initial.found && initial.patch[key] === desiredInt);
          },
          timeoutMs: 4000,
        },
        { expect: /selection now/i, send: '0\n', timeoutMs: 4000 },
      ]);
      const finalMenu = parseSimpleUsbTuneMenuText(menuRes.output);
      return {
        applied: !menuRes.hardwareError && finalMenu.found && finalMenu.patch[key] === desiredInt,
        output: menuRes.output || msRes.output,
        hardwareError: menuRes.hardwareError,
      };
    }

    // 5) Multi-value enums (`carrierfrom` / `ctcssfrom`)
    if (key === 'carrierfrom' || key === 'ctcssfrom') {
      const flag = key === 'carrierfrom' ? 'i' : 'j';
      const csvIndex = key === 'carrierfrom' ? 8 : 9;
      const desiredVal = String(value).toLowerCase();
      const desiredInt =
        key === 'carrierfrom'
          ? CARRIERFROM_STR_TO_INT[desiredVal as CarrierFromMode]
          : CTCSSFROM_STR_TO_INT[desiredVal as CtcssFromMode];

      const before = await this.readMenuSupport0Csv();
      if (before.csv && before.csv.rawInts[csvIndex] === desiredInt) {
        return { applied: true, output: `${key} already set to '${desiredVal}' in Asterisk RAM.` };
      }

      // 1) Try direct CLI command
      const direct = await this.tryAsteriskCommands([`susb tune ${key} ${desiredVal}`]);
      const hwErr = extractSimpleUsbHardwareError(direct.output);
      if (hwErr) return { applied: false, output: direct.output, hardwareError: hwErr };
      if (direct.applied) {
        return { applied: true, output: direct.output };
      }

      // 2) Sequentially cycle via `susb tune menu-support i/j`, verifying against CSV on each step
      const stepLogs: string[] = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        const resCmd = await runAsteriskRx(`susb tune menu-support ${flag}`, 3000);
        if (resCmd.output) stepLogs.push(resCmd.output);
        const loopHwErr = extractSimpleUsbHardwareError(resCmd.output);
        if (loopHwErr) return { applied: false, output: stepLogs.join('\n'), hardwareError: loopHwErr };
        if (!resCmd.ok || isCliCommandError(resCmd.output)) break;

        const escapedVal = desiredVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`\\b${escapedVal}\\b`, 'i').test(resCmd.output)) {
          return { applied: true, output: stepLogs.join('\n') };
        }
        const after = await this.readMenuSupport0Csv();
        if (after.csv && after.csv.rawInts[csvIndex] === desiredInt) {
          return { applied: true, output: stepLogs.join('\n') || `Verified ${key}=${desiredVal}` };
        }
        if (!after.csv) break;
      }

      // 3) Fallback: atomic `simpleusb-tune-menu` Option I / J
      const subChoiceMap: Record<string, Record<string, string>> = {
        carrierfrom: { no: '0', vox: '1', usb: '2', usbinvert: '3' },
        ctcssfrom: { no: '0', usb: '1', usbinvert: '2' },
      };
      const buildChoiceStep = (): MenuStep => ({
        expect: /selection now|enter new value|please enter|choose|select/i,
        send: (matched, fullOutput) => {
          if (/selection now/i.test(matched)) {
            const cur = parseSimpleUsbTuneMenuText(fullOutput);
            if (cur.found && String(cur.patch[key] ?? '').toLowerCase() === desiredVal) {
              return '0\n';
            }
            return `${flag}\n`;
          }
          const tail = fullOutput.slice(-600);
          const escaped = desiredVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const choiceMatch = tail.match(new RegExp(`(\\d+)\\s*[):\\-]\\s*${escaped}\\b`, 'i'));
          if (choiceMatch) return `${choiceMatch[1]}\n`;
          return `${subChoiceMap[key]?.[desiredVal] ?? '0'}\n`;
        },
        stopAfterSendIf: (matched, fullOutput) => {
          if (!/selection now/i.test(matched)) return false;
          const cur = parseSimpleUsbTuneMenuText(fullOutput);
          return Boolean(cur.found && String(cur.patch[key] ?? '').toLowerCase() === desiredVal);
        },
        timeoutMs: 4000,
      });

      const menuRes = await this.runSimpleUsbMenuSteps(
        device,
        [buildChoiceStep(), buildChoiceStep(), buildChoiceStep(), buildChoiceStep(), { expect: /selection now/i, send: '0\n', timeoutMs: 4000 }],
        12_000
      );
      const finalMenu = parseSimpleUsbTuneMenuText(menuRes.output);
      return {
        applied: !menuRes.hardwareError && finalMenu.found && String(finalMenu.patch[key] ?? '').toLowerCase() === desiredVal,
        output: [stepLogs.join('\n'), menuRes.output].filter(Boolean).join('\n'),
        hardwareError: menuRes.hardwareError,
      };
    }

    return { applied: false, output: `Unsupported parameter: ${String(key)}` };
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
    if (!dev) {
      throw new Error('No active SimpleUSB device selected.');
    }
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

    const res = await this.pushParamToAsterisk(dev, key, normalized);
    if (res.hardwareError) {
      this.lastHardwareError = res.hardwareError;
      throw new Error(res.hardwareError);
    }

    this.liveByDevice.set(dev, current);
    const prevOverrides = this.memoryOverrides.get(dev) || {};
    this.memoryOverrides.set(dev, { ...prevOverrides, [key]: normalized });

    const state = this.getParamsForDevice(dev);
    const commandOutput = res.applied
      ? res.output || `Applied ${key} = ${normalized} live in Asterisk RAM.`
      : `Staged ${key} = ${normalized} in memory (${res.output || 'click Save Settings to write to simpleusb.conf'}).`;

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
    if (!dev) {
      throw new Error('No active SimpleUSB device selected.');
    }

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

    const prevLive = this.liveByDevice.get(dev) || defaultTuneParams();
    this.liveByDevice.set(dev, nextLive);
    this.memoryOverrides.set(dev, { ...nextLive });

    if (this.asteriskLive) {
      // Apply modified preset parameters strictly sequentially (one command at a time)
      for (const [k, v] of Object.entries(nextLive) as [keyof SimpleUsbTuneParams, string | number][]) {
        if (prevLive[k] !== v) {
          const r = await this.pushParamToAsterisk(dev, k, v);
          if (r.hardwareError) {
            this.lastHardwareError = r.hardwareError;
            break;
          }
        }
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
    const dev = this.activeDevice;
    if (!dev) {
      throw new Error('No active SimpleUSB device selected.');
    }

    if (maxDurationSec !== undefined) {
      const clamped = Math.max(15, Math.min(180, Math.round(Number(maxDurationSec) || 60)));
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

    // Ensure any previous tone is cleanly stopped first
    if (this.txToneActive) {
      await this.forceUnkey('Restarting Transmit Test Tone');
    }

    let applied = false;
    let method: 'cop4' | 'susb-t' = 'cop4';
    let rawOut = '';

    const act = await this.ensureAsteriskActiveDevice(dev);
    if (act.ok) {
      // Confirmed working on ASL3: `rpt cmd <node> cop 4` keys PTT and sends 1 kHz test tone
      const nodeNumMatch = dev.match(/(\d{3,8})/);
      if (nodeNumMatch) {
        const copRes = await runAsteriskRx(`rpt cmd ${nodeNumMatch[1]} cop 4`, 3500);
        rawOut = copRes.output || '';
        if (copRes.ok && !isCliCommandError(copRes.output)) {
          applied = true;
          method = 'cop4';
        }
      }

      // Fallback: `susb tune menu-support t1` / `t 1` / `t`
      if (!applied) {
        const tAttempt = await this.tryAsteriskCommands([
          'susb tune menu-support t1',
          'susb tune menu-support t 1',
          'susb tune menu-support t',
        ]);
        const hwErr = extractSimpleUsbHardwareError(tAttempt.output);
        if (hwErr) {
          this.lastHardwareError = hwErr;
          throw new Error(hwErr);
        }
        applied = tAttempt.applied;
        method = 'susb-t';
        rawOut = [rawOut, tAttempt.output].filter(Boolean).join('\n');
      }
    }

    this.txToneActive = true;
    this.txToneDevice = dev;
    this.txToneMethod = method;
    this.txToneExpiresAtMs = Date.now() + this.txToneMaxSec * 1000;

    // Server-enforced hard TX timeout failsafe
    this.txToneTimer = setTimeout(() => {
      void this.forceUnkey(`TX failsafe timeout (${this.txToneMaxSec}s) expired — auto-unkeyed`);
    }, this.txToneMaxSec * 1000);
    this.txToneTimer.unref();

    this.logJournal(
      'WARN',
      `Transmit Test Tone ENABLED on [${dev}] (${method}) with ${this.txToneMaxSec}s hard timeout failsafe.`
    );

    const frame = await this.collectTelemetryFrame(false);
    this.broadcast(frame);

    return {
      txToneActive: true,
      txToneMaxSec: this.txToneMaxSec,
      txToneExpiresAt: new Date(this.txToneExpiresAtMs).toISOString(),
      summary: applied
        ? `Transmit Test Tone keyed on [${dev}] via ${method === 'cop4' ? 'rpt cop 4' : 'susb menu-support t'} (auto-unkey in ${this.txToneMaxSec}s).`
        : `Transmit Test Tone armed on [${dev}] with ${this.txToneMaxSec}s safety timer (${rawOut || 'Asterisk CLI not active on host'}).`,
    };
  }

  async forceUnkey(reason = 'Manual safety unkey'): Promise<string> {
    if (this.txToneTimer) {
      clearTimeout(this.txToneTimer);
      this.txToneTimer = null;
    }
    const wasActive = this.txToneActive;
    const prevDev = this.txToneDevice || this.activeDevice;
    const prevMethod = this.txToneMethod;
    this.txToneActive = false;
    this.txToneDevice = null;
    this.txToneExpiresAtMs = null;

    let unkeyOk = false;
    if (prevDev && this.asteriskLive) {
      await runAsteriskRx(`susb active ${prevDev}`, 2500).catch(() => undefined);
      if (wasActive && prevMethod === 'cop4') {
        const nodeNumMatch = prevDev.match(/(\d{3,8})/);
        if (nodeNumMatch) {
          const r = await runAsteriskRx(`rpt cmd ${nodeNumMatch[1]} cop 4`, 3000);
          unkeyOk = r.ok && !isCliCommandError(r.output);
        }
      } else {
        const r = await runAsteriskRx('susb tune menu-support t0', 2500);
        unkeyOk = r.ok && !isCliCommandError(r.output);
        if (!unkeyOk && wasActive) {
          const r2 = await runAsteriskRx('susb tune menu-support t', 2500);
          unkeyOk = r2.ok && !isCliCommandError(r2.output);
        }
      }
      // Extra safety call to `susb unkey` if supported
      await runAsteriskRx('susb unkey', 2000).catch(() => undefined);
    }

    if (wasActive) {
      this.logJournal('INFO', `Stopped TX Test Tone / unkeyed [${prevDev}]: ${reason}`);
    }

    const frame = await this.collectTelemetryFrame(false);
    this.broadcast(frame);

    return unkeyOk
      ? `Transmitter unkeyed on [${prevDev}] (${reason}).`
      : `TX safety interlock unkeyed [${prevDev}] (${reason}).`;
  }

  async flashDevice(): Promise<{ ok: boolean; output: string }> {
    if (!this.activeDevice) {
      await this.discoverDevices();
    }
    const dev = this.activeDevice;
    if (!dev) {
      return { ok: false, output: 'No active SimpleUSB device selected.' };
    }

    const act = await this.ensureAsteriskActiveDevice(dev);
    if (!act.ok) {
      return { ok: false, output: act.error || `Asterisk not active on host for [${dev}].` };
    }

    const flashRes = await runAsteriskRx('susb tune flash', 12_000);
    let hwErr = extractSimpleUsbHardwareError(flashRes.output);
    let applied = flashRes.ok && !isCliCommandError(flashRes.output) && !hwErr;
    let rawOut = flashRes.output || 'susb tune flash';

    if (!applied && !hwErr) {
      const menuRes = await this.runSimpleUsbMenuSteps(
        dev,
        [
          { expect: /selection now/i, send: 'f\n', timeoutMs: 4500 },
          { expect: /selection now/i, send: '0\n', timeoutMs: 12_000 },
        ],
        16_000
      );
      if (menuRes.binPath) {
        hwErr = menuRes.hardwareError || extractSimpleUsbHardwareError(menuRes.output);
        applied = menuRes.ok && !hwErr;
        rawOut = [rawOut, menuRes.output].filter(Boolean).join('\n');
      }
    }

    if (applied) {
      this.logJournal('INFO', `Executed Flash PTT & LED pulse sequence on [${dev}].`);
    }

    return {
      ok: applied,
      output: applied
        ? rawOut || `Pulsed USB interface LED/PTT on [${dev}] (susb tune flash).`
        : hwErr || `Could not run Flash test on [${dev}]: ${rawOut}`,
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
    if (!dev) {
      throw new Error('No active SimpleUSB device selected.');
    }

    if (this.txToneActive) {
      await this.forceUnkey('Reverted tuning parameters to saved config');
    }

    this.memoryOverrides.delete(dev);

    // Re-read /etc/asterisk/simpleusb.conf from disk if present
    const confStanzas = parseSimpleUsbConfFile();
    const fromDisk = confStanzas.get(dev);
    if (fromDisk) {
      this.savedByDevice.set(dev, { ...fromDisk.params });
    }

    const saved = { ...(this.savedByDevice.get(dev) || defaultTuneParams()) };
    this.liveByDevice.set(dev, { ...saved });

    if (this.asteriskLive) {
      await this.ensureAsteriskActiveDevice(dev);
      for (const [k, v] of Object.entries(saved) as [keyof SimpleUsbTuneParams, string | number][]) {
        await this.pushParamToAsterisk(dev, k, v);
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
    if (!dev) {
      throw new Error('No active SimpleUSB device selected.');
    }

    const live = { ...(this.liveByDevice.get(dev) || defaultTuneParams()) };

    // 1) Run `susb tune save` (fallback `simpleusb-tune-menu` Option W) on live Asterisk host
    let savedLive = false;
    if (this.asteriskLive) {
      const act = await this.ensureAsteriskActiveDevice(dev);
      if (act.ok) {
        const saveAttempt = await this.tryAsteriskCommands(['susb tune save']);
        let hwErr = extractSimpleUsbHardwareError(saveAttempt.output);
        savedLive = saveAttempt.applied && !hwErr;

        if (!savedLive && !hwErr) {
          const menuSave = await this.runSimpleUsbMenuSteps(
            dev,
            [
              { expect: /selection now/i, send: 'w\n', timeoutMs: 4500 },
              { expect: /selection now/i, send: '0\n', timeoutMs: 4500 },
            ],
            10_000
          );
          hwErr = menuSave.hardwareError || extractSimpleUsbHardwareError(menuSave.output);
          savedLive = menuSave.ok && !hwErr;
        }

        if (hwErr) {
          this.lastHardwareError = hwErr;
          throw new Error(hwErr);
        }
      }
    }

    // 2) Surgically update ONLY the tunable parameters in stanza `[dev]` of `/etc/asterisk/simpleusb.conf`
    //    (preserving `devstr`, comments, `[general]`, `[node-main](!)`, and every other node's stanza!)
    const confRes = updateSimpleUsbConfStanzaInPlace(dev, live);

    // 3) Sync into OverWatch ASL3 node state so WebUI Node Config & backups stay coherent
    this.savedByDevice.set(dev, { ...live });
    this.memoryOverrides.delete(dev);

    const aslRec = store.get().plugins.allstarlink3;
    const nodes = (aslRec?.config as { nodes?: Asl3NodeEntry[] } | undefined)?.nodes;
    if (Array.isArray(nodes)) {
      const nodeNumMatch = dev.match(/(\d{3,8})/);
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

    this.logJournal(
      'INFO',
      `Saved SimpleUSB tuning for [${dev}] (rx=${live.rxmixerset}, txa=${live.txmixaset}, txb=${live.txmixbset}; susbSave=${savedLive}; simpleusb.conf=${confRes.ok ? 'updated' : 'skipped'}).`
    );

    const state = this.getParamsForDevice(dev);
    const summary =
      savedLive && confRes.ok
        ? `Saved via susb tune save, updated [${dev}] in /etc/asterisk/simpleusb.conf, and synced OverWatch Node Configuration.`
        : confRes.ok
        ? `Updated [${dev}] in /etc/asterisk/simpleusb.conf and synced OverWatch Node Configuration.`
        : savedLive
        ? `Saved live SimpleUSB tuning via Asterisk (susb tune save) and synced OverWatch state.`
        : `Saved SimpleUSB tuning for [${dev}] to OverWatch state${confRes.warning ? ` (${confRes.warning})` : ''}.`;

    return { ...state, summary };
  }

  async collectTelemetryFrame(allowMenuSnapshot = false): Promise<SimpleUsbTelemetryFrame> {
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
    let hardwareError: string | null = this.lastHardwareError;
    let mode: 'live-asterisk' | 'config-standby' = 'config-standby';

    if (this.asteriskLive && info.device) {
      mode = 'live-asterisk';
      const [meterRes, sigRes] = await Promise.all([
        this.readLiveRxMeter(info.device),
        this.readLiveSignals(allowMenuSnapshot, info.device),
      ]);

      rxLevelPercent = meterRes.reading.levelPercent;
      rxEstimatedKhz = meterRes.reading.estimatedKhz;
      rxRawDisplay = meterRes.rawDisplay;
      hardwareError = meterRes.hardwareError;
      cos = sigRes.cos;
      ctcss = sigRes.ctcss;
      ptt = this.txToneActive || sigRes.ptt === 'keyed' ? 'keyed' : 'idle';
    } else {
      mode = 'config-standby';
      rxRawDisplay =
        this.lastHardwareError ||
        'Asterisk chan_simpleusb inactive on host (live meter activates automatically on Debian 13 ASL3 node).';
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
      hardwareError,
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
        const frame = await this.collectTelemetryFrame(false);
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
    this.stopRxDisplayStream();
  }

  registerWebSocketClient(ws: WebSocket): void {
    this.wsClients.add(ws);
    this.startStreamLoop();

    // Send immediate initial telemetry snapshot
    void this.collectTelemetryFrame(false).then((frame) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(frame));
      }
    });

    ws.on('close', () => {
      this.wsClients.delete(ws);
      if (this.wsClients.size === 0) {
        this.stopStreamLoop();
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
  version: '1.1.0',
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
    ctx.setConfig({ txTimeoutSec: 60 });
  },

  async onEnable(ctx) {
    simpleUsbTuneRuntime.attachContext(ctx);
    await simpleUsbTuneRuntime.discoverDevices();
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
      const { devices, activeDevice, asteriskLive, moduleLoaded, hardwareError } =
        await simpleUsbTuneRuntime.discoverDevices();
      const paramsState = simpleUsbTuneRuntime.getParamsForDevice(activeDevice);
      const telemetry = await simpleUsbTuneRuntime.collectTelemetryFrame(true);
      res.json({
        pluginId: ctx.pluginId,
        asteriskLive,
        moduleLoaded,
        hardwareError,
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
      const frame = await simpleUsbTuneRuntime.collectTelemetryFrame(false);
      res.json(frame);
    });

    // POST /api/plugins/simpleusb-tune/meter/stop
    router.post('/meter/stop', (_req, res) => {
      simpleUsbTuneRuntime.stopRxDisplayStream();
      res.json({ ok: true });
    });

    // POST /api/plugins/simpleusb-tune/active-device { device: string }
    router.post('/active-device', async (req, res) => {
      try {
        const device = String(req.body?.device || '').trim();
        const switched = await simpleUsbTuneRuntime.setActiveDevice(device);
        const paramsState = simpleUsbTuneRuntime.getParamsForDevice(switched.activeDevice);
        const telemetry = await simpleUsbTuneRuntime.collectTelemetryFrame(true);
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
      try {
        const result = await simpleUsbTuneRuntime.revertToSaved();
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to revert parameters.' });
      }
    });

    // POST /api/plugins/simpleusb-tune/reset-peak
    router.post('/reset-peak', async (_req, res) => {
      simpleUsbTuneRuntime.resetPeak();
      const frame = await simpleUsbTuneRuntime.collectTelemetryFrame(false);
      res.json(frame);
    });

    // POST /api/plugins/simpleusb-tune/save
    router.post('/save', async (_req, res) => {
      try {
        const result = await simpleUsbTuneRuntime.saveSettings();
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save SimpleUSB settings.' });
      }
    });

    return router;
  },
};
