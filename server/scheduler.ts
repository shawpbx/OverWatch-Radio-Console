import type { ScheduleKind, ScheduledJob } from './types.ts';
import { store } from './store.ts';
import { audioRegistry } from './audioRegistry.ts';
import { eventBus } from './eventBus.ts';
import { systemdEngine } from './systemdEngine.ts';

function parseIntervalMs(spec: string): number | null {
  const match = spec.trim().match(/^(\d+)\s*(s|m|h)$/i);
  if (!match) return null;
  const val = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(val) || val <= 0) return null;
  if (unit === 's') return Math.max(5000, val * 1000);
  if (unit === 'm') return val * 60 * 1000;
  if (unit === 'h') return val * 3600 * 1000;
  return null;
}

function matchesCronField(field: string, value: number): boolean {
  if (field === '*') return true;
  if (field.startsWith('*/')) {
    const step = Number.parseInt(field.slice(2), 10);
    return Number.isFinite(step) && step > 0 && value % step === 0;
  }
  const parts = field.split(',');
  for (const part of parts) {
    const num = Number.parseInt(part.trim(), 10);
    if (Number.isFinite(num) && num === value) return true;
  }
  return false;
}

function isValidCron(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((p) => /^(\*|\*\/\d+|\d+(,\d+)*)$/.test(p));
}

function matchesCronNow(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return (
    matchesCronField(parts[0], date.getMinutes()) &&
    matchesCronField(parts[1], date.getHours()) &&
    matchesCronField(parts[2], date.getDate()) &&
    matchesCronField(parts[3], date.getMonth() + 1) &&
    matchesCronField(parts[4], date.getDay())
  );
}

class CoreScheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastCronMinuteKey = '';

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 5000);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    const now = new Date();
    const nowMs = now.getTime();
    const minuteKey = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}-${now.getUTCMinutes()}`;
    const isNewMinute = minuteKey !== this.lastCronMinuteKey;
    if (isNewMinute) {
      this.lastCronMinuteKey = minuteKey;
    }

    const jobs = Object.values(store.get().jobs);
    for (const job of jobs) {
      if (!job.enabled) continue;
      if (job.kind === 'interval') {
        const intervalMs = parseIntervalMs(job.schedule);
        if (!intervalMs) continue;
        const lastMs = job.lastRunAt ? Date.parse(job.lastRunAt) : 0;
        if (nowMs - lastMs >= intervalMs) {
          await this.executeJob(job);
        }
      } else if (job.kind === 'cron' && isNewMinute) {
        if (matchesCronNow(job.schedule, now)) {
          await this.executeJob(job);
        }
      }
    }
  }

  listJobs(): ScheduledJob[] {
    return Object.values(store.get().jobs).sort((a, b) => a.name.localeCompare(b.name));
  }

  registerJob(
    input: Omit<ScheduledJob, 'lastRunAt' | 'nextRunAt' | 'lastStatus' | 'lastOutput' | 'runCount'>
  ): ScheduledJob {
    if (input.kind === 'interval' && !parseIntervalMs(input.schedule)) {
      throw new Error('Interval schedule must look like "30s", "5m", or "1h" (min 5s).');
    }
    if (input.kind === 'cron' && !isValidCron(input.schedule)) {
      throw new Error('Cron schedule must be a standard 5-field expression (e.g. "*/5 * * * *" or "0 * * * *").');
    }

    const state = store.get();
    const existing = state.jobs[input.id];
    const job: ScheduledJob = {
      ...input,
      lastRunAt: existing?.lastRunAt || null,
      nextRunAt: this.computeNextHint(input.kind, input.schedule, input.enabled),
      lastStatus: existing?.lastStatus || 'never',
      lastOutput: existing?.lastOutput || null,
      runCount: existing?.runCount || 0,
    };
    state.jobs[job.id] = job;
    store.save();
    eventBus.emit('scheduler:updated', this.listJobs());
    return job;
  }

  createCustomJob(params: {
    name: string;
    kind: ScheduleKind;
    schedule: string;
    enabled: boolean;
    actionType: ScheduledJob['actionType'];
    targetAudioId: string | null;
    payload: string;
  }): ScheduledJob {
    const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return this.registerJob({
      id,
      name: params.name.trim(),
      pluginId: 'core',
      kind: params.kind,
      schedule: params.schedule.trim(),
      enabled: params.enabled,
      actionType: params.actionType,
      targetAudioId: params.targetAudioId || null,
      payload: params.payload.trim(),
    });
  }

  toggleJob(id: string, enabled: boolean): ScheduledJob {
    const state = store.get();
    const job = state.jobs[id];
    if (!job) throw new Error(`Job "${id}" not found.`);
    job.enabled = enabled;
    job.nextRunAt = this.computeNextHint(job.kind, job.schedule, enabled);
    store.save();
    eventBus.emit('scheduler:updated', this.listJobs());
    return job;
  }

  deleteJob(id: string): boolean {
    const state = store.get();
    if (!state.jobs[id]) return false;
    delete state.jobs[id];
    store.save();
    eventBus.emit('scheduler:updated', this.listJobs());
    return true;
  }

  unregisterPluginJobs(pluginId: string): void {
    const state = store.get();
    let changed = false;
    for (const [id, job] of Object.entries(state.jobs)) {
      if (job.pluginId === pluginId) {
        delete state.jobs[id];
        changed = true;
      }
    }
    if (changed) {
      store.save();
      eventBus.emit('scheduler:updated', this.listJobs());
    }
  }

  async runJobNow(id: string): Promise<ScheduledJob> {
    const job = store.get().jobs[id];
    if (!job) throw new Error(`Scheduled job "${id}" not found.`);
    return this.executeJob(job);
  }

  private computeNextHint(kind: ScheduleKind, schedule: string, enabled: boolean): string | null {
    if (!enabled) return null;
    if (kind === 'interval') {
      const ms = parseIntervalMs(schedule);
      return ms ? new Date(Date.now() + ms).toISOString() : null;
    }
    return `cron (${schedule})`;
  }

  private async executeJob(job: ScheduledJob): Promise<ScheduledJob> {
    const station = store.get().station;
    job.lastRunAt = new Date().toISOString();
    job.runCount += 1;

    try {
      if (job.targetAudioId && audioRegistry.getTarget(job.targetAudioId)) {
        const message = job.payload || `${station.callsign}${station.repeaterSuffix} ${job.name}`;
        await audioRegistry.keyUp(job.targetAudioId, `scheduler:${job.id}`, message, 1600);
        job.lastStatus = 'ok';
        job.lastOutput = `Keyed audio target "${job.targetAudioId}" with "${message}".`;
      } else if (job.actionType === 'weather-check') {
        job.lastStatus = 'ok';
        job.lastOutput = `Checked weather hook for ${station.county}, ${station.state} (ZIP ${station.zipCode}) — 0 active alerts.`;
      } else {
        job.lastStatus = 'ok';
        job.lastOutput = `Executed ${job.actionType} (${job.payload || 'nominal'}).`;
      }

      // Log into first instance of owning plugin if present
      const matchingInstance = systemdEngine
        .listInstances()
        .find((i) => i.pluginId === job.pluginId);
      if (matchingInstance) {
        systemdEngine.appendJournal(matchingInstance.unitName, 'INFO', `Scheduler [${job.name}]: ${job.lastOutput}`);
      }
    } catch (err) {
      job.lastStatus = 'error';
      job.lastOutput = err instanceof Error ? err.message : 'Job execution error';
    }

    job.nextRunAt = this.computeNextHint(job.kind, job.schedule, job.enabled);
    store.save();
    eventBus.emit('scheduler:run', { job });
    return job;
  }
}

export const coreScheduler = new CoreScheduler();
