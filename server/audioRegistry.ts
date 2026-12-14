import type { AudioTarget } from './types.ts';
import { store } from './store.ts';
import { eventBus } from './eventBus.ts';

class AudioTargetRegistry {
  private targets = new Map<string, AudioTarget>();
  private activeTimers = new Map<string, NodeJS.Timeout>();

  registerTarget(
    target: Omit<AudioTarget, 'busy' | 'activeKeySource' | 'activeMessage' | 'lastKeyedAt' | 'txCount'>
  ): AudioTarget {
    const existing = this.targets.get(target.id);
    const full: AudioTarget = {
      ...target,
      busy: false,
      activeKeySource: null,
      activeMessage: null,
      lastKeyedAt: existing?.lastKeyedAt || null,
      txCount: existing?.txCount || 0,
    };
    this.targets.set(full.id, full);
    eventBus.emit('audio:targets', this.listTargets());
    return full;
  }

  unregisterPluginTargets(pluginId: string): void {
    let changed = false;
    for (const [id, t] of this.targets.entries()) {
      if (t.pluginId === pluginId) {
        const timer = this.activeTimers.get(id);
        if (timer) {
          clearTimeout(timer);
          this.activeTimers.delete(id);
        }
        this.targets.delete(id);
        changed = true;
      }
    }
    if (changed) {
      eventBus.emit('audio:targets', this.listTargets());
    }
  }

  listTargets(): AudioTarget[] {
    return Array.from(this.targets.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  getTarget(id: string): AudioTarget | undefined {
    return this.targets.get(id);
  }

  async keyUp(
    targetId: string,
    source: string,
    message: string,
    durationMs = 2000
  ): Promise<AudioTarget> {
    const target = this.targets.get(targetId);
    if (!target) {
      throw new Error(`Audio target "${targetId}" is not registered.`);
    }
    if (target.busy) {
      throw new Error(`Audio target "${target.name}" is currently busy (keyed by ${target.activeKeySource}).`);
    }

    const safeDuration = Math.max(400, Math.min(15000, Math.floor(durationMs)));
    const now = new Date().toISOString();
    const station = store.get().station;

    target.busy = true;
    target.activeKeySource = source;
    target.activeMessage = message.slice(0, 200);
    target.lastKeyedAt = now;
    target.txCount += 1;

    eventBus.emit('audio:keyed', { target: { ...target }, action: 'key-up' });
    eventBus.setRadioActivity({
      active: true,
      state: 'TX',
      sourcePlugin: target.pluginId,
      targetId: target.id,
      callsign: `${station.callsign}${station.repeaterSuffix}`,
      dmrId: station.dmrId,
      talkgroup: target.channel,
      mode: target.mode,
      startedAt: now,
    });

    const timer = setTimeout(() => {
      this.keyDown(target.id, safeDuration / 1000, message);
    }, safeDuration);
    this.activeTimers.set(target.id, timer);

    return { ...target };
  }

  keyDown(targetId: string, elapsedSec = 1.0, note?: string): AudioTarget | null {
    const target = this.targets.get(targetId);
    if (!target) return null;
    const timer = this.activeTimers.get(targetId);
    if (timer) {
      clearTimeout(timer);
      this.activeTimers.delete(targetId);
    }

    const wasBusy = target.busy;
    const msg = note || target.activeMessage || undefined;
    target.busy = false;
    target.activeKeySource = null;
    target.activeMessage = null;

    if (wasBusy) {
      const station = store.get().station;
      eventBus.emit('audio:keyed', { target: { ...target }, action: 'key-down' });
      eventBus.setRadioActivity({
        active: false,
        state: 'IDLE',
        sourcePlugin: null,
        targetId: null,
        callsign: null,
        dmrId: null,
        talkgroup: null,
        mode: null,
        startedAt: null,
      });
      eventBus.recordLastHeard({
        sourcePlugin: target.pluginId,
        targetId: target.id,
        callsign: `${station.callsign}${station.repeaterSuffix}`,
        dmrId: station.dmrId,
        talkgroup: target.channel,
        mode: target.mode,
        direction: 'TX',
        durationSec: Math.round(elapsedSec * 10) / 10,
        note: msg,
      });
    }
    return { ...target };
  }
}

export const audioRegistry = new AudioTargetRegistry();
