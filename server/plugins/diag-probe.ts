import express from 'express';
import type { PluginManifest } from '../types.ts';
import { portBroker } from '../portBroker.ts';
import { systemdEngine } from '../systemdEngine.ts';
import { audioRegistry } from '../audioRegistry.ts';

export const diagProbePlugin: PluginManifest = {
  id: 'diag-probe',
  name: 'RF Loopback & Diagnostics',
  version: '1.0.0',
  description:
    'Milestone 1 reference plugin validating Port Broker pool allocation (md380-emu), templated systemd instance isolation, Audio Target key-up, Scheduler hooks, and fail-closed API routing.',
  category: 'Diagnostic',
  dependencies: [],
  requiredBinaries: ['node'],
  ports: [
    {
      poolId: 'md380-emu',
      protocol: 'udp',
      label: 'Diagnostic Vocoder Loopback',
      instanceSlug: 'loopback',
    },
  ],
  systemdUnits: ['overwatch-diag@.service'],
  uiComponent: 'DiagProbePanel',

  onEnable(ctx) {
    const lease = ctx.allocatePort({
      poolId: 'md380-emu',
      protocol: 'udp',
      label: 'Diagnostic Vocoder Loopback',
      instanceSlug: 'loopback',
    });

    const instance = ctx.registerInstance({
      slug: 'loopback',
      unitTemplate: 'overwatch-diag@.service',
      description: `Diagnostic loopback transceiver bound to UDP ${lease.port} (md380-emu pool)`,
      autoStart: true,
    });

    const cfg = ctx.getConfig();
    const talkgroup =
      typeof cfg.loopbackTalkgroup === 'string' ? cfg.loopbackTalkgroup : 'TG 9990 (Parrot)';

    ctx.registerAudioTarget({
      id: 'diag-loopback-0',
      pluginId: 'diag-probe',
      name: 'RF Loopback Bus (Parrot)',
      mode: 'Diagnostic',
      channel: talkgroup,
      sampleRate: 8000,
    });

    ctx.registerJob({
      id: 'diag-probe-heartbeat',
      name: 'Loopback Integrity Ping',
      pluginId: 'diag-probe',
      kind: 'interval',
      schedule: '5m',
      enabled: false,
      actionType: 'diagnostic-ping',
      targetAudioId: 'diag-loopback-0',
      payload: 'OverWatch Diagnostic Loopback Verification Tone',
    });

    ctx.appendJournal(
      instance.unitName,
      'INFO',
      `Allocated UDP ${lease.port} from pool md380-emu and exposed Audio Target diag-loopback-0.`
    );
  },

  routerFactory(ctx) {
    const router = express.Router();

    router.get('/status', (_req, res) => {
      const leases = portBroker.getLeases().filter((l) => l.ownerPlugin === 'diag-probe');
      const instances = systemdEngine.listInstances().filter((i) => i.pluginId === 'diag-probe');
      const targets = audioRegistry.listTargets().filter((t) => t.pluginId === 'diag-probe');
      res.json({
        pluginId: 'diag-probe',
        config: ctx.getConfig(),
        leases,
        instances,
        targets,
      });
    });

    router.put('/config', (req, res) => {
      const { loopbackTalkgroup, txHoldMs } = req.body || {};
      const patch: Record<string, unknown> = {};
      if (typeof loopbackTalkgroup === 'string' && loopbackTalkgroup.trim().length > 0) {
        patch.loopbackTalkgroup = loopbackTalkgroup.trim().slice(0, 64);
      }
      if (typeof txHoldMs === 'number' && txHoldMs >= 500 && txHoldMs <= 10000) {
        patch.txHoldMs = Math.floor(txHoldMs);
      }
      ctx.setConfig(patch);

      const updatedCfg = ctx.getConfig();
      ctx.registerAudioTarget({
        id: 'diag-loopback-0',
        pluginId: 'diag-probe',
        name: 'RF Loopback Bus (Parrot)',
        mode: 'Diagnostic',
        channel: String(updatedCfg.loopbackTalkgroup || 'TG 9990 (Parrot)'),
        sampleRate: 8000,
      });

      res.json({ ok: true, config: updatedCfg });
    });

    router.post('/test-tx', async (req, res) => {
      try {
        const message =
          typeof req.body?.message === 'string' && req.body.message.trim().length > 0
            ? req.body.message.trim().slice(0, 140)
            : 'OverWatch Diagnostic Key-Up Test';
        const cfg = ctx.getConfig();
        const holdMs = typeof cfg.txHoldMs === 'number' ? cfg.txHoldMs : 1800;

        await ctx.keyUpAudio('diag-loopback-0', 'diag-probe:manual-tx', message, holdMs);
        ctx.appendJournal(
          'overwatch-diag@loopback.service',
          'INFO',
          `Manual TX key-up triggered (${holdMs}ms): "${message}"`
        );
        res.json({ ok: true, targetId: 'diag-loopback-0', durationMs: holdMs, message });
      } catch (err) {
        res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to key target.' });
      }
    });

    router.post('/echo-rx', (req, res) => {
      const rawCallsign = typeof req.body?.callsign === 'string' ? req.body.callsign.trim().toUpperCase() : 'K1TEST';
      const rawDmr = typeof req.body?.dmrId === 'string' ? req.body.dmrId.trim() : '3109999';
      const rawTg = typeof req.body?.talkgroup === 'string' ? req.body.talkgroup.trim() : 'TG 9990 (Parrot)';
      const durationSec =
        typeof req.body?.durationSec === 'number' && req.body.durationSec > 0 && req.body.durationSec <= 180
          ? Math.round(req.body.durationSec * 10) / 10
          : 2.4;

      if (!/^[A-Z0-9/-]{3,12}$/.test(rawCallsign)) {
        res.status(400).json({ error: 'Invalid amateur callsign format.' });
        return;
      }
      if (!/^\d{7}$/.test(rawDmr)) {
        res.status(400).json({ error: 'DMR ID must be exactly 7 digits.' });
        return;
      }

      const entry = ctx.emitLastHeard({
        sourcePlugin: 'diag-probe',
        targetId: 'diag-loopback-0',
        callsign: rawCallsign,
        dmrId: rawDmr,
        talkgroup: rawTg.slice(0, 48),
        mode: 'Diagnostic',
        direction: 'RX',
        durationSec,
        note: 'Diagnostic RX frame verification',
      });

      ctx.appendJournal(
        'overwatch-diag@loopback.service',
        'INFO',
        `RX packet logged: ${rawCallsign} (DMR ${rawDmr}) on ${rawTg} for ${durationSec}s`
      );
      res.json({ ok: true, entry });
    });

    return router;
  },
};
