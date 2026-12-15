import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, GitBranch, RefreshCw, XCircle } from 'lucide-react';
import { apiRequest } from '../api';
import type { PluginSnapshotView } from '../types';

interface PluginRegistryViewProps {
  plugins: PluginSnapshotView[];
  onLifecycleComplete: () => Promise<void>;
  onOpenPluginUi: (pluginId: string) => void;
}

export const PluginRegistryView: React.FC<PluginRegistryViewProps> = ({
  plugins,
  onLifecycleComplete,
  onOpenPluginUi,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await onLifecycleComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh plugin registry.');
    } finally {
      setRefreshing(false);
    }
  };

  const runAction = async (pluginId: string, action: 'install' | 'enable' | 'disable' | 'remove') => {
    setBusyId(`${pluginId}:${action}`);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/core/plugins/${encodeURIComponent(pluginId)}/${action}`, {
        method: 'POST',
      });
      await onLifecycleComplete();
      setNotice(`Plugin "${pluginId}" ${action} action completed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} plugin.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Plugin Registry &amp; Dependency Tree
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            Strict manifest validation, host binary verification, topological dependency enforcement, and automatic fail-closed API mounting.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>Refresh Registry</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400">
          {notice}
        </div>
      )}

      {/* Dependency Tree Overview */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] mb-3">
          <GitBranch className="w-4 h-4 text-amber-500" />
          <span>Active Dependency Graph & Drop-In Architecture</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-2">
            <div className="font-medium text-slate-500 dark:text-[#8B98A9]">
              Registered Plugins ({plugins.length})
            </div>
            <div className="font-mono space-y-1.5 text-slate-700 dark:text-slate-300">
              {plugins.map((p) => (
                <div key={p.id} className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{p.id}</span>
                  <span className="text-slate-400">
                    ({p.enabled ? 'Enabled' : p.installed ? 'Installed' : 'Available'})
                  </span>
                  {p.dependencies.length > 0 && (
                    <>
                      <ArrowRight className="w-3 h-3 text-amber-500" />
                      <span className="text-slate-500 dark:text-[#8B98A9]">
                        requires {p.dependencies.join(', ')}
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2 md:border-l md:border-slate-200 md:dark:border-[#1E2736] md:pl-5">
            <div className="font-medium text-slate-500 dark:text-[#8B98A9]">Plugin Milestone Architecture</div>
            <div className="font-mono space-y-1.5 text-slate-600 dark:text-[#9AA7B8]">
              <div>
                Plugin #1: <span className="text-emerald-600 dark:text-emerald-400 font-semibold">allstarlink3</span> · Registered (Debian 13 Trixie · asl3 + asl3-update-nodelist)
              </div>
              <div>
                Plugin #2: <span className="text-emerald-600 dark:text-emerald-400 font-semibold">asl-connections</span> · Registered (ASL Connections, Loop Detection, Schedules &amp; CLI · Nested under ASL3)
              </div>
              <div>
                Plugin #3: <span className="text-emerald-600 dark:text-emerald-400 font-semibold">simpleusb-tune</span> · Registered (Graphical SimpleUSB Tune &amp; Live RX Meter · Nested under ASL3)
              </div>
              <div>
                Plugin #4: <span className="text-emerald-600 dark:text-emerald-400 font-semibold">sa818</span> · Registered (Optional SA818 Radio Configurator · Nested under ASL3)
              </div>
              <div>
                Next Slot: <span className="text-slate-900 dark:text-[#E6EDF3]">dvswitch</span> · Pools md380-emu + dvswitch-usrp · AudioTarget DVSwitch
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Plugin Manifest List */}
      <div className="space-y-4">
        {plugins.map((plugin) => {
          const isBusy = busyId?.startsWith(`${plugin.id}:`) || false;
          return (
            <section
              key={plugin.id}
              className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4"
            >
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-[#8B98A9] font-mono">
                    <span className="text-base font-sans font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      {plugin.name}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{plugin.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>v{plugin.version}</span>
                    <span aria-hidden="true">·</span>
                    <span>{plugin.category}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        plugin.enabled
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : plugin.installed
                          ? 'text-amber-600 dark:text-amber-400 font-medium'
                          : 'text-slate-500 dark:text-[#8B98A9]'
                      }
                    >
                      {plugin.enabled ? 'Enabled' : plugin.installed ? 'Installed (Disabled)' : 'Not Installed'}
                    </span>
                  </div>
                  <p className="text-sm text-slate-600 dark:text-[#9AA7B8] max-w-3xl">
                    {plugin.description}
                  </p>
                </div>

                {/* Lifecycle Actions */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!plugin.installed && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => runAction(plugin.id, 'install')}
                      className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
                    >
                      Install Plugin
                    </button>
                  )}

                  {plugin.installed && !plugin.enabled && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => runAction(plugin.id, 'enable')}
                        className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
                      >
                        Enable
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => runAction(plugin.id, 'remove')}
                        className="px-3.5 py-2 text-xs font-medium border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 rounded-md whitespace-nowrap cursor-pointer"
                      >
                        Remove
                      </button>
                    </>
                  )}

                  {plugin.installed && plugin.enabled && (
                    <>
                      {plugin.uiComponent && (
                        <button
                          type="button"
                          onClick={() => onOpenPluginUi(plugin.id)}
                          className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
                        >
                          Open Plugin Console
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => runAction(plugin.id, 'disable')}
                        className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-md whitespace-nowrap cursor-pointer"
                      >
                        Disable
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Manifest Inspection Grid */}
              <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-[#8B98A9] mb-1">Dependencies</div>
                  <div className="font-mono text-slate-800 dark:text-slate-200">
                    {plugin.dependencies.length > 0 ? plugin.dependencies.join(', ') : 'None (root plugin)'}
                  </div>
                  {plugin.dependents.length > 0 && (
                    <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                      Required by: {plugin.dependents.join(', ')}
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-slate-500 dark:text-[#8B98A9] mb-1">Required Binaries</div>
                  <div className="space-y-1 font-mono">
                    {plugin.requiredBinaries.map((bin) => (
                      <div key={bin.name} className="flex items-center gap-1.5">
                        {bin.available ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                        )}
                        <span className="text-slate-800 dark:text-slate-200">{bin.name}</span>
                        {bin.path && (
                          <span className="text-[11px] text-slate-400 truncate">{bin.path}</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 dark:text-[#8B98A9] mb-1">Port Leases</div>
                  <div className="font-mono text-slate-800 dark:text-slate-200 space-y-0.5">
                    {plugin.allocatedLeases.length > 0 ? (
                      plugin.allocatedLeases.map((l) => (
                        <div key={l.id}>
                          {l.protocol.toUpperCase()} {l.port} ({l.poolId || 'direct'})
                        </div>
                      ))
                    ) : plugin.ports.length > 0 ? (
                      <div className="text-slate-500 dark:text-[#7B8899]">
                        Declares {plugin.ports.map((p) => `${p.protocol.toUpperCase()} (${p.poolId || p.preferredPort})`).join(', ')}
                      </div>
                    ) : (
                      <div className="text-slate-500 dark:text-[#7B8899]">None (Local Hardware / Utility)</div>
                    )}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 dark:text-[#8B98A9] mb-1">Systemd Units & Route</div>
                  <div className="font-mono text-slate-800 dark:text-slate-200 space-y-0.5">
                    <div>{plugin.systemdUnits.length > 0 ? plugin.systemdUnits.join(', ') : 'On-demand (No daemon)'}</div>
                    <div className="text-[11px] text-slate-500 dark:text-[#7B8899]">
                      /api/plugins/{plugin.id}/* (Auth+CSRF)
                    </div>
                  </div>
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
