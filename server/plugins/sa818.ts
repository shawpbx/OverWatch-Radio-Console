import { execFile } from 'child_process';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { PluginManifest, PluginRuntimeContext } from '../types.ts';

const execFileAsync = promisify(execFile);

export type Sa818Band = 'vhf' | 'uhf';
export type Sa818ConnectionType = 'usb-serial' | 'rpi-gpio-uart';
export type Sa818ToneType = 'none' | 'ctcss' | 'dcs';

export interface Sa818CtcssOption {
  code: string; // '0000'..'0038'
  hz: string;
}

// Official NiceRF SA818 / SA818S 38-tone CTCSS index table
export const SA818_CTCSS_TABLE: Sa818CtcssOption[] = [
  { code: '0000', hz: 'None' },
  { code: '0001', hz: '67.0' },
  { code: '0002', hz: '71.9' },
  { code: '0003', hz: '74.4' },
  { code: '0004', hz: '77.0' },
  { code: '0005', hz: '79.7' },
  { code: '0006', hz: '82.5' },
  { code: '0007', hz: '85.4' },
  { code: '0008', hz: '88.5' },
  { code: '0009', hz: '91.5' },
  { code: '0010', hz: '94.8' },
  { code: '0011', hz: '97.4' },
  { code: '0012', hz: '100.0' },
  { code: '0013', hz: '103.5' },
  { code: '0014', hz: '107.2' },
  { code: '0015', hz: '110.9' },
  { code: '0016', hz: '114.8' },
  { code: '0017', hz: '118.8' },
  { code: '0018', hz: '123.0' },
  { code: '0019', hz: '127.3' },
  { code: '0020', hz: '131.8' },
  { code: '0021', hz: '136.5' },
  { code: '0022', hz: '141.3' },
  { code: '0023', hz: '146.2' },
  { code: '0024', hz: '151.4' },
  { code: '0025', hz: '156.7' },
  { code: '0026', hz: '162.2' },
  { code: '0027', hz: '167.9' },
  { code: '0028', hz: '173.8' },
  { code: '0029', hz: '179.9' },
  { code: '0030', hz: '186.2' },
  { code: '0031', hz: '192.8' },
  { code: '0032', hz: '203.5' },
  { code: '0033', hz: '210.7' },
  { code: '0034', hz: '218.1' },
  { code: '0035', hz: '225.7' },
  { code: '0036', hz: '233.6' },
  { code: '0037', hz: '241.8' },
  { code: '0038', hz: '250.3' },
];

export const SA818_DCS_CODES: string[] = [
  '023', '025', '026', '031', '032', '036', '043', '047', '051', '053', '054', '065', '071',
  '072', '073', '074', '114', '115', '116', '122', '125', '131', '132', '134', '143', '145',
  '152', '155', '156', '162', '165', '172', '174', '205', '212', '223', '225', '226', '243',
  '244', '245', '246', '251', '252', '255', '261', '263', '265', '266', '271', '274', '306',
  '311', '315', '325', '331', '332', '343', '346', '351', '356', '364', '365', '371', '411',
  '412', '413', '423', '431', '432', '445', '446', '452', '454', '455', '462', '464', '465',
  '466', '503', '506', '516', '523', '526', '532', '546', '565', '606', '612', '624', '627',
  '631', '632', '654', '662', '664', '703', '712', '723', '731', '732', '734', '743', '754',
];

const VALID_CTCSS_CODES = new Set(SA818_CTCSS_TABLE.map((c) => c.code));
const VALID_DCS_CODES = new Set(SA818_DCS_CODES);

// Strict serial device allowlist (prevents path traversal or non-TTY device access)
const SERIAL_PORT_REGEX = /^\/dev\/(ttyUSB\d{1,2}|ttyACM\d{1,2}|ttyAMA\d{1,2}|ttyS\d{1,2}|serial\d{1,2})$/;

const KNOWN_USB_SERIAL_CHIPS: Record<string, string> = {
  '1a86:7523': 'WCH CH340/CH341 USB-Serial (SHARI Pi3U / Pi4U / PiZero)',
  '1a86:55d4': 'WCH CH9102 USB-Serial Bridge',
  '10c4:ea60': 'Silicon Labs CP210x USB-UART (SHARI / AllScan / SA818)',
  '10c4:ea70': 'Silicon Labs CP2105 Dual USB-UART',
  '0403:6001': 'FTDI FT232R USB-UART',
  '0403:6015': 'FTDI FT231X USB-UART',
  '067b:2303': 'Prolific PL2303 USB-Serial',
  '067b:23a3': 'Prolific PL2303GC USB-Serial',
};

export interface DetectedSerialPort {
  device: string;
  resolvedPath: string;
  kind: Sa818ConnectionType;
  label: string;
  chipHint: string;
  vidPid: string | null;
  manufacturer: string | null;
  product: string | null;
  byIdPath: string | null;
  accessible: boolean;
  warning: string | null;
  sa818Detected: boolean | null;
  firmwareVersion: string | null;
  probeDetail: string | null;
}

export interface SerialPortScanResult {
  ports: DetectedSerialPort[];
  platform: {
    isRaspberryPi: boolean;
    model: string | null;
    serialConsoleActive: boolean;
    uartHint: string;
  };
  scannedAt: string;
}

export interface Sa818RadioFilters {
  emphasis: boolean; // true = enable pre/de-emphasis (AT bit 0); false = bypass (AT bit 1)
  highpass: boolean; // true = enable high-pass filter (AT bit 0); false = bypass (AT bit 1)
  lowpass: boolean;  // true = enable low-pass filter (AT bit 0); false = bypass (AT bit 1)
}

export interface Sa818RadioProfile {
  id: string;
  name: string;
  linkedAslNode: string;
  connectionType: Sa818ConnectionType;
  serialPort: string;
  baudRate: number;
  band: Sa818Band;
  bandwidth: 0 | 1; // 0 = 12.5 kHz (Narrow), 1 = 25 kHz (Wide)
  txFrequency: string; // NNN.NNNN
  rxFrequency: string; // NNN.NNNN
  txToneType: Sa818ToneType;
  txTone: string; // '0000' or '0001'..'0038' or '023N'..'754I'
  rxToneType: Sa818ToneType;
  rxTone: string;
  squelch: number; // 0..8
  volume: number; // 1..8
  filters: Sa818RadioFilters;
  tailTone: boolean; // false = AT+SETTAIL=0 (eliminated), true = AT+SETTAIL=1
  notes: string;
  firmwareVersion: string | null;
  lastProgrammedAt: string | null;
  lastProgramStatus: 'never' | 'ok' | 'error';
  lastProgramOutput: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Sa818PluginConfig {
  radios: Sa818RadioProfile[];
}

export interface Sa818AtStepResult {
  command: string;
  response: string;
  ok: boolean;
}

export interface Sa818ProgramResult {
  ok: boolean;
  serialPort: string;
  firmwareVersion: string | null;
  steps: Sa818AtStepResult[];
  summary: string;
  ranAt: string;
}

// Self-contained Python 3 SA818 UART driver (uses pyserial if installed, else Linux stdlib termios)
// All parameters arrive exclusively via sys.argv — zero string interpolation.
const PYTHON_SA818_DRIVER = `
import json, os, select, sys, termios, time

def open_uart(port, baud):
    try:
        import serial  # type: ignore
        ser = serial.Serial(port=port, baudrate=baud, bytesize=8, parity='N', stopbits=1, timeout=1.2)
        return ('pyserial', ser)
    except ImportError:
        pass
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    attrs = termios.tcgetattr(fd)
    attrs[0] = 0
    attrs[1] = 0
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    attrs[3] = 0
    baud_const = getattr(termios, f'B{baud}', termios.B9600)
    attrs[4] = baud_const
    attrs[5] = baud_const
    attrs[6][termios.VMIN] = 0
    attrs[6][termios.VTIME] = 10
    termios.tcsetattr(fd, termios.TCSANOW, attrs)
    termios.tcflush(fd, termios.TCIOFLUSH)
    return ('termios', fd)

def close_uart(handle):
    kind, obj = handle
    try:
        if kind == 'pyserial':
            obj.close()
        else:
            os.close(obj)
    except Exception:
        pass

def send_at(handle, cmd, timeout=1.2):
    kind, obj = handle
    wire = (cmd + '\\r\\n').encode('ascii')
    if kind == 'pyserial':
        obj.reset_input_buffer()
        obj.write(wire)
        obj.flush()
        time.sleep(0.18)
        raw = obj.read_until(b'\\n', size=128)
        return raw.decode('ascii', errors='replace').strip()
    else:
        termios.tcflush(obj, termios.TCIFLUSH)
        os.write(obj, wire)
        deadline = time.time() + timeout
        buf = bytearray()
        while time.time() < deadline:
            r, _, _ = select.select([obj], [], [], max(0.05, deadline - time.time()))
            if not r:
                if buf:
                    break
                continue
            chunk = os.read(obj, 128)
            if not chunk:
                break
            buf.extend(chunk)
            if b'\\n' in buf:
                break
        return buf.decode('ascii', errors='replace').strip()

def main():
    if len(sys.argv) < 4:
        print(json.dumps({'ok': False, 'error': 'Invalid driver arguments'}))
        return
    mode = sys.argv[1]
    port = sys.argv[2]
    baud = int(sys.argv[3])
    commands = json.loads(sys.argv[4]) if len(sys.argv) > 4 else []

    try:
        handle = open_uart(port, baud)
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': f'Failed to open {port}: {exc}', 'steps': []}))
        return

    steps = []
    firmware = None
    try:
        # Wake up SA818 UART with up to 2 handshake attempts
        handshake_resp = ''
        for _ in range(2):
            handshake_resp = send_at(handle, 'AT+DMOCONNECT', timeout=1.0)
            if '+DMOCONNECT:0' in handshake_resp:
                break
            time.sleep(0.15)
        handshake_ok = '+DMOCONNECT:0' in handshake_resp
        steps.append({'command': 'AT+DMOCONNECT', 'response': handshake_resp or '(no response)', 'ok': handshake_ok})
        if not handshake_ok:
            print(json.dumps({'ok': False, 'error': 'SA818 did not respond with +DMOCONNECT:0 on ' + port, 'firmwareVersion': None, 'steps': steps}))
            return

        ver_resp = send_at(handle, 'AT+VERSION', timeout=1.0)
        if ver_resp:
            firmware = ver_resp.replace('+VERSION:', '').strip()
        steps.append({'command': 'AT+VERSION', 'response': ver_resp or '(no version string)', 'ok': bool(ver_resp)})

        if mode == 'probe':
            print(json.dumps({'ok': True, 'firmwareVersion': firmware, 'steps': steps}))
            return

        all_ok = True
        for entry in commands:
            cmd = entry['command']
            expect = entry.get('expect', ':0')
            optional = bool(entry.get('optional', False))
            resp = send_at(handle, cmd, timeout=1.5)
            step_ok = (expect in resp) if resp else False
            if not step_ok and not optional:
                all_ok = False
            steps.append({'command': cmd, 'response': resp or '(no response)', 'ok': step_ok or optional})

        print(json.dumps({'ok': all_ok, 'firmwareVersion': firmware, 'steps': steps}))
    finally:
        close_uart(handle)

if __name__ == '__main__':
    main()
`;

function safeReadText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf-8').replace(/\0/g, '').trim();
  } catch {
    return null;
  }
}

export function isValidSerialPortPath(device: string): boolean {
  return SERIAL_PORT_REGEX.test(device);
}

export function formatSa818Frequency(value: string | number): string | null {
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value).trim());
  if (!Number.isFinite(num)) return null;
  return num.toFixed(4);
}

export function validateFrequencyForBand(freqStr: string, band: Sa818Band): { ok: boolean; error?: string } {
  if (!/^\d{3}\.\d{4}$/.test(freqStr)) {
    return { ok: false, error: 'Frequency must be formatted as NNN.NNNN MHz (e.g. 446.0000 or 146.5200).' };
  }
  const freq = Number.parseFloat(freqStr);
  if (band === 'vhf') {
    if (freq < 134.0 || freq > 174.0) {
      return { ok: false, error: 'SA818-V VHF frequency must be between 134.0000 and 174.0000 MHz.' };
    }
  } else {
    if (freq < 400.0 || freq > 480.0) {
      return { ok: false, error: 'SA818-U UHF frequency must be between 400.0000 and 480.0000 MHz.' };
    }
  }
  // SA818 supports 12.5 kHz (and 6.25 kHz on newer SA818S) channel steps
  const khzSteps = Math.round(freq * 10000);
  if (khzSteps % 25 !== 0) {
    return { ok: false, error: 'Frequency must align to a valid 2.5 / 6.25 / 12.5 kHz synthesizer step.' };
  }
  return { ok: true };
}

export function normalizeSa818Tone(
  type: Sa818ToneType,
  rawTone: string
): { ok: boolean; normalized: string; error?: string } {
  const cleaned = String(rawTone || '').trim().toUpperCase();
  if (type === 'none') {
    return { ok: true, normalized: '0000' };
  }
  if (type === 'ctcss') {
    // Allow either 4-digit index ('0001'..'0038') or Hz string ('100.0')
    if (VALID_CTCSS_CODES.has(cleaned) && cleaned !== '0000') {
      return { ok: true, normalized: cleaned };
    }
    const byHz = SA818_CTCSS_TABLE.find((entry) => entry.hz === cleaned || Number.parseFloat(entry.hz) === Number.parseFloat(cleaned));
    if (byHz && byHz.code !== '0000') {
      return { ok: true, normalized: byHz.code };
    }
    return { ok: false, normalized: '0000', error: `Invalid SA818 CTCSS tone "${rawTone}". Select a standard PL tone (67.0–250.3 Hz).` };
  }
  // DCS: 3-digit code + N (Normal) or I (Inverted), e.g. 023N
  if (/^\d{3}[NI]$/.test(cleaned) && VALID_DCS_CODES.has(cleaned.slice(0, 3))) {
    return { ok: true, normalized: cleaned };
  }
  return { ok: false, normalized: '0000', error: `Invalid SA818 DCS code "${rawTone}". Expected format like 023N or 023I.` };
}

export function buildSa818AtCommands(radio: Sa818RadioProfile): {
  command: string;
  expect: string;
  optional?: boolean;
  description: string;
}[] {
  const txTone = radio.txToneType === 'none' ? '0000' : radio.txTone;
  const rxTone = radio.rxToneType === 'none' ? '0000' : radio.rxTone;
  // In NiceRF SA818 protocol: AT+SETFILTER=pre_de,highpass,lowpass where 0 = ENABLE filter, 1 = BYPASS filter
  const emphBit = radio.filters.emphasis ? 0 : 1;
  const highBit = radio.filters.highpass ? 0 : 1;
  const lowBit = radio.filters.lowpass ? 0 : 1;
  const tailBit = radio.tailTone ? 1 : 0;

  return [
    {
      command: `AT+DMOSETGROUP=${radio.bandwidth},${radio.txFrequency},${radio.rxFrequency},${txTone},${radio.squelch},${rxTone}`,
      expect: '+DMOSETGROUP:0',
      description: 'Program bandwidth, TX/RX frequencies, CTCSS/DCS tones, and squelch level',
    },
    {
      command: `AT+DMOSETVOLUME=${radio.volume}`,
      expect: '+DMOSETVOLUME:0',
      description: 'Set SA818 audio output volume (1–8)',
    },
    {
      command: `AT+SETFILTER=${emphBit},${highBit},${lowBit}`,
      expect: '+DMOSETFILTER:0',
      description: 'Configure pre/de-emphasis, high-pass, and low-pass audio filters (0=ON, 1=Bypass)',
    },
    {
      command: `AT+SETTAIL=${tailBit}`,
      expect: '+DMOSETTAIL:0',
      optional: true,
      description: 'Configure squelch tail tone elimination (0=Off, 1=On)',
    },
  ];
}

function readByIdSymlinks(): Map<string, string> {
  const map = new Map<string, string>();
  const byIdDir = '/dev/serial/by-id';
  try {
    if (!fs.existsSync(byIdDir)) return map;
    for (const entry of fs.readdirSync(byIdDir)) {
      const fullPath = path.join(byIdDir, entry);
      try {
        const real = fs.realpathSync(fullPath);
        map.set(real, fullPath);
      } catch {
        // ignore broken symlink
      }
    }
  } catch {
    // ignore
  }
  return map;
}

function inspectUsbSysfs(ttyName: string): {
  vidPid: string | null;
  manufacturer: string | null;
  product: string | null;
  chipHint: string;
} {
  let cur = path.join('/sys/class/tty', ttyName, 'device');
  try {
    cur = fs.realpathSync(cur);
  } catch {
    return { vidPid: null, manufacturer: null, product: null, chipHint: 'USB-Serial Adapter' };
  }

  for (let depth = 0; depth < 6; depth++) {
    const vid = safeReadText(path.join(cur, 'idVendor'));
    const pid = safeReadText(path.join(cur, 'idProduct'));
    if (vid && pid) {
      const vidPid = `${vid.toLowerCase()}:${pid.toLowerCase()}`;
      const manufacturer = safeReadText(path.join(cur, 'manufacturer'));
      const product = safeReadText(path.join(cur, 'product'));
      const chipHint = KNOWN_USB_SERIAL_CHIPS[vidPid] || product || 'USB-Serial Adapter';
      return { vidPid, manufacturer, product, chipHint };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return { vidPid: null, manufacturer: null, product: null, chipHint: 'USB-Serial Adapter' };
}

function canReadWriteDevice(devPath: string): boolean {
  try {
    fs.accessSync(devPath, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function detectHostPlatformInfo(): SerialPortScanResult['platform'] {
  const model = safeReadText('/proc/device-tree/model');
  const isRaspberryPi = Boolean(model && /raspberry pi/i.test(model));
  const cmdline = safeReadText('/proc/cmdline') || '';
  const serialConsoleActive = /\bconsole=(serial0|ttyAMA\d+|ttyS0)\b/.test(cmdline);

  let uartHint = 'Standard Linux x86_64/ARM64 host — use USB-Serial (/dev/ttyUSB0, /dev/ttyACM0) for SHARI USB or SA818 dongles.';
  if (isRaspberryPi) {
    uartHint = serialConsoleActive
      ? 'Raspberry Pi detected, but Linux serial console is currently bound to the GPIO UART. Disable serial login shell in raspi-config (keep UART hardware enabled) before programming a SHARI PiHat on /dev/serial0.'
      : 'Raspberry Pi detected — GPIO UART (/dev/serial0 / /dev/ttyAMA0) is available for SHARI PiHat modules, and USB-Serial (/dev/ttyUSB*) works for SHARI Pi3U/Pi4U/PiZero.';
  }

  return {
    isRaspberryPi,
    model,
    serialConsoleActive,
    uartHint,
  };
}

export async function probeSa818Port(
  serialPort: string,
  baudRate = 9600
): Promise<{
  ok: boolean;
  firmwareVersion: string | null;
  steps: Sa818AtStepResult[];
  detail: string;
}> {
  if (!isValidSerialPortPath(serialPort)) {
    return {
      ok: false,
      firmwareVersion: null,
      steps: [],
      detail: 'Invalid serial port path.',
    };
  }
  if (!fs.existsSync(serialPort)) {
    return {
      ok: false,
      firmwareVersion: null,
      steps: [],
      detail: `Device ${serialPort} does not exist on this host.`,
    };
  }
  if (!canReadWriteDevice(serialPort)) {
    return {
      ok: false,
      firmwareVersion: null,
      steps: [],
      detail: `Permission denied opening ${serialPort}. Ensure the overwatch service user is in the dialout group.`,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'python3',
      ['-c', PYTHON_SA818_DRIVER, 'probe', serialPort, String(baudRate), '[]'],
      { timeout: 6000, maxBuffer: 512 * 1024 }
    );
    const parsed = JSON.parse(stdout.trim() || '{}') as {
      ok?: boolean;
      error?: string;
      firmwareVersion?: string | null;
      steps?: Sa818AtStepResult[];
    };
    return {
      ok: Boolean(parsed.ok),
      firmwareVersion: parsed.firmwareVersion || null,
      steps: Array.isArray(parsed.steps) ? parsed.steps : [],
      detail: parsed.ok
        ? `SA818 responded on ${serialPort}${parsed.firmwareVersion ? ` (${parsed.firmwareVersion})` : ''}.`
        : parsed.error || `No SA818 response on ${serialPort}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SA818 probe failed.';
    return {
      ok: false,
      firmwareVersion: null,
      steps: [],
      detail: msg.slice(0, 260),
    };
  }
}

export async function programSa818Radio(radio: Sa818RadioProfile): Promise<Sa818ProgramResult> {
  const ranAt = new Date().toISOString();
  if (!isValidSerialPortPath(radio.serialPort)) {
    return {
      ok: false,
      serialPort: radio.serialPort,
      firmwareVersion: radio.firmwareVersion,
      steps: [],
      summary: `Invalid serial port path "${radio.serialPort}".`,
      ranAt,
    };
  }
  if (!fs.existsSync(radio.serialPort)) {
    return {
      ok: false,
      serialPort: radio.serialPort,
      firmwareVersion: radio.firmwareVersion,
      steps: [],
      summary: `Serial device ${radio.serialPort} is not connected on this host. Connect the SA818/SHARI radio and click Detect Serial Ports.`,
      ranAt,
    };
  }
  if (!canReadWriteDevice(radio.serialPort)) {
    return {
      ok: false,
      serialPort: radio.serialPort,
      firmwareVersion: radio.firmwareVersion,
      steps: [],
      summary: `Permission denied accessing ${radio.serialPort}. Add the overwatch user to the dialout group (sudo usermod -aG dialout overwatch) and restart overwatch-console.`,
      ranAt,
    };
  }

  const commandList = buildSa818AtCommands(radio).map((c) => ({
    command: c.command,
    expect: c.expect,
    optional: Boolean(c.optional),
  }));

  try {
    const { stdout } = await execFileAsync(
      'python3',
      ['-c', PYTHON_SA818_DRIVER, 'program', radio.serialPort, String(radio.baudRate || 9600), JSON.stringify(commandList)],
      { timeout: 12000, maxBuffer: 512 * 1024 }
    );
    const parsed = JSON.parse(stdout.trim() || '{}') as {
      ok?: boolean;
      error?: string;
      firmwareVersion?: string | null;
      steps?: Sa818AtStepResult[];
    };
    const ok = Boolean(parsed.ok);
    return {
      ok,
      serialPort: radio.serialPort,
      firmwareVersion: parsed.firmwareVersion || radio.firmwareVersion || null,
      steps: Array.isArray(parsed.steps) ? parsed.steps : [],
      summary: ok
        ? `Programmed ${radio.name} (${radio.txFrequency}/${radio.rxFrequency} MHz) on ${radio.serialPort}${parsed.firmwareVersion ? ` · Firmware ${parsed.firmwareVersion}` : ''}.`
        : parsed.error || `SA818 programming on ${radio.serialPort} reported an error.`,
      ranAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Programming command failed.';
    return {
      ok: false,
      serialPort: radio.serialPort,
      firmwareVersion: radio.firmwareVersion,
      steps: [],
      summary: `Failed to program ${radio.serialPort}: ${msg.slice(0, 240)}`,
      ranAt,
    };
  }
}

export async function scanSerialPorts(probe = false): Promise<SerialPortScanResult> {
  const platform = detectHostPlatformInfo();
  const byIdMap = readByIdSymlinks();
  const ports: DetectedSerialPort[] = [];
  const seenResolved = new Set<string>();

  // 1. Scan USB-Serial adapters (/dev/ttyUSB*, /dev/ttyACM*)
  try {
    const devEntries = fs.readdirSync('/dev').sort();
    for (const name of devEntries) {
      if (!/^(ttyUSB\d{1,2}|ttyACM\d{1,2})$/.test(name)) continue;
      const devPath = `/dev/${name}`;
      let resolvedPath = devPath;
      try {
        resolvedPath = fs.realpathSync(devPath);
      } catch {
        // keep devPath
      }
      const sysInfo = inspectUsbSysfs(name);
      const accessible = canReadWriteDevice(devPath);
      const entry: DetectedSerialPort = {
        device: devPath,
        resolvedPath,
        kind: 'usb-serial',
        label: `${name} · ${sysInfo.chipHint}`,
        chipHint: sysInfo.chipHint,
        vidPid: sysInfo.vidPid,
        manufacturer: sysInfo.manufacturer,
        product: sysInfo.product,
        byIdPath: byIdMap.get(resolvedPath) || null,
        accessible,
        warning: accessible ? null : 'Not writable by current user (verify dialout group membership).',
        sa818Detected: null,
        firmwareVersion: null,
        probeDetail: null,
      };
      seenResolved.add(resolvedPath);
      ports.push(entry);
    }
  } catch {
    // ignore /dev read errors
  }

  // 2. Scan Raspberry Pi GPIO UART (/dev/serial0, /dev/ttyAMA*, /dev/ttyS0)
  const gpioCandidates: { dev: string; desc: string }[] = [
    { dev: '/dev/serial0', desc: 'Raspberry Pi Primary GPIO UART (Pins 8/10 · SHARI PiHat)' },
    { dev: '/dev/ttyAMA0', desc: 'Raspberry Pi PL011 Hardware UART (GPIO 14/15)' },
    { dev: '/dev/ttyAMA10', desc: 'Raspberry Pi 5 Debug/GPIO UART' },
    { dev: '/dev/ttyS0', desc: 'Mini-UART / Onboard Serial Port 0' },
  ];

  for (const cand of gpioCandidates) {
    if (!fs.existsSync(cand.dev)) continue;
    // Skip generic /dev/ttyS0 on non-Raspberry Pi hosts if it has no real hardware UART driver
    if (cand.dev === '/dev/ttyS0' && !platform.isRaspberryPi) {
      const ttyDriver = safeReadText('/sys/class/tty/ttyS0/device/uevent');
      if (!ttyDriver) continue;
    }

    let resolvedPath = cand.dev;
    try {
      resolvedPath = fs.realpathSync(cand.dev);
    } catch {
      // keep cand.dev
    }

    // If /dev/serial0 already pointed to /dev/ttyAMA0 or /dev/ttyS0, avoid duplicate entry
    if (cand.dev !== '/dev/serial0' && seenResolved.has(resolvedPath)) {
      continue;
    }
    seenResolved.add(resolvedPath);

    const accessible = canReadWriteDevice(cand.dev);
    let warning: string | null = null;
    if (platform.serialConsoleActive && (cand.dev === '/dev/serial0' || resolvedPath === '/dev/ttyAMA0' || resolvedPath === '/dev/ttyS0')) {
      warning = 'Linux serial console is active on this UART (disable serial login shell in raspi-config before programming SHARI PiHat).';
    } else if (!accessible) {
      warning = 'Not writable by current user (add overwatch user to dialout group).';
    }

    ports.push({
      device: cand.dev,
      resolvedPath,
      kind: 'rpi-gpio-uart',
      label:
        cand.dev === '/dev/serial0' && resolvedPath !== cand.dev
          ? `/dev/serial0 → ${path.basename(resolvedPath)} · ${cand.desc}`
          : `${cand.dev} · ${cand.desc}`,
      chipHint: cand.desc,
      vidPid: null,
      manufacturer: platform.isRaspberryPi ? 'Raspberry Pi Foundation' : 'Host UART',
      product: platform.model || 'Onboard GPIO UART',
      byIdPath: null,
      accessible,
      warning,
      sa818Detected: null,
      firmwareVersion: null,
      probeDetail: null,
    });
  }

  // Optional live SA818 AT+DMOCONNECT probe across accessible detected ports
  if (probe) {
    for (const port of ports) {
      if (!port.accessible) {
        port.sa818Detected = false;
        port.probeDetail = port.warning || 'Port is not accessible.';
        continue;
      }
      const res = await probeSa818Port(port.device, 9600);
      port.sa818Detected = res.ok;
      port.firmwareVersion = res.firmwareVersion;
      port.probeDetail = res.detail;
    }
  }

  return {
    ports,
    platform,
    scannedAt: new Date().toISOString(),
  };
}

function getDefaultConfig(): Sa818PluginConfig {
  return {
    radios: [],
  };
}

function sanitizeFilters(input: unknown): Sa818RadioFilters {
  const obj = (input && typeof input === 'object' ? input : {}) as Partial<Sa818RadioFilters>;
  return {
    emphasis: obj.emphasis !== undefined ? Boolean(obj.emphasis) : true,
    highpass: obj.highpass !== undefined ? Boolean(obj.highpass) : true,
    lowpass: obj.lowpass !== undefined ? Boolean(obj.lowpass) : true,
  };
}

function getPluginConfig(ctx: PluginRuntimeContext): Sa818PluginConfig {
  const raw = ctx.getConfig() as Partial<Sa818PluginConfig>;
  if (!Array.isArray(raw.radios)) {
    return getDefaultConfig();
  }
  return {
    radios: raw.radios,
  };
}

function validateAndBuildRadioProfile(
  body: Record<string, unknown>,
  existing?: Sa818RadioProfile
): { ok: true; radio: Sa818RadioProfile } | { ok: false; error: string } {
  const name = String(body.name || '').trim().slice(0, 64);
  if (!name) {
    return { ok: false, error: 'Radio name / label is required (e.g. "SHARI PiHat UHF Simplex").' };
  }

  const linkedAslNode = String(body.linkedAslNode ?? '').trim();
  if (linkedAslNode && !/^\d{4,7}$/.test(linkedAslNode)) {
    return { ok: false, error: 'Linked ASL3 Node must be blank or a valid 4–7 digit node number.' };
  }

  const connectionType: Sa818ConnectionType =
    body.connectionType === 'rpi-gpio-uart' ? 'rpi-gpio-uart' : 'usb-serial';

  const serialPort = String(body.serialPort || '').trim();
  if (!isValidSerialPortPath(serialPort)) {
    return {
      ok: false,
      error: 'Serial port must be a valid Linux TTY device (/dev/ttyUSB*, /dev/ttyACM*, /dev/serial0, /dev/ttyAMA*, or /dev/ttyS*).',
    };
  }

  const band: Sa818Band = body.band === 'vhf' ? 'vhf' : 'uhf';
  const bandwidth: 0 | 1 = Number(body.bandwidth) === 0 ? 0 : 1;

  const txFrequency = formatSa818Frequency(String(body.txFrequency || ''));
  const rxFrequency = formatSa818Frequency(String(body.rxFrequency || ''));
  if (!txFrequency || !rxFrequency) {
    return { ok: false, error: 'Valid numeric TX and RX frequencies are required.' };
  }
  const txCheck = validateFrequencyForBand(txFrequency, band);
  if (!txCheck.ok) return { ok: false, error: `TX Frequency: ${txCheck.error}` };
  const rxCheck = validateFrequencyForBand(rxFrequency, band);
  if (!rxCheck.ok) return { ok: false, error: `RX Frequency: ${rxCheck.error}` };

  const txToneType: Sa818ToneType =
    body.txToneType === 'ctcss' || body.txToneType === 'dcs' ? body.txToneType : 'none';
  const rxToneType: Sa818ToneType =
    body.rxToneType === 'ctcss' || body.rxToneType === 'dcs' ? body.rxToneType : 'none';

  const txToneCheck = normalizeSa818Tone(txToneType, String(body.txTone || '0000'));
  if (!txToneCheck.ok) return { ok: false, error: `TX Tone: ${txToneCheck.error}` };
  const rxToneCheck = normalizeSa818Tone(rxToneType, String(body.rxTone || '0000'));
  if (!rxToneCheck.ok) return { ok: false, error: `RX Tone: ${rxToneCheck.error}` };

  const squelch = Number.parseInt(String(body.squelch ?? 4), 10);
  if (!Number.isInteger(squelch) || squelch < 0 || squelch > 8) {
    return { ok: false, error: 'Squelch must be an integer between 0 (open) and 8.' };
  }

  const volume = Number.parseInt(String(body.volume ?? 4), 10);
  if (!Number.isInteger(volume) || volume < 1 || volume > 8) {
    return { ok: false, error: 'Volume must be an integer between 1 and 8.' };
  }

  const filters = sanitizeFilters(body.filters);
  const tailTone = Boolean(body.tailTone);
  const notes = String(body.notes ?? '').trim().slice(0, 200);
  const now = new Date().toISOString();

  return {
    ok: true,
    radio: {
      id: existing?.id || `sa818-${crypto.randomBytes(4).toString('hex')}`,
      name,
      linkedAslNode,
      connectionType,
      serialPort,
      baudRate: 9600,
      band,
      bandwidth,
      txFrequency,
      rxFrequency,
      txToneType,
      txTone: txToneCheck.normalized,
      rxToneType,
      rxTone: rxToneCheck.normalized,
      squelch,
      volume,
      filters,
      tailTone,
      notes,
      firmwareVersion: existing?.firmwareVersion || null,
      lastProgrammedAt: existing?.lastProgrammedAt || null,
      lastProgramStatus: existing?.lastProgramStatus || 'never',
      lastProgramOutput: existing?.lastProgramOutput || null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    },
  };
}

export const sa818Plugin: PluginManifest = {
  id: 'sa818',
  name: 'SA818 Radio Configurator',
  version: '1.0.0',
  description:
    'Optional AllStarLink 3 add-on for detecting and programming NiceRF SA818 / SHARI VHF & UHF transceiver modules over USB-Serial or Raspberry Pi GPIO UART.',
  category: 'Repeater Core',
  targetOs: 'Debian 13 (Trixie) · x86_64 / Raspberry Pi ARM64',
  dependencies: ['allstarlink3'],
  requiredBinaries: ['python3'],
  allowMissingBinariesOnInstall: true,
  ports: [],
  systemdUnits: [],
  uiComponent: 'Sa818Panel',

  onInstall(ctx) {
    const cfg = getPluginConfig(ctx);
    ctx.setConfig({ radios: cfg.radios });
  },

  onEnable(ctx) {
    const cfg = getPluginConfig(ctx);
    ctx.setConfig({ radios: cfg.radios });
    ctx.appendJournal(
      'overwatch-sa818',
      'INFO',
      `SA818 Radio Configurator enabled (${cfg.radios.length} configured radio profile${cfg.radios.length === 1 ? '' : 's'}).`
    );
  },

  exportState(ctx) {
    const cfg = getPluginConfig(ctx);
    return { radios: cfg.radios };
  },

  importState(ctx, data) {
    if (Array.isArray(data.radios)) {
      ctx.setConfig({ radios: data.radios });
    }
  },

  routerFactory(ctx) {
    const router = express.Router();

    // GET /api/plugins/sa818/status
    router.get('/status', async (_req, res) => {
      const cfg = getPluginConfig(ctx);
      const scan = await scanSerialPorts(false);
      res.json({
        pluginId: ctx.pluginId,
        radios: cfg.radios,
        serialScan: scan,
        ctcssTable: SA818_CTCSS_TABLE,
        dcsCodes: SA818_DCS_CODES,
      });
    });

    // POST /api/plugins/sa818/detect-ports { probe?: boolean }
    router.post('/detect-ports', async (req, res) => {
      const probe = Boolean(req.body?.probe);
      const scan = await scanSerialPorts(probe);
      ctx.appendJournal(
        'overwatch-sa818',
        'INFO',
        `Serial port scan (${probe ? 'with SA818 AT probe' : 'enumeration only'}) found ${scan.ports.length} candidate port(s).`
      );
      res.json(scan);
    });

    // POST /api/plugins/sa818/probe { serialPort: string }
    router.post('/probe', async (req, res) => {
      const serialPort = String(req.body?.serialPort || '').trim();
      if (!isValidSerialPortPath(serialPort)) {
        res.status(400).json({ error: 'Invalid serial port path.' });
        return;
      }
      const result = await probeSa818Port(serialPort, 9600);
      res.json(result);
    });

    // POST /api/plugins/sa818/radios — create a configured SA818 radio
    router.post('/radios', (req, res) => {
      const built = validateAndBuildRadioProfile((req.body || {}) as Record<string, unknown>);
      if (!built.ok) {
        res.status(400).json({ error: built.error });
        return;
      }
      const cfg = getPluginConfig(ctx);
      const radios = [built.radio, ...cfg.radios];
      ctx.setConfig({ radios });
      ctx.emitEvent('radios:updated', { count: radios.length });
      res.status(201).json({
        radio: built.radio,
        atCommands: buildSa818AtCommands(built.radio),
        radios,
      });
    });

    // PUT /api/plugins/sa818/radios/:id — update a configured SA818 radio
    router.put('/radios/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      const idx = cfg.radios.findIndex((r) => r.id === id);
      if (idx === -1) {
        res.status(404).json({ error: `SA818 radio "${id}" not found.` });
        return;
      }
      const built = validateAndBuildRadioProfile((req.body || {}) as Record<string, unknown>, cfg.radios[idx]);
      if (!built.ok) {
        res.status(400).json({ error: built.error });
        return;
      }
      const radios = [...cfg.radios];
      radios[idx] = built.radio;
      ctx.setConfig({ radios });
      ctx.emitEvent('radios:updated', { count: radios.length });
      res.json({
        radio: built.radio,
        atCommands: buildSa818AtCommands(built.radio),
        radios,
      });
    });

    // DELETE /api/plugins/sa818/radios/:id
    router.delete('/radios/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      const next = cfg.radios.filter((r) => r.id !== id);
      if (next.length === cfg.radios.length) {
        res.status(404).json({ error: `SA818 radio "${id}" not found.` });
        return;
      }
      ctx.setConfig({ radios: next });
      ctx.emitEvent('radios:updated', { count: next.length });
      res.json({ ok: true, radios: next });
    });

    // POST /api/plugins/sa818/radios/:id/program — write configuration to hardware via UART
    router.post('/radios/:id/program', async (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      const idx = cfg.radios.findIndex((r) => r.id === id);
      if (idx === -1) {
        res.status(404).json({ error: `SA818 radio "${id}" not found.` });
        return;
      }
      const target = cfg.radios[idx];
      const result = await programSa818Radio(target);
      const updatedRadio: Sa818RadioProfile = {
        ...target,
        firmwareVersion: result.firmwareVersion || target.firmwareVersion,
        lastProgrammedAt: result.ranAt,
        lastProgramStatus: result.ok ? 'ok' : 'error',
        lastProgramOutput: result.summary,
        updatedAt: result.ranAt,
      };
      const radios = [...cfg.radios];
      radios[idx] = updatedRadio;
      ctx.setConfig({ radios });
      ctx.appendJournal(
        'overwatch-sa818',
        result.ok ? 'INFO' : 'ERROR',
        result.summary
      );
      ctx.emitEvent('radio:programmed', { id: target.id, ok: result.ok });
      res.json({
        result,
        radio: updatedRadio,
        radios,
      });
    });

    return router;
  },
};
