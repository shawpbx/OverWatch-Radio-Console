import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Lightbulb,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sliders,
  Square,
  Usb,
  Volume2,
  Waves,
} from 'lucide-react';
import { apiRequest, getCsrfToken } from '../api';

type CarrierFromMode = 'no' | 'usb' | 'usbinvert' | 'vox';
type CtcssFromMode = 'no' | 'usb' | 'usbinvert';
type PresetKey = 'cm108' | 'shari' | 'allscan-uci';

interface SimpleUsbTuneParams {
  rxmixerset: number;
  txmixaset: number;
  txmixbset: number;
  carrierfrom: CarrierFromMode;
  ctcssfrom: CtcssFromMode;
  invertptt: 0 | 1;
  rxboost: 0 | 1;
  plfilter: 0 | 1;
  preemphasis: 0 | 1;
  deemphasis: 0 | 1;
  echomode: 0 | 1;
}

interface SimpleUsbDeviceInfo {
  device: string;
  nodeNumber: string | null;
  label: string;
  devstr: string;
  source: 'asterisk-live' | 'simpleusb-conf' | 'asl3-config';
}

interface SimpleUsbTelemetryFrame {
  type: 'telemetry';
  device: string;
  devstr: string;
  mode: 'live-asterisk' | 'config-standby';
  cos: 'asserted' | 'idle';
  ctcss: 'detected' | 'idle';
  ptt: 'keyed' | 'idle';
  rxLevelPercent: number;
  rxPeakPercent: number;
  rxEstimatedKhz: number;
  rxRawDisplay: string;
  hardwareError?: string | null;
  txToneActive: boolean;
  txToneRemainingSec: number | null;
  txToneMaxSec: number;
  txToneExpiresAt: string | null;
  timestamp: string;
}

interface SimpleUsbTunePresetDef extends SimpleUsbTuneParams {
  id: PresetKey;
  label: string;
  notes: string;
}

interface SimpleUsbTuneStatusPayload {
  pluginId: string;
  asteriskLive: boolean;
  moduleLoaded?: boolean;
  hardwareError?: string | null;
  devices: SimpleUsbDeviceInfo[];
  activeDevice: string;
  activeDeviceInfo: SimpleUsbDeviceInfo;
  saved: SimpleUsbTuneParams;
  live: SimpleUsbTuneParams;
  hasUnsavedChanges: boolean;
  presets: Record<PresetKey, SimpleUsbTunePresetDef>;
  telemetry: SimpleUsbTelemetryFrame;
}

interface SimpleUsbTunePanelProps {
  embeddedInAsl?: boolean;
  onNavigateAsl?: () => void;
  onRefreshCore: () => Promise<void>;
}

type ConfirmModalState =
  | null
  | { kind: 'preset'; preset: SimpleUsbTunePresetDef }
  | { kind: 'flash'; device: string; devstr: string }
  | { kind: 'revert'; device: string };

function formatCountdown(sec: number | null): string {
  if (sec === null || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function sendKeepaliveUnkey(reason: string): void {
  try {
    const token = getCsrfToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['X-CSRF-Token'] = token;
    void fetch('/api/plugins/simpleusb-tune/unkey', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers,
      body: JSON.stringify({ reason }),
    });
  } catch {
    // ignore unload errors
  }
}

export const SimpleUsbTunePanel: React.FC<SimpleUsbTunePanelProps> = ({
  embeddedInAsl = false,
  onNavigateAsl,
  onRefreshCore,
}) => {
  const [status, setStatus] = useState<SimpleUsbTuneStatusPayload | null>(null);
  const [liveParams, setLiveParams] = useState<SimpleUsbTuneParams | null>(null);
  const [savedParams, setSavedParams] = useState<SimpleUsbTuneParams | null>(null);
  const [telemetry, setTelemetry] = useState<SimpleUsbTelemetryFrame | null>(null);
  const [meterRunning, setMeterRunning] = useState<boolean>(true);
  const [streamTransport, setStreamTransport] = useState<'paused' | 'connecting' | 'websocket' | 'polling'>('connecting');
  const [selectedPreset, setSelectedPreset] = useState<PresetKey>('shari');
  const [txTimeoutSec, setTxTimeoutSec] = useState<number>(60);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastCliOutput, setLastCliOutput] = useState<string | null>(null);

  const txActiveRef = useRef(false);
  const sliderTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    txActiveRef.current = Boolean(telemetry?.txToneActive);
  }, [telemetry?.txToneActive]);

  const loadStatus = useCallback(async () => {
    try {
      const payload = await apiRequest<SimpleUsbTuneStatusPayload>('/api/plugins/simpleusb-tune/status');
      setStatus(payload);
      setLiveParams(payload.live);
      setSavedParams(payload.saved);
      setTelemetry(payload.telemetry);
      setTxTimeoutSec(payload.telemetry.txToneMaxSec || 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load SimpleUSB Tune status.');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Real-time WebSocket stream with automatic 200ms polling fallback, ONLY while this tab is mounted & meterRunning is true
  useEffect(() => {
    if (!meterRunning) {
      setStreamTransport('paused');
      void apiRequest('/api/plugins/simpleusb-tune/meter/stop', { method: 'POST' }).catch(() => undefined);
      return;
    }

    let closedByUnmount = false;
    let ws: WebSocket | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollInFlight = false;
    setStreamTransport('connecting');

    const startPollingFallback = () => {
      if (closedByUnmount || pollTimer) return;
      setStreamTransport('polling');
      pollTimer = setInterval(async () => {
        if (closedByUnmount || pollInFlight) return;
        pollInFlight = true;
        try {
          const frame = await apiRequest<SimpleUsbTelemetryFrame>('/api/plugins/simpleusb-tune/telemetry');
          if (!closedByUnmount) {
            setTelemetry(frame);
          }
        } catch {
          // transient poll failure
        } finally {
          pollInFlight = false;
        }
      }, 200);
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/plugins/simpleusb-tune`;
      ws = new WebSocket(wsUrl);

      const fallbackTimeout = setTimeout(() => {
        if (!closedByUnmount && ws && ws.readyState !== WebSocket.OPEN) {
          startPollingFallback();
        }
      }, 1500);

      ws.onopen = () => {
        clearTimeout(fallbackTimeout);
        if (closedByUnmount) {
          ws?.close();
          return;
        }
        stopPolling();
        setStreamTransport('websocket');
      };

      ws.onmessage = (evt) => {
        if (closedByUnmount) return;
        try {
          const frame = JSON.parse(String(evt.data)) as SimpleUsbTelemetryFrame;
          if (frame && frame.type === 'telemetry') {
            setTelemetry(frame);
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onerror = () => {
        clearTimeout(fallbackTimeout);
        if (!closedByUnmount) {
          startPollingFallback();
        }
      };

      ws.onclose = () => {
        clearTimeout(fallbackTimeout);
        if (!closedByUnmount) {
          startPollingFallback();
        }
      };
    } catch {
      startPollingFallback();
    }

    // Browser window close / tab hide TX safety interlock
    const handleUnload = () => {
      if (txActiveRef.current) {
        sendKeepaliveUnkey('Browser tab/window closed while Transmit Test Tone was active');
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };

    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);

    return () => {
      closedByUnmount = true;
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      stopPolling();
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [meterRunning]);

  // Separate unmount-only TX safety interlock & PTY meter cleanup (does not fire when simply pausing/starting the RX meter)
  useEffect(() => {
    return () => {
      for (const timer of Object.values(sliderTimersRef.current)) {
        clearTimeout(timer);
      }
      sliderTimersRef.current = {};
      void apiRequest('/api/plugins/simpleusb-tune/meter/stop', { method: 'POST' }).catch(() => undefined);
      if (txActiveRef.current) {
        sendKeepaliveUnkey('Navigated away from SimpleUSB Tune panel');
      }
    };
  }, []);

  const handleResetPeak = async () => {
    try {
      const frame = await apiRequest<SimpleUsbTelemetryFrame>('/api/plugins/simpleusb-tune/reset-peak', {
        method: 'POST',
      });
      setTelemetry(frame);
    } catch {
      setTelemetry((prev) => (prev ? { ...prev, rxPeakPercent: 0 } : prev));
    }
  };

  const pushLiveParam = async (key: keyof SimpleUsbTuneParams, value: number | string) => {
    setError(null);
    try {
      const res = await apiRequest<{
        live: SimpleUsbTuneParams;
        saved: SimpleUsbTuneParams;
        hasUnsavedChanges: boolean;
        commandOutput: string;
      }>('/api/plugins/simpleusb-tune/param', {
        method: 'POST',
        body: { key, value },
      });
      setLiveParams(res.live);
      setSavedParams(res.saved);
      setStatus((prev) =>
        prev ? { ...prev, live: res.live, saved: res.saved, hasUnsavedChanges: res.hasUnsavedChanges } : prev
      );
      setLastCliOutput(res.commandOutput);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to update ${key}.`);
    }
  };

  const handleSliderChange = (key: 'rxmixerset' | 'txmixaset' | 'txmixbset', raw: number) => {
    const clamped = Math.max(0, Math.min(999, Math.round(Number.isFinite(raw) ? raw : 0)));
    setLiveParams((prev) => (prev ? { ...prev, [key]: clamped } : prev));
    if (sliderTimersRef.current[key]) {
      clearTimeout(sliderTimersRef.current[key]);
    }
    sliderTimersRef.current[key] = setTimeout(() => {
      void pushLiveParam(key, clamped);
    }, 90);
  };

  const handleDropdownChange = <K extends keyof SimpleUsbTuneParams>(key: K, value: SimpleUsbTuneParams[K]) => {
    setLiveParams((prev) => (prev ? { ...prev, [key]: value } : prev));
    void pushLiveParam(key, value);
  };

  const handleSwitchDevice = async (device: string) => {
    setBusy('switch-device');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        activeDevice: string;
        deviceInfo: SimpleUsbDeviceInfo;
        asteriskOutput: string;
        unkeyedPrevious: boolean;
        live: SimpleUsbTuneParams;
        saved: SimpleUsbTuneParams;
        hasUnsavedChanges: boolean;
        telemetry: SimpleUsbTelemetryFrame;
      }>('/api/plugins/simpleusb-tune/active-device', {
        method: 'POST',
        body: { device },
      });
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              activeDevice: res.activeDevice,
              activeDeviceInfo: res.deviceInfo,
              live: res.live,
              saved: res.saved,
              hasUnsavedChanges: res.hasUnsavedChanges,
              telemetry: res.telemetry,
            }
          : prev
      );
      setLiveParams(res.live);
      setSavedParams(res.saved);
      setTelemetry(res.telemetry);
      setLastCliOutput(res.asteriskOutput);
      setNotice(
        `Switched active SimpleUSB device to [${res.activeDevice}]${res.unkeyedPrevious ? ' (auto-unkeyed previous transmitter for safety)' : ''}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch active device.');
    } finally {
      setBusy(null);
    }
  };

  const handleToggleTxTone = async (enabled: boolean) => {
    setBusy('tx-tone');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        txToneActive: boolean;
        txToneMaxSec: number;
        txToneExpiresAt: string | null;
        summary: string;
      }>('/api/plugins/simpleusb-tune/tx-tone', {
        method: 'POST',
        body: { enabled, maxDurationSec: txTimeoutSec },
      });
      setTelemetry((prev) =>
        prev
          ? {
              ...prev,
              txToneActive: res.txToneActive,
              ptt: res.txToneActive ? 'keyed' : 'idle',
              txToneMaxSec: res.txToneMaxSec,
              txToneRemainingSec: res.txToneActive ? res.txToneMaxSec : null,
              txToneExpiresAt: res.txToneExpiresAt,
            }
          : prev
      );
      setLastCliOutput(res.summary);
      setNotice(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle Transmit Test Tone.');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmPreset = async (presetId: PresetKey) => {
    setConfirmModal(null);
    setBusy('preset');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        preset: SimpleUsbTunePresetDef;
        live: SimpleUsbTuneParams;
        saved: SimpleUsbTuneParams;
        hasUnsavedChanges: boolean;
      }>('/api/plugins/simpleusb-tune/preset', {
        method: 'POST',
        body: { preset: presetId },
      });
      setLiveParams(res.live);
      setSavedParams(res.saved);
      setStatus((prev) =>
        prev ? { ...prev, live: res.live, saved: res.saved, hasUnsavedChanges: res.hasUnsavedChanges } : prev
      );
      setNotice(
        `Loaded "${res.preset.label}" baseline into live tuning controls. Click "Save Settings" to write changes to /etc/asterisk/simpleusb.conf.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load preset.');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmFlash = async () => {
    setConfirmModal(null);
    setBusy('flash');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; output: string }>('/api/plugins/simpleusb-tune/flash', {
        method: 'POST',
      });
      setLastCliOutput(res.output);
      setNotice(res.output);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Flash device command failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmRevert = async () => {
    setConfirmModal(null);
    setBusy('revert');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        live: SimpleUsbTuneParams;
        saved: SimpleUsbTuneParams;
        hasUnsavedChanges: boolean;
        summary: string;
      }>('/api/plugins/simpleusb-tune/revert', { method: 'POST' });
      setLiveParams(res.live);
      setSavedParams(res.saved);
      setStatus((prev) =>
        prev ? { ...prev, live: res.live, saved: res.saved, hasUnsavedChanges: res.hasUnsavedChanges } : prev
      );
      setLastCliOutput(res.summary);
      setNotice(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revert parameters.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveSettings = async () => {
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        live: SimpleUsbTuneParams;
        saved: SimpleUsbTuneParams;
        hasUnsavedChanges: boolean;
        summary: string;
      }>('/api/plugins/simpleusb-tune/save', { method: 'POST' });
      setLiveParams(res.live);
      setSavedParams(res.saved);
      setStatus((prev) =>
        prev ? { ...prev, live: res.live, saved: res.saved, hasUnsavedChanges: res.hasUnsavedChanges } : prev
      );
      setLastCliOutput(res.summary);
      setNotice(res.summary);
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save SimpleUSB settings.');
    } finally {
      setBusy(null);
    }
  };

  if (!status || !liveParams || !savedParams || !telemetry) {
    return (
      <div className="p-6 text-xs font-mono text-slate-500">
        Connecting to SimpleUSB Tune &amp; discovering local Asterisk devices...
      </div>
    );
  }

  const hasUnsaved = JSON.stringify(liveParams) !== JSON.stringify(savedParams);
  const rxPct = Math.max(0, Math.min(100, telemetry.rxLevelPercent));
  const peakPct = Math.max(0, Math.min(100, telemetry.rxPeakPercent));
  const rxZoneColor =
    rxPct >= 83.3
      ? 'bg-rose-500'
      : rxPct >= 50 && rxPct <= 68
      ? 'bg-emerald-500'
      : rxPct > 68
      ? 'bg-amber-500'
      : 'bg-cyan-500';

  const isFieldModified = <K extends keyof SimpleUsbTuneParams>(k: K) => liveParams[k] !== savedParams[k];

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
              <span className="text-slate-700 dark:text-slate-300 font-medium">SimpleUSB Tune</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
              SimpleUSB Tune (Graphical Web UI)
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
              Live <span className="font-mono">chan_simpleusb</span> calibration ·{' '}
              {streamTransport === 'websocket'
                ? 'WebSocket Telemetry Stream'
                : streamTransport === 'polling'
                ? '200ms Polling Fallback'
                : 'Connecting Stream'}
              {' · '}
              {telemetry.mode === 'live-asterisk' ? 'Asterisk Live' : 'Config Standby (Host Asterisk Inactive)'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                setConfirmModal({
                  kind: 'flash',
                  device: status.activeDevice,
                  devstr: status.activeDeviceInfo.devstr,
                })
              }
              className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
              <span>Flash Device</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmModal({ kind: 'revert', device: status.activeDevice })}
              className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Revert to Saved</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleSaveSettings}
              className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save Settings{hasUnsaved ? ' *' : ''}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-[#8B98A9]">
            Live <span className="font-mono">simpleusb-tune-menu</span> ·{' '}
            {streamTransport === 'websocket' ? 'WebSocket Stream' : '200ms Polling'} ·{' '}
            {telemetry.mode === 'live-asterisk' ? 'Asterisk Live' : 'Config Standby'}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                setConfirmModal({
                  kind: 'flash',
                  device: status.activeDevice,
                  devstr: status.activeDeviceInfo.devstr,
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
              <span>Flash Device</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmModal({ kind: 'revert', device: status.activeDevice })}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] hover:bg-slate-50 dark:hover:bg-[#161E2B] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Revert</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleSaveSettings}
              className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save Settings{hasUnsaved ? ' *' : ''}</span>
            </button>
          </div>
        </div>
      )}

      {/* TX ACTIVE FAILSAFE WARNING BANNER */}
      {telemetry.txToneActive && (
        <div className="p-4 rounded-lg border border-rose-500/40 bg-rose-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
            <div>
              <div className="font-semibold text-sm text-rose-700 dark:text-rose-300">
                TRANSMIT TEST TONE ACTIVE — NODE [{status.activeDevice}] KEYED
              </div>
              <div className="mt-0.5 font-mono tabular-nums">
                Safety auto-unkey countdown: {formatCountdown(telemetry.txToneRemainingSec)} remaining (max {telemetry.txToneMaxSec}s). Navigating away, closing this tab, or switching devices automatically executes susb unkey.
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => handleToggleTxTone(false)}
            className="px-3.5 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>Unkey &amp; Stop Tone</span>
          </button>
        </div>
      )}

      {(telemetry.hardwareError || status.hardwareError) && (
        <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
            <span>{telemetry.hardwareError || status.hardwareError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="px-2.5 py-1 text-[11px] font-medium border border-amber-500/40 hover:bg-amber-500/20 rounded whitespace-nowrap cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* TOP TELEMETRY & ACTIVE DEVICE SWITCHER ROW */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Multi-Node Active Device Switcher */}
        <section className="xl:col-span-5 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Active SimpleUSB Device (<span className="font-mono">susb active</span>)
            </span>
            <button
              type="button"
              onClick={() => void loadStatus()}
              className="text-xs text-slate-500 hover:text-amber-500 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Rescan</span>
            </button>
          </div>

          <div className="flex gap-2">
            <select
              value={status.activeDevice}
              disabled={busy !== null || status.devices.length === 0}
              onChange={(e) => void handleSwitchDevice(e.target.value)}
              className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] disabled:opacity-60"
            >
              {status.devices.length === 0 ? (
                <option value="">No SimpleUSB nodes configured — select SimpleUSB driver in ASL3 Node Config</option>
              ) : (
                status.devices.map((d) => (
                  <option key={d.device} value={d.device}>
                    [{d.device}] {d.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
            <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <Usb className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
              <span>devstr: {status.activeDeviceInfo.devstr || '(auto / unset)'}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              source:{' '}
              {status.activeDeviceInfo.source === 'asterisk-live'
                ? 'Asterisk live'
                : status.activeDeviceInfo.source === 'simpleusb-conf'
                ? 'simpleusb.conf'
                : 'ASL3 config'}
            </span>
          </div>
        </section>

        {/* Live Hardware Telemetry Indicators: COS, CTCSS Decode, PTT */}
        <section className="xl:col-span-7 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Live Hardware Signaling Telemetry
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#7B8899]">
              {hasUnsaved ? 'Unsaved live changes' : 'In sync with simpleusb.conf'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* COS Indicator */}
            <div
              className={`p-3 rounded-md border transition-colors ${
                telemetry.cos === 'asserted'
                  ? 'border-emerald-500/50 bg-emerald-500/10'
                  : 'border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11]'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9]">
                COS (Carrier Squelch)
              </div>
              <div
                className={`mt-1 text-sm font-mono font-semibold ${
                  telemetry.cos === 'asserted'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {telemetry.cos === 'asserted' ? 'ASSERTED (RX)' : 'IDLE'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-[#667489]">
                mode: {liveParams.carrierfrom}
              </div>
            </div>

            {/* CTCSS Decode Indicator */}
            <div
              className={`p-3 rounded-md border transition-colors ${
                telemetry.ctcss === 'detected'
                  ? 'border-cyan-500/50 bg-cyan-500/10'
                  : 'border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11]'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9]">
                CTCSS Decode (PL)
              </div>
              <div
                className={`mt-1 text-sm font-mono font-semibold ${
                  telemetry.ctcss === 'detected'
                    ? 'text-cyan-600 dark:text-cyan-400'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {telemetry.ctcss === 'detected' ? 'ACTIVE (PL)' : 'IDLE'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-[#667489]">
                mode: {liveParams.ctcssfrom}
              </div>
            </div>

            {/* PTT Indicator */}
            <div
              className={`p-3 rounded-md border transition-colors ${
                telemetry.ptt === 'keyed'
                  ? 'border-rose-500/50 bg-rose-500/10'
                  : 'border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#090C11]'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500 dark:text-[#8B98A9]">
                PTT (Transmitter)
              </div>
              <div
                className={`mt-1 text-sm font-mono font-semibold ${
                  telemetry.ptt === 'keyed'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {telemetry.ptt === 'keyed' ? 'KEYED (TX)' : 'IDLE'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-[#667489]">
                invertptt: {liveParams.invertptt === 1 ? '1 (Inverted)' : '0 (Normal)'}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* LIVE RX AUDIO LEVEL METER (susb tune rxdisplay) WITH 3 kHz SWEET SPOT & 5 kHz CLIPPING MARKERS */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Waves className="w-4 h-4 text-amber-500 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Live RX Audio Deviation Meter (<span className="font-mono">simpleusb-tune-menu / susb tune rxd</span>)
            </h2>
            <span
              className={`text-[11px] font-mono ${
                meterRunning
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-[#8B98A9]'
              }`}
            >
              · {meterRunning ? (streamTransport === 'websocket' ? 'Live (WebSocket)' : streamTransport === 'polling' ? 'Live (200ms Poll)' : 'Connecting...') : 'Paused'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
            <span className="text-slate-600 dark:text-slate-300">
              Current:{' '}
              <strong
                className={
                  rxPct >= 83.3
                    ? 'text-rose-500'
                    : rxPct >= 50 && rxPct <= 68
                    ? 'text-emerald-500'
                    : 'text-slate-900 dark:text-[#E6EDF3]'
                }
              >
                {telemetry.rxEstimatedKhz.toFixed(2)} kHz ({rxPct}%)
              </strong>
            </span>
            <span className="text-slate-500 dark:text-[#8B98A9]">
              Peak: {((peakPct / 100) * 6).toFixed(2)} kHz
            </span>
            <button
              type="button"
              onClick={() => void handleResetPeak()}
              className="px-2.5 py-1 text-[11px] font-sans font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded whitespace-nowrap cursor-pointer"
            >
              Reset Peak
            </button>
            <button
              type="button"
              onClick={() => setMeterRunning((v) => !v)}
              className={`px-3 py-1 text-[11px] font-sans font-semibold rounded inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                meterRunning
                  ? 'border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              {meterRunning ? (
                <>
                  <Pause className="w-3 h-3" />
                  <span>Pause Meter</span>
                </>
              ) : (
                <>
                  <Play className="w-3 h-3" />
                  <span>Start Live Meter</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Calibrated Deviation Bar */}
        <div className="space-y-2">
          <div className="relative h-9 bg-[#090C11] border border-slate-700/60 rounded-md overflow-hidden">
            {/* 3 kHz–3.6 kHz (50%–60%) Nominal Sweet Spot Shaded Calibration Band */}
            <div
              className="absolute inset-y-0 bg-emerald-500/15 border-x border-emerald-400/50 pointer-events-none"
              style={{ left: '50%', width: '10%' }}
              title="3.0–3.6 kHz Nominal Sweet Spot (50%–60%)"
            />

            {/* 5 kHz Clipping Zone (> 83.3%) */}
            <div
              className="absolute inset-y-0 right-0 bg-rose-500/15 border-l-2 border-rose-500/80 pointer-events-none"
              style={{ left: '83.3%' }}
              title="5.0 kHz Clipping Threshold (83.3%)"
            />

            {/* Live Level Fill */}
            <div
              className={`h-full transition-[width] duration-100 ease-out ${rxZoneColor}`}
              style={{ width: `${rxPct}%` }}
            />

            {/* Peak-Hold Hairline */}
            {peakPct > 0 && (
              <div
                className="absolute inset-y-0 w-0.5 bg-white/90 pointer-events-none"
                style={{ left: `${peakPct}%` }}
              />
            )}

            {/* Vertical Scale Guides */}
            <div className="absolute inset-y-0 border-l border-dashed border-emerald-400/80 pointer-events-none" style={{ left: '50%' }} />
            <div className="absolute inset-y-0 border-l border-dashed border-rose-400 pointer-events-none" style={{ left: '83.3%' }} />
          </div>

          {/* Calibration Scale Labels */}
          <div className="relative h-5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#8B98A9]">
            <span className="absolute left-0">0 kHz</span>
            <span className="absolute -translate-x-1/2 text-emerald-600 dark:text-emerald-400 font-semibold" style={{ left: '55%' }}>
              3 kHz Sweet Spot (50–60%)
            </span>
            <span className="absolute -translate-x-1/2 text-rose-600 dark:text-rose-400 font-semibold" style={{ left: '83.3%' }}>
              5 kHz Clip
            </span>
            <span className="absolute right-0">6 kHz</span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-[#7B8899] bg-slate-50 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded px-3 py-2">
          <span className="overflow-x-auto">
            {meterRunning
              ? telemetry.rxRawDisplay || 'Live stream active — key up a local FM radio on the node RX frequency and speak (or send a 1 kHz / 3 kHz tone).'
              : 'Live meter paused. Click "Start Live Meter" to resume streaming simpleusb-tune-menu Option 2.'}
          </span>
        </div>
      </section>

      {/* MAIN GRAPHICAL TUNING GRID: AUDIO MIXERS & TX TEST TONE + LOGIC/FILTERS/PRESETS */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left 7 Columns: Audio Level Sliders + Transmit Test Tone */}
        <div className="xl:col-span-7 space-y-6">
          {/* Audio Levels */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#1E2736]">
              <div className="flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-amber-500" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Audio Mixer Levels (0–999)
                </h2>
              </div>
              <span className="text-[11px] font-mono text-slate-500 dark:text-[#7B8899]">
                Live updates apply immediately
              </span>
            </div>

            {(
              [
                {
                  key: 'rxmixerset' as const,
                  label: 'RX Voice Level (rxmixerset)',
                  hint: 'Adjust while speaking into local radio until voice peaks sit in the 3–5 kHz zone (50–60% nominal).',
                },
                {
                  key: 'txmixaset' as const,
                  label: 'TX Voice Level A (txmixaset)',
                  hint: 'Primary transmit audio drive (CM108 Left channel / SHARI / AllScan voice).',
                },
                {
                  key: 'txmixbset' as const,
                  label: 'TX Voice / Tone Level B (txmixbset)',
                  hint: 'Secondary transmit audio channel (CM108 Right channel; set to 500 on SHARI/AllScan dual-channel rigs).',
                },
              ]
            ).map((item) => {
              const val = liveParams[item.key];
              const modified = isFieldModified(item.key);
              return (
                <div key={item.key} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-xs font-medium text-slate-800 dark:text-slate-200">
                      {item.label}
                      {modified && <span className="ml-2 text-[11px] font-mono text-amber-500">modified</span>}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={999}
                      value={val}
                      onChange={(e) => handleSliderChange(item.key, Number.parseInt(e.target.value, 10))}
                      className="w-20 h-8 px-2 text-xs font-mono tabular-nums text-right bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={999}
                    step={1}
                    value={val}
                    onChange={(e) => handleSliderChange(item.key, Number.parseInt(e.target.value, 10))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-[#8B98A9]">{item.hint}</p>
                </div>
              );
            })}
          </section>

          {/* Transmit Test Tone & Safety Interlock Controls */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-amber-500" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Transmit Calibration Test Tone (<span className="font-mono">rpt cop 4 / susb menu-support t</span>)
                  </h2>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-1">
                  Keys the transmitter with a steady 1 kHz calibration tone to set <span className="font-mono">txmixaset</span> / <span className="font-mono">txmixbset</span> on a service monitor or receiver.
                </p>
              </div>

              <button
                type="button"
                disabled={busy !== null}
                onClick={() => handleToggleTxTone(!telemetry.txToneActive)}
                className={`px-4 py-2 text-xs font-semibold rounded-md flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  telemetry.txToneActive
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {busy === 'tx-tone' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : telemetry.txToneActive ? (
                  <Square className="w-3.5 h-3.5 fill-current" />
                ) : (
                  <Radio className="w-3.5 h-3.5" />
                )}
                <span>{telemetry.txToneActive ? 'Stop Test Tone (Unkey)' : 'Transmit Test Tone'}</span>
              </button>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-slate-600 dark:text-[#9AA7B8]">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span>TX Timeout Failsafe (auto-unkey):</span>
                <select
                  value={txTimeoutSec}
                  disabled={telemetry.txToneActive}
                  onChange={(e) => setTxTimeoutSec(Number(e.target.value))}
                  className="h-8 px-2 font-mono text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                >
                  <option value={15}>15 seconds</option>
                  <option value={30}>30 seconds</option>
                  <option value={60}>60 seconds</option>
                  <option value={90}>90 seconds</option>
                  <option value={120}>120 seconds</option>
                  <option value={180}>180 seconds</option>
                </select>
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                Auto-unkeys on exit, tab switch, or device change
              </span>
            </div>
          </section>
        </div>

        {/* Right 5 Columns: Hardware Presets, Logic & Routing, Audio Filters & Emphasis */}
        <div className="xl:col-span-5 space-y-6">
          {/* Hardware Preset Quick-Load */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Hardware Preset Quick-Load
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Populates recommended live logic, filter, and mixer baselines without overwriting saved <span className="font-mono">simpleusb.conf</span> until you click Save.
            </p>
            <div className="flex gap-2">
              <select
                value={selectedPreset}
                onChange={(e) => setSelectedPreset(e.target.value as PresetKey)}
                className="flex-1 h-9 px-3 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
              >
                <option value="cm108">CM108 (Generic)</option>
                <option value="shari">SHARI Node</option>
                <option value="allscan-uci">AllScan UCI</option>
              </select>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmModal({ kind: 'preset', preset: status.presets[selectedPreset] })}
                className="h-9 px-3.5 text-xs font-semibold border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 rounded-md whitespace-nowrap cursor-pointer"
              >
                Load Preset
              </button>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#7B8899]">
              {status.presets[selectedPreset]?.notes}
            </div>
          </section>

          {/* Logic & Routing */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2 pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
              <Sliders className="w-4 h-4 text-amber-500" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Logic &amp; Routing
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Carrier Detect (<span className="font-mono">carrierfrom</span>)
                  {isFieldModified('carrierfrom') && <span className="ml-2 text-[11px] font-mono text-amber-500">modified</span>}
                </label>
                <select
                  value={liveParams.carrierfrom}
                  onChange={(e) => handleDropdownChange('carrierfrom', e.target.value as CarrierFromMode)}
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                >
                  <option value="usbinvert">usbinvert (Active Low COR — SHARI / Generic CM108)</option>
                  <option value="usb">usb (Active High COR — AllScan UCI)</option>
                  <option value="no">no (Disabled)</option>
                  <option value="vox">vox (Voice-Operated Squelch)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  CTCSS Input (<span className="font-mono">ctcssfrom</span>)
                  {isFieldModified('ctcssfrom') && <span className="ml-2 text-[11px] font-mono text-amber-500">modified</span>}
                </label>
                <select
                  value={liveParams.ctcssfrom}
                  onChange={(e) => handleDropdownChange('ctcssfrom', e.target.value as CtcssFromMode)}
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                >
                  <option value="no">no (Disabled — Radio handles PL)</option>
                  <option value="usb">usb (Active High CTCSS logic)</option>
                  <option value="usbinvert">usbinvert (Active Low CTCSS logic)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Invert PTT (<span className="font-mono">invertptt</span>)
                  {isFieldModified('invertptt') && <span className="ml-2 text-[11px] font-mono text-amber-500">modified</span>}
                </label>
                <select
                  value={liveParams.invertptt}
                  onChange={(e) => handleDropdownChange('invertptt', (Number(e.target.value) === 1 ? 1 : 0) as 0 | 1)}
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                >
                  <option value={0}>0 — Normal (Ground on TX)</option>
                  <option value={1}>1 — Inverted (Active High TX)</option>
                </select>
              </div>
            </div>
          </section>

          {/* Audio Filters & Emphasis */}
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
              Audio Filters, Emphasis &amp; Echo Mode
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(
                [
                  { key: 'rxboost' as const, label: 'RX Boost (+20 dB)', off: '0 — Disabled', on: '1 — Enabled (+20 dB)' },
                  { key: 'plfilter' as const, label: 'PL High-Pass Filter', off: '0 — Disabled', on: '1 — Enabled' },
                  { key: 'preemphasis' as const, label: 'TX Pre-Emphasis', off: '0 — Disabled', on: '1 — Enabled' },
                  { key: 'deemphasis' as const, label: 'RX De-Emphasis', off: '0 — Disabled', on: '1 — Enabled' },
                  { key: 'echomode' as const, label: 'Echo Test Mode', off: '0 — Off (Normal)', on: '1 — On (Loopback)' },
                ]
              ).map((f) => (
                <div key={f.key} className={f.key === 'echomode' ? 'sm:col-span-2' : ''}>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {f.label} (<span className="font-mono">{f.key}</span>)
                    {isFieldModified(f.key) && <span className="ml-1.5 text-[11px] font-mono text-amber-500">*</span>}
                  </label>
                  <select
                    value={liveParams[f.key]}
                    onChange={(e) => handleDropdownChange(f.key, (Number(e.target.value) === 1 ? 1 : 0) as 0 | 1)}
                    className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3]"
                  >
                    <option value={0}>{f.off}</option>
                    <option value={1}>{f.on}</option>
                  </select>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Last Asterisk CLI Transcript */}
      {lastCliOutput && (
        <div className="border border-slate-200 dark:border-[#1E2736] bg-[#090C11] text-slate-300 font-mono text-xs px-4 py-2.5 rounded-md">
          <span className="text-amber-400">susb:</span> {lastCliOutput}
        </div>
      )}

      {/* IN-APP CONFIRMATION DIALOG (Preset Load / Flash Device / Revert to Saved) */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md border border-slate-200 dark:border-[#243044] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
            {confirmModal.kind === 'preset' && (
              <>
                <h3 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Load Hardware Preset: {confirmModal.preset.label}?
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                  This populates the live SimpleUSB tuning controls with recommended baseline values for{' '}
                  <strong>{confirmModal.preset.label}</strong>. Your saved <span className="font-mono">/etc/asterisk/simpleusb.conf</span> will not be overwritten until you click <strong>Save Settings</strong>.
                </p>
                <div className="bg-slate-50 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded p-3 font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-1">
                  <div>
                    carrierfrom={confirmModal.preset.carrierfrom} · ctcssfrom={confirmModal.preset.ctcssfrom} · invertptt={confirmModal.preset.invertptt}
                  </div>
                  <div>
                    rxboost={confirmModal.preset.rxboost} · plfilter={confirmModal.preset.plfilter} · preemphasis={confirmModal.preset.preemphasis} · deemphasis={confirmModal.preset.deemphasis}
                  </div>
                  <div>
                    rxmixerset={confirmModal.preset.rxmixerset} · txmixaset={confirmModal.preset.txmixaset} · txmixbset={confirmModal.preset.txmixbset}
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmPreset(confirmModal.preset.id)}
                    className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
                  >
                    Apply Preset to Live Session
                  </button>
                </div>
              </>
            )}

            {confirmModal.kind === 'flash' && (
              <>
                <h3 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Flash USB Interface LED?
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                  Execute <span className="font-mono">susb tune flash</span> on active device{' '}
                  <span className="font-mono font-semibold">[{confirmModal.device}]</span>
                  {confirmModal.devstr ? ` (${confirmModal.devstr})` : ''} to pulse the physical CM108/SHARI LED for hardware verification.
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmFlash()}
                    className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
                  >
                    Flash Device Now
                  </button>
                </div>
              </>
            )}

            {confirmModal.kind === 'revert' && (
              <>
                <h3 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Revert Unsaved SimpleUSB Changes?
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                  Discard all unsaved live tuning adjustments for <span className="font-mono font-semibold">[{confirmModal.device}]</span> and reload the currently saved parameters from{' '}
                  <span className="font-mono">/etc/asterisk/simpleusb.conf</span>?
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmRevert()}
                    className="px-3.5 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-md cursor-pointer"
                  >
                    Discard &amp; Revert
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
