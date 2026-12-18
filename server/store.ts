import fs from 'fs';
import path from 'path';
import type { OverWatchPersistedState } from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'overwatch-state.json');

export function createDefaultState(): OverWatchPersistedState {
  const instanceRoot = process.env.OVERWATCH_INSTANCE_ROOT?.trim() || '/opt/overwatch/instances';
  return {
    schemaVersion: 1,
    auth: {
      username: 'admin',
      passwordHash: null,
      createdAt: null,
      users: [],
    },
    station: {
      callsign: 'W1AW',
      dmrId: '3109478',
      nxdnId: '',
      repeaterSuffix: '-R',
      locationName: 'Newington',
      county: 'Hartford County',
      nwsCountyZone: 'CTC003',
      state: 'CT',
      zipCode: '06111',
      gridSquare: 'FN31pq',
      timezone: 'America/New_York',
      autoDetectTimezone: true,
    },
    systemdPolicy: {
      instanceRoot,
      disabledAtBootByDefault: true,
    },
    portPools: [
      {
        id: 'md380-emu',
        name: 'MD380 Vocoder Emulator Pool',
        protocol: 'udp',
        startPort: 2470,
        endPort: 2499,
        description: 'Dedicated UDP pool for md380-emu AMBE vocoder instances (DVSwitch / cross-mode bridges).',
      },
      {
        id: 'asl-iax',
        name: 'AllStarLink IAX2 Pool',
        protocol: 'udp',
        startPort: 4569,
        endPort: 4599,
        description: 'IAX2 signaling and RTP audio ports for AllStarLink 3 nodes.',
      },
      {
        id: 'dvswitch-usrp',
        name: 'DVSwitch USRP Audio Pool',
        protocol: 'udp',
        startPort: 50001,
        endPort: 50099,
        description: 'USRP TX/RX UDP audio bridge ports between Analog_Bridge, ASL3, and Web pyUC.',
      },
      {
        id: 'plugin-http',
        name: 'Plugin Local HTTP Services',
        protocol: 'tcp',
        startPort: 8100,
        endPort: 8199,
        description: 'Internal loopback TCP ports for plugin web bridges and local RPC daemons.',
      },
    ],
    portLeases: [
      {
        id: 'lease-core-webui',
        port: 3000,
        protocol: 'tcp',
        poolId: null,
        ownerPlugin: 'core',
        instanceSlug: null,
        label: 'OverWatch Console HTTP/SSE Server',
        createdAt: new Date().toISOString(),
      },
    ],
    plugins: {
      'diag-probe': {
        id: 'diag-probe',
        installed: true,
        enabled: true,
        installedAt: new Date().toISOString(),
        enabledAt: new Date().toISOString(),
        config: {
          loopbackTalkgroup: 'TG 9990 (Parrot)',
          beaconIntervalSec: 300,
          txHoldMs: 1800,
        },
      },
      'net-beacon': {
        id: 'net-beacon',
        installed: false,
        enabled: false,
        installedAt: null,
        enabledAt: null,
        config: {
          announcementPrefix: 'OverWatch Repeater ID',
          includeGridSquare: true,
        },
      },
      allstarlink3: {
        id: 'allstarlink3',
        installed: true,
        enabled: true,
        installedAt: new Date().toISOString(),
        enabledAt: new Date().toISOString(),
        config: {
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
              hangtime: 100,
              althangtime: 100,
              usrpPort: 50001,
              simpleUsb: {
                preset: 'cm108',
                devstr: '',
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
              registrationVerified: true,
              registrationSummary: 'Private node (1001–1999) configured locally without registration reporting.',
            },
          ],
          linkedNodes: [],
        },
      },
      'asl-connections': {
        id: 'asl-connections',
        installed: true,
        enabled: true,
        installedAt: new Date().toISOString(),
        enabledAt: new Date().toISOString(),
        config: {
          favorites: [],
          savedCommands: [],
          scheduledConnections: [],
        },
      },
      'simpleusb-tune': {
        id: 'simpleusb-tune',
        installed: false,
        enabled: false,
        installedAt: null,
        enabledAt: null,
        config: {
          txTimeoutSec: 120,
        },
      },
      sa818: {
        id: 'sa818',
        installed: false,
        enabled: false,
        installedAt: null,
        enabledAt: null,
        config: {
          radios: [],
        },
      },
    },
    instances: {},
    jobs: {
      'core-wx-check': {
        id: 'core-wx-check',
        name: 'NWS Weather Alert Poll',
        pluginId: 'core',
        kind: 'cron',
        schedule: '*/5 * * * *',
        enabled: false,
        actionType: 'weather-check',
        targetAudioId: null,
        payload: 'Check NWS CAP feed for configured county/ZIP',
        lastRunAt: null,
        nextRunAt: null,
        lastStatus: 'never',
        lastOutput: null,
        runCount: 0,
      },
    },
    lastHeard: [
      {
        id: 'lh-boot-1',
        timestamp: new Date().toISOString(),
        sourcePlugin: 'diag-probe',
        targetId: 'diag-loopback-0',
        callsign: 'W1AW',
        dmrId: '3100001',
        talkgroup: 'TG 9990 (Parrot)',
        mode: 'Diagnostic',
        direction: 'TX',
        durationSec: 1.8,
        note: 'Core boot loopback self-test',
      },
    ],
  };
}

class StateStore {
  private state: OverWatchPersistedState;

  constructor() {
    this.state = this.load();
  }

  private ensureDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o750 });
    }
  }

  private load(): OverWatchPersistedState {
    this.ensureDir();
    if (!fs.existsSync(STATE_FILE)) {
      const defaults = createDefaultState();
      this.writeAtomic(defaults);
      return defaults;
    }
    try {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<OverWatchPersistedState>;
      const defaults = createDefaultState();
      return {
        ...defaults,
        ...parsed,
        auth: {
          ...defaults.auth,
          ...(parsed.auth || {}),
          users: Array.isArray(parsed.auth?.users) ? parsed.auth.users : [],
        },
        station: { ...defaults.station, ...(parsed.station || {}) },
        systemdPolicy: { ...defaults.systemdPolicy, ...(parsed.systemdPolicy || {}) },
        portPools: Array.isArray(parsed.portPools) ? parsed.portPools : defaults.portPools,
        portLeases: Array.isArray(parsed.portLeases) ? parsed.portLeases : defaults.portLeases,
        plugins: parsed.plugins ? { ...defaults.plugins, ...parsed.plugins } : defaults.plugins,
        instances: parsed.instances || {},
        jobs: parsed.jobs || defaults.jobs,
        lastHeard: Array.isArray(parsed.lastHeard) ? parsed.lastHeard : defaults.lastHeard,
      };
    } catch {
      const defaults = createDefaultState();
      this.writeAtomic(defaults);
      return defaults;
    }
  }

  private writeAtomic(data: OverWatchPersistedState): void {
    this.ensureDir();
    const tmpFile = `${STATE_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpFile, STATE_FILE);
  }

  get(): OverWatchPersistedState {
    return this.state;
  }

  save(): void {
    this.writeAtomic(this.state);
  }

  replaceState(next: OverWatchPersistedState): void {
    this.state = next;
    this.writeAtomic(this.state);
  }
}

export const store = new StateStore();
export { DATA_DIR };
