import express from 'express';
import type { PluginManifest } from '../types.ts';
import { audioRegistry } from '../audioRegistry.ts';

/**
 * Secondary lifecycle verification plugin that declares a hard dependency on "diag-probe".
 * Starts uninstalled so operators can verify dependency tree enforcement, Install/Enable/Disable/Remove,
 * and cross-plugin Audio Target consumption.
 */
export const netBeaconPlugin: PluginManifest = {
  id: 'net-beacon',
  name: 'Station ID Announcer',
  version: '1.0.0',
  description:
    'Scheduled station callsign and grid-square ID announcer. Depends on RF Loopback & Diagnostics to demonstrate plugin dependency enforcement and shared Audio Target consumption.',
  category: 'Automation',
  dependencies: ['diag-probe'],
  requiredBinaries: ['node'],
  ports: [
    {
      poolId: 'plugin-http',
      protocol: 'tcp',
      label: 'Station ID Control Hook',
      instanceSlug: 'id-announcer',
    },
  ],
  systemdUnits: ['overwatch-beacon@.service'],
  uiComponent: 'NetBeaconPanel',

  onEnable(ctx) {
    const lease = ctx.allocatePort({
      poolId: 'plugin-http',
      protocol: 'tcp',
      label: 'Station ID Control Hook',
      instanceSlug: 'id-announcer',
    });

    const inst = ctx.registerInstance({
      slug: 'id-announcer',
      unitTemplate: 'overwatch-beacon@.service',
      description: `Station ID announcer daemon on internal TCP ${lease.port}`,
      autoStart: true,
    });

    const station = ctx.getStation();
    ctx.registerJob({
      id: 'net-beacon-hourly-id',
      name: 'Hourly Station Callsign ID',
      pluginId: 'net-beacon',
      kind: 'cron',
      schedule: '0 * * * *',
      enabled: true,
      actionType: 'announcement',
      targetAudioId: 'diag-loopback-0',
      payload: `This is ${station.callsign}${station.repeaterSuffix} in ${station.locationName}, ${station.state} (${station.gridSquare}).`,
    });

    ctx.appendJournal(
      inst.unitName,
      'INFO',
      `Station ID Announcer ready on TCP ${lease.port}, wired to Audio Target diag-loopback-0.`
    );
  },

  routerFactory(ctx) {
    const router = express.Router();

    router.get('/status', (_req, res) => {
      res.json({
        pluginId: 'net-beacon',
        config: ctx.getConfig(),
        availableTargets: audioRegistry.listTargets(),
      });
    });

    router.post('/announce-now', async (req, res) => {
      try {
        const station = ctx.getStation();
        const cfg = ctx.getConfig();
        const targetId =
          typeof req.body?.targetId === 'string' && req.body.targetId
            ? req.body.targetId
            : 'diag-loopback-0';
        const includeGrid = cfg.includeGridSquare !== false;
        const customText =
          typeof req.body?.text === 'string' && req.body.text.trim().length > 0
            ? req.body.text.trim().slice(0, 140)
            : `${cfg.announcementPrefix || 'OverWatch Repeater ID'}: ${station.callsign}${station.repeaterSuffix} ${
                includeGrid ? `Grid ${station.gridSquare}` : ''
              }`.trim();

        await ctx.keyUpAudio(targetId, 'net-beacon:manual', customText, 2000);
        ctx.appendJournal('overwatch-beacon@id-announcer.service', 'INFO', `Transmitted ID on ${targetId}: "${customText}"`);
        res.json({ ok: true, targetId, text: customText });
      } catch (err) {
        res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to transmit announcement.' });
      }
    });

    return router;
  },
};
