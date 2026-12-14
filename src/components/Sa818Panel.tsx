import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Copy,
  Cpu,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Send,
  Trash2,
  Usb,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';

type Sa818Band = 'vhf' | 'uhf';
type Sa818ConnectionType = 'usb-serial' | 'rpi-gpio-uart';
type Sa818ToneType = 'none' | 'ctcss' | 'dcs';

interface Sa818CtcssOption {
  code: string;
  hz: string;
}

interface DetectedSerialPort {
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

interface SerialPortScanResult {
  ports: DetectedSerialPort[];
  platform: {
    isRaspberryPi: boolean;
    model: string | null;
    serialConsoleActive: boolean;
    uartHint: string;
  };
  scannedAt: string;
}

interface Sa818RadioFilters {
  emphasis: boolean;
  highpass: boolean;
  lowpass: boolean;
}

interface Sa818RadioProfile {
  id: string;
  name: string;
  linkedAslNode: string;
  connectionType: Sa818ConnectionType;
  serialPort: string;
  baudRate: number;
  band: Sa818Band;
  bandwidth: 0 | 1;
  txFrequency: string;
  rxFrequency: string;
  txToneType: Sa818ToneType;
  txTone: string;
  rxToneType: Sa818ToneType;
  rxTone: string;
  squelch: number;
  volume: number;
  filters: Sa818RadioFilters;
  tailTone: boolean;
  notes: string;
  firmwareVersion: string | null;
  lastProgrammedAt: string | null;
  lastProgramStatus: 'never' | 'ok' | 'error';
  lastProgramOutput: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Sa818StatusPayload {
  pluginId: string;
  radios: Sa818RadioProfile[];
  serialScan: SerialPortScanResult;
  ctcssTable: Sa818CtcssOption[];
  dcsCodes: string[];
}

interface Sa818AtStepResult {
  command: string;
  response: string;
  ok: boolean;
}

interface Sa818ProgramResult {
  ok: boolean;
  serialPort: string;
  firmwareVersion: string | null;
  steps: Sa818AtStepResult[];
  summary: string;
  ranAt: string;
}

interface Sa818Draft {
  id: string | null;
  name: string;
  linkedAslNode: string;
  connectionType: Sa818ConnectionType;
  serialPort: string;
  band: Sa818Band;
  bandwidth: 0 | 1;
  txFrequency: string;
  rxFrequency: string;
  txToneType: Sa818ToneType;
  txTone: string;
  rxToneType: Sa818ToneType;
  rxTone: string;
  squelch: number;
  volume: number;
  filters: Sa818RadioFilters;
  tailTone: boolean;
  notes: string;
}

interface Sa818PanelProps {
  aslNodes?: { nodeNumber: string; label: string }[];
  embeddedInAsl?: boolean;
  onNavigateAsl?: () => void;
  onRefreshCore: () => Promise<void>;
}

function createEmptyDraft(defaultPort = '/dev/ttyUSB0', defaultKind: Sa818ConnectionType = 'usb-serial'): Sa818Draft {
  return {
    id: null,
    name: '',
    linkedAslNode: '',
    connectionType: defaultKind,
    serialPort: defaultPort,
    band: 'uhf',
    bandwidth: 1,
    txFrequency: '446.0000',
    rxFrequency: '446.0000',
    txToneType: 'ctcss',
    txTone: '0012', // 100.0 Hz
    rxToneType: 'ctcss',
    rxTone: '0012',
    squelch: 4,
    volume: 4,
    filters: {
      emphasis: true,
      highpass: true,
      lowpass: true,
    },
    tailTone: false,
    notes: '',
  };
}

function profileToDraft(radio: Sa818RadioProfile): Sa818Draft {
  return {
    id: radio.id,
    name: radio.name,
    linkedAslNode: radio.linkedAslNode,
    connectionType: radio.connectionType,
    serialPort: radio.serialPort,
    band: radio.band,
    bandwidth: radio.bandwidth,
    txFrequency: radio.txFrequency,
    rxFrequency: radio.rxFrequency,
    txToneType: radio.txToneType,
    txTone: radio.txTone,
    rxToneType: radio.rxToneType,
    rxTone: radio.rxTone,
    squelch: radio.squelch,
    volume: radio.volume,
    filters: { ...radio.filters },
    tailTone: radio.tailTone,
    notes: radio.notes,
  };
}

function formatToneDisplay(
  type: Sa818ToneType,
  code: string,
  ctcssTable: Sa818CtcssOption[]
): string {
  if (type === 'none' || code === '0000') return 'CSQ (None)';
  if (type === 'ctcss') {
    const found = ctcssTable.find((c) => c.code === code);
    return found ? `PL ${found.hz} Hz` : `CTCSS ${code}`;
  }
  return `DCS ${code}`;
}

export const Sa818Panel: React.FC<Sa818PanelProps> = ({
  aslNodes = [],
  embeddedInAsl = false,
  onNavigateAsl,
  onRefreshCore,
}) => {
  const [data, setData] = useState<Sa818StatusPayload | null>(null);
  const [draft, setDraft] = useState<Sa818Draft>(() => createEmptyDraft());
  const [isCreating, setIsCreating] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastProgramResult, setLastProgramResult] = useState<Sa818ProgramResult | null>(null);
  const [probeBanner, setProbeBanner] = useState<{ ok: boolean; detail: string; steps: Sa818AtStepResult[] } | null>(
    null
  );
  const [copiedAt, setCopiedAt] = useState(false);

  const loadStatus = useCallback(async (selectFirstIfEmpty = false) => {
    try {
      const payload = await apiRequest<Sa818StatusPayload>('/api/plugins/sa818/status');
      setData(payload);
      if (selectFirstIfEmpty) {
        if (payload.radios.length > 0) {
          setDraft(profileToDraft(payload.radios[0]));
          setIsCreating(false);
        } else {
          const firstPort = payload.serialScan.ports[0];
          setDraft(
            createEmptyDraft(
              firstPort?.device || (payload.serialScan.platform.isRaspberryPi ? '/dev/serial0' : '/dev/ttyUSB0'),
              firstPort?.kind || (payload.serialScan.platform.isRaspberryPi ? 'rpi-gpio-uart' : 'usb-serial')
            )
          );
          setIsCreating(true);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load SA818 Radio Configurator state.');
    }
  }, []);

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  const handleDetectPorts = async (probe: boolean) => {
    setBusy(probe ? 'detect-probe' : 'detect');
    setError(null);
    setNotice(null);
    try {
      const scan = await apiRequest<SerialPortScanResult>('/api/plugins/sa818/detect-ports', {
        method: 'POST',
        body: { probe },
      });
      setData((prev) => (prev ? { ...prev, serialScan: scan } : prev));
      const responding = scan.ports.filter((p) => p.sa818Detected === true);
      if (probe) {
        setNotice(
          responding.length > 0
            ? `Detected ${responding.length} responding SA818 radio${responding.length === 1 ? '' : 's'} out of ${scan.ports.length} serial port${scan.ports.length === 1 ? '' : 's'}.`
            : `Scanned ${scan.ports.length} serial port${scan.ports.length === 1 ? '' : 's'} — no live SA818 responded to AT+DMOCONNECT.`
        );
      } else {
        setNotice(
          `Serial scan completed: found ${scan.ports.length} candidate USB-Serial / GPIO UART port${scan.ports.length === 1 ? '' : 's'}.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Serial port detection failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleProbeSinglePort = async (serialPort: string) => {
    setBusy(`probe:${serialPort}`);
    setError(null);
    setProbeBanner(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        firmwareVersion: string | null;
        steps: Sa818AtStepResult[];
        detail: string;
      }>('/api/plugins/sa818/probe', {
        method: 'POST',
        body: { serialPort },
      });
      setProbeBanner({ ok: res.ok, detail: res.detail, steps: res.steps });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          serialScan: {
            ...prev.serialScan,
            ports: prev.serialScan.ports.map((p) =>
              p.device === serialPort
                ? {
                    ...p,
                    sa818Detected: res.ok,
                    firmwareVersion: res.firmwareVersion,
                    probeDetail: res.detail,
                  }
                : p
            ),
          },
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to probe ${serialPort}.`);
    } finally {
      setBusy(null);
    }
  };

  const handleSelectDetectedPort = (port: DetectedSerialPort) => {
    setDraft((prev) => ({
      ...prev,
      serialPort: port.device,
      connectionType: port.kind,
    }));
    setNotice(`Selected ${port.device} (${port.kind === 'rpi-gpio-uart' ? 'Raspberry Pi GPIO UART' : 'USB-Serial'}) in the editor.`);
  };

  const handleStartNewRadio = () => {
    const firstPort = data?.serialScan.ports[0];
    setDraft(
      createEmptyDraft(
        firstPort?.device || (data?.serialScan.platform.isRaspberryPi ? '/dev/serial0' : '/dev/ttyUSB0'),
        firstPort?.kind || (data?.serialScan.platform.isRaspberryPi ? 'rpi-gpio-uart' : 'usb-serial')
      )
    );
    setIsCreating(true);
    setLastProgramResult(null);
    setError(null);
    setNotice(null);
  };

  const handleSelectRadio = (radio: Sa818RadioProfile) => {
    setDraft(profileToDraft(radio));
    setIsCreating(false);
    setLastProgramResult(null);
    setError(null);
    setNotice(null);
  };

  const applyQuickPreset = (preset: 'shari-uhf' | 'shari-vhf' | 'pihat-gpio') => {
    if (preset === 'shari-uhf') {
      setDraft((prev) => ({
        ...prev,
        name: prev.name || 'SHARI UHF Simplex Node',
        band: 'uhf',
        bandwidth: 1,
        txFrequency: '446.0000',
        rxFrequency: '446.0000',
        txToneType: 'ctcss',
        txTone: '0012',
        rxToneType: 'ctcss',
        rxTone: '0012',
        squelch: 4,
        volume: 4,
        filters: { emphasis: true, highpass: true, lowpass: true },
        tailTone: false,
      }));
    } else if (preset === 'shari-vhf') {
      setDraft((prev) => ({
        ...prev,
        name: prev.name || 'SHARI VHF Simplex Node',
        band: 'vhf',
        bandwidth: 1,
        txFrequency: '146.5200',
        rxFrequency: '146.5200',
        txToneType: 'ctcss',
        txTone: '0012',
        rxToneType: 'ctcss',
        rxTone: '0012',
        squelch: 4,
        volume: 4,
        filters: { emphasis: true, highpass: true, lowpass: true },
        tailTone: false,
      }));
    } else {
      setDraft((prev) => ({
        ...prev,
        name: prev.name || 'SHARI PiHat GPIO UART',
        connectionType: 'rpi-gpio-uart',
        serialPort: '/dev/serial0',
      }));
    }
  };

  const applyRxOffset = (deltaMhz: number) => {
    const tx = Number.parseFloat(draft.txFrequency);
    if (!Number.isFinite(tx)) return;
    setDraft((prev) => ({
      ...prev,
      rxFrequency: (tx + deltaMhz).toFixed(4),
    }));
  };

  const saveRadioInternal = async (): Promise<Sa818RadioProfile | null> => {
    const payload = {
      name: draft.name,
      linkedAslNode: draft.linkedAslNode,
      connectionType: draft.connectionType,
      serialPort: draft.serialPort,
      band: draft.band,
      bandwidth: draft.bandwidth,
      txFrequency: draft.txFrequency,
      rxFrequency: draft.rxFrequency,
      txToneType: draft.txToneType,
      txTone: draft.txToneType === 'none' ? '0000' : draft.txTone,
      rxToneType: draft.rxToneType,
      rxTone: draft.rxToneType === 'none' ? '0000' : draft.rxTone,
      squelch: draft.squelch,
      volume: draft.volume,
      filters: draft.filters,
      tailTone: draft.tailTone,
      notes: draft.notes,
    };

    if (isCreating || !draft.id) {
      const created = await apiRequest<{ radio: Sa818RadioProfile; radios: Sa818RadioProfile[] }>(
        '/api/plugins/sa818/radios',
        {
          method: 'POST',
          body: payload,
        }
      );
      setData((prev) => (prev ? { ...prev, radios: created.radios } : prev));
      setDraft(profileToDraft(created.radio));
      setIsCreating(false);
      await onRefreshCore();
      return created.radio;
    } else {
      const updated = await apiRequest<{ radio: Sa818RadioProfile; radios: Sa818RadioProfile[] }>(
        `/api/plugins/sa818/radios/${encodeURIComponent(draft.id)}`,
        {
          method: 'PUT',
          body: payload,
        }
      );
      setData((prev) => (prev ? { ...prev, radios: updated.radios } : prev));
      setDraft(profileToDraft(updated.radio));
      await onRefreshCore();
      return updated.radio;
    }
  };

  const handleSaveRadio = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const saved = await saveRadioInternal();
      if (saved) {
        setNotice(`Saved SA818 radio "${saved.name}" (${saved.txFrequency}/${saved.rxFrequency} MHz on ${saved.serialPort}).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save SA818 radio.');
    } finally {
      setBusy(null);
    }
  };

  const handleProgramRadio = async (radioId?: string) => {
    setBusy(`program:${radioId || 'current'}`);
    setError(null);
    setNotice(null);
    setLastProgramResult(null);
    try {
      let targetId = radioId;
      if (!targetId) {
        const saved = await saveRadioInternal();
        if (!saved) return;
        targetId = saved.id;
      }
      const res = await apiRequest<{
        result: Sa818ProgramResult;
        radio: Sa818RadioProfile;
        radios: Sa818RadioProfile[];
      }>(`/api/plugins/sa818/radios/${encodeURIComponent(targetId)}/program`, {
        method: 'POST',
      });
      setData((prev) => (prev ? { ...prev, radios: res.radios } : prev));
      if (!radioId || draft.id === targetId) {
        setDraft(profileToDraft(res.radio));
      }
      setLastProgramResult(res.result);
      if (res.result.ok) {
        setNotice(res.result.summary);
      } else {
        setError(res.result.summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SA818 programming request failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteRadio = async (radio: Sa818RadioProfile) => {
    setBusy(`delete:${radio.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; radios: Sa818RadioProfile[] }>(
        `/api/plugins/sa818/radios/${encodeURIComponent(radio.id)}`,
        { method: 'DELETE' }
      );
      setData((prev) => (prev ? { ...prev, radios: res.radios } : prev));
      if (draft.id === radio.id) {
        if (res.radios.length > 0) {
          setDraft(profileToDraft(res.radios[0]));
          setIsCreating(false);
        } else {
          handleStartNewRadio();
        }
      }
      await onRefreshCore();
      setNotice(`Removed SA818 radio "${radio.name}" from configured list.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete radio.');
    } finally {
      setBusy(null);
    }
  };

  const atPreviewLines = useMemo(() => {
    const txNum = Number.parseFloat(draft.txFrequency);
    const rxNum = Number.parseFloat(draft.rxFrequency);
    const txF = Number.isFinite(txNum) ? txNum.toFixed(4) : draft.txFrequency;
    const rxF = Number.isFinite(rxNum) ? rxNum.toFixed(4) : draft.rxFrequency;
    const txT = draft.txToneType === 'none' ? '0000' : draft.txTone || '0000';
    const rxT = draft.rxToneType === 'none' ? '0000' : draft.rxTone || '0000';
    const emphBit = draft.filters.emphasis ? 0 : 1;
    const highBit = draft.filters.highpass ? 0 : 1;
    const lowBit = draft.filters.lowpass ? 0 : 1;
    const tailBit = draft.tailTone ? 1 : 0;

    return [
      'AT+DMOCONNECT',
      'AT+VERSION',
      `AT+DMOSETGROUP=${draft.bandwidth},${txF},${rxF},${txT},${draft.squelch},${rxT}`,
      `AT+DMOSETVOLUME=${draft.volume}`,
      `AT+SETFILTER=${emphBit},${highBit},${lowBit}`,
      `AT+SETTAIL=${tailBit}`,
    ];
  }, [draft]);

  const handleCopyAtScript = () => {
    void navigator.clipboard.writeText(atPreviewLines.join('\n'));
    setCopiedAt(true);
    setTimeout(() => setCopiedAt(false), 1800);
  };

  if (!data) {
    return (
      <div className="p-6 text-xs font-mono text-slate-500">
        Loading SA818 Radio Configurator &amp; scanning serial interfaces...
      </div>
    );
  }

  const ctcssTable = data.ctcssTable;
  const dcsCodes = data.dcsCodes;
  const detectedPorts = data.serialScan.ports;
  const standardPortChoices =
    draft.connectionType === 'rpi-gpio-uart'
      ? ['/dev/serial0', '/dev/ttyAMA0', '/dev/ttyAMA10', '/dev/ttyS0']
      : ['/dev/ttyUSB0', '/dev/ttyUSB1', '/dev/ttyACM0', '/dev/ttyACM1'];

  const allPortOptions = Array.from(
    new Set([
      ...detectedPorts.map((p) => p.device),
      ...standardPortChoices,
      ...(draft.serialPort ? [draft.serialPort] : []),
    ])
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      {!embeddedInAsl ? (
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-[#8B98A9] mb-1">
              <button
                type="button"
                onClick={onNavigateAsl}
                className="hover:text-amber-500 transition-colors cursor-pointer"
              >
                AllStarLink 3 (ASL3)
              </button>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="text-slate-700 dark:text-slate-300 font-medium">SA818 Radio Configurator</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
              SA818 Radio Configurator
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
              Plugin #2 · NiceRF SA818 / SHARI VHF &amp; UHF Programming · {data.radios.length} Configured Radio
              {data.radios.length !== 1 ? 's' : ''} · 9600 baud 8N1 UART
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleDetectPorts(false)}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'detect' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Detect Serial Ports</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleDetectPorts(true)}
              className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'detect-probe' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
              <span>Detect &amp; Probe SA818</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">
            Plugin #2 · SA818 / SHARI VHF &amp; UHF Programming · {data.radios.length} Configured Radio
            {data.radios.length !== 1 ? 's' : ''} · USB-Serial &amp; Raspberry Pi GPIO UART
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleDetectPorts(false)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'detect' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Detect Serial Ports</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleDetectPorts(true)}
              className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'detect-probe' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
              <span>Detect &amp; Probe SA818</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400">
          {notice}
        </div>
      )}

      {/* SECTION 1: SERIAL PORT DETECTOR (USB-SERIAL & RASPBERRY PI GPIO UART) */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Detected Serial Ports (USB-Serial &amp; Raspberry Pi GPIO UART)
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
              {data.serialScan.platform.uartHint}
            </p>
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-[#7B8899] whitespace-nowrap shrink-0">
            {data.serialScan.platform.isRaspberryPi && data.serialScan.platform.model
              ? data.serialScan.platform.model
              : 'Linux Host UART Scanner'}
            {' · '}
            {detectedPorts.length} port{detectedPorts.length !== 1 ? 's' : ''}
          </div>
        </div>

        {data.serialScan.platform.serialConsoleActive && (
          <div className="px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/25 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Raspberry Pi serial login console is active on GPIO UART. Run <span className="font-mono">sudo raspi-config</span> → Interface Options → Serial Port → disable login shell, keep serial hardware enabled, then reboot.
            </span>
          </div>
        )}

        {detectedPorts.length === 0 ? (
          <div className="p-5 text-xs text-slate-500 dark:text-[#8B98A9] space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">
              No USB-Serial adapters (/dev/ttyUSB*, /dev/ttyACM*) or Raspberry Pi GPIO UART (/dev/serial0, /dev/ttyAMA0) ports detected right now.
            </div>
            <div>
              Plug in a SHARI Pi3U/Pi4U/PiZero USB adapter or enable GPIO UART on Raspberry Pi (SHARI PiHat), then click{' '}
              <span className="font-medium text-slate-700 dark:text-slate-200">Detect Serial Ports</span>. You can still configure and save SA818 radio profiles below ahead of time.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1E2736] text-[11px] text-slate-500 dark:text-[#7B8899]">
                  <th className="py-2.5 px-5 font-medium">Device</th>
                  <th className="py-2.5 px-3 font-medium">Interface</th>
                  <th className="py-2.5 px-3 font-medium">Hardware / Chip</th>
                  <th className="py-2.5 px-3 font-medium">SA818 Handshake</th>
                  <th className="py-2.5 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {detectedPorts.map((port) => {
                  const isProbing = busy === `probe:${port.device}`;
                  const isSelectedInForm = draft.serialPort === port.device;
                  return (
                    <tr
                      key={port.device}
                      className={isSelectedInForm ? 'bg-amber-500/5' : 'hover:bg-slate-50 dark:hover:bg-[#141B27]'}
                    >
                      <td className="py-2.5 px-5 font-mono text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap">
                        <div className="font-semibold">{port.device}</div>
                        {port.resolvedPath !== port.device && (
                          <div className="text-[11px] text-slate-500 dark:text-[#7B8899]">
                            → {port.resolvedPath}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                          {port.kind === 'rpi-gpio-uart' ? (
                            <Cpu className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          ) : (
                            <Usb className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                          )}
                          <span>{port.kind === 'rpi-gpio-uart' ? 'RPi GPIO UART' : 'USB-Serial'}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-[#9AA7B8]">
                        <div>{port.chipHint}</div>
                        <div className="text-[11px] font-mono text-slate-400 dark:text-[#667489]">
                          {port.vidPid ? `VID:PID ${port.vidPid}` : port.manufacturer || 'Host UART'}
                          {port.warning ? ` · ${port.warning}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                        {port.sa818Detected === true ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{port.firmwareVersion || 'SA818 Ready'}</span>
                          </span>
                        ) : port.sa818Detected === false ? (
                          <span className="inline-flex items-center gap-1.5 text-rose-500" title={port.probeDetail || ''}>
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>No SA818 Reply</span>
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-[#667489]">Not probed</span>
                        )}
                      </td>
                      <td className="py-2.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy !== null || !port.accessible}
                            onClick={() => handleProbeSinglePort(port.device)}
                            className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#1A2332] disabled:opacity-40 text-slate-700 dark:text-slate-200 rounded whitespace-nowrap cursor-pointer"
                          >
                            {isProbing ? 'Probing...' : 'Probe AT'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectDetectedPort(port)}
                            className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap cursor-pointer ${
                              isSelectedInForm
                                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                                : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                            }`}
                          >
                            {isSelectedInForm ? 'Selected' : 'Use Port'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {probeBanner && (
          <div
            className={`px-5 py-3 border-t border-slate-200 dark:border-[#1E2736] text-xs space-y-1 ${
              probeBanner.ok
                ? 'bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
                : 'bg-rose-500/5 text-rose-600 dark:text-rose-400'
            }`}
          >
            <div className="font-medium">{probeBanner.detail}</div>
            {probeBanner.steps.length > 0 && (
              <div className="font-mono text-[11px] text-slate-500 dark:text-[#8B98A9]">
                {probeBanner.steps.map((s, idx) => (
                  <span key={idx} className="mr-4">
                    {s.command} → {s.response}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* SECTION 2: 2-COLUMN WORKSPACE — CONFIGURED RADIOS LIST + SA818 CONFIGURATION EDITOR */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Column: Configured SA818 Radios List */}
        <section className="xl:col-span-4 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Configured Radios ({data.radios.length})
            </h2>
            <button
              type="button"
              onClick={handleStartNewRadio}
              className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Radio</span>
            </button>
          </div>

          {data.radios.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <Radio className="w-7 h-7 text-slate-400 dark:text-[#556275] mx-auto" />
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                No SA818 radios configured yet
              </div>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
                Use the configuration editor to add your SHARI or SA818 VHF/UHF module and save it to your station list.
              </p>
              <button
                type="button"
                onClick={handleStartNewRadio}
                className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
              >
                Configure First SA818 Radio
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
              {data.radios.map((radio) => {
                const selected = !isCreating && draft.id === radio.id;
                const isProgramming = busy === `program:${radio.id}`;
                return (
                  <div
                    key={radio.id}
                    onClick={() => handleSelectRadio(radio)}
                    className={`px-4 py-3.5 cursor-pointer transition-colors space-y-2 ${
                      selected
                        ? 'bg-amber-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-[#141B27]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
                          {radio.name}
                        </div>
                        <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-[#9AA7B8] mt-0.5">
                          TX {radio.txFrequency} · RX {radio.rxFrequency} MHz
                        </div>
                      </div>
                      <span className="text-[11px] font-mono font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                        {radio.band.toUpperCase()}
                      </span>
                    </div>

                    <div className="text-[11px] font-mono text-slate-500 dark:text-[#7B8899] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{radio.serialPort}</span>
                      <span aria-hidden="true">·</span>
                      <span>{radio.connectionType === 'rpi-gpio-uart' ? 'GPIO UART' : 'USB-Serial'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatToneDisplay(radio.txToneType, radio.txTone, ctcssTable)}</span>
                      {radio.linkedAslNode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-cyan-600 dark:text-cyan-400">ASL #{radio.linkedAslNode}</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span
                        className={`text-[11px] font-mono ${
                          radio.lastProgramStatus === 'ok'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : radio.lastProgramStatus === 'error'
                            ? 'text-rose-500'
                            : 'text-slate-400 dark:text-[#667489]'
                        }`}
                      >
                        {radio.lastProgramStatus === 'ok'
                          ? `Programmed${radio.firmwareVersion ? ` · ${radio.firmwareVersion}` : ''}`
                          : radio.lastProgramStatus === 'error'
                          ? 'Last program failed'
                          : 'Saved (not yet programmed)'}
                      </span>

                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => handleProgramRadio(radio.id)}
                          className="px-2 py-1 text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 disabled:opacity-40 rounded whitespace-nowrap cursor-pointer"
                        >
                          {isProgramming ? 'Flashing...' : 'Program'}
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => handleDeleteRadio(radio)}
                          aria-label={`Delete ${radio.name}`}
                          className="p-1 text-slate-400 hover:text-rose-500 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Column: SA818 Radio Configuration & AT Programmer */}
        <form
          onSubmit={handleSaveRadio}
          className="xl:col-span-8 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                {isCreating ? 'Configure New SA818 Radio' : `Edit Radio: ${draft.name}`}
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                Configure RF frequencies, CTCSS/DCS tones, squelch, volume, audio filters, and UART port.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => applyQuickPreset('shari-uhf')}
                className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-[#243044] hover:border-amber-500/50 text-slate-600 dark:text-slate-300 rounded whitespace-nowrap cursor-pointer"
              >
                SHARI UHF
              </button>
              <button
                type="button"
                onClick={() => applyQuickPreset('shari-vhf')}
                className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-[#243044] hover:border-amber-500/50 text-slate-600 dark:text-slate-300 rounded whitespace-nowrap cursor-pointer"
              >
                SHARI VHF
              </button>
              <button
                type="button"
                onClick={() => applyQuickPreset('pihat-gpio')}
                className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-[#243044] hover:border-amber-500/50 text-slate-600 dark:text-slate-300 rounded whitespace-nowrap cursor-pointer"
              >
                PiHat /dev/serial0
              </button>
            </div>
          </div>

          <div className="p-5 space-y-6">
            {/* Row 1: Identity & Serial Connection */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Radio Name / Label
                </label>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={draft.name}
                  onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. SHARI PiHat UHF Simplex"
                  className="w-full h-9 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Linked AllStarLink 3 Node (Optional)
                </label>
                <select
                  value={draft.linkedAslNode}
                  onChange={(e) => setDraft((p) => ({ ...p, linkedAslNode: e.target.value }))}
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                >
                  <option value="">Unassigned / Standalone SA818</option>
                  {aslNodes.map((n) => (
                    <option key={n.nodeNumber} value={n.nodeNumber}>
                      Node {n.nodeNumber} — {n.label}
                    </option>
                  ))}
                  {draft.linkedAslNode && !aslNodes.some((n) => n.nodeNumber === draft.linkedAslNode) && (
                    <option value={draft.linkedAslNode}>Node {draft.linkedAslNode}</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Serial Interface Type
                </label>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#243044] rounded-md">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        connectionType: 'usb-serial',
                        serialPort: p.serialPort.startsWith('/dev/ttyUSB') || p.serialPort.startsWith('/dev/ttyACM')
                          ? p.serialPort
                          : '/dev/ttyUSB0',
                      }))
                    }
                    className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      draft.connectionType === 'usb-serial'
                        ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                        : 'text-slate-500 dark:text-[#8B98A9]'
                    }`}
                  >
                    USB-Serial
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        connectionType: 'rpi-gpio-uart',
                        serialPort:
                          p.serialPort === '/dev/serial0' || p.serialPort.startsWith('/dev/ttyAMA') || p.serialPort.startsWith('/dev/ttyS')
                            ? p.serialPort
                            : '/dev/serial0',
                      }))
                    }
                    className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      draft.connectionType === 'rpi-gpio-uart'
                        ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                        : 'text-slate-500 dark:text-[#8B98A9]'
                    }`}
                  >
                    RPi GPIO UART
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Serial Port Device (9600-8N1)
                </label>
                <div className="flex gap-2">
                  <select
                    value={draft.serialPort}
                    onChange={(e) => setDraft((p) => ({ ...p, serialPort: e.target.value }))}
                    className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  >
                    {allPortOptions.map((dev) => {
                      const found = detectedPorts.find((p) => p.device === dev);
                      return (
                        <option key={dev} value={dev}>
                          {dev}
                          {found ? ` (${found.kind === 'rpi-gpio-uart' ? 'GPIO' : 'USB'} · Detected)` : ''}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleProbeSinglePort(draft.serialPort)}
                    className="h-9 px-3 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-40 text-slate-700 dark:text-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    {busy === `probe:${draft.serialPort}` ? 'Testing...' : 'Test'}
                  </button>
                </div>
              </div>
            </div>

            {/* Row 2: RF Band, Bandwidth & Frequencies */}
            <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    SA818 RF Module Band
                  </label>
                  <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#243044] rounded-md">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          band: 'uhf',
                          txFrequency: Number.parseFloat(p.txFrequency) < 400 ? '446.0000' : p.txFrequency,
                          rxFrequency: Number.parseFloat(p.rxFrequency) < 400 ? '446.0000' : p.rxFrequency,
                        }))
                      }
                      className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        draft.band === 'uhf'
                          ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                          : 'text-slate-500 dark:text-[#8B98A9]'
                      }`}
                    >
                      UHF (400–480 MHz)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          band: 'vhf',
                          txFrequency: Number.parseFloat(p.txFrequency) > 174 ? '146.5200' : p.txFrequency,
                          rxFrequency: Number.parseFloat(p.rxFrequency) > 174 ? '146.5200' : p.rxFrequency,
                        }))
                      }
                      className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        draft.band === 'vhf'
                          ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                          : 'text-slate-500 dark:text-[#8B98A9]'
                      }`}
                    >
                      VHF (134–174 MHz)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Channel Bandwidth
                  </label>
                  <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#243044] rounded-md">
                    <button
                      type="button"
                      onClick={() => setDraft((p) => ({ ...p, bandwidth: 1 }))}
                      className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        draft.bandwidth === 1
                          ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                          : 'text-slate-500 dark:text-[#8B98A9]'
                      }`}
                    >
                      Wide (25 kHz · Amateur)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((p) => ({ ...p, bandwidth: 0 }))}
                      className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        draft.bandwidth === 0
                          ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                          : 'text-slate-500 dark:text-[#8B98A9]'
                      }`}
                    >
                      Narrow (12.5 kHz)
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    TX Frequency (MHz)
                  </label>
                  <input
                    type="text"
                    required
                    value={draft.txFrequency}
                    onChange={(e) => setDraft((p) => ({ ...p, txFrequency: e.target.value }))}
                    placeholder={draft.band === 'uhf' ? '446.0000' : '146.5200'}
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      RX Frequency (MHz)
                    </label>
                    <div className="flex items-center gap-2 text-[11px] font-mono">
                      <button
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, rxFrequency: p.txFrequency }))}
                        className="text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        Simplex
                      </button>
                      <button
                        type="button"
                        onClick={() => applyRxOffset(draft.band === 'uhf' ? -5.0 : -0.6)}
                        className="text-slate-500 hover:text-amber-500 cursor-pointer"
                      >
                        {draft.band === 'uhf' ? '-5.0' : '-0.6'}
                      </button>
                      <button
                        type="button"
                        onClick={() => applyRxOffset(draft.band === 'uhf' ? 5.0 : 0.6)}
                        className="text-slate-500 hover:text-amber-500 cursor-pointer"
                      >
                        {draft.band === 'uhf' ? '+5.0' : '+0.6'}
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    required
                    value={draft.rxFrequency}
                    onChange={(e) => setDraft((p) => ({ ...p, rxFrequency: e.target.value }))}
                    placeholder={draft.band === 'uhf' ? '446.0000' : '146.5200'}
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  />
                </div>
              </div>
            </div>

            {/* Row 3: CTCSS / DCS Tones */}
            <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  TX Sub-Audio Tone (CTCSS / DCS)
                </label>
                <div className="flex gap-2">
                  <select
                    value={draft.txToneType}
                    onChange={(e) => {
                      const nextType = e.target.value as Sa818ToneType;
                      setDraft((p) => ({
                        ...p,
                        txToneType: nextType,
                        txTone: nextType === 'none' ? '0000' : nextType === 'ctcss' ? '0012' : '023N',
                      }));
                    }}
                    className="w-28 h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  >
                    <option value="none">None</option>
                    <option value="ctcss">CTCSS</option>
                    <option value="dcs">DCS</option>
                  </select>

                  {draft.txToneType === 'ctcss' && (
                    <select
                      value={draft.txTone}
                      onChange={(e) => setDraft((p) => ({ ...p, txTone: e.target.value }))}
                      className="flex-1 h-9 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                    >
                      {ctcssTable
                        .filter((c) => c.code !== '0000')
                        .map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.hz} Hz ({c.code})
                          </option>
                        ))}
                    </select>
                  )}

                  {draft.txToneType === 'dcs' && (
                    <select
                      value={draft.txTone}
                      onChange={(e) => setDraft((p) => ({ ...p, txTone: e.target.value }))}
                      className="flex-1 h-9 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                    >
                      {dcsCodes.flatMap((code) => [
                        <option key={`${code}N`} value={`${code}N`}>
                          {code}N (Normal)
                        </option>,
                        <option key={`${code}I`} value={`${code}I`}>
                          {code}I (Inverted)
                        </option>,
                      ])}
                    </select>
                  )}

                  {draft.txToneType === 'none' && (
                    <div className="flex-1 h-9 px-3 flex items-center text-xs font-mono text-slate-400 bg-slate-100/60 dark:bg-[#090C11]/60 border border-slate-200 dark:border-[#1E2736] rounded-md">
                      0000 (Carrier Squelch)
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    RX Sub-Audio Tone (CTCSS / DCS)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({ ...p, rxToneType: p.txToneType, rxTone: p.txTone }))
                    }
                    className="text-[11px] font-mono text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Match RX = TX
                  </button>
                </div>
                <div className="flex gap-2">
                  <select
                    value={draft.rxToneType}
                    onChange={(e) => {
                      const nextType = e.target.value as Sa818ToneType;
                      setDraft((p) => ({
                        ...p,
                        rxToneType: nextType,
                        rxTone: nextType === 'none' ? '0000' : nextType === 'ctcss' ? '0012' : '023N',
                      }));
                    }}
                    className="w-28 h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  >
                    <option value="none">None</option>
                    <option value="ctcss">CTCSS</option>
                    <option value="dcs">DCS</option>
                  </select>

                  {draft.rxToneType === 'ctcss' && (
                    <select
                      value={draft.rxTone}
                      onChange={(e) => setDraft((p) => ({ ...p, rxTone: e.target.value }))}
                      className="flex-1 h-9 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                    >
                      {ctcssTable
                        .filter((c) => c.code !== '0000')
                        .map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.hz} Hz ({c.code})
                          </option>
                        ))}
                    </select>
                  )}

                  {draft.rxToneType === 'dcs' && (
                    <select
                      value={draft.rxTone}
                      onChange={(e) => setDraft((p) => ({ ...p, rxTone: e.target.value }))}
                      className="flex-1 h-9 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                    >
                      {dcsCodes.flatMap((code) => [
                        <option key={`${code}N`} value={`${code}N`}>
                          {code}N (Normal)
                        </option>,
                        <option key={`${code}I`} value={`${code}I`}>
                          {code}I (Inverted)
                        </option>,
                      ])}
                    </select>
                  )}

                  {draft.rxToneType === 'none' && (
                    <div className="flex-1 h-9 px-3 flex items-center text-xs font-mono text-slate-400 bg-slate-100/60 dark:bg-[#090C11]/60 border border-slate-200 dark:border-[#1E2736] rounded-md">
                      0000 (Carrier Squelch)
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Row 4: Squelch, Volume, Audio Filters & Tail */}
            <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <label className="font-medium text-slate-700 dark:text-slate-300">Squelch Level (0–8)</label>
                    <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400 font-semibold">
                      {draft.squelch} {draft.squelch === 0 ? '(Open)' : ''}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={8}
                    step={1}
                    value={draft.squelch}
                    onChange={(e) => setDraft((p) => ({ ...p, squelch: Number(e.target.value) }))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <label className="font-medium text-slate-700 dark:text-slate-300">Audio Volume (1–8)</label>
                    <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400 font-semibold">
                      {draft.volume}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={8}
                    step={1}
                    value={draft.volume}
                    onChange={(e) => setDraft((p) => ({ ...p, volume: Number(e.target.value) }))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  SA818 Audio Filters &amp; Squelch Tail (Recommended ON for SHARI SimpleUSB)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                  <label className="flex items-center gap-2 p-2.5 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.filters.emphasis}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, filters: { ...p.filters, emphasis: e.target.checked } }))
                      }
                      className="accent-amber-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200">Pre/De-Emphasis</span>
                  </label>
                  <label className="flex items-center gap-2 p-2.5 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.filters.highpass}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, filters: { ...p.filters, highpass: e.target.checked } }))
                      }
                      className="accent-amber-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200">High-Pass Filter</span>
                  </label>
                  <label className="flex items-center gap-2 p-2.5 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.filters.lowpass}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, filters: { ...p.filters, lowpass: e.target.checked } }))
                      }
                      className="accent-amber-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200">Low-Pass Filter</span>
                  </label>
                  <label className="flex items-center gap-2 p-2.5 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.tailTone}
                      onChange={(e) => setDraft((p) => ({ ...p, tailTone: e.target.checked }))}
                      className="accent-amber-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200">Tail Tone (STE)</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={draft.notes}
                  onChange={(e) => setDraft((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="e.g. SHARI PiHat v1.4 on Raspberry Pi 4, rubber duck antenna, attic rack"
                  className="w-full h-9 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                />
              </div>
            </div>

            {/* Live AT Command Preview */}
            <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Generated SA818 AT Programming Sequence ({draft.serialPort} @ 9600-8N1)
                </span>
                <button
                  type="button"
                  onClick={handleCopyAtScript}
                  className="text-xs font-medium text-slate-500 hover:text-amber-500 flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedAt ? 'Copied' : 'Copy AT Commands'}</span>
                </button>
              </div>
              <pre className="bg-[#090C11] text-cyan-300 font-mono text-xs p-3.5 rounded-md overflow-x-auto leading-relaxed">
                {atPreviewLines.join('\n')}
              </pre>
            </div>

            {/* Programming Step Results */}
            {lastProgramResult && (
              <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] space-y-2">
                <div className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  UART Programming Transcript ({lastProgramResult.serialPort})
                </div>
                <div className="bg-[#090C11] rounded-md p-3.5 font-mono text-xs space-y-1.5 overflow-x-auto">
                  {lastProgramResult.steps.length === 0 ? (
                    <div className="text-rose-400">{lastProgramResult.summary}</div>
                  ) : (
                    lastProgramResult.steps.map((step, i) => (
                      <div key={i} className="flex items-center justify-between gap-4">
                        <span className="text-slate-300">{step.command}</span>
                        <span className={step.ok ? 'text-emerald-400' : 'text-rose-400'}>
                          {step.response}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Footer Actions */}
            <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="submit"
                disabled={busy !== null}
                className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 text-slate-800 dark:text-slate-100 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>{isCreating ? 'Save Radio to List' : 'Save Changes'}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => handleProgramRadio()}
                className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {busy === 'program:current' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Save &amp; Program SA818</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
