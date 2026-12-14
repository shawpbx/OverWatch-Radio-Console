import express from 'express';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response, Router } from 'express';
import type {
  PluginManifest,
  PluginRecord,
  PluginRuntimeContext,
  PluginSnapshotView,
} from './types.ts';
import { store } from './store.ts';
import { portBroker } from './portBroker.ts';
import { systemdEngine } from './systemdEngine.ts';
import { audioRegistry } from './audioRegistry.ts';
import { coreScheduler } from './scheduler.ts';
import { eventBus } from './eventBus.ts';
import { requireAdminAuth, requireCsrfProtection } from './auth.ts';

function resolveBinary(name: string): { available: boolean; path: string | null } {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
    return { available: false, path: null };
  }
  const envPath = process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return { available: true, path: candidate };
    } catch {
      // continue
    }
  }
  return { available: false, path: null };
}

class PluginRegistry {
  private manifests = new Map<string, PluginManifest>();
  private mountedRouters = new Map<string, Router>();

  registerManifest(manifest: PluginManifest): void {
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(manifest.id)) {
      throw new Error(`Invalid plugin manifest ID: "${manifest.id}"`);
    }
    if (!Array.isArray(manifest.dependencies) || !Array.isArray(manifest.requiredBinaries)) {
      throw new Error(`Plugin "${manifest.id}" manifest is missing required arrays.`);
    }
    this.manifests.set(manifest.id, manifest);

    const state = store.get();
    if (!state.plugins[manifest.id]) {
      state.plugins[manifest.id] = {
        id: manifest.id,
        installed: false,
        enabled: false,
        installedAt: null,
        enabledAt: null,
        config: {},
      };
      store.save();
    }
  }

  private createContext(pluginId: string): PluginRuntimeContext {
    return {
      pluginId,
      getConfig: () => ({ ...(store.get().plugins[pluginId]?.config || {}) }),
      setConfig: (patch) => {
        const rec = store.get().plugins[pluginId];
        if (!rec) return;
        rec.config = { ...rec.config, ...patch };
        store.save();
      },
      getStation: () => ({ ...store.get().station }),
      allocatePort: (req) => {
        // Reuse existing lease for this plugin + label if already persisted
        const existing = portBroker
          .getLeases()
          .find((l) => l.ownerPlugin === pluginId && l.label === req.label);
        if (existing) return existing;

        if (req.poolId) {
          return portBroker.allocateFromPool({
            poolId: req.poolId,
            ownerPlugin: pluginId,
            label: req.label,
            instanceSlug: req.instanceSlug || null,
            preferredPort: req.preferredPort,
          });
        }
        if (req.preferredPort) {
          return portBroker.createManualLease({
            port: req.preferredPort,
            protocol: req.protocol,
            ownerPlugin: pluginId,
            label: req.label,
            instanceSlug: req.instanceSlug || null,
          });
        }
        throw new Error(`Port requirement "${req.label}" must specify poolId or preferredPort.`);
      },
      releasePluginPorts: () => portBroker.releasePluginLeases(pluginId),
      registerInstance: (params) =>
        systemdEngine.registerInstance({
          pluginId,
          ...params,
        }),
      removePluginInstances: () => systemdEngine.removePluginInstances(pluginId),
      registerAudioTarget: (target) => audioRegistry.registerTarget(target),
      unregisterPluginAudioTargets: () => audioRegistry.unregisterPluginTargets(pluginId),
      keyUpAudio: async (targetId, source, message, durationMs) => {
        await audioRegistry.keyUp(targetId, source, message, durationMs);
      },
      registerJob: (job) => coreScheduler.registerJob(job),
      unregisterPluginJobs: () => coreScheduler.unregisterPluginJobs(pluginId),
      emitLastHeard: (entry) => eventBus.recordLastHeard(entry),
      emitEvent: (type, payload) => {
        eventBus.emit(`plugin:${pluginId}:${type}`, payload);
      },
      appendJournal: (unitName, level, message) => {
        systemdEngine.appendJournal(unitName, level, message);
      },
    };
  }

  async bootEnabledPlugins(): Promise<void> {
    // Topological order: plugins with no dependencies first
    const ordered = this.getTopologicalOrder();
    for (const manifest of ordered) {
      const rec = store.get().plugins[manifest.id];
      if (rec?.installed && rec?.enabled) {
        await this.activateRuntime(manifest);
      }
    }
  }

  private getTopologicalOrder(): PluginManifest[] {
    const visited = new Set<string>();
    const result: PluginManifest[] = [];
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const m = this.manifests.get(id);
      if (!m) return;
      for (const dep of m.dependencies) {
        visit(dep);
      }
      result.push(m);
    };
    for (const id of this.manifests.keys()) {
      visit(id);
    }
    return result;
  }

  private async activateRuntime(manifest: PluginManifest): Promise<void> {
    const ctx = this.createContext(manifest.id);
    if (manifest.onEnable) {
      await manifest.onEnable(ctx);
    }
    if (manifest.routerFactory) {
      const router = manifest.routerFactory(ctx);
      this.mountedRouters.set(manifest.id, router);
    }
  }

  private async deactivateRuntime(manifest: PluginManifest): Promise<void> {
    const ctx = this.createContext(manifest.id);
    this.mountedRouters.delete(manifest.id);
    if (manifest.onDisable) {
      await manifest.onDisable(ctx);
    }
    ctx.unregisterPluginAudioTargets();
    ctx.unregisterPluginJobs();
    ctx.removePluginInstances();
    ctx.releasePluginPorts();
  }

  private getRecord(id: string): PluginRecord {
    const state = store.get();
    if (!state.plugins[id]) {
      state.plugins[id] = {
        id,
        installed: false,
        enabled: false,
        installedAt: null,
        enabledAt: null,
        config: {},
      };
    }
    return state.plugins[id];
  }

  getDependents(pluginId: string): string[] {
    const dependents: string[] = [];
    for (const m of this.manifests.values()) {
      if (m.dependencies.includes(pluginId)) {
        dependents.push(m.id);
      }
    }
    return dependents;
  }

  listPlugins(): PluginSnapshotView[] {
    const allLeases = portBroker.getLeases();
    const allInstances = systemdEngine.listInstances();

    return Array.from(this.manifests.values()).map((m) => {
      const rec = this.getRecord(m.id);
      return {
        id: m.id,
        name: m.name,
        version: m.version,
        description: m.description,
        category: m.category,
        targetOs: m.targetOs,
        dependencies: m.dependencies,
        requiredBinaries: m.requiredBinaries.map((bin) => ({
          name: bin,
          ...resolveBinary(bin),
        })),
        allowMissingBinariesOnInstall: m.allowMissingBinariesOnInstall,
        ports: m.ports,
        systemdUnits: m.systemdUnits,
        uiComponent: m.uiComponent,
        installed: rec.installed,
        enabled: rec.enabled,
        installedAt: rec.installedAt,
        enabledAt: rec.enabledAt,
        dependents: this.getDependents(m.id),
        allocatedLeases: allLeases.filter((l) => l.ownerPlugin === m.id),
        instances: allInstances.filter((i) => i.pluginId === m.id),
        config: rec.config,
      };
    });
  }

  async installPlugin(pluginId: string): Promise<PluginSnapshotView> {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) throw new Error(`Plugin "${pluginId}" is not registered.`);
    const rec = this.getRecord(pluginId);
    if (rec.installed) {
      return this.listPlugins().find((p) => p.id === pluginId)!;
    }

    // Dependency check
    for (const depId of manifest.dependencies) {
      const depRec = this.getRecord(depId);
      if (!depRec.installed) {
        throw new Error(`Cannot install "${manifest.name}": required dependency "${depId}" is not installed.`);
      }
    }

    // Binary check (skipped only for plugins that ship their own host package provisioner)
    if (!manifest.allowMissingBinariesOnInstall) {
      for (const bin of manifest.requiredBinaries) {
        if (!resolveBinary(bin).available) {
          throw new Error(`Cannot install "${manifest.name}": required host binary "${bin}" was not found in PATH.`);
        }
      }
    }

    const ctx = this.createContext(pluginId);
    if (manifest.onInstall) {
      await manifest.onInstall(ctx);
    }

    rec.installed = true;
    rec.installedAt = new Date().toISOString();
    store.save();
    eventBus.emit('plugin:lifecycle', { pluginId, action: 'install' });
    return this.listPlugins().find((p) => p.id === pluginId)!;
  }

  async enablePlugin(pluginId: string): Promise<PluginSnapshotView> {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) throw new Error(`Plugin "${pluginId}" is not registered.`);
    const rec = this.getRecord(pluginId);
    if (!rec.installed) {
      throw new Error(`Plugin "${manifest.name}" must be installed before enabling.`);
    }
    if (rec.enabled) {
      return this.listPlugins().find((p) => p.id === pluginId)!;
    }

    // Dependency check: all dependencies must be enabled
    for (const depId of manifest.dependencies) {
      const depRec = this.getRecord(depId);
      if (!depRec.enabled) {
        throw new Error(`Cannot enable "${manifest.name}": dependency "${depId}" must be enabled first.`);
      }
    }

    await this.activateRuntime(manifest);
    rec.enabled = true;
    rec.enabledAt = new Date().toISOString();
    store.save();
    eventBus.emit('plugin:lifecycle', { pluginId, action: 'enable' });
    return this.listPlugins().find((p) => p.id === pluginId)!;
  }

  async disablePlugin(pluginId: string): Promise<PluginSnapshotView> {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) throw new Error(`Plugin "${pluginId}" is not registered.`);
    const rec = this.getRecord(pluginId);
    if (!rec.enabled) {
      return this.listPlugins().find((p) => p.id === pluginId)!;
    }

    // Reverse dependency check
    for (const depId of this.getDependents(pluginId)) {
      const dependentRec = this.getRecord(depId);
      if (dependentRec.enabled) {
        throw new Error(`Cannot disable "${manifest.name}": enabled plugin "${depId}" depends on it.`);
      }
    }

    await this.deactivateRuntime(manifest);
    rec.enabled = false;
    store.save();
    eventBus.emit('plugin:lifecycle', { pluginId, action: 'disable' });
    return this.listPlugins().find((p) => p.id === pluginId)!;
  }

  async removePlugin(pluginId: string): Promise<PluginSnapshotView> {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) throw new Error(`Plugin "${pluginId}" is not registered.`);
    const rec = this.getRecord(pluginId);

    // Reverse dependency check
    for (const depId of this.getDependents(pluginId)) {
      const dependentRec = this.getRecord(depId);
      if (dependentRec.installed) {
        throw new Error(`Cannot remove "${manifest.name}": installed plugin "${depId}" depends on it.`);
      }
    }

    if (rec.enabled) {
      await this.deactivateRuntime(manifest);
      rec.enabled = false;
    }

    const ctx = this.createContext(pluginId);
    if (manifest.onRemove) {
      await manifest.onRemove(ctx);
    }

    rec.installed = false;
    rec.installedAt = null;
    rec.enabledAt = null;
    store.save();
    eventBus.emit('plugin:lifecycle', { pluginId, action: 'remove' });
    return this.listPlugins().find((p) => p.id === pluginId)!;
  }

  exportAllPluginStates(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [id, manifest] of this.manifests.entries()) {
      const ctx = this.createContext(id);
      out[id] = manifest.exportState ? manifest.exportState(ctx) : ctx.getConfig();
    }
    return out;
  }

  importAllPluginStates(data: Record<string, Record<string, unknown>>): void {
    for (const [id, manifest] of this.manifests.entries()) {
      const payload = data[id];
      if (!payload || typeof payload !== 'object') continue;
      const ctx = this.createContext(id);
      if (manifest.importState) {
        manifest.importState(ctx, payload);
      } else {
        ctx.setConfig(payload);
      }
    }
  }

  async resyncAfterRestore(): Promise<void> {
    // Tear down all active runtimes, then re-boot enabled plugins cleanly
    for (const manifest of this.manifests.values()) {
      this.mountedRouters.delete(manifest.id);
      audioRegistry.unregisterPluginTargets(manifest.id);
    }
    await this.bootEnabledPlugins();
  }

  /**
   * Automatic fail-closed Express router for /api/plugins/:pluginId/*
   * Every plugin route automatically receives Admin Auth + CSRF Protection + Enabled Gate.
   */
  createPluginMountRouter(): Router {
    const router = express.Router();
    router.use(requireAdminAuth, requireCsrfProtection);

    router.use('/:pluginId', (req: Request, res: Response, next: NextFunction) => {
      const pluginId = req.params.pluginId;
      const rec = store.get().plugins[pluginId];
      if (!rec || !rec.installed || !rec.enabled) {
        res.status(404).json({ error: `Plugin "${pluginId}" is not active.` });
        return;
      }
      const pluginRouter = this.mountedRouters.get(pluginId);
      if (!pluginRouter) {
        res.status(404).json({ error: `Plugin "${pluginId}" exposes no HTTP router.` });
        return;
      }
      pluginRouter(req, res, next);
    });

    return router;
  }
}

export const pluginRegistry = new PluginRegistry();
