import { execFile } from 'child_process';
import crypto from 'crypto';
import dgram from 'dgram';
import dns from 'dns/promises';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { PluginManifest, PluginRuntimeContext } from '../types.ts';
import { portBroker } from '../portBroker.ts';
import { systemdEngine } from '../systemdEngine.ts';
import { audioRegistry } from '../audioRegistry.ts';

const execFileAsync = promisify(execFile);

const ASL_REPO_DEB_URL = 'https://repo.allstarlink.org/public/asl-apt-repos.deb13_all.deb';
const ASL_REPO_DEB_PATH = '/tmp/asl-apt-repos.deb13_all.deb';

export const ASL3_DEBIAN13_COMMANDS = [
  'cd /tmp',
  `wget ${ASL_REPO_DEB_URL}`,
  'sudo dpkg -i asl-apt-repos.deb13_all.deb',
  'sudo apt update',
  'sudo apt install asl3 asl3-update-nodelist',
];

export type Asl3ChannelDriver = 'USRP' | 'DAHDI/pseudo' | 'SimpleUSB';
export type SimpleUsbPresetId = 'cm108' | 'shari' | 'allscan-uci' | 'custom';

export interface SimpleUsbSettings {
  preset: SimpleUsbPresetId;
  devstr: string;
  carrierfrom: 'usbinvert' | 'usb' | 'no' | 'vox';
  ctcssfrom: 'no' | 'usb' | 'usbinvert';
  invertptt: 0 | 1;
  rxboost: 0 | 1;
  plfilter: 0 | 1;
  deemphasis: 0 | 1;
  preemphasis: 0 | 1;
  rxmixerset: number;
  txmixaset: number;
  txmixbset: number;
}

export const SIMPLEUSB_PRESETS: Record<
  Exclude<SimpleUsbPresetId, 'custom'>,
  Omit<SimpleUsbSettings, 'preset' | 'devstr'> & { label: string; notes: string }
> = {
  cm108: {
    label: 'CM108 (Generic)',
    notes: 'Standard generic CM108/CM119 USB FOB interface.',
    carrierfrom: 'usbinvert',
    ctcssfrom: 'no',
    invertptt: 0,
    rxboost: 0,
    plfilter: 1,
    deemphasis: 0,
    preemphasis: 0,
    rxmixerset: 500,
    txmixaset: 500,
    txmixbset: 0,
  },
  shari: {
    label: 'SHARI Node',
    notes: 'SHARI PiHat/Pi3U/Pi4U defaults: rxboost disabled, pre-emphasis & de-emphasis enabled, active-low COS.',
    carrierfrom: 'usbinvert',
    ctcssfrom: 'no',
    invertptt: 0,
    rxboost: 0,
    plfilter: 0,
    deemphasis: 1,
    preemphasis: 1,
    rxmixerset: 500,
    txmixaset: 500,
    txmixbset: 500,
  },
  'allscan-uci': {
    label: 'AllScan UCI',
    notes: 'AllScan USB Communications Interface (active-high COR, dual TX mixer).',
    carrierfrom: 'usb',
    ctcssfrom: 'no',
    invertptt: 0,
    rxboost: 0,
    plfilter: 1,
    deemphasis: 0,
    preemphasis: 0,
    rxmixerset: 500,
    txmixaset: 500,
    txmixbset: 500,
  },
};

export interface Asl3NodeEntry {
  nodeNumber: string;
  nodeType: 'private' | 'public';
  label: string;
  channelDriver: Asl3ChannelDriver;
  duplexMode: 0 | 1 | 2 | 3 | 4;
  telemetryMode: 'full' | 'timed' | 'minimal';
  allowConnections: boolean;
  startupMacro: string;
  hangtime?: number | null;
  althangtime?: number | null;
  usrpPort: number | null;
  simpleUsb: SimpleUsbSettings;
  registrationPassword?: string;
  hasRegistrationPassword?: boolean;
  registrationVerified?: boolean;
  registrationSummary?: string;
  lnkActEnable?: boolean;
  lnkActTime?: number;
  lnkActMacro?: string;
  lnkActTimerWarn?: string;
}

export interface Asl3PluginConfig {
  activeNodeNumber: string;
  nodelistRefreshMinutes: number;
  nodes: Asl3NodeEntry[];
}

export interface Asl3LinkedNode {
  nodeNumber: string;
  mode: 'transceive' | 'monitor';
  connectedAt: string;
}

export interface UsbAudioDeviceInfo {
  devstr: string;
  vendorId: string;
  productId: string;
  vidPid: string;
  manufacturer: string;
  product: string;
  chipHint: string;
  isCm108Compatible: boolean;
  alsaCard?: string;
  inUseByNodes?: string[];
}

export interface NodeValidationResult {
  nodeNumber: string;
  valid: boolean;
  nodeType: 'private' | 'public' | 'invalid';
  authVerified: boolean;
  passwordRequired: boolean;
  registerServerReachable: boolean;
  registeredOnServer: boolean;
  iaxPort: number | null;
  resolvedIps: string[];
  statsFound: boolean;
  detail: string;
}

export interface Asl3InstallerStepResult {
  id: string;
  command: string;
  status: 'pending' | 'ok' | 'skipped' | 'error';
  output: string;
  durationMs: number;
}

export interface Asl3HostPreflight {
  osPrettyName: string;
  osId: string;
  osVersionId: string;
  osCodename: string;
  isDebian13Trixie: boolean;
  isRoot: boolean;
  passwordlessSudo: boolean;
  canExecuteNativeInstall: boolean;
  packages: {
    name: string;
    description: string;
    installed: boolean;
    version: string | null;
  }[];
  binaries: {
    name: string;
    available: boolean;
    path: string | null;
  }[];
  repoDebUrl: string;
  commands: string[];
  checkedAt: string;
}

const KNOWN_CM108_USB_CHIPS: Record<string, string> = {
  '0d8c:000c': 'C-Media CM108 USB Audio',
  '0d8c:013c': 'C-Media CM108AH / CM108B (SHARI / AllScan)',
  '0d8c:000e': 'C-Media CM109 / CM119 USB Audio',
  '0d8c:013a': 'C-Media CM119A (AllScan / RIM)',
  '0d8c:0012': 'C-Media CM108B / CM119B (SHARI PiHat / AllScan)',
  '0d8c:0014': 'C-Media USB Audio Adapter',
  '0c76:1605': 'SSS1623 USB Audio (CM108-compatible)',
  '0c76:161f': 'SSS1623 / CM108-compatible FOB',
};

export function classifyNodeNumber(nodeNumber: string): 'private' | 'public' | 'invalid' {
  if (!/^\d{4,7}$/.test(nodeNumber)) return 'invalid';
  const num = Number.parseInt(nodeNumber, 10);
  if (num >= 1001 && num <= 1999) return 'private';
  if (num >= 2000 && num <= 9999999) return 'public';
  return 'invalid';
}

function createDefaultSimpleUsb(preset: SimpleUsbPresetId = 'cm108', devstr = ''): SimpleUsbSettings {
  const base = preset === 'custom' ? SIMPLEUSB_PRESETS.cm108 : SIMPLEUSB_PRESETS[preset];
  return {
    preset,
    devstr,
    carrierfrom: base.carrierfrom,
    ctcssfrom: base.ctcssfrom,
    invertptt: base.invertptt,
    rxboost: base.rxboost,
    plfilter: base.plfilter,
    deemphasis: base.deemphasis,
    preemphasis: base.preemphasis,
    rxmixerset: base.rxmixerset,
    txmixaset: base.txmixaset,
    txmixbset: base.txmixbset,
  };
}

function getDefaultPluginConfig(): Asl3PluginConfig {
  return {
    activeNodeNumber: '1999',
    nodelistRefreshMinutes: 30,
    nodes: [
      {
        nodeNumber: '1999',
        nodeType: 'private',
        label: 'Local Private Bridge Node',
        channelDriver: 'USRP',
        duplexMode: 0,
        telemetryMode: 'timed',
        allowConnections: true,
        startupMacro: '',
        hangtime: 100,
        althangtime: 100,
        usrpPort: 50001,
        simpleUsb: createDefaultSimpleUsb('cm108', ''),
        registrationVerified: true,
        registrationSummary: 'Private node (1001–1999) configured locally without registration reporting.',
      },
    ],
  };
}

function sanitizeSimpleUsb(input: unknown): SimpleUsbSettings {
  const obj = (input && typeof input === 'object' ? input : {}) as Partial<SimpleUsbSettings>;
  const preset: SimpleUsbPresetId =
    obj.preset === 'cm108' ||
    obj.preset === 'shari' ||
    obj.preset === 'allscan-uci' ||
    obj.preset === 'custom'
      ? obj.preset
      : 'cm108';
  const base = createDefaultSimpleUsb(preset);
  const devstr =
    typeof obj.devstr === 'string' && /^[0-9a-zA-Z._:-]{0,32}$/.test(obj.devstr.trim())
      ? obj.devstr.trim()
      : '';
  const clampMixer = (val: unknown, fallback: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(999, Math.round(n)));
  };
  const bit = (val: unknown, fallback: 0 | 1): 0 | 1 =>
    val === 0 || val === 1 ? val : Number(val) === 1 ? 1 : Number(val) === 0 ? 0 : fallback;

  return {
    preset,
    devstr,
    carrierfrom:
      obj.carrierfrom === 'usbinvert' ||
      obj.carrierfrom === 'usb' ||
      obj.carrierfrom === 'no' ||
      obj.carrierfrom === 'vox'
        ? obj.carrierfrom
        : base.carrierfrom,
    ctcssfrom:
      obj.ctcssfrom === 'no' || obj.ctcssfrom === 'usb' || obj.ctcssfrom === 'usbinvert'
        ? obj.ctcssfrom
        : base.ctcssfrom,
    invertptt: bit(obj.invertptt, base.invertptt),
    rxboost: bit(obj.rxboost, base.rxboost),
    plfilter: bit(obj.plfilter, base.plfilter),
    deemphasis: bit(obj.deemphasis, base.deemphasis),
    preemphasis: bit(obj.preemphasis, base.preemphasis),
    rxmixerset: clampMixer(obj.rxmixerset, base.rxmixerset),
    txmixaset: clampMixer(obj.txmixaset, base.txmixaset),
    txmixbset: clampMixer(obj.txmixbset, base.txmixbset),
  };
}

function normalizeDriver(val: unknown): Asl3ChannelDriver {
  if (val === 'SimpleUSB') return 'SimpleUSB';
  if (val === 'DAHDI/pseudo' || val === 'Pseudo') return 'DAHDI/pseudo';
  return 'USRP';
}

function sanitizeStoredHangtime(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > 60000) return null;
  return rounded;
}

function parseHangtimeInput(
  val: unknown,
  fieldName: 'hangtime' | 'althangtime'
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (val === undefined || val === null) {
    return { ok: true, value: null };
  }
  if (typeof val === 'string' && val.trim() === '') {
    return { ok: true, value: null };
  }
  const n = Number(val);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 60000) {
    return {
      ok: false,
      error: `${fieldName} must be a whole number between 0 and 60000 milliseconds.`,
    };
  }
  return { ok: true, value: n };
}

function readPluginConfig(ctx: PluginRuntimeContext): Asl3PluginConfig {
  const raw = ctx.getConfig();
  const def = getDefaultPluginConfig();

  const nodelistRefreshMinutes =
    typeof raw.nodelistRefreshMinutes === 'number' &&
    raw.nodelistRefreshMinutes >= 5 &&
    raw.nodelistRefreshMinutes <= 1440
      ? Math.floor(raw.nodelistRefreshMinutes)
      : def.nodelistRefreshMinutes;

  // Migrate legacy single-node schema seamlessly if present
  if (!Array.isArray(raw.nodes)) {
    const legacyNode =
      typeof raw.nodeNumber === 'string' && classifyNodeNumber(raw.nodeNumber) !== 'invalid'
        ? raw.nodeNumber
        : def.nodes[0].nodeNumber;
    const kind = classifyNodeNumber(legacyNode);
    const migrated: Asl3NodeEntry = {
      nodeNumber: legacyNode,
      nodeType: kind === 'private' ? 'private' : 'public',
      label: kind === 'private' ? 'Private ASL3 Node' : `ASL3 Node ${legacyNode}`,
      channelDriver: normalizeDriver(raw.channelDriver),
      duplexMode:
        typeof raw.duplexMode === 'number' && [0, 1, 2, 3, 4].includes(raw.duplexMode)
          ? (raw.duplexMode as Asl3NodeEntry['duplexMode'])
          : 1,
      telemetryMode:
        raw.telemetryMode === 'full' || raw.telemetryMode === 'timed' || raw.telemetryMode === 'minimal'
          ? raw.telemetryMode
          : 'timed',
      allowConnections: typeof raw.allowConnections === 'boolean' ? raw.allowConnections : true,
      startupMacro: typeof raw.startupMacro === 'string' ? raw.startupMacro : '',
      hangtime: sanitizeStoredHangtime(raw.hangtime),
      althangtime: sanitizeStoredHangtime(raw.althangtime),
      usrpPort: 50001,
      simpleUsb: createDefaultSimpleUsb('cm108', ''),
    };
    return {
      activeNodeNumber: migrated.nodeNumber,
      nodelistRefreshMinutes,
      nodes: [migrated],
    };
  }

  const nodes: Asl3NodeEntry[] = [];
  for (const item of raw.nodes) {
    if (!item || typeof item !== 'object') continue;
    const n = item as Partial<Asl3NodeEntry>;
    if (typeof n.nodeNumber !== 'string') continue;
    const kind = classifyNodeNumber(n.nodeNumber);
    if (kind === 'invalid') continue;
    nodes.push({
      nodeNumber: n.nodeNumber,
      nodeType: kind,
      label: typeof n.label === 'string' && n.label.trim() ? n.label.trim().slice(0, 64) : `ASL3 Node ${n.nodeNumber}`,
      channelDriver: normalizeDriver(n.channelDriver),
      duplexMode:
        typeof n.duplexMode === 'number' && [0, 1, 2, 3, 4].includes(n.duplexMode)
          ? (n.duplexMode as Asl3NodeEntry['duplexMode'])
          : 1,
      telemetryMode:
        n.telemetryMode === 'full' || n.telemetryMode === 'timed' || n.telemetryMode === 'minimal'
          ? n.telemetryMode
          : 'timed',
      allowConnections: typeof n.allowConnections === 'boolean' ? n.allowConnections : true,
      startupMacro: typeof n.startupMacro === 'string' ? n.startupMacro.trim().slice(0, 64) : '',
      hangtime: sanitizeStoredHangtime(n.hangtime),
      althangtime: sanitizeStoredHangtime(n.althangtime),
      usrpPort: typeof n.usrpPort === 'number' ? n.usrpPort : null,
      simpleUsb: sanitizeSimpleUsb(n.simpleUsb),
      registrationPassword:
        typeof n.registrationPassword === 'string' && n.registrationPassword.length > 0
          ? n.registrationPassword
          : undefined,
      registrationVerified: Boolean(n.registrationVerified),
      registrationSummary: typeof n.registrationSummary === 'string' ? n.registrationSummary : undefined,
    });
  }

  const finalNodes = nodes.length > 0 ? nodes : def.nodes;
  const activeNodeNumber =
    typeof raw.activeNodeNumber === 'string' && finalNodes.some((n) => n.nodeNumber === raw.activeNodeNumber)
      ? raw.activeNodeNumber
      : finalNodes[0].nodeNumber;

  return {
    activeNodeNumber,
    nodelistRefreshMinutes,
    nodes: finalNodes,
  };
}

function toPublicNodeEntry(node: Asl3NodeEntry): Asl3NodeEntry {
  const { registrationPassword, ...rest } = node;
  return {
    ...rest,
    hasRegistrationPassword: Boolean(registrationPassword && registrationPassword.length > 0),
  };
}

function toPublicPluginConfig(cfg: Asl3PluginConfig): Asl3PluginConfig {
  return {
    ...cfg,
    nodes: cfg.nodes.map(toPublicNodeEntry),
  };
}

function readLinkedNodes(ctx: PluginRuntimeContext): Asl3LinkedNode[] {
  const raw = ctx.getConfig().linkedNodes;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (n): n is Asl3LinkedNode =>
      Boolean(n && typeof n === 'object' && typeof (n as Asl3LinkedNode).nodeNumber === 'string')
  );
}

function findBinaryOnPath(name: string): { available: boolean; path: string | null } {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) return { available: false, path: null };
  const envPath = process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return { available: true, path: candidate };
    } catch {
      // continue
    }
  }
  return { available: false, path: null };
}

function parseOsRelease(): {
  prettyName: string;
  id: string;
  versionId: string;
  codename: string;
} {
  try {
    if (!fs.existsSync('/etc/os-release')) {
      return { prettyName: 'Unknown Linux', id: 'unknown', versionId: '', codename: '' };
    }
    const lines = fs.readFileSync('/etc/os-release', 'utf-8').split('\n');
    const kv: Record<string, string> = {};
    for (const line of lines) {
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^"|"$/g, '');
      kv[key] = val;
    }
    return {
      prettyName: kv.PRETTY_NAME || `${kv.NAME || 'Linux'} ${kv.VERSION || ''}`.trim(),
      id: (kv.ID || '').toLowerCase(),
      versionId: kv.VERSION_ID || '',
      codename: (kv.VERSION_CODENAME || '').toLowerCase(),
    };
  } catch {
    return { prettyName: 'Unknown Linux', id: 'unknown', versionId: '', codename: '' };
  }
}

async function queryDpkgPackage(pkg: string): Promise<{ installed: boolean; version: string | null }> {
  if (!/^[a-z0-9][a-z0-9+.-]+$/.test(pkg)) return { installed: false, version: null };
  try {
    const { stdout } = await execFileAsync(
      'dpkg-query',
      ['-W', '-f=${Status}\t${Version}', pkg],
      { timeout: 3000 }
    );
    const [status, version] = stdout.trim().split('\t');
    if (status && status.includes('install ok installed')) {
      return { installed: true, version: version || 'installed' };
    }
    return { installed: false, version: null };
  } catch {
    return { installed: false, version: null };
  }
}

async function checkPasswordlessSudo(): Promise<boolean> {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  if (!findBinaryOnPath('sudo').available) return false;
  try {
    await execFileAsync('sudo', ['-n', 'true'], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

async function collectHostPreflight(): Promise<Asl3HostPreflight> {
  const osInfo = parseOsRelease();
  const isDebian13Trixie =
    osInfo.id === 'debian' && (osInfo.versionId === '13' || osInfo.codename === 'trixie');
  const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
  const passwordlessSudo = await checkPasswordlessSudo();

  const [asl3Pkg, nodelistPkg, repoPkg] = await Promise.all([
    queryDpkgPackage('asl3'),
    queryDpkgPackage('asl3-update-nodelist'),
    queryDpkgPackage('asl-apt-repos'),
  ]);

  const binaries = ['wget', 'dpkg', 'apt', 'asterisk', 'asl3-update-nodelist'].map((name) => ({
    name,
    ...findBinaryOnPath(name),
  }));

  const hasTools =
    binaries.find((b) => b.name === 'wget')?.available &&
    binaries.find((b) => b.name === 'dpkg')?.available &&
    binaries.find((b) => b.name === 'apt')?.available;

  return {
    osPrettyName: osInfo.prettyName,
    osId: osInfo.id,
    osVersionId: osInfo.versionId,
    osCodename: osInfo.codename,
    isDebian13Trixie,
    isRoot,
    passwordlessSudo,
    canExecuteNativeInstall: Boolean(isDebian13Trixie && (isRoot || passwordlessSudo) && hasTools),
    packages: [
      {
        name: 'asl-apt-repos',
        description: 'AllStarLink 3 Debian 13 (Trixie) APT repository configuration package',
        installed: repoPkg.installed,
        version: repoPkg.version,
      },
      {
        name: 'asl3',
        description: 'Core AllStarLink 3 Asterisk/app_rpt package and runtime dependencies',
        installed: asl3Pkg.installed,
        version: asl3Pkg.version,
      },
      {
        name: 'asl3-update-nodelist',
        description: 'Official ASL3 Nodelist Updater utility and node directory sync',
        installed: nodelistPkg.installed,
        version: nodelistPkg.version,
      },
    ],
    binaries,
    repoDebUrl: ASL_REPO_DEB_URL,
    commands: ASL3_DEBIAN13_COMMANDS,
    checkedAt: new Date().toISOString(),
  };
}

function parseIax2Ies(buf: Buffer): Record<number, Buffer> {
  const ies: Record<number, Buffer> = {};
  let offset = 12;
  while (offset + 2 <= buf.length) {
    const id = buf.readUInt8(offset);
    const len = buf.readUInt8(offset + 1);
    offset += 2;
    if (offset + len > buf.length) break;
    ies[id] = buf.subarray(offset, offset + len);
    offset += len;
  }
  return ies;
}

function buildIax2FullFrame(params: {
  srcCall: number;
  dstCall: number;
  timestamp: number;
  oSeqNo: number;
  iSeqNo: number;
  subclass: number;
  ies?: Buffer[];
}): Buffer {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0x8000 | (params.srcCall & 0x7fff), 0);
  hdr.writeUInt16BE(params.dstCall & 0x7fff, 2);
  hdr.writeUInt32BE(params.timestamp >>> 0, 4);
  hdr.writeUInt8(params.oSeqNo & 0xff, 8);
  hdr.writeUInt8(params.iSeqNo & 0xff, 9);
  hdr.writeUInt8(0x06, 10); // AST_FRAME_IAX
  hdr.writeUInt8(params.subclass & 0xff, 11);
  return params.ies && params.ies.length > 0 ? Buffer.concat([hdr, ...params.ies]) : hdr;
}

function makeIax2Ie(id: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([id & 0xff, payload.length & 0xff]), payload]);
}

function validatePasswordFormat(password: string): string | null {
  if (password.length < 1 || password.length > 128) {
    return 'Registration password must be between 1 and 128 characters.';
  }
  if (/[\r\n\0\s;@]/.test(password)) {
    return 'Registration password cannot contain whitespace, semicolons, @, or control characters.';
  }
  return null;
}

async function attemptIax2RegistrationOnIp(
  serverIp: string,
  nodeNumber: string,
  password: string
): Promise<{
  reachable: boolean;
  authenticated: boolean;
  rejected: boolean;
  cause: string | null;
  serverIp: string;
}> {
  const IAX_PORT = 4569;
  const SUB_ACK = 0x04;
  const SUB_REGREQ = 0x0d;
  const SUB_REGAUTH = 0x0e;
  const SUB_REGACK = 0x0f;
  const SUB_REGREJ = 0x10;

  const IE_USERNAME = 0x06;
  const IE_AUTHMETHODS = 0x0e;
  const IE_CHALLENGE = 0x0f;
  const IE_MD5_RESULT = 0x10;
  const IE_REFRESH = 0x13;
  const IE_CAUSE = 0x16;
  const IE_CAUSECODE = 0x2a;

  const sock = dgram.createSocket('udp4');
  const srcCall = 1024 + crypto.randomInt(0, 28000);
  const startedAt = Date.now();
  let reachable = false;
  let challengeSent = false;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: {
      reachable: boolean;
      authenticated: boolean;
      rejected: boolean;
      cause: string | null;
      serverIp: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        reachable,
        authenticated: false,
        rejected: false,
        cause: reachable
          ? 'Timed out waiting for final registration reply from register.allstarlink.org.'
          : 'No UDP 4569 response from register.allstarlink.org (check firewall/outbound UDP 4569).',
        serverIp,
      });
    }, 3800);

    sock.on('error', (err) => {
      finish({
        reachable,
        authenticated: false,
        rejected: false,
        cause: `UDP socket error contacting register.allstarlink.org: ${err.message}`,
        serverIp,
      });
    });

    sock.on('message', (msg, rinfo) => {
      if (rinfo.address !== serverIp || msg.length < 12) return;
      const isFullFrame = (msg.readUInt16BE(0) & 0x8000) !== 0;
      const frameType = msg.readUInt8(10);
      if (!isFullFrame || frameType !== 0x06) return;

      const dstCall = msg.readUInt16BE(2) & 0x7fff;
      if (dstCall !== srcCall) return;

      reachable = true;
      const srvCall = msg.readUInt16BE(0) & 0x7fff;
      const srvTimestamp = msg.readUInt32BE(4);
      const srvOseq = msg.readUInt8(8);
      const subclass = msg.readUInt8(11);
      const ies = parseIax2Ies(msg);

      if (subclass === SUB_REGAUTH && !challengeSent) {
        challengeSent = true;
        const methods =
          ies[IE_AUTHMETHODS] && ies[IE_AUTHMETHODS].length >= 2
            ? ies[IE_AUTHMETHODS].readUInt16BE(0)
            : 0x0002;
        const challenge = ies[IE_CHALLENGE] ? ies[IE_CHALLENGE].toString('ascii') : '';
        const iesToSend: Buffer[] = [makeIax2Ie(IE_USERNAME, Buffer.from(nodeNumber, 'ascii'))];

        if ((methods & 0x0002) !== 0 && challenge.length > 0) {
          // Standard RFC 5456 IAX2 MD5 challenge-response
          const md5Hex = crypto.createHash('md5').update(challenge + password).digest('hex');
          iesToSend.push(makeIax2Ie(IE_MD5_RESULT, Buffer.from(md5Hex, 'ascii')));
        } else {
          finish({
            reachable: true,
            authenticated: false,
            rejected: true,
            cause: 'register.allstarlink.org did not offer MD5 challenge authentication.',
            serverIp,
          });
          return;
        }
        iesToSend.push(makeIax2Ie(IE_REFRESH, Buffer.from([0x00, 0x3c])));

        const authReply = buildIax2FullFrame({
          srcCall,
          dstCall: srvCall,
          timestamp: Date.now() - startedAt,
          oSeqNo: 1,
          iSeqNo: (srvOseq + 1) & 0xff,
          subclass: SUB_REGREQ,
          ies: iesToSend,
        });
        sock.send(authReply, IAX_PORT, serverIp);
        return;
      }

      if (subclass === SUB_REGACK) {
        const ack = buildIax2FullFrame({
          srcCall,
          dstCall: srvCall,
          timestamp: srvTimestamp,
          oSeqNo: challengeSent ? 2 : 1,
          iSeqNo: (srvOseq + 1) & 0xff,
          subclass: SUB_ACK,
        });
        sock.send(ack, IAX_PORT, serverIp, () => {
          finish({
            reachable: true,
            authenticated: true,
            rejected: false,
            cause: null,
            serverIp,
          });
        });
        return;
      }

      if (subclass === SUB_REGREJ) {
        const causeText = ies[IE_CAUSE] ? ies[IE_CAUSE].toString('utf-8').trim() : '';
        const causeCode =
          ies[IE_CAUSECODE] && ies[IE_CAUSECODE].length >= 1 ? ies[IE_CAUSECODE].readUInt8(0) : null;
        const ack = buildIax2FullFrame({
          srcCall,
          dstCall: srvCall,
          timestamp: srvTimestamp,
          oSeqNo: challengeSent ? 2 : 1,
          iSeqNo: (srvOseq + 1) & 0xff,
          subclass: SUB_ACK,
        });
        const causeDesc = causeText
          ? causeCode !== null
            ? `${causeText} (cause ${causeCode})`
            : causeText
          : causeCode !== null
          ? `Registration refused (IAX2 REGREJ, cause ${causeCode})`
          : 'Registration refused (IAX2 REGREJ)';

        sock.send(ack, IAX_PORT, serverIp, () => {
          finish({
            reachable: true,
            authenticated: false,
            rejected: true,
            cause: causeDesc,
            serverIp,
          });
        });
      }
    });

    const initialReq = buildIax2FullFrame({
      srcCall,
      dstCall: 0,
      timestamp: 0,
      oSeqNo: 0,
      iSeqNo: 0,
      subclass: SUB_REGREQ,
      ies: [
        makeIax2Ie(IE_USERNAME, Buffer.from(nodeNumber, 'ascii')),
        makeIax2Ie(IE_REFRESH, Buffer.from([0x00, 0x3c])),
      ],
    });
    sock.send(initialReq, IAX_PORT, serverIp);
  });
}

/**
 * Validates an AllStarLink node number and (for Public nodes 2000+) authenticates
 * the node number + registration password directly against register.allstarlink.org:4569
 * using the RFC 5456 IAX2 MD5 REGREQ/REGAUTH/REGACK handshake.
 */
export async function validateAslNodeNumber(
  rawNode: string,
  rawPassword?: string
): Promise<NodeValidationResult> {
  const nodeNumber = rawNode.trim();
  const kind = classifyNodeNumber(nodeNumber);

  if (kind === 'invalid') {
    return {
      nodeNumber,
      valid: false,
      nodeType: 'invalid',
      authVerified: false,
      passwordRequired: false,
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: null,
      resolvedIps: [],
      statsFound: false,
      detail: 'Node number must be 1001–1999 (Private) or 2000–9999999 (Public).',
    };
  }

  if (kind === 'private') {
    return {
      nodeNumber,
      valid: true,
      nodeType: 'private',
      authVerified: true,
      passwordRequired: false,
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: null,
      resolvedIps: [],
      statsFound: false,
      detail: `Private node ${nodeNumber} (1001–1999): configured locally with AllStarLink registration reporting disabled.`,
    };
  }

  // Public Node (2000+): password + live IAX2 authentication against register.allstarlink.org is mandatory
  const password = typeof rawPassword === 'string' ? rawPassword.trim() : '';
  if (!password) {
    return {
      nodeNumber,
      valid: false,
      nodeType: 'public',
      authVerified: false,
      passwordRequired: true,
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: 4569,
      resolvedIps: [],
      statsFound: false,
      detail: `Public node ${nodeNumber} requires your AllStarLink registration password and must pass validation against register.allstarlink.org before it can be added.`,
    };
  }

  const pwdFormatError = validatePasswordFormat(password);
  if (pwdFormatError) {
    return {
      nodeNumber,
      valid: false,
      nodeType: 'public',
      authVerified: false,
      passwordRequired: true,
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: 4569,
      resolvedIps: [],
      statsFound: false,
      detail: pwdFormatError,
    };
  }

  let regIps: string[] = [];
  try {
    regIps = await dns.resolve4('register.allstarlink.org');
  } catch {
    regIps = [];
  }

  if (regIps.length === 0) {
    return {
      nodeNumber,
      valid: false,
      nodeType: 'public',
      authVerified: false,
      passwordRequired: true,
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: 4569,
      resolvedIps: [],
      statsFound: false,
      detail: `Unable to resolve register.allstarlink.org via DNS. Public node ${nodeNumber} cannot be added until validation succeeds.`,
    };
  }

  // Run IAX2 MD5 registration handshake (try up to 2 resolved register.allstarlink.org IPs if UDP times out)
  let iaxResult: {
    reachable: boolean;
    authenticated: boolean;
    rejected: boolean;
    cause: string | null;
    serverIp: string;
  } = {
    reachable: false,
    authenticated: false,
    rejected: false,
    cause: 'No response from register.allstarlink.org.',
    serverIp: regIps[0],
  };

  for (const ip of regIps.slice(0, 2)) {
    iaxResult = await attemptIax2RegistrationOnIp(ip, nodeNumber, password);
    if (iaxResult.authenticated || iaxResult.rejected) {
      break;
    }
  }

  // Supplemental stats check (informational only; IAX2 REGACK is authoritative)
  let statsFound = false;
  if (iaxResult.authenticated) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const resp = await fetch(`https://stats.allstarlink.org/api/stats/${encodeURIComponent(nodeNumber)}`, {
          headers: {
            'User-Agent': 'OverWatchRadioConsole/1.0 (amateur-radio-console)',
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        if (resp.ok) {
          const json = (await resp.json()) as { stats?: { node?: number } };
          if (json?.stats?.node && String(json.stats.node) === nodeNumber) {
            statsFound = true;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      statsFound = false;
    }
  }

  if (iaxResult.authenticated) {
    return {
      nodeNumber,
      valid: true,
      nodeType: 'public',
      authVerified: true,
      passwordRequired: true,
      registerServerReachable: true,
      registeredOnServer: true,
      iaxPort: 4569,
      resolvedIps: [iaxResult.serverIp],
      statsFound,
      detail: `Registration validated! register.allstarlink.org (${iaxResult.serverIp}:4569) accepted node ${nodeNumber} credentials (IAX2 REGACK).`,
    };
  }

  const failureDetail = iaxResult.rejected
    ? `Validation failed at register.allstarlink.org (${iaxResult.serverIp}): invalid node number or password — ${iaxResult.cause || 'REGREJ'}.`
    : `Validation failed: ${iaxResult.cause || 'Unable to verify credentials with register.allstarlink.org:4569.'}`;

  return {
    nodeNumber,
    valid: false,
    nodeType: 'public',
    authVerified: false,
    passwordRequired: true,
    registerServerReachable: iaxResult.reachable,
    registeredOnServer: false,
    iaxPort: 4569,
    resolvedIps: regIps,
    statsFound: false,
    detail: failureDetail,
  };
}

/**
 * Scans connected Linux USB sound cards from /sys/bus/usb/devices/* (and /proc/asound/cards)
 * to discover real chan_simpleusb `devstr` identifiers (e.g. "1-1.2:1.0") for CM108/CM119 FOBs.
 */
export async function scanUsbAudioDevices(pluginCfg?: Asl3PluginConfig): Promise<{
  devices: UsbAudioDeviceInfo[];
  scannedAt: string;
  source: string;
  devstrBindings: Record<string, string[]>;
}> {
  const usbRoot = '/sys/bus/usb/devices';
  const devices: UsbAudioDeviceInfo[] = [];

  const readTrim = (filePath: string): string => {
    try {
      return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8').trim() : '';
    } catch {
      return '';
    }
  };

  if (fs.existsSync(usbRoot)) {
    try {
      const entries = fs.readdirSync(usbRoot);
      for (const entry of entries) {
        // Parent USB device directories look like "1-1.2" (no colon)
        if (entry.includes(':') || entry.startsWith('usb')) continue;
        const devDir = path.join(usbRoot, entry);
        const vendorId = readTrim(path.join(devDir, 'idVendor')).toLowerCase();
        const productId = readTrim(path.join(devDir, 'idProduct')).toLowerCase();
        if (!vendorId || !productId) continue;

        const vidPid = `${vendorId}:${productId}`;
        const manufacturer = readTrim(path.join(devDir, 'manufacturer')) || 'Unknown Vendor';
        const product = readTrim(path.join(devDir, 'product')) || 'USB Device';

        // Inspect child USB interfaces for Audio class (01) or known CM108/CM119 VID:PID
        let audioDevstr: string | null = null;
        let isAudioClass = false;
        try {
          const children = fs.readdirSync(devDir).filter((c) => c.startsWith(`${entry}:`));
          for (const iface of children) {
            const ifaceClass = readTrim(path.join(devDir, iface, 'bInterfaceClass')).toLowerCase();
            if (ifaceClass === '01') {
              isAudioClass = true;
              if (!audioDevstr) audioDevstr = iface;
            }
          }
          if (!audioDevstr && children.length > 0) {
            audioDevstr = children[0];
          }
        } catch {
          // ignore unreadable sysfs subtree
        }

        const knownChip = KNOWN_CM108_USB_CHIPS[vidPid];
        const isCm108Compatible = Boolean(knownChip);

        if (isAudioClass || isCm108Compatible) {
          devices.push({
            devstr: audioDevstr || `${entry}:1.0`,
            vendorId,
            productId,
            vidPid,
            manufacturer,
            product,
            chipHint: knownChip || 'Generic USB Audio Class Device',
            isCm108Compatible,
          });
        }
      }
    } catch {
      // ignore if sysfs restricted
    }
  }

  // Cross-reference USB devstr bindings from /etc/asterisk/simpleusb.conf & configured ASL3 nodes
  const devstrBindings = collectSimpleUsbDevstrAssignments(pluginCfg);
  for (const dev of devices) {
    const owners = devstrBindings[dev.devstr] || [];
    if (owners.length > 0) {
      dev.inUseByNodes = owners;
    }
  }

  // Sort CM108-compatible devices first
  devices.sort((a, b) => Number(b.isCm108Compatible) - Number(a.isCm108Compatible) || a.devstr.localeCompare(b.devstr));

  return {
    devices,
    scannedAt: new Date().toISOString(),
    source: fs.existsSync(usbRoot) ? '/sys/bus/usb/devices' : 'unavailable',
    devstrBindings,
  };
}

const HOST_ASTERISK_DIR = '/etc/asterisk';
const HOST_RPT_D_DIR = '/etc/asterisk/rpt.d';
const HOST_SIMPLEUSB_CONF_PATH = '/etc/asterisk/simpleusb.conf';
const HOST_RPT_CONF_PATH = '/etc/asterisk/rpt.conf';
const HOST_IAX_CONF_PATH = '/etc/asterisk/iax.conf';
const HOST_MODULES_CONF_PATH = '/etc/asterisk/modules.conf';
const RPT_D_INCLUDE_DIRECTIVE = '#tryinclude rpt.d/*.conf';

const REQUIRED_ASTERISK_CHANNEL_MODULES: readonly {
  moduleName: string;
  loadLine: string;
}[] = [
  {
    moduleName: 'chan_dahdi.so',
    loadLine: 'load = chan_dahdi.so ; DAHDI Telephony w/PRI & SS7 & MFC/R2',
  },
  {
    moduleName: 'chan_simpleusb.so',
    loadLine: 'load = chan_simpleusb.so ; SimpleUSB Radio Interface Channel Driver',
  },
  {
    moduleName: 'chan_usrp.so',
    loadLine: 'load = chan_usrp.so ; USRP Channel Module',
  },
];

function normalizeStanzaNodeNumber(stanzaHeader: string): string | null {
  const clean = stanzaHeader.trim();
  if (/^\d{4,7}$/.test(clean)) return clean;
  const legacy = clean.match(/^usb_(\d{4,7})$/i);
  return legacy ? legacy[1] : null;
}

/**
 * Parse /etc/asterisk/simpleusb.conf stanzas and return a map of stanza -> devstr.
 */
export function parseSimpleUsbConfDevstrs(
  confText: string
): Map<string, { stanza: string; nodeNumber: string | null; devstr: string }> {
  const result = new Map<string, { stanza: string; nodeNumber: string | null; devstr: string }>();
  let currentStanza: string | null = null;
  let currentDevstr = '';

  const commit = () => {
    if (!currentStanza || currentStanza.toLowerCase() === 'general') return;
    result.set(currentStanza, {
      stanza: currentStanza,
      nodeNumber: normalizeStanzaNodeNumber(currentStanza),
      devstr: currentDevstr,
    });
  };

  for (const rawLine of confText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const headerMatch = line.match(/^\[([a-zA-Z0-9_-]{1,32})\]/);
    if (headerMatch) {
      commit();
      currentStanza = headerMatch[1];
      currentDevstr = '';
      continue;
    }
    if (!currentStanza || currentStanza.toLowerCase() === 'general') continue;
    const kv = line.match(/^([a-zA-Z0-9_]+)\s*=\s*([^;#]*)/);
    if (kv && kv[1].trim().toLowerCase() === 'devstr') {
      currentDevstr = kv[2].trim();
    }
  }
  commit();
  return result;
}

/**
 * Build map of devstr -> array of node numbers currently bound to that USB interface
 * across both /etc/asterisk/simpleusb.conf and OverWatch ASL3 SimpleUSB nodes.
 */
export function collectSimpleUsbDevstrAssignments(
  pluginCfg?: Asl3PluginConfig,
  confPath = HOST_SIMPLEUSB_CONF_PATH
): Record<string, string[]> {
  const bindings = new Map<string, Set<string>>();
  const addBinding = (devstr: string, owner: string) => {
    const cleanDev = devstr.trim();
    if (!cleanDev) return;
    if (!bindings.has(cleanDev)) bindings.set(cleanDev, new Set());
    bindings.get(cleanDev)!.add(owner);
  };

  if (fs.existsSync(confPath)) {
    try {
      const text = fs.readFileSync(confPath, 'utf-8');
      const parsed = parseSimpleUsbConfDevstrs(text);
      for (const entry of parsed.values()) {
        if (entry.devstr) {
          addBinding(entry.devstr, entry.nodeNumber || entry.stanza);
        }
      }
    } catch {
      // ignore unreadable host file
    }
  }

  if (pluginCfg) {
    for (const node of pluginCfg.nodes) {
      if (node.channelDriver === 'SimpleUSB' && node.simpleUsb?.devstr?.trim()) {
        addBinding(node.simpleUsb.devstr, node.nodeNumber);
      }
    }
  }

  const out: Record<string, string[]> = {};
  for (const [devstr, owners] of bindings.entries()) {
    out[devstr] = Array.from(owners).sort();
  }
  return out;
}

export function renderSimpleUsbStanzaLines(node: Asl3NodeEntry): string[] {
  const su = node.simpleUsb;
  const presetInfo = su.preset !== 'custom' ? SIMPLEUSB_PRESETS[su.preset].label : 'Custom Profile';
  const lines: string[] = [
    `; Node ${node.nodeNumber} — Preset: ${presetInfo}`,
    `[${node.nodeNumber}]`,
  ];
  if (su.devstr) {
    lines.push(`devstr = ${su.devstr}`);
  } else {
    lines.push(`; devstr = 1-1.2:1.0`);
  }
  lines.push(`carrierfrom = ${su.carrierfrom}`);
  lines.push(`ctcssfrom = ${su.ctcssfrom}`);
  lines.push(`invertptt = ${su.invertptt}`);
  lines.push(`rxboost = ${su.rxboost}`);
  lines.push(`plfilter = ${su.plfilter}${su.preset === 'shari' && su.plfilter === 0 ? ' ; handled by SA818' : ''}`);
  lines.push(`deemphasis = ${su.deemphasis}`);
  lines.push(`preemphasis = ${su.preemphasis}`);
  lines.push(`rxmixerset = ${su.rxmixerset}`);
  lines.push(`txmixaset = ${su.txmixaset}`);
  lines.push(`txmixbset = ${su.txmixbset}`);
  return lines;
}

function normalizeConfigHygiene(text: string): string {
  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return normalized ? `${normalized}\n` : '';
}

/**
 * Remove [<nodeNumber>] (and legacy [usb_<nodeNumber>]) stanza and all associated keys,
 * trimming any orphaned blank lines left behind.
 */
export function removeSimpleUsbStanzaFromText(
  existingText: string,
  nodeNumber: string
): { nextText: string; removed: boolean } {
  if (!/^\d{4,7}$/.test(nodeNumber)) {
    return { nextText: existingText, removed: false };
  }

  const lines = existingText.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let skipping = false;
  let removed = false;
  const targetHeaders = new Set([nodeNumber.toLowerCase(), `usb_${nodeNumber}`.toLowerCase()]);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const headerMatch = trimmed.match(/^\[([a-zA-Z0-9_-]{1,32})\]/);

    if (headerMatch) {
      const stanzaName = headerMatch[1].toLowerCase();
      if (targetHeaders.has(stanzaName)) {
        skipping = true;
        removed = true;
        // Also remove immediately preceding OverWatch stanza comment if present
        while (out.length > 0 && out[out.length - 1].trim().startsWith(`; Node ${nodeNumber}`)) {
          out.pop();
        }
        continue;
      } else {
        skipping = false;
      }
    }

    if (!skipping) {
      out.push(raw);
    }
  }

  if (!removed) {
    return { nextText: existingText, removed: false };
  }

  return {
    nextText: normalizeConfigHygiene(out.join('\n')),
    removed: true,
  };
}

/**
 * Append [<nodeNumber>] stanza to simpleusb.conf if missing, or update/migrate an existing stanza
 * while preserving all unrelated stanzas and comments.
 */
export function upsertSimpleUsbStanzaInText(
  existingText: string,
  node: Asl3NodeEntry,
  options: { preserveExistingIfPresent?: boolean } = {}
): { nextText: string; action: 'appended' | 'updated' | 'preserved' } {
  const cleanExisting = existingText.replace(/\r\n/g, '\n');
  const lines = cleanExisting.split('\n');
  const targetHeaders = new Set([node.nodeNumber.toLowerCase(), `usb_${node.nodeNumber}`.toLowerCase()]);
  const hasExisting = lines.some((l) => {
    const m = l.trim().match(/^\[([a-zA-Z0-9_-]{1,32})\]/);
    return Boolean(m && targetHeaders.has(m[1].toLowerCase()));
  });

  const stanzaBlock = renderSimpleUsbStanzaLines(node).join('\n');

  if (!hasExisting) {
    const base = cleanExisting.trim().length > 0 ? cleanExisting.trimEnd() : '[general]';
    return {
      nextText: normalizeConfigHygiene(`${base}\n\n${stanzaBlock}`),
      action: 'appended',
    };
  }

  if (options.preserveExistingIfPresent) {
    // Update devstr inside existing stanza if specified, while keeping custom tuned levels intact
    let inTarget = false;
    let devstrUpdated = false;
    const updatedLines: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      const headerMatch = trimmed.match(/^\[([a-zA-Z0-9_-]{1,32})\]/);
      if (headerMatch) {
        if (inTarget && !devstrUpdated && node.simpleUsb.devstr) {
          updatedLines.push(`devstr = ${node.simpleUsb.devstr}`);
          devstrUpdated = true;
        }
        const name = headerMatch[1].toLowerCase();
        inTarget = targetHeaders.has(name);
        if (inTarget) {
          // Standardize legacy [usb_<node>] header to [<node>]
          updatedLines.push(`[${node.nodeNumber}]`);
          continue;
        }
      }
      if (inTarget && /^;?\s*devstr\s*=/i.test(trimmed) && node.simpleUsb.devstr) {
        updatedLines.push(`devstr = ${node.simpleUsb.devstr}`);
        devstrUpdated = true;
        continue;
      }
      updatedLines.push(raw);
    }
    if (inTarget && !devstrUpdated && node.simpleUsb.devstr) {
      updatedLines.push(`devstr = ${node.simpleUsb.devstr}`);
    }
    return {
      nextText: normalizeConfigHygiene(updatedLines.join('\n')),
      action: 'preserved',
    };
  }

  // Replace existing stanza cleanly with the newly configured preset/parameters
  const stripped = removeSimpleUsbStanzaFromText(cleanExisting, node.nodeNumber).nextText;
  const base = stripped.trim().length > 0 ? stripped.trimEnd() : '[general]';
  return {
    nextText: normalizeConfigHygiene(`${base}\n\n${stanzaBlock}`),
    action: 'updated',
  };
}

function writeFileAtomicallyIfWritable(targetPath: string, content: string): { ok: boolean; reason?: string } {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    return { ok: false, reason: `Directory ${dir} does not exist on this host.` };
  }

  let targetGid: number | null = null;
  try {
    targetGid = fs.existsSync(targetPath) ? fs.statSync(targetPath).gid : fs.statSync(dir).gid;
  } catch {
    targetGid = null;
  }

  const tmp = `${targetPath}.overwatch.tmp.${process.pid}`;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o660 });
    // Explicitly preserve group ownership (e.g., asterisk) and 0660 permissions (bypassing UMask=0022)
    // so Asterisk and susb tune save retain full read/write access without making files world-readable.
    if (targetGid !== null) {
      try {
        fs.chownSync(tmp, -1, targetGid);
      } catch {
        // Ignore if not a member of targetGid; setgid bit on /etc/asterisk handles group inheritance
      }
    }
    try {
      fs.chmodSync(tmp, 0o660);
    } catch {
      // ignore
    }
    fs.renameSync(tmp, targetPath);
    return { ok: true };
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    // Fallback: attempt direct in-place write if target file itself is group-writable (preserves owner/group)
    try {
      fs.accessSync(targetPath, fs.constants.W_OK);
      fs.writeFileSync(targetPath, content, { encoding: 'utf-8' });
      return { ok: true };
    } catch {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : `Cannot write ${targetPath}.`,
      };
    }
  }
}

async function restartAsteriskService(): Promise<{
  reloaded: boolean;
  output: string;
  permissionError: string | null;
}> {
  const systemctlBin = findBinaryOnPath('systemctl');
  if (!systemctlBin.available || !systemctlBin.path) {
    return {
      reloaded: false,
      output: 'systemctl not available on this host (asterisk.service restart skipped).',
      permissionError: null,
    };
  }

  // Verify asterisk.service exists on this host before attempting a restart
  const unitCheck = await runFixedCommand(
    systemctlBin.path,
    ['show', '-p', 'LoadState', '--value', 'asterisk.service'],
    4000
  );
  if (!unitCheck.ok || unitCheck.output.trim() === 'not-found' || !unitCheck.output.trim()) {
    return {
      reloaded: false,
      output: 'asterisk.service is not installed on this host (restart skipped).',
      permissionError: null,
    };
  }

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  // 1. Try direct systemctl restart (works as root or via Polkit rule 49-overwatch-asterisk.rules)
  const directRes = await runFixedCommand(
    systemctlBin.path,
    ['restart', 'asterisk.service'],
    20000
  );
  if (directRes.ok) {
    return {
      reloaded: true,
      output: 'Restarted asterisk.service.',
      permissionError: null,
    };
  }

  // 2. Fallback to scoped passwordless sudo if not root
  if (!isRoot) {
    const sudoBin = findBinaryOnPath('sudo');
    if (sudoBin.available && sudoBin.path) {
      const sudoRes = await runFixedCommand(
        sudoBin.path,
        ['-n', systemctlBin.path, 'restart', 'asterisk.service'],
        20000
      );
      if (sudoRes.ok) {
        return {
          reloaded: true,
          output: 'Restarted asterisk.service.',
          permissionError: null,
        };
      }
      const errDetail = (sudoRes.output || directRes.output || 'Permission denied').replace(/\s+/g, ' ').trim();
      return {
        reloaded: false,
        output: 'Could not restart asterisk.service.',
        permissionError: `asterisk.service restart failed (${errDetail})`,
      };
    }
  }

  const errDetail = (directRes.output || 'Permission denied').replace(/\s+/g, ' ').trim();
  return {
    reloaded: false,
    output: 'Could not restart asterisk.service.',
    permissionError: `asterisk.service restart failed (${errDetail})`,
  };
}

export function resolveConfinedRptDNodeFile(
  nodeNumber: string,
  baseDir: string = HOST_RPT_D_DIR
): string {
  if (!/^\d{4,7}$/.test(nodeNumber)) {
    throw new Error(`Invalid ASL3 node number for rpt.d file: ${nodeNumber}`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedFile = path.resolve(resolvedBase, `${nodeNumber}.conf`);
  if (!resolvedFile.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved rpt.d node path escaped target directory.');
  }
  return resolvedFile;
}

/**
 * Ensures `#tryinclude rpt.d/*.conf` is present at the end of /etc/asterisk/rpt.conf
 * without duplicating existing include directives or altering stock ASL3 stanzas.
 */
export function ensureRptDIncludeInText(existingText: string): {
  nextText: string;
  added: boolean;
} {
  const clean = existingText.replace(/\r\n/g, '\n');
  const hasInclude = /^\s*#(?:try)?include\s+["']?(?:\/etc\/asterisk\/)?rpt\.d\/\*\.conf["']?(?:\s*;.*)?$/im.test(
    clean
  );
  if (hasInclude) {
    return { nextText: existingText, added: false };
  }
  const trimmed = clean.trimEnd();
  const nextText = trimmed
    ? `${trimmed}\n\n${RPT_D_INCLUDE_DIRECTIVE}\n`
    : `; Managed by OverWatch Radio Console\n\n${RPT_D_INCLUDE_DIRECTIVE}\n`;
  return { nextText, added: true };
}

function ensureHostRptDDirectory(): { ok: boolean; created: boolean; reason?: string } {
  if (!fs.existsSync(HOST_ASTERISK_DIR)) {
    return { ok: false, created: false, reason: `Directory ${HOST_ASTERISK_DIR} does not exist on this host.` };
  }
  if (fs.existsSync(HOST_RPT_D_DIR)) {
    return { ok: true, created: false };
  }
  try {
    fs.accessSync(HOST_ASTERISK_DIR, fs.constants.W_OK);
    fs.mkdirSync(HOST_RPT_D_DIR, { mode: 0o2770 });
    try {
      const parentStat = fs.statSync(HOST_ASTERISK_DIR);
      fs.chownSync(HOST_RPT_D_DIR, -1, parentStat.gid);
    } catch {
      // Ignore if unable to chgrp; setgid on /etc/asterisk handles group inheritance
    }
    try {
      fs.chmodSync(HOST_RPT_D_DIR, 0o2770);
    } catch {
      // ignore
    }
    return { ok: true, created: true };
  } catch (err) {
    return {
      ok: false,
      created: false,
      reason: err instanceof Error ? err.message : `Cannot create ${HOST_RPT_D_DIR}.`,
    };
  }
}

export function renderRptNodeStanzaLines(
  node: Asl3NodeEntry,
  fullCallsign: string,
  _dmrId?: string
): string[] {
  let rxChannel = 'DAHDI/pseudo';
  if (node.channelDriver === 'USRP') {
    const port = node.usrpPort || 50001;
    rxChannel = `USRP/127.0.0.1:${port}:${port}`;
  } else if (node.channelDriver === 'SimpleUSB') {
    rxChannel = `SimpleUSB/${node.nodeNumber}`;
  }

  const lines: string[] = [
    `; --- ${node.label} (${node.nodeType.toUpperCase()} Node) ---`,
    `[${node.nodeNumber}]`,
    `rxchannel = ${rxChannel}`,
    `duplex = ${node.duplexMode}`,
    `erxgain = -3`,
    `etxgain = 3`,
    `context = radio`,
    `callerid = "Repeater" <0000000000>`,
    `idrecording = |i${fullCallsign}`,
    `accountcode = RADIO`,
  ];

  if (typeof node.hangtime === 'number' && Number.isFinite(node.hangtime)) {
    lines.push(`hangtime = ${Math.max(0, Math.min(60000, Math.round(node.hangtime)))}`);
  } else {
    lines.push(`; hangtime = 100`);
  }

  if (typeof node.althangtime === 'number' && Number.isFinite(node.althangtime)) {
    lines.push(`althangtime = ${Math.max(0, Math.min(60000, Math.round(node.althangtime)))}`);
  } else {
    lines.push(`; althangtime = 100`);
  }

  if (node.startupMacro.trim().length > 0) {
    lines.push(`startup_macro = ${node.startupMacro.trim()}`);
  } else {
    lines.push(`; startup_macro =`);
  }

  // Standard ASL3 stanza inheritance
  lines.push(`functions = functions`);
  lines.push(`phone_functions = functions`);
  lines.push(`link_functions = functions`);
  lines.push(`telemetry = telemetry`);
  lines.push(`morse = morse`);
  lines.push(`wait_times = wait-times`);

  if (node.nodeType === 'public') {
    lines.push(`statpost_program = /usr/bin/wget,-q,--timeout=15,--tries=1,--output-document=/dev/null`);
    lines.push(`statpost_url = http://stats.allstarlink.org/uhandler`);
  } else {
    lines.push(`; Private node (1001-1999): AllStarLink registration & stats reporting disabled`);
  }

  if (
    node.lnkActEnable !== undefined ||
    node.lnkActTime !== undefined ||
    (node.lnkActMacro && node.lnkActMacro.trim().length > 0) ||
    (node.lnkActTimerWarn && node.lnkActTimerWarn.trim().length > 0)
  ) {
    const safeTime = Math.max(60, Math.min(86400, Math.round(node.lnkActTime || 1800)));
    const safeMacro = (node.lnkActMacro || '').replace(/[\r\n;[\]]/g, '').trim();
    const safeWarn = (node.lnkActTimerWarn || '').replace(/[\r\n;[\]]/g, '').trim();
    lines.push(`lnkactenable = ${node.lnkActEnable ? 1 : 0}`);
    lines.push(`lnkacttime = ${safeTime}`);
    lines.push(safeMacro ? `lnkactmacro = ${safeMacro}` : `; lnkactmacro = *52`);
    lines.push(safeWarn ? `lnkacttimerwarn = ${safeWarn}` : `; lnkacttimerwarn = 30seconds`);
  }

  return lines;
}

/**
 * Generates the standalone modular /etc/asterisk/rpt.d/<node#>.conf file content
 * including the [<node#>] stanza and [nodes](+) local routing entry.
 */
export function renderModularRptDNodeFile(
  node: Asl3NodeEntry,
  fullCallsign: string,
  iaxPort: number
): string {
  const headerLines = [
    `; Managed by OverWatch Radio Console — Modular ASL3 Node Configuration`,
    `; File: /etc/asterisk/rpt.d/${node.nodeNumber}.conf`,
    ``,
  ];
  const stanzaLines = renderRptNodeStanzaLines(node, fullCallsign);
  const nodesAppendLines = [
    ``,
    `[nodes](+)`,
    `${node.nodeNumber} = radio@127.0.0.1:${iaxPort}/${node.nodeNumber},NONE`,
    ``,
  ];
  return normalizeConfigHygiene([...headerLines, ...stanzaLines, ...nodesAppendLines].join('\n'));
}

/**
 * Surgically remove [<nodeNumber>] stanza and its [nodes] entry from /etc/asterisk/rpt.conf
 * while preserving all stock ASL3 stanzas ([functions], [telemetry], [node-main], other nodes).
 */
export function removeRptNodeStanzaFromText(
  existingText: string,
  nodeNumber: string
): { nextText: string; removed: boolean } {
  if (!/^\d{4,7}$/.test(nodeNumber)) {
    return { nextText: existingText, removed: false };
  }

  const lines = existingText.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let currentSection = '';
  let skippingStanza = false;
  let removed = false;
  const nodeEntryRegex = new RegExp(`^${nodeNumber}\\s*=`);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const headerMatch = trimmed.match(/^\[([a-zA-Z0-9_-]{1,48})\]/);

    if (headerMatch) {
      currentSection = headerMatch[1].toLowerCase();
      if (currentSection === nodeNumber.toLowerCase()) {
        skippingStanza = true;
        removed = true;
        // Remove immediately preceding OverWatch banner comment if present
        while (out.length > 0 && /^;\s*---\s*.*Node\)\s*---$/.test(out[out.length - 1].trim())) {
          out.pop();
        }
        continue;
      } else {
        skippingStanza = false;
      }
    }

    if (skippingStanza) continue;

    if (currentSection === 'nodes' && nodeEntryRegex.test(trimmed)) {
      removed = true;
      continue;
    }

    out.push(raw);
  }

  return {
    nextText: removed ? normalizeConfigHygiene(out.join('\n')) : existingText,
    removed,
  };
}

/**
 * Surgically insert or update [<nodeNumber>] stanza and its [nodes] mapping in /etc/asterisk/rpt.conf
 * without clobbering existing ASL3 stanzas like [functions], [telemetry], or other nodes.
 */
export function upsertRptNodeStanzaInText(
  existingText: string,
  node: Asl3NodeEntry,
  fullCallsign: string,
  dmrId: string,
  iaxPort: number
): { nextText: string; action: 'appended' | 'updated' } {
  const cleanExisting = existingText.replace(/\r\n/g, '\n');
  const hadStanza = new RegExp(`^\\[${node.nodeNumber}\\]`, 'm').test(cleanExisting);

  // Strip old stanza + old [nodes] mapping for this node first so replacement is clean
  const stripped = removeRptNodeStanzaFromText(cleanExisting, node.nodeNumber).nextText;
  const stanzaBlock = renderRptNodeStanzaLines(node, fullCallsign, dmrId).join('\n');
  const nodeMapLine = `${node.nodeNumber} = radio@127.0.0.1:${iaxPort}/${node.nodeNumber},NONE`;

  const lines = stripped.split('\n');
  const nodesHeaderIdx = lines.findIndex((l) => /^\[nodes\](\s|$|;)/i.test(l.trim()));

  if (nodesHeaderIdx >= 0) {
    // Insert the [<nodeNumber>] stanza right before [nodes] and append the mapping inside [nodes]
    const beforeNodes = lines.slice(0, nodesHeaderIdx).join('\n').trimEnd();
    const fromNodes = lines.slice(nodesHeaderIdx);
    // Find end of [nodes] section (next [...] header or EOF)
    let insertMapIdx = fromNodes.length;
    for (let i = 1; i < fromNodes.length; i++) {
      if (/^\[[a-zA-Z0-9_-]{1,48}\]/.test(fromNodes[i].trim())) {
        insertMapIdx = i;
        break;
      }
    }
    // Back up past trailing blank lines before next section header
    while (insertMapIdx > 1 && fromNodes[insertMapIdx - 1].trim() === '') {
      insertMapIdx--;
    }
    fromNodes.splice(insertMapIdx, 0, nodeMapLine);
    const nextText = normalizeConfigHygiene(
      `${beforeNodes ? `${beforeNodes}\n\n` : ''}${stanzaBlock}\n\n${fromNodes.join('\n')}`
    );
    return { nextText, action: hadStanza ? 'updated' : 'appended' };
  }

  const base = stripped.trim().length > 0 ? `${stripped.trimEnd()}\n\n` : '';
  const nextText = normalizeConfigHygiene(`${base}${stanzaBlock}\n\n[nodes]\n${nodeMapLine}`);
  return { nextText, action: hadStanza ? 'updated' : 'appended' };
}

/**
 * Surgically upsert or remove `register => <nodeNumber>:<password>@register.allstarlink.org` in iax.conf.
 */
export function removeIaxRegisterFromText(
  existingText: string,
  nodeNumber: string
): { nextText: string; removed: boolean } {
  if (!/^\d{4,7}$/.test(nodeNumber)) {
    return { nextText: existingText, removed: false };
  }
  const regLineRegex = new RegExp(`^register\\s*=>\\s*${nodeNumber}:`, 'i');
  const lines = existingText.replace(/\r\n/g, '\n').split('\n');
  const filtered = lines.filter((l) => !regLineRegex.test(l.trim()));
  const removed = filtered.length !== lines.length;
  return {
    nextText: removed ? normalizeConfigHygiene(filtered.join('\n')) : existingText,
    removed,
  };
}

export function upsertIaxRegisterInText(
  existingText: string,
  nodeNumber: string,
  registrationPassword: string
): { nextText: string; updated: boolean } {
  const cleaned = removeIaxRegisterFromText(existingText, nodeNumber).nextText;
  const regLine = `register => ${nodeNumber}:${registrationPassword}@register.allstarlink.org`;
  const lines = cleaned.replace(/\r\n/g, '\n').split('\n');
  const genIdx = lines.findIndex((l) => /^\[general\](\s|$|;)/i.test(l.trim()));

  if (genIdx >= 0) {
    let insertIdx = lines.length;
    for (let i = genIdx + 1; i < lines.length; i++) {
      if (/^\[[a-zA-Z0-9_-]{1,48}\]/.test(lines[i].trim())) {
        insertIdx = i;
        break;
      }
    }
    while (insertIdx > genIdx + 1 && lines[insertIdx - 1].trim() === '') {
      insertIdx--;
    }
    lines.splice(insertIdx, 0, regLine);
    return { nextText: normalizeConfigHygiene(lines.join('\n')), updated: true };
  }

  const base = cleaned.trim().length > 0 ? `${cleaned.trimEnd()}\n\n` : '';
  return { nextText: normalizeConfigHygiene(`${base}[general]\n${regLine}`), updated: true };
}

/**
 * Ensures chan_dahdi.so, chan_simpleusb.so, and chan_usrp.so are enabled with `load = ...`
 * inside [modules] in /etc/asterisk/modules.conf, replacing any `noload` or commented entries
 * and removing conflicting duplicate `noload` lines without altering unrelated modules.
 */
export function ensureAsteriskChannelModulesInText(existingText: string): {
  nextText: string;
  changed: boolean;
  enabledModules: string[];
} {
  const clean = existingText.replace(/\r\n/g, '\n');
  const lines = clean.split('\n');
  const handled = new Set<string>();
  const enabledModules: string[] = [];
  let changed = false;

  const moduleMatchers = REQUIRED_ASTERISK_CHANNEL_MODULES.map((m) => ({
    ...m,
    escaped: m.moduleName.replace(/\./g, '\\.'),
  }));

  let inModulesSection = false;
  let hasModulesSection = false;
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const sectionMatch = trimmed.match(/^\[([a-zA-Z0-9_-]{1,48})\]/);
    if (sectionMatch) {
      inModulesSection = sectionMatch[1].toLowerCase() === 'modules';
      if (inModulesSection) hasModulesSection = true;
      out.push(raw);
      continue;
    }

    if (!inModulesSection) {
      out.push(raw);
      continue;
    }

    let matchedLine = false;
    for (const mod of moduleMatchers) {
      // Matches active load/noload OR commented ;load/;noload for this module
      const regex = new RegExp(
        `^\\s*(;\\s*)?(no)?load\\s*=>?\\s*${mod.escaped}(?:\\s*;.*|\\s*)$`,
        'i'
      );
      const m = raw.match(regex);
      if (!m) continue;

      matchedLine = true;
      const isCommented = Boolean(m[1]);
      const isNoLoad = Boolean(m[2]);

      if (!handled.has(mod.moduleName)) {
        handled.add(mod.moduleName);
        if (!isCommented && !isNoLoad) {
          // Already actively loaded
          out.push(raw);
        } else {
          out.push(mod.loadLine);
          enabledModules.push(mod.moduleName);
          changed = true;
        }
      } else if (!isCommented && isNoLoad) {
        // Drop conflicting duplicate active noload line
        changed = true;
      } else {
        out.push(raw);
      }
      break;
    }

    if (!matchedLine) {
      out.push(raw);
    }
  }

  const missing = moduleMatchers.filter((m) => !handled.has(m.moduleName));
  if (missing.length > 0) {
    changed = true;
    for (const m of missing) enabledModules.push(m.moduleName);

    if (hasModulesSection) {
      const modIdx = out.findIndex((l) => /^\[modules\](\s|$|;)/i.test(l.trim()));
      let insertIdx = out.length;
      for (let i = modIdx + 1; i < out.length; i++) {
        if (/^\[[a-zA-Z0-9_-]{1,48}\]/.test(out[i].trim())) {
          insertIdx = i;
          break;
        }
      }
      while (insertIdx > modIdx + 1 && out[insertIdx - 1].trim() === '') {
        insertIdx--;
      }
      out.splice(
        insertIdx,
        0,
        ...missing.map((m) => m.loadLine)
      );
    } else {
      const base = out.join('\n').trimEnd();
      const appended = [
        base ? `${base}\n` : '',
        '[modules]',
        ...missing.map((m) => m.loadLine),
      ]
        .filter(Boolean)
        .join('\n');
      return {
        nextText: `${appended.trimEnd()}\n`,
        changed: true,
        enabledModules,
      };
    }
  }

  return {
    nextText: changed ? `${out.join('\n').trimEnd()}\n` : existingText,
    changed,
    enabledModules,
  };
}

interface HostAsteriskSyncSummary {
  action: 'provisioned' | 'removed' | 'updated' | 'none';
  hostFileUpdated: boolean;
  rptDFile: string | null;
  rptConfUpdated: boolean;
  simpleUsbConfUpdated: boolean;
  iaxConfUpdated: boolean;
  modulesConfUpdated?: boolean;
  reloaded: boolean;
  permissionWarning: string | null;
  detail: string;
}

async function syncHostAsteriskOnSave(params: {
  node: Asl3NodeEntry;
  wasSimpleUsb: boolean;
  fullCallsign: string;
  dmrId: string;
  iaxPort: number;
}): Promise<HostAsteriskSyncSummary> {
  const { node, wasSimpleUsb, fullCallsign, iaxPort } = params;
  const isNowSimpleUsb = node.channelDriver === 'SimpleUSB';
  const notes: string[] = [];
  const permErrors: string[] = [];

  let rptDWritten = false;
  let rptDFile: string | null = null;
  let rptConfUpdated = false;
  let simpleUsbConfUpdated = false;
  let iaxConfUpdated = false;
  let modulesConfUpdated = false;

  // 1. Ensure /etc/asterisk/rpt.d/ exists and write modular /etc/asterisk/rpt.d/<node#>.conf
  if (fs.existsSync(HOST_ASTERISK_DIR)) {
    const dirCheck = ensureHostRptDDirectory();
    if (!dirCheck.ok) {
      permErrors.push(`${HOST_RPT_D_DIR}: ${dirCheck.reason || 'Unable to create directory.'}`);
    } else {
      const targetNodeConf = resolveConfinedRptDNodeFile(node.nodeNumber, HOST_RPT_D_DIR);
      const existedBefore = fs.existsSync(targetNodeConf);
      const modularContent = renderModularRptDNodeFile(node, fullCallsign, iaxPort);
      const rptDWrite = writeFileAtomicallyIfWritable(targetNodeConf, modularContent);
      if (rptDWrite.ok) {
        rptDWritten = true;
        rptDFile = targetNodeConf;
        notes.push(`${existedBefore ? 'Updated' : 'Created'} ${targetNodeConf}`);
      } else if (rptDWrite.reason) {
        permErrors.push(`${targetNodeConf}: ${rptDWrite.reason}`);
      }
    }

    // 2. Ensure #tryinclude rpt.d/*.conf is appended to /etc/asterisk/rpt.conf
    //    and migrate away any legacy inline [<node#>] stanza in rpt.conf to prevent duplicates
    const existingRpt = fs.existsSync(HOST_RPT_CONF_PATH)
      ? fs.readFileSync(HOST_RPT_CONF_PATH, 'utf-8')
      : '; Managed by OverWatch Radio Console\n[nodes]\n';
    const strippedLegacy = removeRptNodeStanzaFromText(existingRpt, node.nodeNumber);
    const withInclude = ensureRptDIncludeInText(strippedLegacy.nextText);
    if (strippedLegacy.removed || withInclude.added || !fs.existsSync(HOST_RPT_CONF_PATH)) {
      const rptWrite = writeFileAtomicallyIfWritable(HOST_RPT_CONF_PATH, withInclude.nextText);
      if (rptWrite.ok) {
        rptConfUpdated = true;
        if (withInclude.added) {
          notes.push(`Appended "${RPT_D_INCLUDE_DIRECTIVE}" to ${HOST_RPT_CONF_PATH}`);
        }
        if (strippedLegacy.removed) {
          notes.push(`Migrated legacy inline [${node.nodeNumber}] stanza out of ${HOST_RPT_CONF_PATH}`);
        }
      } else if (rptWrite.reason) {
        permErrors.push(`${HOST_RPT_CONF_PATH}: ${rptWrite.reason}`);
      }
    }
  }

  // 3. Update or clean up /etc/asterisk/simpleusb.conf
  if (isNowSimpleUsb) {
    const existingSusb = fs.existsSync(HOST_SIMPLEUSB_CONF_PATH)
      ? fs.readFileSync(HOST_SIMPLEUSB_CONF_PATH, 'utf-8')
      : '; Managed by OverWatch Radio Console\n[general]\n';
    const susbRes = upsertSimpleUsbStanzaInText(existingSusb, node, {
      preserveExistingIfPresent: false,
    });
    const susbWrite = writeFileAtomicallyIfWritable(HOST_SIMPLEUSB_CONF_PATH, susbRes.nextText);
    if (susbWrite.ok) {
      simpleUsbConfUpdated = true;
      notes.push(
        `${susbRes.action === 'appended' ? 'Provisioned' : 'Updated'} [${node.nodeNumber}] in ${HOST_SIMPLEUSB_CONF_PATH}`
      );
    } else if (susbWrite.reason && fs.existsSync(HOST_ASTERISK_DIR)) {
      permErrors.push(`${HOST_SIMPLEUSB_CONF_PATH}: ${susbWrite.reason}`);
    }
  } else if (wasSimpleUsb && fs.existsSync(HOST_SIMPLEUSB_CONF_PATH)) {
    const existingSusb = fs.readFileSync(HOST_SIMPLEUSB_CONF_PATH, 'utf-8');
    const cleanRes = removeSimpleUsbStanzaFromText(existingSusb, node.nodeNumber);
    if (cleanRes.removed) {
      const susbWrite = writeFileAtomicallyIfWritable(HOST_SIMPLEUSB_CONF_PATH, cleanRes.nextText);
      if (susbWrite.ok) {
        simpleUsbConfUpdated = true;
        notes.push(`Removed [${node.nodeNumber}] from ${HOST_SIMPLEUSB_CONF_PATH}`);
      } else if (susbWrite.reason) {
        permErrors.push(`${HOST_SIMPLEUSB_CONF_PATH}: ${susbWrite.reason}`);
      }
    }
  }

  // 4. Update /etc/asterisk/iax.conf registration for verified public nodes
  if (node.nodeType === 'public' && node.registrationPassword && fs.existsSync(HOST_IAX_CONF_PATH)) {
    const existingIax = fs.readFileSync(HOST_IAX_CONF_PATH, 'utf-8');
    const iaxRes = upsertIaxRegisterInText(existingIax, node.nodeNumber, node.registrationPassword);
    const iaxWrite = writeFileAtomicallyIfWritable(HOST_IAX_CONF_PATH, iaxRes.nextText);
    if (iaxWrite.ok) {
      iaxConfUpdated = true;
      notes.push(`Updated register stanza in ${HOST_IAX_CONF_PATH}`);
    } else if (iaxWrite.reason) {
      permErrors.push(`${HOST_IAX_CONF_PATH}: ${iaxWrite.reason}`);
    }
  }

  // 5. Ensure channel drivers (chan_dahdi.so, chan_simpleusb.so, chan_usrp.so) are enabled in /etc/asterisk/modules.conf
  if (fs.existsSync(HOST_MODULES_CONF_PATH)) {
    const existingModules = fs.readFileSync(HOST_MODULES_CONF_PATH, 'utf-8');
    const modRes = ensureAsteriskChannelModulesInText(existingModules);
    if (modRes.changed) {
      const modWrite = writeFileAtomicallyIfWritable(HOST_MODULES_CONF_PATH, modRes.nextText);
      if (modWrite.ok) {
        modulesConfUpdated = true;
        notes.push(`Enabled ${modRes.enabledModules.join(', ')} in ${HOST_MODULES_CONF_PATH}`);
      } else if (modWrite.reason) {
        permErrors.push(`${HOST_MODULES_CONF_PATH}: ${modWrite.reason}`);
      }
    }
  }

  const anyHostWritten =
    rptDWritten || rptConfUpdated || simpleUsbConfUpdated || iaxConfUpdated || modulesConfUpdated;
  const reloadRes = anyHostWritten
    ? await restartAsteriskService()
    : { reloaded: false, output: '', permissionError: null };

  if (reloadRes.permissionError) {
    permErrors.push(reloadRes.permissionError);
  }

  const permissionWarning =
    permErrors.length > 0
      ? `Host Asterisk sync warning (${permErrors.join('; ')}). Run "sudo bash /opt/overwatch/app/install.sh --update" once on your Debian 13 host to grant /etc/asterisk write and asterisk.service restart permissions.`
      : null;

  const detail = anyHostWritten
    ? `${notes.join('. ')}. ${reloadRes.output}`.trim()
    : permissionWarning ||
      `Saved modular rpt.d/${node.nodeNumber}.conf in OverWatch ASL3 instance config (/etc/asterisk not present on this host).`;

  return {
    action: isNowSimpleUsb ? 'provisioned' : wasSimpleUsb ? 'removed' : 'updated',
    hostFileUpdated: anyHostWritten,
    rptDFile,
    rptConfUpdated: rptDWritten || rptConfUpdated,
    simpleUsbConfUpdated,
    iaxConfUpdated,
    modulesConfUpdated,
    reloaded: reloadRes.reloaded,
    permissionWarning,
    detail,
  };
}

async function syncHostAsteriskOnDelete(
  deletedNode: Asl3NodeEntry
): Promise<HostAsteriskSyncSummary> {
  const nodeNumber = deletedNode.nodeNumber;
  const notes: string[] = [];
  const permErrors: string[] = [];

  let rptDDeleted = false;
  let rptConfUpdated = false;
  let simpleUsbConfUpdated = false;
  let iaxConfUpdated = false;

  // 1. Permanently delete /etc/asterisk/rpt.d/<node#>.conf if present
  if (fs.existsSync(HOST_RPT_D_DIR)) {
    const targetNodeConf = resolveConfinedRptDNodeFile(nodeNumber, HOST_RPT_D_DIR);
    if (fs.existsSync(targetNodeConf)) {
      try {
        fs.unlinkSync(targetNodeConf);
        rptDDeleted = true;
        notes.push(`Deleted ${targetNodeConf}`);
      } catch (err) {
        permErrors.push(
          `${targetNodeConf}: ${err instanceof Error ? err.message : 'Unable to delete file.'}`
        );
      }
    }
  }

  // 2. Also remove any legacy inline [<node#>] stanza from /etc/asterisk/rpt.conf if present
  if (fs.existsSync(HOST_RPT_CONF_PATH)) {
    const existingRpt = fs.readFileSync(HOST_RPT_CONF_PATH, 'utf-8');
    const rptRes = removeRptNodeStanzaFromText(existingRpt, nodeNumber);
    if (rptRes.removed) {
      const w = writeFileAtomicallyIfWritable(HOST_RPT_CONF_PATH, rptRes.nextText);
      if (w.ok) {
        rptConfUpdated = true;
        notes.push(`Removed legacy [${nodeNumber}] from ${HOST_RPT_CONF_PATH}`);
      } else if (w.reason) {
        permErrors.push(`${HOST_RPT_CONF_PATH}: ${w.reason}`);
      }
    }
  }

  // 3. Remove matching [<node#>] stanza from /etc/asterisk/simpleusb.conf if present
  if (fs.existsSync(HOST_SIMPLEUSB_CONF_PATH)) {
    const existingSusb = fs.readFileSync(HOST_SIMPLEUSB_CONF_PATH, 'utf-8');
    const cleanRes = removeSimpleUsbStanzaFromText(existingSusb, nodeNumber);
    if (cleanRes.removed) {
      const w = writeFileAtomicallyIfWritable(HOST_SIMPLEUSB_CONF_PATH, cleanRes.nextText);
      if (w.ok) {
        simpleUsbConfUpdated = true;
        notes.push(`Removed [${nodeNumber}] from ${HOST_SIMPLEUSB_CONF_PATH}`);
      } else if (w.reason) {
        permErrors.push(`${HOST_SIMPLEUSB_CONF_PATH}: ${w.reason}`);
      }
    }
  }

  // 4. Remove register line from /etc/asterisk/iax.conf if present
  if (fs.existsSync(HOST_IAX_CONF_PATH)) {
    const existingIax = fs.readFileSync(HOST_IAX_CONF_PATH, 'utf-8');
    const iaxRes = removeIaxRegisterFromText(existingIax, nodeNumber);
    if (iaxRes.removed) {
      const w = writeFileAtomicallyIfWritable(HOST_IAX_CONF_PATH, iaxRes.nextText);
      if (w.ok) {
        iaxConfUpdated = true;
        notes.push(`Removed register line from ${HOST_IAX_CONF_PATH}`);
      } else if (w.reason) {
        permErrors.push(`${HOST_IAX_CONF_PATH}: ${w.reason}`);
      }
    }
  }

  const anyHostWritten = rptDDeleted || rptConfUpdated || simpleUsbConfUpdated || iaxConfUpdated;
  const reloadRes = anyHostWritten
    ? await restartAsteriskService()
    : { reloaded: false, output: '', permissionError: null };

  if (reloadRes.permissionError) {
    permErrors.push(reloadRes.permissionError);
  }

  const permissionWarning =
    permErrors.length > 0
      ? `Host Asterisk sync warning (${permErrors.join('; ')}). Run "sudo bash /opt/overwatch/app/install.sh --update" once on your Debian 13 host to grant /etc/asterisk write and asterisk.service restart permissions.`
      : null;

  return {
    action: 'removed',
    hostFileUpdated: anyHostWritten,
    rptDFile: null,
    rptConfUpdated: rptDDeleted || rptConfUpdated,
    simpleUsbConfUpdated,
    iaxConfUpdated,
    reloaded: reloadRes.reloaded,
    permissionWarning,
    detail: anyHostWritten
      ? `${notes.join('. ')}. ${reloadRes.output}`.trim()
      : permissionWarning ||
        `Removed [${nodeNumber}] from OverWatch ASL3 config (/etc/asterisk not present on this host).`,
  };
}

function generateAllConfigFiles(params: {
  ctx: PluginRuntimeContext;
  pluginCfg: Asl3PluginConfig;
  iaxPort: number;
  slug: string;
}): { rptConf: string; rptDFiles: Record<string, string>; iaxConf: string; simpleUsbConf: string } {
  const station = params.ctx.getStation();
  const { runtimeDir, canonicalDir } = systemdEngine.resolveConfinedInstanceDir(params.slug);
  const fullCallsign = `${station.callsign}${station.repeaterSuffix}`;

  const rptLines: string[] = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `; Instance Root: ${canonicalDir}`,
    `; Managed Modular Nodes (rpt.d/*.conf): ${params.pluginCfg.nodes.map((n) => `${n.nodeNumber} (${n.nodeType})`).join(', ')}`,
    ``,
    `[nodes]`,
    `; Individual node routing entries are dynamically loaded via [nodes](+) in rpt.d/<node#>.conf`,
    ``,
    RPT_D_INCLUDE_DIRECTIVE,
    ``,
  ];

  const rptDFiles: Record<string, string> = {};

  const simpleUsbLines: string[] = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `; SimpleUSB Channel Configuration (CM108 / SHARI / AllScan UCI)`,
    ``,
    `[general]`,
    ``,
  ];

  let hasSimpleUsb = false;

  for (const node of params.pluginCfg.nodes) {
    rptDFiles[`${node.nodeNumber}.conf`] = renderModularRptDNodeFile(node, fullCallsign, params.iaxPort);

    if (node.channelDriver === 'SimpleUSB') {
      hasSimpleUsb = true;
      simpleUsbLines.push(...renderSimpleUsbStanzaLines(node));
      simpleUsbLines.push(``);
    }
  }

  if (!hasSimpleUsb) {
    simpleUsbLines.push(`; No SimpleUSB nodes configured yet.`);
    simpleUsbLines.push(`; Select "SimpleUSB" as the RX Channel Driver on any node to populate stanzas here.`);
    simpleUsbLines.push(``);
  }

  const publicNodes = params.pluginCfg.nodes.filter((n) => n.nodeType === 'public');
  const iaxHeaderLines: string[] = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `[general]`,
    `bindport = ${params.iaxPort}`,
    `bindaddr = 0.0.0.0`,
    `disallow = all`,
    `allow = ulaw`,
    `allow = g726aal2`,
    `allow = gsm`,
    `jitterbuffer = yes`,
    `forcejitterbuffer = yes`,
    `dropcount = 2`,
    `maxjitterbuffer = 4000`,
    `maxjitterinterps = 10`,
    `resyncthreshold = 1000`,
    `maxexcessbuffer = 80`,
    `minexcessbuffer = 10`,
    `jittershrinkrate = 1`,
    `tos = 0x18`,
    `autokill = yes`,
    `delayreject = yes`,
    `calltokenoptional = 0.0.0.0/0.0.0.0`,
    ``,
  ];

  const iaxDiskRegLines: string[] = [];
  const iaxMaskedRegLines: string[] = [];

  if (publicNodes.length > 0) {
    iaxDiskRegLines.push(`; Verified Public Node Registration Stanzas (register.allstarlink.org)`);
    iaxMaskedRegLines.push(`; Verified Public Node Registration Stanzas (passwords masked in WebUI preview)`);
    for (const n of publicNodes) {
      if (n.registrationPassword) {
        iaxDiskRegLines.push(`register => ${n.nodeNumber}:${n.registrationPassword}@register.allstarlink.org`);
        iaxMaskedRegLines.push(`register => ${n.nodeNumber}:********@register.allstarlink.org`);
      } else {
        iaxDiskRegLines.push(`; register => ${n.nodeNumber}:<NODE_PASSWORD>@register.allstarlink.org`);
        iaxMaskedRegLines.push(`; register => ${n.nodeNumber}:<NODE_PASSWORD>@register.allstarlink.org`);
      }
    }
    iaxDiskRegLines.push(``);
    iaxMaskedRegLines.push(``);
  } else {
    iaxDiskRegLines.push(`; Private nodes only (1001-1999) — external register.allstarlink.org registration disabled`);
    iaxDiskRegLines.push(``);
    iaxMaskedRegLines.push(`; Private nodes only (1001-1999) — external register.allstarlink.org registration disabled`);
    iaxMaskedRegLines.push(``);
  }

  const iaxFooterLines: string[] = [
    `[radio]`,
    `type = user`,
    `context = radio-secure`,
    `codecpriority = host`,
    `transfer = no`,
    ``,
  ];

  const rptConf = rptLines.join('\n');
  const iaxConfDisk = [...iaxHeaderLines, ...iaxDiskRegLines, ...iaxFooterLines].join('\n');
  const iaxConf = [...iaxHeaderLines, ...iaxMaskedRegLines, ...iaxFooterLines].join('\n');
  const simpleUsbConf = simpleUsbLines.join('\n');

  const files: [string, string][] = [
    ['rpt.conf', rptConf],
    ['iax.conf', iaxConfDisk],
    ['simpleusb.conf', simpleUsbConf],
  ];

  for (const [filename, content] of files) {
    const outPath = path.resolve(runtimeDir, filename);
    if (!outPath.startsWith(runtimeDir + path.sep)) {
      throw new Error(`Path confinement violation while writing ${filename}.`);
    }
    fs.writeFileSync(outPath, content, { encoding: 'utf-8', mode: 0o640 });
  }

  // Write confined modular rpt.d/<node#>.conf files inside the instance directory and prune stale ones
  const instanceRptD = path.resolve(runtimeDir, 'rpt.d');
  if (!instanceRptD.startsWith(runtimeDir + path.sep)) {
    throw new Error('Path confinement violation for instance rpt.d directory.');
  }
  fs.mkdirSync(instanceRptD, { recursive: true, mode: 0o750 });
  const expectedNames = new Set(Object.keys(rptDFiles));
  for (const existing of fs.readdirSync(instanceRptD)) {
    if (existing.endsWith('.conf') && !expectedNames.has(existing)) {
      const stalePath = path.resolve(instanceRptD, existing);
      if (stalePath.startsWith(instanceRptD + path.sep)) {
        fs.unlinkSync(stalePath);
      }
    }
  }
  for (const [filename, content] of Object.entries(rptDFiles)) {
    const outPath = path.resolve(instanceRptD, filename);
    if (!outPath.startsWith(instanceRptD + path.sep)) {
      throw new Error(`Path confinement violation while writing rpt.d/${filename}.`);
    }
    fs.writeFileSync(outPath, content, { encoding: 'utf-8', mode: 0o640 });
  }

  return { rptConf, rptDFiles, iaxConf, simpleUsbConf };
}

function syncPluginRuntime(ctx: PluginRuntimeContext, pluginCfg: Asl3PluginConfig) {
  const slug = 'asl3-core';
  const iaxLease = ctx.allocatePort({
    poolId: 'asl-iax',
    preferredPort: 4569,
    protocol: 'udp',
    label: 'ASL3 IAX2 Signaling & Audio',
    instanceSlug: slug,
  });

  // Allocate USRP ports for any node using USRP driver
  for (const node of pluginCfg.nodes) {
    if (node.channelDriver === 'USRP') {
      const lease = ctx.allocatePort({
        poolId: 'dvswitch-usrp',
        preferredPort: node.usrpPort || 50001,
        protocol: 'udp',
        label: `ASL3 Node ${node.nodeNumber} USRP Bridge`,
        instanceSlug: `asl-${node.nodeNumber}`,
      });
      node.usrpPort = lease.port;
    }
  }

  ctx.setConfig({
    activeNodeNumber: pluginCfg.activeNodeNumber,
    nodelistRefreshMinutes: pluginCfg.nodelistRefreshMinutes,
    nodes: pluginCfg.nodes,
  });

  // Remove stale per-node units and register clean consolidated ASL3 core unit
  ctx.removePluginInstances();
  const nodeSummary = pluginCfg.nodes.map((n) => n.nodeNumber).join(', ');
  const instance = ctx.registerInstance({
    slug,
    unitTemplate: 'overwatch-asl3@.service',
    description: `AllStarLink 3 Asterisk/app_rpt (Nodes: ${nodeSummary} · IAX2 UDP ${iaxLease.port})`,
    autoStart: true,
  });

  // Refresh Audio Targets for every configured ASL3 node
  ctx.unregisterPluginAudioTargets();
  for (const node of pluginCfg.nodes) {
    ctx.registerAudioTarget({
      id: `asl3-node-${node.nodeNumber}`,
      pluginId: 'allstarlink3',
      name: `ASL3 Node ${node.nodeNumber} (${node.channelDriver})`,
      mode: 'ASL3',
      channel: `Node ${node.nodeNumber} (${node.nodeType})`,
      sampleRate: 8000,
    });
  }

  ctx.registerJob({
    id: 'asl3-nodelist-refresh',
    name: 'ASL3 Nodelist Updater (asl3-update-nodelist)',
    pluginId: 'allstarlink3',
    kind: 'interval',
    schedule: `${pluginCfg.nodelistRefreshMinutes}m`,
    enabled: true,
    actionType: 'asl-macro',
    targetAudioId: null,
    payload: 'asl3-update-nodelist',
  });

  const configs = generateAllConfigFiles({
    ctx,
    pluginCfg,
    iaxPort: iaxLease.port,
    slug,
  });

  return { iaxLease, instance, configs };
}

let lastInstallRun: {
  ranAt: string;
  mode: 'native' | 'preflight-only';
  succeeded: boolean;
  summary: string;
  steps: Asl3InstallerStepResult[];
} | null = null;

async function runFixedCommand(
  cmd: string,
  args: string[],
  timeoutMs = 120000
): Promise<{ ok: boolean; output: string; durationMs: number }> {
  const start = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
    return {
      ok: true,
      output: combined.slice(-2000) || 'Completed successfully.',
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
    return {
      ok: false,
      output: combined.slice(-2000) || 'Command failed.',
      durationMs: Date.now() - start,
    };
  }
}

export const allstarlink3Plugin: PluginManifest = {
  id: 'allstarlink3',
  name: 'AllStarLink 3 (ASL3)',
  version: '3.1.0',
  description:
    'AllStarLink 3 (Asterisk/app_rpt) multi-node repeater controller for Debian 13 (Trixie), featuring Private (1001–1999) & Public (2000+) register.allstarlink.org validation, SimpleUSB presets (CM108, SHARI, AllScan UCI), USB devstr scanning, startup macros, and ASL3 Audio Targets.',
  category: 'Repeater Core',
  targetOs: 'Debian 13 (Trixie)',
  dependencies: [],
  requiredBinaries: ['asterisk', 'asl3-update-nodelist'],
  allowMissingBinariesOnInstall: true,
  ports: [
    {
      poolId: 'asl-iax',
      preferredPort: 4569,
      protocol: 'udp',
      label: 'ASL3 IAX2 Signaling & Audio',
      instanceSlug: 'asl3-core',
    },
  ],
  systemdUnits: ['overwatch-asl3@.service'],
  uiComponent: 'AllStarLink3Panel',

  onInstall(ctx) {
    const current = ctx.getConfig();
    if (!Array.isArray(current.nodes) && !current.nodeNumber) {
      ctx.setConfig({
        ...getDefaultPluginConfig(),
        linkedNodes: [],
      });
    }
  },

  onEnable(ctx) {
    const pluginCfg = readPluginConfig(ctx);
    const { iaxLease, instance } = syncPluginRuntime(ctx, pluginCfg);
    ctx.appendJournal(
      instance.unitName,
      'INFO',
      `AllStarLink 3 enabled with ${pluginCfg.nodes.length} node(s) on IAX2 UDP ${iaxLease.port}.`
    );
  },

  routerFactory(ctx) {
    const router = express.Router();

    router.get('/status', async (_req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      const leases = portBroker.getLeases().filter((l) => l.ownerPlugin === 'allstarlink3');
      const iaxLease = leases.find((l) => l.poolId === 'asl-iax') || null;
      const instances = systemdEngine.listInstances().filter((i) => i.pluginId === 'allstarlink3');
      const targets = audioRegistry.listTargets().filter((t) => t.pluginId === 'allstarlink3');
      const [preflight, usbScan] = await Promise.all([
        collectHostPreflight(),
        scanUsbAudioDevices(pluginCfg),
      ]);

      const configs = generateAllConfigFiles({
        ctx,
        pluginCfg,
        iaxPort: iaxLease?.port || 4569,
        slug: 'asl3-core',
      });

      res.json({
        pluginId: 'allstarlink3',
        pluginConfig: toPublicPluginConfig(pluginCfg),
        presets: SIMPLEUSB_PRESETS,
        linkedNodes: readLinkedNodes(ctx),
        leases,
        instances,
        targets,
        preflight,
        usbScan,
        lastInstallRun,
        configs,
      });
    });

    router.get('/preflight', async (_req, res) => {
      const preflight = await collectHostPreflight();
      res.json(preflight);
    });

    router.get('/usb-devices', async (_req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      const scan = await scanUsbAudioDevices(pluginCfg);
      res.json(scan);
    });

    // Range-only check (GET never accepts passwords)
    router.get('/validate-node', async (req, res) => {
      const nodeNumber = String(req.query.node || '').trim();
      const result = await validateAslNodeNumber(nodeNumber);
      res.status(result.valid ? 200 : 400).json(result);
    });

    // Full node & registration password validation against register.allstarlink.org:4569 (POST JSON body)
    router.post('/validate-node', async (req, res) => {
      const body = req.body || {};
      const nodeNumber = String(body.nodeNumber || '').trim();
      let password = typeof body.password === 'string' ? body.password.trim() : '';

      // When re-validating an existing public node with blank password field, allow testing stored password
      if (!password && body.useStoredPassword === true) {
        const existing = readPluginConfig(ctx).nodes.find((n) => n.nodeNumber === nodeNumber);
        if (existing?.registrationPassword) {
          password = existing.registrationPassword;
        }
      }

      const result = await validateAslNodeNumber(nodeNumber, password);
      res.status(result.valid ? 200 : 400).json(result);
    });

    // Add or update a node in the ASL3 multi-node configuration
    router.post('/nodes', async (req, res) => {
      try {
        const body = req.body || {};
        const nodeNumber = String(body.nodeNumber || '').trim();
        const kind = classifyNodeNumber(nodeNumber);
        if (kind === 'invalid') {
          res.status(400).json({
            error: 'Node number must be 1001–1999 (Private) or 2000–9999999 (Public).',
          });
          return;
        }

        const pluginCfg = readPluginConfig(ctx);
        const existingIdx = pluginCfg.nodes.findIndex((n) => n.nodeNumber === nodeNumber);
        const existingNode = existingIdx >= 0 ? pluginCfg.nodes[existingIdx] : null;

        let candidatePassword: string | undefined;
        if (kind === 'public') {
          const submittedPassword =
            typeof body.registrationPassword === 'string' ? body.registrationPassword.trim() : '';
          candidatePassword = submittedPassword || existingNode?.registrationPassword || '';
        }

        // Always run authoritative server-side validation; hard-block public nodes that fail IAX2 REGACK
        const validation = await validateAslNodeNumber(nodeNumber, candidatePassword);
        if (!validation.valid || validation.nodeType === 'invalid' || (kind === 'public' && !validation.authVerified)) {
          res.status(400).json({ error: validation.detail, validation });
          return;
        }

        const startupMacro = String(body.startupMacro || '').trim();
        if (startupMacro && !/^[*#0-9A-D,\s]{1,64}$/i.test(startupMacro)) {
          res.status(400).json({
            error: 'startup_macro must contain only valid DTMF digits (0-9, *, #, A-D), commas, or spaces.',
          });
          return;
        }

        const hangtimeParsed = parseHangtimeInput(body.hangtime, 'hangtime');
        if (!hangtimeParsed.ok) {
          res.status(400).json({ error: hangtimeParsed.error });
          return;
        }
        const altHangtimeParsed = parseHangtimeInput(body.althangtime, 'althangtime');
        if (!altHangtimeParsed.ok) {
          res.status(400).json({ error: altHangtimeParsed.error });
          return;
        }

        const channelDriver = normalizeDriver(body.channelDriver);
        const defaultDuplex: Asl3NodeEntry['duplexMode'] = channelDriver === 'USRP' ? 0 : 1;
        const duplexMode =
          body.duplexMode !== undefined && body.duplexMode !== null && [0, 1, 2, 3, 4].includes(Number(body.duplexMode))
            ? (Number(body.duplexMode) as Asl3NodeEntry['duplexMode'])
            : defaultDuplex;
        const telemetryMode = ['full', 'timed', 'minimal'].includes(body.telemetryMode)
          ? body.telemetryMode
          : 'timed';
        const label =
          typeof body.label === 'string' && body.label.trim().length > 0
            ? body.label.trim().slice(0, 64)
            : validation.nodeType === 'private'
            ? `Private Node ${nodeNumber}`
            : `Public Node ${nodeNumber}`;

        const simpleUsb = sanitizeSimpleUsb(body.simpleUsb);

        // Duplicate USB devstr conflict check across /etc/asterisk/simpleusb.conf & configured SimpleUSB nodes
        if (channelDriver === 'SimpleUSB' && simpleUsb.devstr) {
          const assignments = collectSimpleUsbDevstrAssignments(pluginCfg);
          const conflictingNodes = (assignments[simpleUsb.devstr] || []).filter((n) => n !== nodeNumber);
          if (conflictingNodes.length > 0 && body.confirmDevstrConflict !== true) {
            res.status(409).json({
              error: `USB interface ${simpleUsb.devstr} is already assigned to Node ${conflictingNodes.join(', ')}. Sharing a single USB audio interface across multiple nodes will cause audio and PTT contention.`,
              code: 'DEVSTR_CONFLICT',
              devstr: simpleUsb.devstr,
              conflictingNodes,
            });
            return;
          }
        }

        const wasSimpleUsb = existingNode?.channelDriver === 'SimpleUSB';
        const isNowSimpleUsb = channelDriver === 'SimpleUSB';

        const nextEntry: Asl3NodeEntry = {
          nodeNumber,
          nodeType: validation.nodeType,
          label,
          channelDriver,
          duplexMode,
          telemetryMode,
          allowConnections: body.allowConnections !== false,
          startupMacro: startupMacro.toUpperCase(),
          hangtime: hangtimeParsed.value,
          althangtime: altHangtimeParsed.value,
          usrpPort: existingNode ? existingNode.usrpPort : null,
          simpleUsb,
          registrationPassword: kind === 'public' ? candidatePassword : undefined,
          registrationVerified: validation.authVerified,
          registrationSummary: validation.detail,
        };

        if (existingIdx >= 0) {
          pluginCfg.nodes[existingIdx] = nextEntry;
        } else {
          pluginCfg.nodes.push(nextEntry);
        }
        pluginCfg.activeNodeNumber = nodeNumber;

        const { iaxLease, instance, configs } = syncPluginRuntime(ctx, pluginCfg);
        const station = ctx.getStation();
        const fullCallsign = `${station.callsign}${station.repeaterSuffix}`;

        const simpleUsbSync = await syncHostAsteriskOnSave({
          node: nextEntry,
          wasSimpleUsb,
          fullCallsign,
          dmrId: station.dmrId,
          iaxPort: iaxLease.port,
        });

        ctx.appendJournal(
          instance.unitName,
          simpleUsbSync.permissionWarning ? 'WARN' : 'INFO',
          simpleUsbSync.detail
        );

        ctx.appendJournal(
          instance.unitName,
          'INFO',
          `${existingIdx >= 0 ? 'Updated' : 'Added'} ${nextEntry.nodeType} node ${nodeNumber} (driver=${channelDriver}${
            channelDriver === 'SimpleUSB' ? `, preset=${simpleUsb.preset}, devstr=${simpleUsb.devstr || 'unset'}` : ''
          }${nextEntry.hangtime !== null && nextEntry.hangtime !== undefined ? `, hangtime=${nextEntry.hangtime}` : ''}${
            nextEntry.althangtime !== null && nextEntry.althangtime !== undefined
              ? `, althangtime=${nextEntry.althangtime}`
              : ''
          }${nextEntry.startupMacro ? `, startup_macro=${nextEntry.startupMacro}` : ''}${
            kind === 'public' ? ', register.allstarlink.org=VERIFIED' : ''
          }).`
        );

        res.status(existingIdx >= 0 ? 200 : 201).json({
          ok: true,
          node: toPublicNodeEntry(nextEntry),
          validation,
          pluginConfig: toPublicPluginConfig(pluginCfg),
          configs,
          simpleUsbSync,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save ASL3 node.' });
      }
    });

    router.delete('/nodes/:nodeNumber', async (req, res) => {
      const target = String(req.params.nodeNumber || '').trim();
      const pluginCfg = readPluginConfig(ctx);
      if (pluginCfg.nodes.length <= 1) {
        res.status(400).json({ error: 'At least one ASL3 node must remain configured.' });
        return;
      }
      const deletedNode = pluginCfg.nodes.find((n) => n.nodeNumber === target);
      if (!deletedNode) {
        res.status(404).json({ error: `Node ${target} not found.` });
        return;
      }
      const nextNodes = pluginCfg.nodes.filter((n) => n.nodeNumber !== target);
      pluginCfg.nodes = nextNodes;
      if (pluginCfg.activeNodeNumber === target) {
        pluginCfg.activeNodeNumber = nextNodes[0].nodeNumber;
      }

      // Release any dedicated USRP port lease belonging to deleted node
      const staleLease = portBroker
        .getLeases()
        .find((l) => l.ownerPlugin === 'allstarlink3' && l.instanceSlug === `asl-${target}`);
      if (staleLease) {
        try {
          portBroker.releaseLease(staleLease.id);
        } catch {
          // ignore
        }
      }

      const { instance, configs } = syncPluginRuntime(ctx, pluginCfg);

      const simpleUsbSync = await syncHostAsteriskOnDelete(deletedNode);
      ctx.appendJournal(
        instance.unitName,
        simpleUsbSync.permissionWarning ? 'WARN' : 'INFO',
        simpleUsbSync.detail
      );

      ctx.appendJournal(instance.unitName, 'INFO', `Removed ASL3 node ${target} from configuration.`);
      res.json({ ok: true, pluginConfig: toPublicPluginConfig(pluginCfg), configs, simpleUsbSync });
    });

    router.put('/settings', (req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      if (req.body?.activeNodeNumber && pluginCfg.nodes.some((n) => n.nodeNumber === req.body.activeNodeNumber)) {
        pluginCfg.activeNodeNumber = req.body.activeNodeNumber;
      }
      if (req.body?.nodelistRefreshMinutes !== undefined) {
        const mins = Math.max(5, Math.min(1440, Math.floor(Number(req.body.nodelistRefreshMinutes) || 30)));
        pluginCfg.nodelistRefreshMinutes = mins;
      }
      const { configs } = syncPluginRuntime(ctx, pluginCfg);
      res.json({ ok: true, pluginConfig: toPublicPluginConfig(pluginCfg), configs });
    });

    router.post('/install-packages', async (_req, res) => {
      const preflight = await collectHostPreflight();
      const unitName = 'overwatch-asl3@asl3-core.service';

      if (!preflight.canExecuteNativeInstall) {
        const reasons: string[] = [];
        if (!preflight.isDebian13Trixie) {
          reasons.push(`Host OS is "${preflight.osPrettyName}" (expected Debian 13 Trixie).`);
        }
        if (!preflight.isRoot && !preflight.passwordlessSudo) {
          reasons.push('Requires root or passwordless sudo privileges to run dpkg/apt.');
        }

        const steps: Asl3InstallerStepResult[] = [
          {
            id: 'download-repo',
            command: `wget -O ${ASL_REPO_DEB_PATH} ${ASL_REPO_DEB_URL}`,
            status: 'skipped',
            output: 'Skipped in unprivileged/non-Debian-13 host mode. Run commands directly on your Debian 13 node.',
            durationMs: 0,
          },
          {
            id: 'dpkg-repo',
            command: 'sudo dpkg -i /tmp/asl-apt-repos.deb13_all.deb',
            status: 'skipped',
            output: 'Requires Debian 13 (Trixie) with root or sudo privileges.',
            durationMs: 0,
          },
          {
            id: 'apt-update',
            command: 'sudo apt update',
            status: 'skipped',
            output: 'Pending Debian 13 host execution.',
            durationMs: 0,
          },
          {
            id: 'apt-install',
            command: 'sudo apt install -y asl3 asl3-update-nodelist',
            status: 'skipped',
            output: 'Installs asl3 core and asl3-update-nodelist.',
            durationMs: 0,
          },
        ];

        lastInstallRun = {
          ranAt: new Date().toISOString(),
          mode: 'preflight-only',
          succeeded: false,
          summary: reasons.join(' '),
          steps,
        };

        ctx.appendJournal(unitName, 'WARN', `ASL3 package install preflight blocked: ${lastInstallRun.summary}`);
        res.status(200).json({ preflight, installRun: lastInstallRun });
        return;
      }

      const useSudo = !preflight.isRoot;
      const wrapPriv = (bin: string, args: string[]): [string, string[]] =>
        useSudo ? ['sudo', ['-n', bin, ...args]] : [bin, args];

      const plan: { id: string; label: string; bin: string; args: string[] }[] = [
        {
          id: 'download-repo',
          label: `wget -q -O ${ASL_REPO_DEB_PATH} ${ASL_REPO_DEB_URL}`,
          bin: 'wget',
          args: ['-q', '-O', ASL_REPO_DEB_PATH, ASL_REPO_DEB_URL],
        },
        {
          id: 'dpkg-repo',
          label: `${useSudo ? 'sudo ' : ''}dpkg -i ${ASL_REPO_DEB_PATH}`,
          ...(() => {
            const [bin, args] = wrapPriv('dpkg', ['-i', ASL_REPO_DEB_PATH]);
            return { bin, args };
          })(),
        },
        {
          id: 'apt-update',
          label: `${useSudo ? 'sudo ' : ''}apt-get update`,
          ...(() => {
            const [bin, args] = wrapPriv('apt-get', ['update']);
            return { bin, args };
          })(),
        },
        {
          id: 'apt-install',
          label: `${useSudo ? 'sudo ' : ''}apt-get install -y asl3 asl3-update-nodelist`,
          ...(() => {
            const [bin, args] = wrapPriv('env', [
              'DEBIAN_FRONTEND=noninteractive',
              'apt-get',
              'install',
              '-y',
              'asl3',
              'asl3-update-nodelist',
            ]);
            return { bin, args };
          })(),
        },
      ];

      const steps: Asl3InstallerStepResult[] = [];
      let failed = false;

      for (const step of plan) {
        if (failed) {
          steps.push({
            id: step.id,
            command: step.label,
            status: 'skipped',
            output: 'Skipped due to previous step failure.',
            durationMs: 0,
          });
          continue;
        }
        const result = await runFixedCommand(step.bin, step.args);
        steps.push({
          id: step.id,
          command: step.label,
          status: result.ok ? 'ok' : 'error',
          output: result.output,
          durationMs: result.durationMs,
        });
        ctx.appendJournal(
          unitName,
          result.ok ? 'INFO' : 'ERROR',
          `[ASL3 Installer] ${step.id}: ${result.ok ? 'OK' : 'FAILED'}`
        );
        if (!result.ok) failed = true;
      }

      const refreshedPreflight = await collectHostPreflight();
      lastInstallRun = {
        ranAt: new Date().toISOString(),
        mode: 'native',
        succeeded: !failed,
        summary: !failed
          ? 'Installed asl-apt-repos (Debian 13 Trixie), asl3, and asl3-update-nodelist.'
          : 'One or more APT installation steps failed. Inspect step logs below.',
        steps,
      };

      res.json({ preflight: refreshedPreflight, installRun: lastInstallRun });
    });

    router.post('/nodelist/update', async (_req, res) => {
      const unitName = 'overwatch-asl3@asl3-core.service';
      const bin = findBinaryOnPath('asl3-update-nodelist');

      if (bin.available && bin.path) {
        const result = await runFixedCommand(bin.path, [], 30000);
        ctx.appendJournal(
          unitName,
          result.ok ? 'INFO' : 'ERROR',
          `asl3-update-nodelist executed: ${result.output.slice(0, 160)}`
        );
        res.status(result.ok ? 200 : 500).json({
          ok: result.ok,
          mode: 'native',
          output: result.output,
          ranAt: new Date().toISOString(),
        });
        return;
      }

      ctx.appendJournal(
        unitName,
        'WARN',
        'asl3-update-nodelist binary not found on host PATH; install asl3-update-nodelist on Debian 13 first.'
      );
      res.status(200).json({
        ok: false,
        mode: 'binary-missing',
        output: 'Binary "asl3-update-nodelist" is not installed on this host yet. Run the Debian 13 installer first.',
        ranAt: new Date().toISOString(),
      });
    });

    router.post('/nodes/connect', async (req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      const localNode = String(req.body?.localNode || pluginCfg.activeNodeNumber).trim();
      const targetNode = String(req.body?.targetNode || '').trim();
      const mode: 'transceive' | 'monitor' = req.body?.mode === 'monitor' ? 'monitor' : 'transceive';
      const unitName = 'overwatch-asl3@asl3-core.service';

      if (!/^\d{4,7}$/.test(targetNode)) {
        res.status(400).json({ error: 'Target AllStarLink node must be 4–7 numeric digits.' });
        return;
      }
      if (targetNode === localNode) {
        res.status(400).json({ error: 'Cannot link a node to itself.' });
        return;
      }

      const dtmfPrefix = mode === 'monitor' ? '*2' : '*3';
      const asteriskBin = findBinaryOnPath('asterisk');
      let executionNote = 'Managed state updated (asterisk binary not present on this host).';

      if (asteriskBin.available && asteriskBin.path) {
        const cmdRes = await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${localNode} ${dtmfPrefix}${targetNode}`],
          5000
        );
        executionNote = cmdRes.ok
          ? `Executed asterisk -rx "rpt fun ${localNode} ${dtmfPrefix}${targetNode}"`
          : `asterisk CLI returned: ${cmdRes.output}`;
      }

      const currentLinks = readLinkedNodes(ctx).filter((n) => n.nodeNumber !== targetNode);
      currentLinks.unshift({
        nodeNumber: targetNode,
        mode,
        connectedAt: new Date().toISOString(),
      });
      ctx.setConfig({ linkedNodes: currentLinks });

      ctx.appendJournal(unitName, 'INFO', `Node ${localNode} linked ${targetNode} (${mode}, DTMF ${dtmfPrefix}${targetNode}). ${executionNote}`);
      ctx.emitEvent('node:linked', { localNode, nodeNumber: targetNode, mode });
      res.json({ ok: true, linkedNodes: currentLinks, note: executionNote });
    });

    router.post('/nodes/disconnect', async (req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      const localNode = String(req.body?.localNode || pluginCfg.activeNodeNumber).trim();
      const targetNode = String(req.body?.targetNode || '').trim();
      const unitName = 'overwatch-asl3@asl3-core.service';
      if (!/^\d{4,7}$/.test(targetNode)) {
        res.status(400).json({ error: 'Target AllStarLink node must be 4–7 numeric digits.' });
        return;
      }

      const asteriskBin = findBinaryOnPath('asterisk');
      if (asteriskBin.available && asteriskBin.path) {
        await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${localNode} *1${targetNode}`],
          5000
        );
      }

      const currentLinks = readLinkedNodes(ctx).filter((n) => n.nodeNumber !== targetNode);
      ctx.setConfig({ linkedNodes: currentLinks });
      ctx.appendJournal(unitName, 'INFO', `Node ${localNode} disconnected ${targetNode} (DTMF *1${targetNode}).`);
      ctx.emitEvent('node:unlinked', { localNode, nodeNumber: targetNode });
      res.json({ ok: true, linkedNodes: currentLinks });
    });

    router.post('/dtmf', async (req, res) => {
      const pluginCfg = readPluginConfig(ctx);
      const localNode = String(req.body?.localNode || pluginCfg.activeNodeNumber).trim();
      const command = String(req.body?.command || '').trim().toUpperCase();
      const unitName = 'overwatch-asl3@asl3-core.service';
      if (!/^[*#0-9A-D]{1,16}$/.test(command)) {
        res.status(400).json({ error: 'DTMF command must be 1–16 valid DTMF characters (0-9, *, #, A-D).' });
        return;
      }

      const asteriskBin = findBinaryOnPath('asterisk');
      let output = `Dispatched DTMF "${command}" to ASL3 Node ${localNode}`;
      if (asteriskBin.available && asteriskBin.path) {
        const result = await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${localNode} ${command}`],
          5000
        );
        output = result.output || output;
      }

      if (command === '*70' || command === '*81' || command === '*80') {
        const targetId = `asl3-node-${localNode}`;
        const label =
          command === '*81'
            ? `ASL3 Time Telemetry (*81)`
            : command === '*80'
            ? `ASL3 Forced Station ID (*80)`
            : `ASL3 Node Connection Status (*70)`;
        try {
          await ctx.keyUpAudio(targetId, 'allstarlink3:dtmf', label, 1800);
        } catch {
          // ignore if busy
        }
      }

      ctx.appendJournal(unitName, 'INFO', `Node ${localNode} DTMF sent: ${command} (${output.slice(0, 120)})`);
      res.json({ ok: true, command, output });
    });

    return router;
  },
};
