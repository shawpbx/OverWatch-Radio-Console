import { execFile } from 'child_process';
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

export interface Asl3NodeConfig {
  nodeNumber: string;
  channelDriver: 'SimpleUSB' | 'USRP' | 'Pseudo';
  duplexMode: 0 | 1 | 2 | 3 | 4;
  telemetryMode: 'full' | 'timed' | 'minimal';
  allowConnections: boolean;
  nodelistRefreshMinutes: number;
  usrpBridgeEnabled: boolean;
}

export interface Asl3LinkedNode {
  nodeNumber: string;
  mode: 'transceive' | 'monitor';
  connectedAt: string;
  callsignHint?: string;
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

function getDefaultAsl3Config(): Asl3NodeConfig {
  return {
    nodeNumber: '599990',
    channelDriver: 'USRP',
    duplexMode: 1,
    telemetryMode: 'timed',
    allowConnections: true,
    nodelistRefreshMinutes: 30,
    usrpBridgeEnabled: true,
  };
}

function readConfig(ctx: PluginRuntimeContext): Asl3NodeConfig {
  const raw = ctx.getConfig();
  const def = getDefaultAsl3Config();
  const nodeNumber =
    typeof raw.nodeNumber === 'string' && /^\d{4,7}$/.test(raw.nodeNumber)
      ? raw.nodeNumber
      : def.nodeNumber;
  const channelDriver =
    raw.channelDriver === 'SimpleUSB' || raw.channelDriver === 'USRP' || raw.channelDriver === 'Pseudo'
      ? raw.channelDriver
      : def.channelDriver;
  const duplexMode =
    typeof raw.duplexMode === 'number' && [0, 1, 2, 3, 4].includes(raw.duplexMode)
      ? (raw.duplexMode as Asl3NodeConfig['duplexMode'])
      : def.duplexMode;
  const telemetryMode =
    raw.telemetryMode === 'full' || raw.telemetryMode === 'timed' || raw.telemetryMode === 'minimal'
      ? raw.telemetryMode
      : def.telemetryMode;
  const allowConnections =
    typeof raw.allowConnections === 'boolean' ? raw.allowConnections : def.allowConnections;
  const nodelistRefreshMinutes =
    typeof raw.nodelistRefreshMinutes === 'number' &&
    raw.nodelistRefreshMinutes >= 5 &&
    raw.nodelistRefreshMinutes <= 1440
      ? Math.floor(raw.nodelistRefreshMinutes)
      : def.nodelistRefreshMinutes;
  const usrpBridgeEnabled =
    typeof raw.usrpBridgeEnabled === 'boolean' ? raw.usrpBridgeEnabled : def.usrpBridgeEnabled;

  return {
    nodeNumber,
    channelDriver,
    duplexMode,
    telemetryMode,
    allowConnections,
    nodelistRefreshMinutes,
    usrpBridgeEnabled,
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

function generateInstanceFiles(params: {
  ctx: PluginRuntimeContext;
  cfg: Asl3NodeConfig;
  iaxPort: number;
  usrpPort: number | null;
  slug: string;
}): { rptConf: string; iaxConf: string; unitName: string } {
  const station = params.ctx.getStation();
  const { runtimeDir, canonicalDir } = systemdEngine.resolveConfinedInstanceDir(params.slug);
  const fullCallsign = `${station.callsign}${station.repeaterSuffix}`;

  const rxChannel =
    params.cfg.channelDriver === 'USRP' && params.usrpPort
      ? `USRP/127.0.0.1:${params.usrpPort}:${params.usrpPort}`
      : params.cfg.channelDriver === 'SimpleUSB'
      ? `SimpleUSB/usb_${params.cfg.nodeNumber}`
      : 'dahdi/pseudo';

  const rptConf = [
    `; Generated by OverWatch Radio Console (allstarlink3 plugin)`,
    `; Instance Root: ${canonicalDir}`,
    `[${params.cfg.nodeNumber}]`,
    `rxchannel = ${rxChannel}`,
    `duplex = ${params.cfg.duplexMode}`,
    `idrecording = |iDE ${fullCallsign}`,
    `idtalkover = |iDE ${fullCallsign}`,
    `telemetry = ${params.cfg.telemetryMode}`,
    `context = radio`,
    `callerid = "${fullCallsign}" <${station.dmrId}>`,
    `accountcode = RADIO`,
    `hangtime = 100`,
    `althangtime = 4000`,
    `totime = 170000`,
    `idtime = 540000`,
    `politeid = 30000`,
    `statpost_program = /usr/bin/wget,-q,--timeout=15,--tries=1,--output-document=/dev/null`,
    `statpost_url = http://stats.allstarlink.org/uhandler`,
    ``,
    `[nodes]`,
    `${params.cfg.nodeNumber} = radio@127.0.0.1:${params.iaxPort}/${params.cfg.nodeNumber},NONE`,
    ``,
  ].join('\n');

  const iaxConf = [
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
    `[radio]`,
    `type = user`,
    `context = radio-secure`,
    `codecpriority = host`,
    `transfer = no`,
    ``,
  ].join('\n');

  const rptPath = path.resolve(runtimeDir, 'rpt.conf');
  const iaxPath = path.resolve(runtimeDir, 'iax.conf');
  if (!rptPath.startsWith(runtimeDir + path.sep) || !iaxPath.startsWith(runtimeDir + path.sep)) {
    throw new Error('Path confinement violation while writing ASL3 configuration.');
  }

  fs.writeFileSync(rptPath, rptConf, { encoding: 'utf-8', mode: 0o640 });
  fs.writeFileSync(iaxPath, iaxConf, { encoding: 'utf-8', mode: 0o640 });

  return {
    rptConf,
    iaxConf,
    unitName: `overwatch-asl3@${params.slug}.service`,
  };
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
  version: '3.0.0',
  description:
    'AllStarLink 3 (Asterisk/app_rpt) repeater & node controller for Debian 13 (Trixie), including the official asl3 + asl3-update-nodelist package provisioner, IAX2/USRP Port Broker leases, isolated @node instances, DTMF/link control, and ASL3 Audio Target registration.',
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
      instanceSlug: 'asl-primary',
    },
    {
      poolId: 'dvswitch-usrp',
      preferredPort: 50001,
      protocol: 'udp',
      label: 'ASL3 USRP Cross-Mode Audio Bridge',
      instanceSlug: 'asl-primary',
    },
  ],
  systemdUnits: ['overwatch-asl3@.service'],
  uiComponent: 'AllStarLink3Panel',

  onInstall(ctx) {
    const current = ctx.getConfig();
    if (!current.nodeNumber) {
      ctx.setConfig({
        ...getDefaultAsl3Config(),
        linkedNodes: [],
      });
    }
  },

  onEnable(ctx) {
    const cfg = readConfig(ctx);
    const slug = `asl-${cfg.nodeNumber}`;

    const iaxLease = ctx.allocatePort({
      poolId: 'asl-iax',
      preferredPort: 4569,
      protocol: 'udp',
      label: 'ASL3 IAX2 Signaling & Audio',
      instanceSlug: slug,
    });

    let usrpLease = null;
    if (cfg.usrpBridgeEnabled) {
      usrpLease = ctx.allocatePort({
        poolId: 'dvswitch-usrp',
        preferredPort: 50001,
        protocol: 'udp',
        label: 'ASL3 USRP Cross-Mode Audio Bridge',
        instanceSlug: slug,
      });
    }

    const instance = ctx.registerInstance({
      slug,
      unitTemplate: 'overwatch-asl3@.service',
      description: `AllStarLink 3 Node ${cfg.nodeNumber} (IAX2 UDP ${iaxLease.port}${
        usrpLease ? ` · USRP UDP ${usrpLease.port}` : ''
      })`,
      autoStart: true,
    });

    generateInstanceFiles({
      ctx,
      cfg,
      iaxPort: iaxLease.port,
      usrpPort: usrpLease ? usrpLease.port : null,
      slug,
    });

    ctx.registerAudioTarget({
      id: `asl3-node-${cfg.nodeNumber}`,
      pluginId: 'allstarlink3',
      name: `ASL3 Node ${cfg.nodeNumber} (${cfg.channelDriver})`,
      mode: 'ASL3',
      channel: `Node ${cfg.nodeNumber}`,
      sampleRate: 8000,
    });

    ctx.registerJob({
      id: 'asl3-nodelist-refresh',
      name: 'ASL3 Nodelist Updater (asl3-update-nodelist)',
      pluginId: 'allstarlink3',
      kind: 'interval',
      schedule: `${cfg.nodelistRefreshMinutes}m`,
      enabled: true,
      actionType: 'asl-macro',
      targetAudioId: null,
      payload: 'asl3-update-nodelist',
    });

    ctx.appendJournal(
      instance.unitName,
      'INFO',
      `ASL3 Node ${cfg.nodeNumber} provisioned (IAX2 UDP ${iaxLease.port}, driver=${cfg.channelDriver}, duplex=${cfg.duplexMode}).`
    );
  },

  routerFactory(ctx) {
    const router = express.Router();

    router.get('/status', async (_req, res) => {
      const cfg = readConfig(ctx);
      const slug = `asl-${cfg.nodeNumber}`;
      const leases = portBroker.getLeases().filter((l) => l.ownerPlugin === 'allstarlink3');
      const iaxLease = leases.find((l) => l.poolId === 'asl-iax') || null;
      const usrpLease = leases.find((l) => l.poolId === 'dvswitch-usrp') || null;
      const instances = systemdEngine.listInstances().filter((i) => i.pluginId === 'allstarlink3');
      const targets = audioRegistry.listTargets().filter((t) => t.pluginId === 'allstarlink3');
      const preflight = await collectHostPreflight();

      const generated = generateInstanceFiles({
        ctx,
        cfg,
        iaxPort: iaxLease?.port || 4569,
        usrpPort: usrpLease?.port || null,
        slug,
      });

      res.json({
        pluginId: 'allstarlink3',
        config: cfg,
        linkedNodes: readLinkedNodes(ctx),
        leases,
        instances,
        targets,
        preflight,
        lastInstallRun,
        configs: {
          rptConf: generated.rptConf,
          iaxConf: generated.iaxConf,
        },
      });
    });

    router.get('/preflight', async (_req, res) => {
      const preflight = await collectHostPreflight();
      res.json(preflight);
    });

    /**
     * Executes the official Debian 13 (Trixie) ASL3 APT repository + package install
     * using fixed-argument execFile calls (zero shell interpolation).
     * On non-Debian 13 or unprivileged containers, returns a structured preflight check
     * without hanging on sudo prompts.
     */
    router.post('/install-packages', async (_req, res) => {
      const preflight = await collectHostPreflight();
      const cfg = readConfig(ctx);
      const unitName = `overwatch-asl3@asl-${cfg.nodeNumber}.service`;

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

    router.put('/config', (req, res) => {
      const body = req.body || {};
      const current = readConfig(ctx);
      const prevSlug = `asl-${current.nodeNumber}`;

      const nodeNumber =
        typeof body.nodeNumber === 'string' ? body.nodeNumber.trim() : current.nodeNumber;
      if (!/^\d{4,7}$/.test(nodeNumber)) {
        res.status(400).json({ error: 'AllStarLink node number must be 4–7 numeric digits.' });
        return;
      }

      const channelDriver = ['SimpleUSB', 'USRP', 'Pseudo'].includes(body.channelDriver)
        ? body.channelDriver
        : current.channelDriver;
      const duplexMode = [0, 1, 2, 3, 4].includes(Number(body.duplexMode))
        ? (Number(body.duplexMode) as Asl3NodeConfig['duplexMode'])
        : current.duplexMode;
      const telemetryMode = ['full', 'timed', 'minimal'].includes(body.telemetryMode)
        ? body.telemetryMode
        : current.telemetryMode;
      const allowConnections =
        typeof body.allowConnections === 'boolean'
          ? body.allowConnections
          : current.allowConnections;
      const nodelistRefreshMinutes = Math.max(
        5,
        Math.min(1440, Math.floor(Number(body.nodelistRefreshMinutes || current.nodelistRefreshMinutes)))
      );
      const usrpBridgeEnabled =
        typeof body.usrpBridgeEnabled === 'boolean'
          ? body.usrpBridgeEnabled
          : current.usrpBridgeEnabled;

      const updated: Asl3NodeConfig = {
        nodeNumber,
        channelDriver,
        duplexMode,
        telemetryMode,
        allowConnections,
        nodelistRefreshMinutes,
        usrpBridgeEnabled,
      };

      ctx.setConfig({ ...updated });

      const nextSlug = `asl-${updated.nodeNumber}`;
      if (nextSlug !== prevSlug) {
        ctx.removePluginInstances();
        ctx.unregisterPluginAudioTargets();
      }

      const iaxLease = ctx.allocatePort({
        poolId: 'asl-iax',
        preferredPort: 4569,
        protocol: 'udp',
        label: 'ASL3 IAX2 Signaling & Audio',
        instanceSlug: nextSlug,
      });

      let usrpLease = portBroker
        .getLeases()
        .find((l) => l.ownerPlugin === 'allstarlink3' && l.poolId === 'dvswitch-usrp');
      if (updated.usrpBridgeEnabled && !usrpLease) {
        usrpLease = ctx.allocatePort({
          poolId: 'dvswitch-usrp',
          preferredPort: 50001,
          protocol: 'udp',
          label: 'ASL3 USRP Cross-Mode Audio Bridge',
          instanceSlug: nextSlug,
        });
      }

      const inst = ctx.registerInstance({
        slug: nextSlug,
        unitTemplate: 'overwatch-asl3@.service',
        description: `AllStarLink 3 Node ${updated.nodeNumber} (IAX2 UDP ${iaxLease.port}${
          usrpLease ? ` · USRP UDP ${usrpLease.port}` : ''
        })`,
        autoStart: true,
      });

      const generated = generateInstanceFiles({
        ctx,
        cfg: updated,
        iaxPort: iaxLease.port,
        usrpPort: usrpLease ? usrpLease.port : null,
        slug: nextSlug,
      });

      ctx.registerAudioTarget({
        id: `asl3-node-${updated.nodeNumber}`,
        pluginId: 'allstarlink3',
        name: `ASL3 Node ${updated.nodeNumber} (${updated.channelDriver})`,
        mode: 'ASL3',
        channel: `Node ${updated.nodeNumber}`,
        sampleRate: 8000,
      });

      ctx.registerJob({
        id: 'asl3-nodelist-refresh',
        name: 'ASL3 Nodelist Updater (asl3-update-nodelist)',
        pluginId: 'allstarlink3',
        kind: 'interval',
        schedule: `${updated.nodelistRefreshMinutes}m`,
        enabled: true,
        actionType: 'asl-macro',
        targetAudioId: null,
        payload: 'asl3-update-nodelist',
      });

      ctx.appendJournal(
        inst.unitName,
        'INFO',
        `Updated ASL3 node configuration (Node ${updated.nodeNumber}, driver=${updated.channelDriver}, duplex=${updated.duplexMode}).`
      );

      res.json({ ok: true, config: updated, configs: { rptConf: generated.rptConf, iaxConf: generated.iaxConf } });
    });

    router.post('/nodelist/update', async (_req, res) => {
      const cfg = readConfig(ctx);
      const unitName = `overwatch-asl3@asl-${cfg.nodeNumber}.service`;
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
      const cfg = readConfig(ctx);
      const unitName = `overwatch-asl3@asl-${cfg.nodeNumber}.service`;
      const targetNode = String(req.body?.targetNode || '').trim();
      const mode: 'transceive' | 'monitor' = req.body?.mode === 'monitor' ? 'monitor' : 'transceive';

      if (!/^\d{4,7}$/.test(targetNode)) {
        res.status(400).json({ error: 'Target AllStarLink node must be 4–7 numeric digits.' });
        return;
      }
      if (targetNode === cfg.nodeNumber) {
        res.status(400).json({ error: 'Cannot link a node to itself.' });
        return;
      }

      const dtmfPrefix = mode === 'monitor' ? '*2' : '*3';
      const asteriskBin = findBinaryOnPath('asterisk');
      let executionNote = 'Managed state updated (asterisk binary not present on this host).';

      if (asteriskBin.available && asteriskBin.path) {
        const cmdRes = await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${cfg.nodeNumber} ${dtmfPrefix}${targetNode}`],
          5000
        );
        executionNote = cmdRes.ok
          ? `Executed asterisk -rx "rpt fun ${cfg.nodeNumber} ${dtmfPrefix}${targetNode}"`
          : `asterisk CLI returned: ${cmdRes.output}`;
      }

      const currentLinks = readLinkedNodes(ctx).filter((n) => n.nodeNumber !== targetNode);
      currentLinks.unshift({
        nodeNumber: targetNode,
        mode,
        connectedAt: new Date().toISOString(),
      });
      ctx.setConfig({ linkedNodes: currentLinks });

      ctx.appendJournal(unitName, 'INFO', `Linked node ${targetNode} (${mode}, DTMF ${dtmfPrefix}${targetNode}). ${executionNote}`);
      ctx.emitEvent('node:linked', { nodeNumber: targetNode, mode });
      res.json({ ok: true, linkedNodes: currentLinks, note: executionNote });
    });

    router.post('/nodes/disconnect', async (req, res) => {
      const cfg = readConfig(ctx);
      const unitName = `overwatch-asl3@asl-${cfg.nodeNumber}.service`;
      const targetNode = String(req.body?.targetNode || '').trim();
      if (!/^\d{4,7}$/.test(targetNode)) {
        res.status(400).json({ error: 'Target AllStarLink node must be 4–7 numeric digits.' });
        return;
      }

      const asteriskBin = findBinaryOnPath('asterisk');
      if (asteriskBin.available && asteriskBin.path) {
        await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${cfg.nodeNumber} *1${targetNode}`],
          5000
        );
      }

      const currentLinks = readLinkedNodes(ctx).filter((n) => n.nodeNumber !== targetNode);
      ctx.setConfig({ linkedNodes: currentLinks });
      ctx.appendJournal(unitName, 'INFO', `Disconnected node ${targetNode} (DTMF *1${targetNode}).`);
      ctx.emitEvent('node:unlinked', { nodeNumber: targetNode });
      res.json({ ok: true, linkedNodes: currentLinks });
    });

    router.post('/dtmf', async (req, res) => {
      const cfg = readConfig(ctx);
      const unitName = `overwatch-asl3@asl-${cfg.nodeNumber}.service`;
      const command = String(req.body?.command || '').trim().toUpperCase();
      if (!/^[*#0-9A-D]{1,16}$/.test(command)) {
        res.status(400).json({ error: 'DTMF command must be 1–16 valid DTMF characters (0-9, *, #, A-D).' });
        return;
      }

      const asteriskBin = findBinaryOnPath('asterisk');
      let output = `Dispatched DTMF "${command}" to ASL3 Node ${cfg.nodeNumber}`;
      if (asteriskBin.available && asteriskBin.path) {
        const result = await runFixedCommand(
          asteriskBin.path,
          ['-rx', `rpt fun ${cfg.nodeNumber} ${command}`],
          5000
        );
        output = result.output || output;
      }

      // If command is *70 (status) or *81 (time), also key up the ASL3 audio target cleanly
      if (command === '*70' || command === '*81' || command === '*80') {
        const targetId = `asl3-node-${cfg.nodeNumber}`;
        const label =
          command === '*81'
            ? `ASL3 Time Telemetry (*81)`
            : command === '*80'
            ? `ASL3 Forced Station ID (*80)`
            : `ASL3 Node Connection Status (*70)`;
        try {
          await ctx.keyUpAudio(targetId, 'allstarlink3:dtmf', label, 1800);
        } catch {
          // target may already be busy
        }
      }

      ctx.appendJournal(unitName, 'INFO', `DTMF sent: ${command} (${output.slice(0, 120)})`);
      res.json({ ok: true, command, output });
    });

    return router;
  },
};
