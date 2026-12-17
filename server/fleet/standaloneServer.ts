import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { FleetBeaconDaemon } from './beaconDaemon.ts';

/**
 * Standalone Ham Radio Node Discovery Beacon & Local Fleet Status Server.
 * Runs natively on Raspberry Pi / Debian 13 or inside DockStar on port 3099
 * (configurable via BEACON_WEB_PORT), serving /api/fleet/* and the built React UI.
 */
async function startStandaloneBeacon() {
  const webPort = Number.parseInt(process.env.BEACON_WEB_PORT || '3099', 10) || 3099;
  const daemon = new FleetBeaconDaemon({ defaultWebPort: webPort });

  await daemon.start();

  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // Security headers + same-origin check for mutating requests in standalone LAN mode
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const origin = req.headers.origin;
      const host = req.headers.host;
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            res.status(403).json({ error: 'Cross-origin mutation rejected.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid Origin header.' });
          return;
        }
      }
    }
    next();
  });

  app.use('/api/fleet', daemon.createRouter());

  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.type('text/plain').send(
        'OverWatch Ham Radio Fleet Beacon Daemon is running. API available at /api/fleet/state and /api/fleet/stream. Run "npm run build" to serve the web dashboard.'
      );
    });
  }

  app.listen(webPort, '0.0.0.0', () => {
    console.log(`[Radio Beacon] Fleet Discovery & Status Server listening on http://0.0.0.0:${webPort}`);
  });

  const shutdown = () => {
    daemon.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startStandaloneBeacon().catch((err) => {
  console.error('[Radio Beacon] Fatal startup error:', err);
  process.exit(1);
});
