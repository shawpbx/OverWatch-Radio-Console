import { execFile } from 'child_process';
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
    notes: 'SA818 RF module handles PL filter, de-emphasis, and pre-emphasis.',
    carrierfrom: 'usbinvert',
    ctcssfrom: 'no',
    invertptt: 0,
    rxboost: 0,
    plfilter: 0,
    deemphasis: 0,
    preemphasis: 0,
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
  usrpPort: number | null;
  simpleUsb: SimpleUsbSettings;
  registrationVerified?: boolean;
  registrationSummary?: string;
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
}

export interface NodeValidationResult {
  nodeNumber: string;
  valid: boolean;
  nodeType: 'private' | 'public' | 'invalid';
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
        duplexMode: 1,
        telemetryMode: 'timed',
        allowConnections: true,
        startupMacro: '',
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
      usrpPort: typeof n.usrpPort === 'number' ? n.usrpPort : null,
      simpleUsb: sanitizeSimpleUsb(n.simpleUsb),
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

/**
 * Validates an AllStarLink node number:
 * - 1001–1999: Private node (local only, no registration reporting).
 * - 2000+: Public node validated against register.allstarlink.org + AllStarLink DNS/Stats.
 */
export async function validateAslNodeNumber(rawNode: string): Promise<NodeValidationResult> {
  const nodeNumber = rawNode.trim();
  const kind = classifyNodeNumber(nodeNumber);

  if (kind === 'invalid') {
    return {
      nodeNumber,
      valid: false,
      nodeType: 'invalid',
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
      registerServerReachable: false,
      registeredOnServer: false,
      iaxPort: null,
      resolvedIps: [],
      statsFound: false,
      detail: `Private node ${nodeNumber} (1001–1999): configured locally with AllStarLink registration reporting disabled.`,
    };
  }

  // Public Node (2000+): verify register.allstarlink.org + DNS registration + stats.allstarlink.org
  let registerServerReachable = false;
  let resolvedIps: string[] = [];
  let iaxPort: number | null = null;
  let statsFound = false;

  try {
    const regIps = await dns.resolve4('register.allstarlink.org');
    registerServerReachable = regIps.length > 0;
  } catch {
    registerServerReachable = false;
  }

  const nodeHost = `${nodeNumber}.nodes.allstarlink.org`;
  try {
    resolvedIps = await dns.resolve4(nodeHost);
  } catch {
    resolvedIps = [];
  }

  try {
    const srv = await dns.resolveSrv(`_iax._udp.${nodeHost}`);
    if (srv.length > 0) {
      iaxPort = srv[0].port;
    }
  } catch {
    iaxPort = null;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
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

  const registeredOnServer = resolvedIps.length > 0 || iaxPort !== null || statsFound;

  let detail: string;
  if (registeredOnServer) {
    detail = `Verified public node ${nodeNumber} via register.allstarlink.org (${
      resolvedIps[0] ? `endpoint ${resolvedIps[0]}` : 'stats record active'
    }${iaxPort ? ` · IAX2 UDP ${iaxPort}` : ''}).`;
  } else if (registerServerReachable) {
    detail = `register.allstarlink.org is reachable, but public node ${nodeNumber} is not currently registered/online in the AllStarLink directory (normal if this is a newly issued node before first boot).`;
  } else {
    detail = `Unable to reach register.allstarlink.org from this host to verify public node ${nodeNumber}.`;
  }

  return {
    nodeNumber,
    valid: true,
    nodeType: 'public',
    registerServerReachable,
    registeredOnServer,
    iaxPort,
    resolvedIps,
    statsFound,
    detail,
  };
}

/**
 * Scans connected Linux USB sound cards from /sys/bus/usb/devices/* (and /proc/asound/cards)
 * to discover real chan_simpleusb `devstr` identifiers (e.g. "1-1.2:1.0") for CM108/CM119 FOBs.
 */
export async function scanUsbAudioDevices(): Promise<{
  devices: UsbAudioDeviceInfo[];
  scannedAt: string;
  source: string;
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

  // Sort CM108-compatible devices first
  devices.sort((a, b) => Number(b.isCm108Compatible) - Number(a.isCm108Compatible) || a.devstr.localeCompare(b.devstr));

  return {
    devices,
    scannedAt: new Date().toISOString(),
    source: fs.existsSync(usbRoot) ? '/sys/bus/usb/devices' : 'unavailable',
  };
}

function generateAllConfigFiles(params: {
  ctx: PluginRuntimeContext;
  pluginCfg: Asl3PluginConfig;
  iaxPort: number;
  slug: string;
}): { rptConf: string; iaxConf: string; simpleUsbConf: string } {
  const station = params.ctx.getStation();
  const { runtimeDir, canonicalDir } = systemdEngine.resolveConfinedInstanceDir(params.slug);
  const fullCallsign = `${station.callsign}${station.repeaterSuffix}`;

  const rptLines: string[] = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `; Instance Root: ${canonicalDir}`,
    `; Managed Nodes: ${params.pluginCfg.nodes.map((n) => `${n.nodeNumber} (${n.nodeType})`).join(', ')}`,
    ``,
  ];

  const simpleUsbLines: string[] = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `; SimpleUSB Channel Configuration (CM108 / SHARI / AllScan UCI)`,
    ``,
    `[general]`,
    ``,
  ];

  let hasSimpleUsb = false;

  for (const node of params.pluginCfg.nodes) {
    let rxChannel = 'dahdi/pseudo';
    if (node.channelDriver === 'USRP') {
      const port = node.usrpPort || 50001;
      rxChannel = `USRP/127.0.0.1:${port}:${port}`;
    } else if (node.channelDriver === 'SimpleUSB') {
      rxChannel = `SimpleUSB/usb_${node.nodeNumber}`;
      hasSimpleUsb = true;
    }

    rptLines.push(`; --- ${node.label} (${node.nodeType.toUpperCase()} Node) ---`);
    rptLines.push(`[${node.nodeNumber}]`);
    rptLines.push(`rxchannel = ${rxChannel}`);
    rptLines.push(`duplex = ${node.duplexMode}`);
    rptLines.push(`idrecording = |iDE ${fullCallsign}`);
    rptLines.push(`idtalkover = |iDE ${fullCallsign}`);
    rptLines.push(`telemetry = ${node.telemetryMode}`);
    rptLines.push(`context = radio`);
    rptLines.push(`callerid = "${fullCallsign}" <${station.dmrId}>`);
    rptLines.push(`accountcode = RADIO`);
    rptLines.push(`hangtime = 100`);
    rptLines.push(`althangtime = 4000`);
    rptLines.push(`totime = 170000`);
    rptLines.push(`idtime = 540000`);
    rptLines.push(`politeid = 30000`);

    if (node.startupMacro.trim().length > 0) {
      rptLines.push(`startup_macro = ${node.startupMacro.trim()}`);
    } else {
      rptLines.push(`; startup_macro =`);
    }

    if (node.nodeType === 'public') {
      rptLines.push(`statpost_program = /usr/bin/wget,-q,--timeout=15,--tries=1,--output-document=/dev/null`);
      rptLines.push(`statpost_url = http://stats.allstarlink.org/uhandler`);
    } else {
      rptLines.push(`; Private node (1001-1999): AllStarLink registration & stats reporting disabled`);
    }
    rptLines.push(``);

    if (node.channelDriver === 'SimpleUSB') {
      const su = node.simpleUsb;
      const presetInfo =
        su.preset !== 'custom' ? SIMPLEUSB_PRESETS[su.preset].label : 'Custom Profile';
      simpleUsbLines.push(`; Node ${node.nodeNumber} — Preset: ${presetInfo}`);
      simpleUsbLines.push(`[usb_${node.nodeNumber}]`);
      if (su.devstr) {
        simpleUsbLines.push(`devstr = ${su.devstr}`);
      } else {
        simpleUsbLines.push(`; devstr = 1-1.2:1.0`);
      }
      simpleUsbLines.push(`carrierfrom = ${su.carrierfrom}`);
      simpleUsbLines.push(`ctcssfrom = ${su.ctcssfrom}`);
      simpleUsbLines.push(`invertptt = ${su.invertptt}`);
      simpleUsbLines.push(`rxboost = ${su.rxboost}`);
      simpleUsbLines.push(
        `plfilter = ${su.plfilter}${su.preset === 'shari' && su.plfilter === 0 ? ' ; handled by SA818' : ''}`
      );
      simpleUsbLines.push(
        `deemphasis = ${su.deemphasis}${su.preset === 'shari' && su.deemphasis === 0 ? ' ; handled by SA818' : ''}`
      );
      simpleUsbLines.push(
        `preemphasis = ${su.preemphasis}${su.preset === 'shari' && su.preemphasis === 0 ? ' ; handled by SA818' : ''}`
      );
      simpleUsbLines.push(`rxmixerset = ${su.rxmixerset}`);
      simpleUsbLines.push(`txmixaset = ${su.txmixaset}`);
      simpleUsbLines.push(`txmixbset = ${su.txmixbset}`);
      simpleUsbLines.push(``);
    }
  }

  rptLines.push(`[nodes]`);
  for (const node of params.pluginCfg.nodes) {
    rptLines.push(`${node.nodeNumber} = radio@127.0.0.1:${params.iaxPort}/${node.nodeNumber},NONE`);
  }
  rptLines.push(``);

  if (!hasSimpleUsb) {
    simpleUsbLines.push(`; No SimpleUSB nodes configured yet.`);
    simpleUsbLines.push(`; Select "SimpleUSB" as the RX Channel Driver on any node to populate stanzas here.`);
    simpleUsbLines.push(``);
  }

  const publicNodes = params.pluginCfg.nodes.filter((n) => n.nodeType === 'public');
  const iaxLines: string[] = [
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

  if (publicNodes.length > 0) {
    iaxLines.push(`; Public Node Registration Stanzas (configure secret in /etc/asterisk/iax.conf or ASL3 portal)`);
    for (const n of publicNodes) {
      iaxLines.push(`; register => ${n.nodeNumber}:<NODE_PASSWORD>@register.allstarlink.org`);
    }
    iaxLines.push(``);
  } else {
    iaxLines.push(`; Private nodes only (1001-1999) — external register.allstarlink.org registration disabled`);
    iaxLines.push(``);
  }

  iaxLines.push(
    `[radio]`,
    `type = user`,
    `context = radio-secure`,
    `codecpriority = host`,
    `transfer = no`,
    ``
  );

  const rptConf = rptLines.join('\n');
  const iaxConf = iaxLines.join('\n');
  const simpleUsbConf = simpleUsbLines.join('\n');

  const files: [string, string][] = [
    ['rpt.conf', rptConf],
    ['iax.conf', iaxConf],
    ['simpleusb.conf', simpleUsbConf],
  ];

  for (const [filename, content] of files) {
    const outPath = path.resolve(runtimeDir, filename);
    if (!outPath.startsWith(runtimeDir + path.sep)) {
      throw new Error(`Path confinement violation while writing ${filename}.`);
    }
    fs.writeFileSync(outPath, content, { encoding: 'utf-8', mode: 0o640 });
  }

  return { rptConf, iaxConf, simpleUsbConf };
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
        scanUsbAudioDevices(),
      ]);

      const configs = generateAllConfigFiles({
        ctx,
        pluginCfg,
        iaxPort: iaxLease?.port || 4569,
        slug: 'asl3-core',
      });

      res.json({
        pluginId: 'allstarlink3',
        pluginConfig: pluginCfg,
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
      const scan = await scanUsbAudioDevices();
      res.json(scan);
    });

    router.get('/validate-node', async (req, res) => {
      const nodeNumber = String(req.query.node || '').trim();
      const result = await validateAslNodeNumber(nodeNumber);
      res.status(result.valid ? 200 : 400).json(result);
    });

    // Add or update a node in the ASL3 multi-node configuration
    router.post('/nodes', async (req, res) => {
      try {
        const body = req.body || {};
        const nodeNumber = String(body.nodeNumber || '').trim();
        const validation = await validateAslNodeNumber(nodeNumber);
        if (!validation.valid || validation.nodeType === 'invalid') {
          res.status(400).json({ error: validation.detail });
          return;
        }

        const startupMacro = String(body.startupMacro || '').trim();
        if (startupMacro && !/^[*#0-9A-D,\s]{1,64}$/i.test(startupMacro)) {
          res.status(400).json({
            error: 'startup_macro must contain only valid DTMF digits (0-9, *, #, A-D), commas, or spaces.',
          });
          return;
        }

        const channelDriver = normalizeDriver(body.channelDriver);
        const duplexMode = [0, 1, 2, 3, 4].includes(Number(body.duplexMode))
          ? (Number(body.duplexMode) as Asl3NodeEntry['duplexMode'])
          : 1;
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
        const pluginCfg = readPluginConfig(ctx);

        const existingIdx = pluginCfg.nodes.findIndex((n) => n.nodeNumber === nodeNumber);
        const nextEntry: Asl3NodeEntry = {
          nodeNumber,
          nodeType: validation.nodeType,
          label,
          channelDriver,
          duplexMode,
          telemetryMode,
          allowConnections: body.allowConnections !== false,
          startupMacro: startupMacro.toUpperCase(),
          usrpPort: existingIdx >= 0 ? pluginCfg.nodes[existingIdx].usrpPort : null,
          simpleUsb,
          registrationVerified:
            validation.nodeType === 'private' ? true : validation.registeredOnServer,
          registrationSummary: validation.detail,
        };

        if (existingIdx >= 0) {
          pluginCfg.nodes[existingIdx] = nextEntry;
        } else {
          pluginCfg.nodes.push(nextEntry);
        }
        pluginCfg.activeNodeNumber = nodeNumber;

        const { instance, configs } = syncPluginRuntime(ctx, pluginCfg);
        ctx.appendJournal(
          instance.unitName,
          'INFO',
          `${existingIdx >= 0 ? 'Updated' : 'Added'} ${nextEntry.nodeType} node ${nodeNumber} (driver=${channelDriver}${
            channelDriver === 'SimpleUSB' ? `, preset=${simpleUsb.preset}, devstr=${simpleUsb.devstr || 'unset'}` : ''
          }${nextEntry.startupMacro ? `, startup_macro=${nextEntry.startupMacro}` : ''}).`
        );

        res.status(existingIdx >= 0 ? 200 : 201).json({
          ok: true,
          node: nextEntry,
          validation,
          pluginConfig: pluginCfg,
          configs,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save ASL3 node.' });
      }
    });

    router.delete('/nodes/:nodeNumber', (req, res) => {
      const target = String(req.params.nodeNumber || '').trim();
      const pluginCfg = readPluginConfig(ctx);
      if (pluginCfg.nodes.length <= 1) {
        res.status(400).json({ error: 'At least one ASL3 node must remain configured.' });
        return;
      }
      const nextNodes = pluginCfg.nodes.filter((n) => n.nodeNumber !== target);
      if (nextNodes.length === pluginCfg.nodes.length) {
        res.status(404).json({ error: `Node ${target} not found.` });
        return;
      }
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
      ctx.appendJournal(instance.unitName, 'INFO', `Removed ASL3 node ${target} from configuration.`);
      res.json({ ok: true, pluginConfig: pluginCfg, configs });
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
      res.json({ ok: true, pluginConfig: pluginCfg, configs });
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
