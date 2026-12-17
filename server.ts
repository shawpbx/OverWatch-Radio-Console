import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer } from 'ws';
import {
  authenticateUpgradeRequest,
  checkLoginRateLimit,
  claimInitialAdminPassword,
  clearLoginRateLimit,
  clearSessionCookie,
  createConsoleUser,
  createSession,
  deleteConsoleUser,
  getSessionFromRequest,
  isAuthInitialized,
  isEnvPasswordConfigured,
  listConsoleUsers,
  requireAdminAuth,
  requireAdminRole,
  requireCsrfProtection,
  revokeSession,
  setSessionCookie,
  updateConsoleUser,
  verifyUserCredentials,
} from './server/auth.ts';
import { store } from './server/store.ts';
import { eventBus } from './server/eventBus.ts';
import { collectHostHealth } from './server/telemetry.ts';
import { portBroker } from './server/portBroker.ts';
import { systemdEngine } from './server/systemdEngine.ts';
import { audioRegistry } from './server/audioRegistry.ts';
import { coreScheduler } from './server/scheduler.ts';
import { pluginRegistry } from './server/pluginRegistry.ts';
import { diagProbePlugin } from './server/plugins/diag-probe.ts';
import { netBeaconPlugin } from './server/plugins/net-beacon.ts';
import { allstarlink3Plugin } from './server/plugins/allstarlink3.ts';
import { aslConnectionsPlugin } from './server/plugins/asl-connections.ts';
import { sa818Plugin } from './server/plugins/sa818.ts';
import { simpleUsbTunePlugin, simpleUsbTuneRuntime } from './server/plugins/simpleusb-tune.ts';
import { exportSnapshot, importSnapshot } from './server/backup.ts';
import {
  inferTimezoneFromZipPrefix,
  lookupCallsignIds,
  lookupZipLocation,
} from './server/stationLookup.ts';
import { applyGitHubUpdate, getGitHubUpdateStatus } from './server/updater.ts';
import { getPublicAsl3DashboardStatus } from './server/publicDashboard.ts';
import { rebootHost, shutdownHost, stopAllManagedServices } from './server/systemControl.ts';
import { fleetBeaconDaemon } from './server/fleet/beaconDaemon.ts';

function getCurrentHealth() {
  const counts = systemdEngine.getRunningCounts();
  const conflicts = portBroker.detectConflicts(false);
  return collectHostHealth({
    runningServices: counts.running,
    totalServices: counts.total,
    portConflicts: conflicts.length,
    hostMode: systemdEngine.getHostMode(),
  });
}

async function startServer() {
  // 1. Register Core + Installed Plugins & boot enabled ones
  pluginRegistry.registerManifest(allstarlink3Plugin);
  pluginRegistry.registerManifest(aslConnectionsPlugin);
  pluginRegistry.registerManifest(simpleUsbTunePlugin);
  pluginRegistry.registerManifest(sa818Plugin);
  pluginRegistry.registerManifest(diagProbePlugin);
  pluginRegistry.registerManifest(netBeaconPlugin);
  await pluginRegistry.bootEnabledPlugins();
  coreScheduler.start();

  // 1b. Start Ham Radio Node Discovery Beacon & Local Fleet Status daemon
  fleetBeaconDaemon.setFallbackProvider(() => {
    const s = store.get();
    const aslCfg = s.plugins.allstarlink3?.config as
      | { nodes?: { nodeNumber: string; usrpPort?: number; channelDriver?: string }[] }
      | undefined;
    return {
      callsign: s.station.callsign,
      dmrId: s.station.dmrId,
      aslNodes: Array.isArray(aslCfg?.nodes) ? aslCfg.nodes : [],
      portLeases: portBroker.getLeases().map((l) => ({
        label: l.label,
        port: l.port,
        protocol: l.protocol,
        ownerPlugin: l.ownerPlugin,
      })),
      webPort: 3000,
    };
  });
  await fleetBeaconDaemon.start();

  // 2. Live telemetry SSE push every 3s when clients are connected
  setInterval(() => {
    if (eventBus.getClientCount() > 0) {
      eventBus.emit('health', getCurrentHealth());
    }
  }, 3000).unref();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Baseline security headers (omit X-Frame-Options so iframe preview works cleanly)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // =========================================================================
  // AUTH & SESSION ENDPOINTS
  // =========================================================================
  app.get('/api/auth/session', (req, res) => {
    const initialized = isAuthInitialized();
    const session = initialized ? getSessionFromRequest(req) : null;
    res.json({
      initialized,
      authenticated: Boolean(session),
      username: session?.username || null,
      role: session?.role || null,
      csrfToken: session?.csrfToken || null,
      envOverride: isEnvPasswordConfigured(),
      stationCallsign: store.get().station.callsign,
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    const { username, password } = req.body || {};
    const result = claimInitialAdminPassword(String(username || 'admin'), String(password || ''));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    const session = createSession(store.get().auth.username, 'admin');
    setSessionCookie(res, session);
    res.status(201).json({
      authenticated: true,
      username: session.username,
      role: session.role,
      csrfToken: session.csrfToken,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    if (!isAuthInitialized()) {
      res.status(400).json({ error: 'Console admin password has not been initialized yet.' });
      return;
    }
    const clientIp = req.ip || 'unknown';
    if (!checkLoginRateLimit(clientIp)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }
    const { username, password } = req.body || {};
    const authResult = verifyUserCredentials(String(username || ''), String(password || ''));

    if (!authResult.ok) {
      res.status(401).json({ error: 'Invalid operator credentials.' });
      return;
    }

    clearLoginRateLimit(clientIp);
    const session = createSession(authResult.username, authResult.role);
    setSessionCookie(res, session);
    res.json({
      authenticated: true,
      username: session.username,
      role: session.role,
      csrfToken: session.csrfToken,
    });
  });

  app.post('/api/auth/logout', requireAdminAuth, requireCsrfProtection, (req, res) => {
    revokeSession(req);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // =========================================================================
  // PUBLIC READ-ONLY PRE-LOGIN STATUS DASHBOARD (Core Built-In, No Auth)
  // Strictly read-only ASL3 local node & active link telemetry (no secrets,
  // no peer IPs, no connect/disconnect/DTMF/TX or configuration mutations).
  // =========================================================================
  app.get('/api/public/asl3-status', async (_req, res) => {
    try {
      const payload = await getPublicAsl3DashboardStatus();
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch {
      res.status(503).json({ error: 'Public ASL3 status temporarily unavailable.' });
    }
  });

  // =========================================================================
  // UNIFIED SSE EVENT BUS (Fail-Closed Auth)
  // =========================================================================
  app.get('/api/events', requireAdminAuth, (req, res) => {
    const isAdmin = req.adminSession?.role === 'admin';
    eventBus.addClient(res, {
      health: getCurrentHealth(),
      station: store.get().station,
      plugins: pluginRegistry.listPlugins(),
      audioTargets: audioRegistry.listTargets(),
      instances: isAdmin ? systemdEngine.listInstances() : [],
    });
  });

  // =========================================================================
  // CORE API ROUTES (Fail-Closed Auth + CSRF Protection + RBAC)
  // =========================================================================
  const coreRouter = express.Router();
  coreRouter.use(requireAdminAuth, requireCsrfProtection);

  // Full bootstrap state (sanitizes admin-only port & systemd details for non-admin operators)
  coreRouter.get('/bootstrap', (req, res) => {
    const isAdmin = req.adminSession?.role === 'admin';
    res.json({
      station: store.get().station,
      health: getCurrentHealth(),
      radioState: eventBus.getRadioState(),
      lastHeard: store.get().lastHeard.slice(0, 50),
      ports: isAdmin
        ? portBroker.getSummary()
        : {
            pools: [],
            leases: [],
            hostSockets: [],
            scannedAt: new Date().toISOString(),
            scanSource: 'proc-net' as const,
            conflicts: [],
          },
      plugins: pluginRegistry.listPlugins(),
      systemdPolicy: systemdEngine.getPolicy(),
      instances: isAdmin ? systemdEngine.listInstances() : [],
      jobs: coreScheduler.listJobs(),
      audioTargets: audioRegistry.listTargets(),
    });
  });

  // System Power & Global Service Control (Administrator-only RBAC)
  coreRouter.post('/system/stop-all', requireAdminRole, async (req, res) => {
    try {
      const actor = req.adminSession?.username || 'admin';
      const result = await stopAllManagedServices(actor);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to stop managed services.' });
    }
  });

  coreRouter.post('/system/reboot', requireAdminRole, async (req, res) => {
    try {
      const actor = req.adminSession?.username || 'admin';
      const result = await rebootHost(actor);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to reboot host.' });
    }
  });

  coreRouter.post('/system/shutdown', requireAdminRole, async (req, res) => {
    try {
      const actor = req.adminSession?.username || 'admin';
      const result = await shutdownHost(actor);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to shut down host.' });
    }
  });

  // Console User Accounts & RBAC Role Management (Administrator-only)
  coreRouter.get('/users', requireAdminRole, (_req, res) => {
    res.json({ users: listConsoleUsers() });
  });

  coreRouter.post('/users', requireAdminRole, (req, res) => {
    const { username, password, role } = req.body || {};
    const result = createConsoleUser({
      username: String(username || ''),
      password: String(password || ''),
      role: role === 'admin' ? 'admin' : 'operator',
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ user: result.user, users: listConsoleUsers() });
  });

  coreRouter.patch('/users/:userId', requireAdminRole, (req, res) => {
    const { role, password } = req.body || {};
    const result = updateConsoleUser(req.params.userId, {
      role: role !== undefined ? (role === 'admin' ? 'admin' : 'operator') : undefined,
      password: password !== undefined ? String(password) : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ user: result.user, users: listConsoleUsers() });
  });

  coreRouter.delete('/users/:userId', requireAdminRole, (req, res) => {
    const result = deleteConsoleUser(req.params.userId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, deletedUsername: result.deletedUsername, users: listConsoleUsers() });
  });

  // Health telemetry
  coreRouter.get('/health', (_req, res) => {
    res.json(getCurrentHealth());
  });

  // Station Identity
  coreRouter.get('/station', (_req, res) => {
    res.json(store.get().station);
  });

  coreRouter.put('/station', requireAdminRole, (req, res) => {
    const body = req.body || {};
    const callsign = String(body.callsign || '').trim().toUpperCase();
    const dmrId = String(body.dmrId || '').trim();
    const nxdnId = String(body.nxdnId ?? '').trim();
    const repeaterSuffix = String(body.repeaterSuffix ?? '').trim().slice(0, 6);
    const locationName = String(body.locationName || '').trim().slice(0, 80);
    const county = String(body.county || '').trim().slice(0, 80);
    const nwsCountyZone = body.nwsCountyZone ? String(body.nwsCountyZone).trim().slice(0, 16) : undefined;
    const stateCode = String(body.state || '').trim().toUpperCase().slice(0, 16);
    const zipCode = String(body.zipCode || '').trim().slice(0, 12);
    const gridSquare = String(body.gridSquare || '').trim().slice(0, 10);
    const autoDetectTimezone = Boolean(body.autoDetectTimezone);
    let timezone = String(body.timezone || 'UTC').trim();

    if (!/^[A-Z0-9]{3,10}$/.test(callsign)) {
      res.status(400).json({ error: 'Callsign must be 3–10 alphanumeric characters (e.g. W1AW).' });
      return;
    }
    if (!/^\d{7}$/.test(dmrId)) {
      res.status(400).json({ error: 'DMR ID must be exactly 7 numeric digits.' });
      return;
    }
    if (nxdnId.length > 0) {
      const nxdnNum = Number.parseInt(nxdnId, 10);
      if (!/^\d{1,5}$/.test(nxdnId) || nxdnNum < 1 || nxdnNum > 65535) {
        res.status(400).json({ error: 'NXDN ID must be blank or a numeric ID between 1 and 65535.' });
        return;
      }
    }

    if (autoDetectTimezone && /^\d{5}$/.test(zipCode) && !timezone) {
      timezone = inferTimezoneFromZipPrefix(zipCode);
    }

    // Validate IANA timezone using Intl
    try {
      Intl.DateTimeFormat(undefined, { timeZone: timezone });
    } catch {
      res.status(400).json({ error: `Invalid IANA timezone: "${timezone}".` });
      return;
    }

    const s = store.get();
    s.station = {
      callsign,
      dmrId,
      nxdnId,
      repeaterSuffix,
      locationName,
      county,
      nwsCountyZone,
      state: stateCode,
      zipCode,
      gridSquare,
      timezone,
      autoDetectTimezone,
    };
    store.save();
    eventBus.emit('station:updated', s.station);
    res.json(s.station);
  });

  coreRouter.get('/station/callsign-lookup', async (req, res) => {
    try {
      const callsign = String(req.query.callsign || '').trim();
      const result = await lookupCallsignIds(callsign);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Callsign lookup failed.' });
    }
  });

  coreRouter.get('/station/zip-lookup', async (req, res) => {
    try {
      const zip = String(req.query.zip || '').trim();
      const result = await lookupZipLocation(zip);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'ZIP location lookup failed.' });
    }
  });

  // Central Port Broker (Administrator-only RBAC)
  coreRouter.get('/ports', requireAdminRole, (_req, res) => {
    res.json(portBroker.getSummary());
  });

  coreRouter.post('/ports/scan', requireAdminRole, (_req, res) => {
    res.json(portBroker.getSummary());
  });

  coreRouter.post('/ports/pools', requireAdminRole, (req, res) => {
    try {
      const { id, name, protocol, startPort, endPort, description } = req.body || {};
      const pool = portBroker.createPool({
        id: String(id || ''),
        name: String(name || ''),
        protocol: protocol === 'tcp' ? 'tcp' : 'udp',
        startPort: Number(startPort),
        endPort: Number(endPort),
        description: String(description || ''),
      });
      res.status(201).json(pool);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create pool.' });
    }
  });

  coreRouter.post('/ports/allocate', requireAdminRole, (req, res) => {
    try {
      const { poolId, ownerPlugin, label, instanceSlug, preferredPort } = req.body || {};
      const lease = portBroker.allocateFromPool({
        poolId: String(poolId || ''),
        ownerPlugin: String(ownerPlugin || 'manual').trim(),
        label: String(label || 'Allocated Port').trim(),
        instanceSlug: instanceSlug ? String(instanceSlug).trim() : null,
        preferredPort: preferredPort ? Number(preferredPort) : undefined,
      });
      res.status(201).json(lease);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Allocation failed.' });
    }
  });

  coreRouter.post('/ports/leases', requireAdminRole, (req, res) => {
    try {
      const { port, protocol, ownerPlugin, label, instanceSlug, allowConflict } = req.body || {};
      const lease = portBroker.createManualLease({
        port: Number(port),
        protocol: protocol === 'tcp' ? 'tcp' : 'udp',
        ownerPlugin: String(ownerPlugin || 'manual'),
        label: String(label || 'Manual Lease'),
        instanceSlug: instanceSlug ? String(instanceSlug) : null,
        allowConflict: Boolean(allowConflict),
      });
      res.status(201).json(lease);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Lease creation failed.' });
    }
  });

  coreRouter.delete('/ports/leases/:leaseId', requireAdminRole, (req, res) => {
    try {
      const removed = portBroker.releaseLease(req.params.leaseId);
      if (!removed) {
        res.status(404).json({ error: 'Lease not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cannot release lease.' });
    }
  });

  // Plugin Registry & Dependency Tree (mutations require Administrator RBAC)
  coreRouter.get('/plugins', (_req, res) => {
    res.json(pluginRegistry.listPlugins());
  });

  coreRouter.post('/plugins/:pluginId/:action', requireAdminRole, async (req, res) => {
    const { pluginId, action } = req.params;
    try {
      let updated;
      if (action === 'install') updated = await pluginRegistry.installPlugin(pluginId);
      else if (action === 'enable') updated = await pluginRegistry.enablePlugin(pluginId);
      else if (action === 'disable') updated = await pluginRegistry.disablePlugin(pluginId);
      else if (action === 'remove') updated = await pluginRegistry.removePlugin(pluginId);
      else {
        res.status(400).json({ error: 'Unsupported plugin lifecycle action.' });
        return;
      }
      res.json({
        plugin: updated,
        plugins: pluginRegistry.listPlugins(),
        instances: systemdEngine.listInstances(),
        audioTargets: audioRegistry.listTargets(),
        jobs: coreScheduler.listJobs(),
        ports: portBroker.getSummary(),
      });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Plugin lifecycle action failed.' });
    }
  });

  // Systemd & Instance Isolation Engine (Administrator-only RBAC)
  coreRouter.get('/systemd', requireAdminRole, (_req, res) => {
    res.json({
      hostMode: systemdEngine.getHostMode(),
      policy: systemdEngine.getPolicy(),
      instances: systemdEngine.listInstances(),
    });
  });

  coreRouter.put('/systemd/policy', requireAdminRole, (req, res) => {
    try {
      const updated = systemdEngine.updatePolicy(req.body || {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Policy update failed.' });
    }
  });

  coreRouter.post('/systemd/units/:unitName/:action', requireAdminRole, async (req, res) => {
    const { unitName, action } = req.params;
    if (!['start', 'stop', 'restart', 'enable', 'disable'].includes(action)) {
      res.status(400).json({ error: 'Invalid systemd action.' });
      return;
    }
    try {
      const instance = await systemdEngine.controlUnit(
        unitName,
        action as 'start' | 'stop' | 'restart' | 'enable' | 'disable'
      );
      res.json(instance);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Systemd action failed.' });
    }
  });

  coreRouter.get('/systemd/units/:unitName/journal', requireAdminRole, async (req, res) => {
    try {
      const lines = Number(req.query.lines || 60);
      const entries = await systemdEngine.readJournal(req.params.unitName, lines);
      res.json({ unit: req.params.unitName, entries });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read journal.' });
    }
  });

  // Core Scheduler
  coreRouter.get('/scheduler', (_req, res) => {
    res.json(coreScheduler.listJobs());
  });

  coreRouter.post('/scheduler', (req, res) => {
    try {
      const { name, kind, schedule, enabled, actionType, targetAudioId, payload } = req.body || {};
      if (!name || typeof name !== 'string') {
        res.status(400).json({ error: 'Job name is required.' });
        return;
      }
      const job = coreScheduler.createCustomJob({
        name,
        kind: kind === 'interval' ? 'interval' : 'cron',
        schedule: String(schedule || ''),
        enabled: Boolean(enabled),
        actionType: ['announcement', 'weather-check', 'asl-macro', 'diagnostic-ping'].includes(actionType)
          ? actionType
          : 'announcement',
        targetAudioId: targetAudioId ? String(targetAudioId) : null,
        payload: String(payload || ''),
      });
      res.status(201).json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create scheduled job.' });
    }
  });

  coreRouter.patch('/scheduler/:jobId', (req, res) => {
    try {
      const job = coreScheduler.toggleJob(req.params.jobId, Boolean(req.body?.enabled));
      res.json(job);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found.' });
    }
  });

  coreRouter.post('/scheduler/:jobId/run', async (req, res) => {
    try {
      const job = await coreScheduler.runJobNow(req.params.jobId);
      res.json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to execute job.' });
    }
  });

  coreRouter.delete('/scheduler/:jobId', (req, res) => {
    const ok = coreScheduler.deleteJob(req.params.jobId);
    if (!ok) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Audio Target Registry
  coreRouter.get('/audio-targets', (_req, res) => {
    res.json(audioRegistry.listTargets());
  });

  coreRouter.post('/audio-targets/:targetId/key-up', async (req, res) => {
    try {
      const message = String(req.body?.message || 'Console Manual Key-Up Test').trim().slice(0, 160);
      const durationMs = Number(req.body?.durationMs || 1800);
      const target = await audioRegistry.keyUp(req.params.targetId, 'core-console', message, durationMs);
      res.json(target);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Audio key-up failed.' });
    }
  });

  coreRouter.post('/audio-targets/:targetId/key-down', (req, res) => {
    const target = audioRegistry.keyDown(req.params.targetId, 0.5, 'Manual key-down release');
    if (!target) {
      res.status(404).json({ error: 'Audio target not found.' });
      return;
    }
    res.json(target);
  });

  // Backup & Restore (Administrator-only RBAC)
  coreRouter.get('/backup/export', requireAdminRole, (_req, res) => {
    const snapshot = exportSnapshot();
    res.json(snapshot);
  });

  coreRouter.post('/backup/restore', requireAdminRole, async (req, res) => {
    try {
      const summary = await importSnapshot(req.body);
      res.json({ ok: true, summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Snapshot restore failed.' });
    }
  });

  // Allowlisted static documentation (LICENSE.md, CREDITS.md, INSTALL.md & install.sh)
  coreRouter.get('/docs', (_req, res) => {
    const readRootDoc = (filename: 'LICENSE.md' | 'CREDITS.md' | 'INSTALL.md' | 'install.sh'): string => {
      const target = path.resolve(process.cwd(), filename);
      return fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : '';
    };
    res.json({
      licenseName: 'GNU General Public License v3.0 (GPL-3.0-or-later)',
      licenseText: readRootDoc('LICENSE.md'),
      creditsText: readRootDoc('CREDITS.md'),
      installGuideText: readRootDoc('INSTALL.md'),
      installScriptText: readRootDoc('install.sh'),
    });
  });

  // GitHub Update Checker & Self-Updater (Fail-Closed Auth + CSRF + Admin RBAC for apply)
  coreRouter.get('/update/status', async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const status = await getGitHubUpdateStatus(forceRefresh);
    res.json(status);
  });

  coreRouter.post('/update/apply', requireAdminRole, async (_req, res) => {
    try {
      const result = await applyGitHubUpdate();
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(409).json({
        ok: false,
        error: err instanceof Error ? err.message : 'GitHub update failed.',
      });
    }
  });

  app.use('/api/core', coreRouter);

  // =========================================================================
  // LOCAL FLEET DISCOVERY BEACON API & SSE STREAM (Fail-Closed Auth + CSRF)
  // =========================================================================
  app.use('/api/fleet', requireAdminAuth, requireCsrfProtection, fleetBeaconDaemon.createRouter());

  // =========================================================================
  // PLUGIN API ROUTES (Automatically Fail-Closed Auth + CSRF + Enabled Gate)
  // =========================================================================
  app.use('/api/plugins', pluginRegistry.createPluginMountRouter());

  // =========================================================================
  // VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
  // =========================================================================
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Production build not found. Run npm run build first.');
      }
    });
  }

  const port = 3000;
  const httpServer = http.createServer(app);
  const simpleUsbWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname !== '/ws/plugins/simpleusb-tune') {
      return;
    }

    const authResult = authenticateUpgradeRequest(req.headers);
    if (!authResult.ok) {
      socket.write(
        `HTTP/1.1 ${authResult.statusCode} ${authResult.statusCode === 403 ? 'Forbidden' : 'Unauthorized'}\r\nConnection: close\r\n\r\n`
      );
      socket.destroy();
      return;
    }

    const pluginRec = store.get().plugins['simpleusb-tune'];
    if (!pluginRec || !pluginRec.installed || !pluginRec.enabled) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    simpleUsbWss.handleUpgrade(req, socket, head, (ws) => {
      simpleUsbTuneRuntime.registerWebSocketClient(ws);
    });
  });

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[OverWatch Core] Radio Console listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('[OverWatch Core] Fatal boot error:', err);
  process.exit(1);
});
