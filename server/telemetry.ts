import fs from 'fs';
import os from 'os';
import type { HostHealth } from './types.ts';

interface CpuTimesSnapshot {
  idle: number;
  total: number;
}

function captureCpuTimes(): CpuTimesSnapshot {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
}

let prevCpu = captureCpuTimes();

function readCpuPercent(): number {
  const current = captureCpuTimes();
  const deltaIdle = current.idle - prevCpu.idle;
  const deltaTotal = current.total - prevCpu.total;
  prevCpu = current;
  if (deltaTotal <= 0) {
    const load1 = os.loadavg()[0] || 0;
    const cores = Math.max(1, os.cpus().length);
    return Math.min(100, Math.round((load1 / cores) * 1000) / 10);
  }
  const usage = ((deltaTotal - deltaIdle) / deltaTotal) * 100;
  return Math.max(0, Math.min(100, Math.round(usage * 10) / 10));
}

function readDiskStats(): { usedGb: number; totalGb: number; percent: number } {
  try {
    const stats = fs.statfsSync('/');
    const totalBytes = stats.blocks * stats.bsize;
    const freeBytes = stats.bfree * stats.bsize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const totalGb = Math.round((totalBytes / 1e9) * 10) / 10;
    const usedGb = Math.round((usedBytes / 1e9) * 10) / 10;
    const percent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    return { usedGb, totalGb, percent };
  } catch {
    return { usedGb: 0, totalGb: 0, percent: 0 };
  }
}

function readCpuTemperatureC(): number | null {
  try {
    const thermalRoot = '/sys/class/thermal';
    if (!fs.existsSync(thermalRoot)) return null;
    const entries = fs.readdirSync(thermalRoot).filter((d) => d.startsWith('thermal_zone'));
    for (const entry of entries) {
      const tempFile = `${thermalRoot}/${entry}/temp`;
      if (fs.existsSync(tempFile)) {
        const raw = fs.readFileSync(tempFile, 'utf-8').trim();
        const milliC = Number.parseInt(raw, 10);
        if (Number.isFinite(milliC) && milliC > 0) {
          const c = milliC > 1000 ? milliC / 1000 : milliC;
          if (c > 0 && c < 130) {
            return Math.round(c * 10) / 10;
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function collectHostHealth(params: {
  runningServices: number;
  totalServices: number;
  portConflicts: number;
  hostMode: 'systemd' | 'sandbox-managed';
}): HostHealth {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const ramTotalMb = Math.round(totalMem / (1024 * 1024));
  const ramUsedMb = Math.round(usedMem / (1024 * 1024));
  const ramPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;
  const disk = readDiskStats();
  const [l1, l5, l15] = os.loadavg();

  return {
    timestamp: new Date().toISOString(),
    cpuPercent: readCpuPercent(),
    loadAvg: [
      Math.round(l1 * 100) / 100,
      Math.round(l5 * 100) / 100,
      Math.round(l15 * 100) / 100,
    ],
    ramUsedMb,
    ramTotalMb,
    ramPercent,
    diskUsedGb: disk.usedGb,
    diskTotalGb: disk.totalGb,
    diskPercent: disk.percent,
    tempC: readCpuTemperatureC(),
    uptimeSec: Math.round(os.uptime()),
    runningServices: params.runningServices,
    totalServices: params.totalServices,
    portConflicts: params.portConflicts,
    hostMode: params.hostMode,
    hostname: os.hostname(),
  };
}
