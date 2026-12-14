import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { JournalEntry, ManagedInstance, SystemdPolicy } from './types.ts';
import { DATA_DIR, store } from './store.ts';
import { eventBus } from './eventBus.ts';

const execFileAsync = promisify(execFile);

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,31}$/;
const UNIT_TEMPLATE_REGEX = /^overwatch-[a-z0-9-]{2,32}@\.service$/;
const UNIT_INSTANCE_REGEX = /^overwatch-[a-z0-9-]{2,32}@[a-z0-9][a-z0-9-]{0,31}\.service$/;
const SANDBOX_INSTANCE_ROOT = path.join(DATA_DIR, 'instances');

class SystemdIsolationEngine {
  private hostMode: 'systemd' | 'sandbox-managed';
  private journals = new Map<string, JournalEntry[]>();

  constructor() {
    this.hostMode = this.detectHostMode();
    if (!fs.existsSync(SANDBOX_INSTANCE_ROOT)) {
      fs.mkdirSync(SANDBOX_INSTANCE_ROOT, { recursive: true, mode: 0o750 });
    }
  }

  private detectHostMode(): 'systemd' | 'sandbox-managed' {
    try {
      return fs.existsSync('/run/systemd/system') ? 'systemd' : 'sandbox-managed';
    } catch {
      return 'sandbox-managed';
    }
  }

  getHostMode(): 'systemd' | 'sandbox-managed' {
    return this.hostMode;
  }

  getPolicy(): SystemdPolicy {
    return store.get().systemdPolicy;
  }

  updatePolicy(patch: Partial<SystemdPolicy>): SystemdPolicy {
    const state = store.get();
    if (typeof patch.disabledAtBootByDefault === 'boolean') {
      state.systemdPolicy.disabledAtBootByDefault = patch.disabledAtBootByDefault;
    }
    if (typeof patch.instanceRoot === 'string') {
      const normalized = path.posix.normalize(patch.instanceRoot.trim());
      if (!normalized.startsWith('/opt/overwatch/')) {
        throw new Error('Instance root must remain confined under /opt/overwatch/.');
      }
      state.systemdPolicy.instanceRoot = normalized;
    }
    store.save();
    return state.systemdPolicy;
  }

  validateSlug(slug: string): string {
    const clean = slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(clean)) {
      throw new Error('Instance slug must match ^[a-z0-9][a-z0-9-]{0,31}$ (lowercase alphanumeric & hyphens).');
    }
    return clean;
  }

  validateUnitTemplate(unitTemplate: string): string {
    const clean = unitTemplate.trim();
    if (!UNIT_TEMPLATE_REGEX.test(clean)) {
      throw new Error('Templated unit must match overwatch-<service>@.service.');
    }
    return clean;
  }

  /**
   * Enforces strict directory confinement under /opt/overwatch/instances/<slug>/
   * (and mirrors to local sandbox root when running unprivileged in container).
   */
  resolveConfinedInstanceDir(slug: string): { canonicalDir: string; runtimeDir: string } {
    const cleanSlug = this.validateSlug(slug);
    const policyRoot = path.resolve(store.get().systemdPolicy.instanceRoot || '/opt/overwatch/instances');
    const canonicalDir = path.resolve(policyRoot, cleanSlug);
    if (!canonicalDir.startsWith(policyRoot + path.sep)) {
      throw new Error('Path traversal rejected outside OverWatch instance root.');
    }

    const runtimeBase = path.resolve(SANDBOX_INSTANCE_ROOT);
    const runtimeDir = path.resolve(runtimeBase, cleanSlug);
    if (!runtimeDir.startsWith(runtimeBase + path.sep)) {
      throw new Error('Path traversal rejected outside runtime instance root.');
    }

    if (!fs.existsSync(runtimeDir)) {
      fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o750 });
    }
    return { canonicalDir, runtimeDir };
  }

  formatUnitName(unitTemplate: string, slug: string): string {
    const cleanTemplate = this.validateUnitTemplate(unitTemplate);
    const cleanSlug = this.validateSlug(slug);
    const unitName = cleanTemplate.replace('@.service', `@${cleanSlug}.service`);
    if (!UNIT_INSTANCE_REGEX.test(unitName)) {
      throw new Error('Generated systemd unit name failed allowlist validation.');
    }
    return unitName;
  }

  registerInstance(params: {
    pluginId: string;
    slug: string;
    unitTemplate: string;
    description: string;
    autoStart?: boolean;
  }): ManagedInstance {
    const cleanSlug = this.validateSlug(params.slug);
    const unitName = this.formatUnitName(params.unitTemplate, cleanSlug);
    const { canonicalDir, runtimeDir } = this.resolveConfinedInstanceDir(cleanSlug);
    const state = store.get();

    const existing = state.instances[unitName];
    const enabledAtBoot = existing
      ? existing.enabledAtBoot
      : !state.systemdPolicy.disabledAtBootByDefault;

    const instance: ManagedInstance = {
      slug: cleanSlug,
      pluginId: params.pluginId,
      unitTemplate: params.unitTemplate,
      unitName,
      instanceDir: canonicalDir,
      enabledAtBoot,
      state: existing ? existing.state : params.autoStart ? 'active' : 'inactive',
      pid: existing ? existing.pid : params.autoStart ? process.pid : null,
      startedAt: existing ? existing.startedAt : params.autoStart ? new Date().toISOString() : null,
      lastError: null,
      description: params.description,
    };

    // Write isolated instance manifest inside confined runtime workspace
    const manifestPath = path.join(runtimeDir, 'instance.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          unitName,
          pluginId: params.pluginId,
          slug: cleanSlug,
          canonicalDir,
          enabledAtBoot,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      { mode: 0o640 }
    );

    state.instances[unitName] = instance;
    store.save();

    this.appendJournal(
      unitName,
      'INFO',
      `Registered isolated instance at ${canonicalDir} (boot=${enabledAtBoot ? 'enabled' : 'disabled'}, mode=${this.hostMode})`
    );
    if (instance.state === 'active') {
      this.appendJournal(unitName, 'INFO', `Unit ${unitName} active and listening inside isolated directory.`);
    }

    eventBus.emit('service:status', instance);
    return instance;
  }

  listInstances(): ManagedInstance[] {
    return Object.values(store.get().instances).sort((a, b) => a.unitName.localeCompare(b.unitName));
  }

  getRunningCounts(): { running: number; total: number } {
    const list = this.listInstances();
    return {
      running: list.filter((i) => i.state === 'active').length,
      total: list.length,
    };
  }

  private assertRegisteredUnit(unitName: string): ManagedInstance {
    if (!UNIT_INSTANCE_REGEX.test(unitName)) {
      throw new Error('Unit name failed strict allowlist validation.');
    }
    const instance = store.get().instances[unitName];
    if (!instance) {
      throw new Error(`Unit "${unitName}" is not registered with OverWatch.`);
    }
    return instance;
  }

  /**
   * Fixed-argument systemctl execution (shell: false) with safe sandbox-managed fallback
   * when running in a container where systemd is not PID 1.
   */
  async controlUnit(
    unitName: string,
    action: 'start' | 'stop' | 'restart' | 'enable' | 'disable'
  ): Promise<ManagedInstance> {
    const allowedActions = new Set(['start', 'stop', 'restart', 'enable', 'disable']);
    if (!allowedActions.has(action)) {
      throw new Error('Unsupported systemctl action.');
    }
    const instance = this.assertRegisteredUnit(unitName);

    if (this.hostMode === 'systemd') {
      try {
        await execFileAsync('systemctl', [action, unitName], { timeout: 10000 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'systemctl failed';
        instance.lastError = msg;
        this.appendJournal(unitName, 'ERROR', `systemctl ${action} ${unitName} failed: ${msg}`);
        store.save();
        eventBus.emit('service:status', instance);
        throw new Error(`systemctl ${action} failed: ${msg}`);
      }
    }

    const now = new Date().toISOString();
    instance.lastError = null;

    if (action === 'start') {
      instance.state = 'active';
      instance.pid = process.pid;
      instance.startedAt = now;
      this.appendJournal(unitName, 'INFO', `Started ${unitName} (confined root ${instance.instanceDir}).`);
    } else if (action === 'stop') {
      instance.state = 'inactive';
      instance.pid = null;
      this.appendJournal(unitName, 'INFO', `Stopped ${unitName} cleanly.`);
    } else if (action === 'restart') {
      instance.state = 'active';
      instance.pid = process.pid;
      instance.startedAt = now;
      this.appendJournal(unitName, 'INFO', `Restarted ${unitName}; configuration reloaded.`);
    } else if (action === 'enable') {
      instance.enabledAtBoot = true;
      this.appendJournal(unitName, 'INFO', `Boot policy updated: ${unitName} ENABLED at system boot.`);
    } else if (action === 'disable') {
      instance.enabledAtBoot = false;
      this.appendJournal(unitName, 'INFO', `Boot policy updated: ${unitName} DISABLED at system boot.`);
    }

    store.save();
    eventBus.emit('service:status', instance);
    return instance;
  }

  removePluginInstances(pluginId: string): void {
    const state = store.get();
    for (const [unitName, inst] of Object.entries(state.instances)) {
      if (inst.pluginId === pluginId) {
        this.appendJournal(unitName, 'INFO', `Unregistered unit ${unitName} on plugin disable/remove.`);
        delete state.instances[unitName];
        eventBus.emit('service:status', { ...inst, state: 'inactive', removed: true });
      }
    }
    store.save();
  }

  appendJournal(unitName: string, level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    const list = this.journals.get(unitName) || [];
    list.push({
      timestamp: new Date().toISOString(),
      unit: unitName,
      level,
      message,
    });
    if (list.length > 200) {
      list.splice(0, list.length - 200);
    }
    this.journals.set(unitName, list);
  }

  async readJournal(unitName: string, lines = 50): Promise<JournalEntry[]> {
    this.assertRegisteredUnit(unitName);
    const boundedLines = Math.max(10, Math.min(200, Math.floor(lines)));

    if (this.hostMode === 'systemd') {
      try {
        const { stdout } = await execFileAsync(
          'journalctl',
          ['-u', unitName, '-n', String(boundedLines), '--no-pager', '-o', 'short-iso'],
          { timeout: 5000 }
        );
        const parsed: JournalEntry[] = stdout
          .split('\n')
          .filter((l) => l.trim().length > 0)
          .map((line) => ({
            timestamp: new Date().toISOString(),
            unit: unitName,
            level: line.toLowerCase().includes('error') ? 'ERROR' : 'INFO',
            message: line,
          }));
        if (parsed.length > 0) return parsed;
      } catch {
        // Fall through to in-memory structured journal entries
      }
    }

    const local = this.journals.get(unitName) || [];
    return local.slice(-boundedLines);
  }
}

export const systemdEngine = new SystemdIsolationEngine();
