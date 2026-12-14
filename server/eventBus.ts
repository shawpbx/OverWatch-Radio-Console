import { EventEmitter } from 'events';
import type { Response } from 'express';
import type { LastHeardEntry, RadioActivityState } from './types.ts';
import { store } from './store.ts';

export interface SSEEventEnvelope {
  id: number;
  type: string;
  timestamp: string;
  payload: unknown;
}

class UnifiedEventBus {
  private emitter = new EventEmitter();
  private clients = new Set<Response>();
  private seq = 1;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private radioState: RadioActivityState = {
    active: false,
    state: 'IDLE',
    sourcePlugin: null,
    targetId: null,
    callsign: null,
    dmrId: null,
    talkgroup: null,
    mode: null,
    startedAt: null,
  };

  constructor() {
    this.emitter.setMaxListeners(100);
    this.heartbeatTimer = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          this.clients.delete(res);
        }
      }
    }, 15000);
    this.heartbeatTimer.unref();
  }

  addClient(res: Response, initialSnapshot: Record<string, unknown>): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.clients.add(res);

    const initEnvelope: SSEEventEnvelope = {
      id: this.seq++,
      type: 'init',
      timestamp: new Date().toISOString(),
      payload: {
        ...initialSnapshot,
        radioState: this.radioState,
        lastHeard: store.get().lastHeard.slice(0, 50),
      },
    };
    this.writeToClient(res, initEnvelope);

    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  private writeToClient(res: Response, envelope: SSEEventEnvelope): void {
    try {
      res.write(`id: ${envelope.id}\n`);
      res.write(`event: ${envelope.type}\n`);
      res.write(`data: ${JSON.stringify(envelope)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }

  emit(type: string, payload: unknown): SSEEventEnvelope {
    const envelope: SSEEventEnvelope = {
      id: this.seq++,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.emitter.emit(type, envelope);
    for (const res of this.clients) {
      this.writeToClient(res, envelope);
    }
    return envelope;
  }

  getRadioState(): RadioActivityState {
    return { ...this.radioState };
  }

  setRadioActivity(next: RadioActivityState): void {
    this.radioState = { ...next };
    this.emit('radio:txrx', this.radioState);
  }

  recordLastHeard(entry: Omit<LastHeardEntry, 'id' | 'timestamp'>): LastHeardEntry {
    const record: LastHeardEntry = {
      ...entry,
      id: `lh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };
    const state = store.get();
    state.lastHeard.unshift(record);
    if (state.lastHeard.length > 100) {
      state.lastHeard = state.lastHeard.slice(0, 100);
    }
    store.save();
    this.emit('radio:lastheard', record);
    return record;
  }

  getClientCount(): number {
    return this.clients.size;
  }
}

export const eventBus = new UnifiedEventBus();
