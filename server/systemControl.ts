import { execFile } from 'child_process';
import { promisify } from 'util';
import { audioRegistry } from './audioRegistry.ts';
import { eventBus } from './eventBus.ts';
import { simpleUsbTuneRuntime } from './plugins/simpleusb-tune.ts';
import { systemdEngine } from './systemdEngine.ts';

const execFileAsync = promisify(execFile);

export interface StopAllServicesResult {
  ok: boolean;
  action: 'stop-all';
  hostMode: 'systemd' | 'sandbox-managed';
  stoppedUnits: string[];
  failedUnits: { unitName: string; error: string }[];
  asteriskStopped: boolean;
  asteriskNote: string | null;
  releasedAudioTargets: string[];
  message: string;
}

export interface HostPowerActionResult {
  ok: boolean;
  action: 'reboot' | 'shutdown';
  hostMode: 'systemd' | 'sandbox-managed';
  scheduled: boolean;
  stoppedUnits: string[];
  failedUnits: { unitName: string; error: string }[];
  asteriskStopped: boolean;
  releasedAudioTargets: string[];
  message: string;
}

async function execSystemctlFixed(args: string[], timeoutMs = 12000): Promise<{ ok: boolean; error?: string }> {
  try {
    await execFileAsync('/usr/bin/systemctl', args, { timeout: timeoutMs });
    return { ok: true };
  } catch (directErr) {
    try {
      await execFileAsync('/usr/bin/sudo', ['-n', '/usr/bin/systemctl', ...args], { timeout: timeoutMs });
      return { ok: true };
    } catch (sudoErr) {
      const msg =
        sudoErr instanceof Error
          ? sudoErr.message
          : directErr instanceof Error
          ? directErr.message
          : 'systemctl invocation failed';
      return { ok: false, error: msg };
    }
  }
}

/**
 * Gracefully stops all active radio services, bridges, reflectors, and background
 * processes managed by OverWatch Radio Console without powering down the host OS
 * or terminating overwatch-console.service itself.
 */
export async function stopAllManagedServices(actorUsername: string): Promise<StopAllServicesResult> {
  const hostMode = systemdEngine.getHostMode();
  const stoppedUnits: string[] = [];
  const failedUnits: { unitName: string; error: string }[] = [];
  const releasedAudioTargets: string[] = [];

  // 1. Force-unkey any active SimpleUSB Tune test tone and stop live RX metering
  try {
    await simpleUsbTuneRuntime.forceUnkey(`Stop All triggered by ${actorUsername}`);
    simpleUsbTuneRuntime.stopRxDisplayStream();
  } catch {
    // Non-fatal if SimpleUSB Tune is not active
  }

  // 2. Release any busy Audio Target bus transmissions
  for (const target of audioRegistry.listTargets()) {
    if (target.busy) {
      audioRegistry.keyDown(target.id, 0.1, `Stopped by ${actorUsername} (Stop All)`);
      releasedAudioTargets.push(target.id);
    }
  }

  // 3. Stop every active managed OverWatch plugin unit (overwatch-*@*.service)
  const activeInstances = systemdEngine.listInstances().filter((inst) => inst.state === 'active');
  for (const inst of activeInstances) {
    try {
      await systemdEngine.controlUnit(inst.unitName, 'stop');
      stoppedUnits.push(inst.unitName);
    } catch (err) {
      failedUnits.push({
        unitName: inst.unitName,
        error: err instanceof Error ? err.message : 'Failed to stop unit',
      });
    }
  }

  // 4. On live systemd hosts, also gracefully stop asterisk.service (ASL3 radio engine)
  let asteriskStopped = false;
  let asteriskNote: string | null = null;
  if (hostMode === 'systemd') {
    const res = await execSystemctlFixed(['stop', 'asterisk']);
    if (res.ok) {
      asteriskStopped = true;
      asteriskNote = 'asterisk.service stopped cleanly.';
    } else {
      asteriskNote = `asterisk.service stop skipped/failed: ${res.error || 'unknown error'}`;
    }
  }

  const summaryParts: string[] = [];
  if (stoppedUnits.length > 0) {
    summaryParts.push(`stopped ${stoppedUnits.length} managed unit${stoppedUnits.length === 1 ? '' : 's'}`);
  } else {
    summaryParts.push('no active plugin units running');
  }
  if (asteriskStopped) {
    summaryParts.push('stopped asterisk.service');
  }
  if (releasedAudioTargets.length > 0) {
    summaryParts.push(`released ${releasedAudioTargets.length} audio target${releasedAudioTargets.length === 1 ? '' : 's'}`);
  }
  if (failedUnits.length > 0) {
    summaryParts.push(`${failedUnits.length} unit${failedUnits.length === 1 ? '' : 's'} reported errors`);
  }

  const message =
    hostMode === 'systemd'
      ? `Stop All completed: ${summaryParts.join(', ')}. Host OS and OverWatch Console remain online.`
      : `Stop All completed (sandbox-managed mode): ${summaryParts.join(', ')}. OverWatch Console remains online.`;

  eventBus.emit('system:action', {
    action: 'stop-all',
    actor: actorUsername,
    hostMode,
    stoppedUnits,
    asteriskStopped,
    releasedAudioTargets,
    message,
  });

  return {
    ok: failedUnits.length === 0,
    action: 'stop-all',
    hostMode,
    stoppedUnits,
    failedUnits,
    asteriskStopped,
    asteriskNote,
    releasedAudioTargets,
    message,
  };
}

/**
 * Safely stops all managed radio processes, then triggers a host OS reboot.
 */
export async function rebootHost(actorUsername: string): Promise<HostPowerActionResult> {
  const stopSummary = await stopAllManagedServices(actorUsername);
  const hostMode = stopSummary.hostMode;

  if (hostMode === 'systemd') {
    const message =
      'All managed radio services stopped. Host system reboot scheduled in 2 seconds.';
    eventBus.emit('system:action', {
      action: 'reboot',
      actor: actorUsername,
      hostMode,
      scheduled: true,
      message,
    });

    const timer = setTimeout(() => {
      void execSystemctlFixed(['reboot'], 10000);
    }, 1500);
    timer.unref();

    return {
      ok: true,
      action: 'reboot',
      hostMode,
      scheduled: true,
      stoppedUnits: stopSummary.stoppedUnits,
      failedUnits: stopSummary.failedUnits,
      asteriskStopped: stopSummary.asteriskStopped,
      releasedAudioTargets: stopSummary.releasedAudioTargets,
      message,
    };
  }

  const message =
    'All managed radio services stopped cleanly. Host OS reboot requires a live Debian systemd host (skipped in container sandbox).';
  eventBus.emit('system:action', {
    action: 'reboot',
    actor: actorUsername,
    hostMode,
    scheduled: false,
    message,
  });

  return {
    ok: true,
    action: 'reboot',
    hostMode,
    scheduled: false,
    stoppedUnits: stopSummary.stoppedUnits,
    failedUnits: stopSummary.failedUnits,
    asteriskStopped: stopSummary.asteriskStopped,
    releasedAudioTargets: stopSummary.releasedAudioTargets,
    message,
  };
}

/**
 * Safely stops all managed radio processes, then triggers a host OS power-off.
 */
export async function shutdownHost(actorUsername: string): Promise<HostPowerActionResult> {
  const stopSummary = await stopAllManagedServices(actorUsername);
  const hostMode = stopSummary.hostMode;

  if (hostMode === 'systemd') {
    const message =
      'All managed radio services stopped. Host system power-off scheduled in 2 seconds.';
    eventBus.emit('system:action', {
      action: 'shutdown',
      actor: actorUsername,
      hostMode,
      scheduled: true,
      message,
    });

    const timer = setTimeout(() => {
      void execSystemctlFixed(['poweroff'], 10000);
    }, 1500);
    timer.unref();

    return {
      ok: true,
      action: 'shutdown',
      hostMode,
      scheduled: true,
      stoppedUnits: stopSummary.stoppedUnits,
      failedUnits: stopSummary.failedUnits,
      asteriskStopped: stopSummary.asteriskStopped,
      releasedAudioTargets: stopSummary.releasedAudioTargets,
      message,
    };
  }

  const message =
    'All managed radio services stopped cleanly. Host OS shutdown requires a live Debian systemd host (skipped in container sandbox).';
  eventBus.emit('system:action', {
    action: 'shutdown',
    actor: actorUsername,
    hostMode,
    scheduled: false,
    message,
  });

  return {
    ok: true,
    action: 'shutdown',
    hostMode,
    scheduled: false,
    stoppedUnits: stopSummary.stoppedUnits,
    failedUnits: stopSummary.failedUnits,
    asteriskStopped: stopSummary.asteriskStopped,
    releasedAudioTargets: stopSummary.releasedAudioTargets,
    message,
  };
}
