import React, { useEffect, useState } from 'react';
import { Play, RefreshCw, RotateCw, Square, Terminal } from 'lucide-react';
import { apiRequest } from '../api';
import type { JournalEntry, ManagedInstance, SystemdPolicy } from '../types';

interface SystemdViewProps {
  hostMode: 'systemd' | 'sandbox-managed';
  policy: SystemdPolicy;
  instances: ManagedInstance[];
  onRefresh: () => Promise<void>;
}

export const SystemdView: React.FC<SystemdViewProps> = ({
  hostMode,
  policy,
  instances,
  onRefresh,
}) => {
  const [selectedUnit, setSelectedUnit] = useState<string | null>(instances[0]?.unitName || null);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [loadingJournal, setLoadingJournal] = useState(false);
  const [busyUnit, setBusyUnit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedUnit && instances.length > 0) {
      setSelectedUnit(instances[0].unitName);
    } else if (selectedUnit && !instances.some((i) => i.unitName === selectedUnit)) {
      setSelectedUnit(instances[0]?.unitName || null);
    }
  }, [instances, selectedUnit]);

  const fetchJournal = async (unitName: string) => {
    setLoadingJournal(true);
    try {
      const res = await apiRequest<{ unit: string; entries: JournalEntry[] }>(
        `/api/core/systemd/units/${encodeURIComponent(unitName)}/journal?lines=80`
      );
      setJournal(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read unit journal.');
    } finally {
      setLoadingJournal(false);
    }
  };

  useEffect(() => {
    if (selectedUnit) {
      void fetchJournal(selectedUnit);
    } else {
      setJournal([]);
    }
  }, [selectedUnit]);

  const handleControl = async (
    unitName: string,
    action: 'start' | 'stop' | 'restart' | 'enable' | 'disable'
  ) => {
    setBusyUnit(unitName);
    setError(null);
    try {
      await apiRequest(`/api/core/systemd/units/${encodeURIComponent(unitName)}/${action}`, {
        method: 'POST',
      });
      await onRefresh();
      if (selectedUnit === unitName) {
        await fetchJournal(unitName);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} unit.`);
    } finally {
      setBusyUnit(null);
    }
  };

  const handleToggleBootDefault = async () => {
    setError(null);
    try {
      await apiRequest('/api/core/systemd/policy', {
        method: 'PUT',
        body: { disabledAtBootByDefault: !policy.disabledAtBootByDefault },
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update boot policy.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          Systemd & Instance Isolation Engine
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Fixed-argument systemctl/journalctl execution enforcing isolated @&lt;slug&gt; templated units and confined instance roots.
        </p>
      </div>

      {/* Isolation Policy Bar */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 text-xs font-mono">
          <div className="text-slate-500 dark:text-[#8B98A9]">
            Instance Confinement Root:{' '}
            <span className="text-slate-900 dark:text-[#E6EDF3] font-semibold">
              {policy.instanceRoot}/&lt;slug&gt;/
            </span>
          </div>
          <div className="text-slate-500 dark:text-[#8B98A9]">
            Host Execution Mode:{' '}
            <span className="text-amber-600 dark:text-amber-400 font-semibold">{hostMode}</span>
            {hostMode === 'sandbox-managed' && (
              <span className="font-sans text-slate-500 dark:text-[#7B8899]">
                {' '}
                — systemd is not PID 1 in this container; fixed-argument runner switches to native systemctl automatically on Debian/Pi hosts.
              </span>
            )}
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 shrink-0 cursor-pointer">
          <input
            type="checkbox"
            checked={policy.disabledAtBootByDefault}
            onChange={handleToggleBootDefault}
            className="rounded border-slate-300 dark:border-[#243044] text-amber-500 focus:ring-amber-500"
          />
          <span>New instances disabled at boot by default</span>
        </label>
      </section>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      {/* Managed Units Table */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736]">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            Templated Plugin Units ({instances.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                <th className="py-2.5 px-4">Unit Name</th>
                <th className="py-2.5 px-4">Isolated Directory</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-4">Boot Policy</th>
                <th className="py-2.5 px-4 text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono">
              {instances.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-4 text-center font-sans text-slate-500 dark:text-[#8B98A9]">
                    No managed plugin instances registered. Enable a plugin in the Plugin Registry to provision an isolated unit.
                  </td>
                </tr>
              ) : (
                instances.map((inst) => {
                  const isBusy = busyUnit === inst.unitName;
                  const isSelected = selectedUnit === inst.unitName;
                  return (
                    <tr
                      key={inst.unitName}
                      onClick={() => setSelectedUnit(inst.unitName)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-amber-500/5'
                          : 'hover:bg-slate-50 dark:hover:bg-[#141B27]'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{inst.unitName}</div>
                        <div className="text-[11px] font-sans text-slate-500 dark:text-[#7B8899]">
                          {inst.description}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{inst.instanceDir}</td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={
                            inst.state === 'active'
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : inst.state === 'failed'
                              ? 'text-rose-500 font-semibold'
                              : 'text-slate-500 dark:text-[#8B98A9]'
                          }
                        >
                          {inst.state === 'active' ? 'Active (Running)' : inst.state}
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleControl(inst.unitName, inst.enabledAtBoot ? 'disable' : 'enable');
                          }}
                          className="underline decoration-dotted underline-offset-4 text-slate-700 dark:text-slate-300 hover:text-amber-500 cursor-pointer"
                        >
                          {inst.enabledAtBoot ? 'Enabled at boot' : 'Disabled at boot'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={isBusy || inst.state === 'active'}
                            onClick={() => handleControl(inst.unitName, 'start')}
                            title="Start unit"
                            className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || inst.state !== 'active'}
                            onClick={() => handleControl(inst.unitName, 'stop')}
                            title="Stop unit"
                            className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-rose-500 hover:bg-rose-500/10 disabled:opacity-40 cursor-pointer"
                          >
                            <Square className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleControl(inst.unitName, 'restart')}
                            title="Restart unit"
                            className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-amber-500 hover:bg-amber-500/10 disabled:opacity-40 cursor-pointer"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Journalctl Viewer */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            <Terminal className="w-4 h-4 text-amber-500" />
            <span>Journal Output {selectedUnit ? `— ${selectedUnit}` : ''}</span>
          </div>
          {selectedUnit && (
            <button
              type="button"
              onClick={() => fetchJournal(selectedUnit)}
              disabled={loadingJournal}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#243044] rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#18202D] flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingJournal ? 'animate-spin' : ''}`} />
              <span>Refresh Logs</span>
            </button>
          )}
        </div>

        <div className="bg-[#090C11] text-[#CBD5E1] font-mono text-xs p-4 max-h-72 overflow-y-auto space-y-1">
          {journal.length === 0 ? (
            <div className="text-slate-500">No journal entries captured yet for this unit.</div>
          ) : (
            journal.map((line, i) => (
              <div key={`${line.timestamp}-${i}`} className="flex gap-3 leading-relaxed">
                <span className="text-slate-500 shrink-0 tabular-nums">
                  {new Date(line.timestamp).toLocaleTimeString([], { hour12: false })}
                </span>
                <span
                  className={`shrink-0 w-11 ${
                    line.level === 'ERROR'
                      ? 'text-rose-400'
                      : line.level === 'WARN'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {line.level}
                </span>
                <span className="break-all text-slate-200">{line.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
