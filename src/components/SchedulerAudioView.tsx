import React, { useState } from 'react';
import { Play, Plus, Radio, Trash2 } from 'lucide-react';
import { apiRequest } from '../api';
import type { AudioTarget, ScheduledJob } from '../types';

interface SchedulerAudioViewProps {
  audioTargets: AudioTarget[];
  jobs: ScheduledJob[];
  onRefresh: () => Promise<void>;
}

export const SchedulerAudioView: React.FC<SchedulerAudioViewProps> = ({
  audioTargets,
  jobs,
  onRefresh,
}) => {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testMessages, setTestMessages] = useState<Record<string, string>>({});

  // New Job form
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'cron' | 'interval'>('cron');
  const [schedule, setSchedule] = useState('0 * * * *');
  const [actionType, setActionType] = useState<ScheduledJob['actionType']>('announcement');
  const [targetAudioId, setTargetAudioId] = useState(audioTargets[0]?.id || '');
  const [payload, setPayload] = useState('');

  const handleKeyUp = async (target: AudioTarget) => {
    setError(null);
    setNotice(null);
    try {
      const msg = testMessages[target.id] || `Console Audio Test on ${target.name}`;
      await apiRequest(`/api/core/audio-targets/${encodeURIComponent(target.id)}/key-up`, {
        method: 'POST',
        body: { message: msg, durationMs: 2000 },
      });
      await onRefresh();
      setNotice(`Keyed up ${target.name} (2.0s TX).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to key audio target.');
    }
  };

  const handleKeyDown = async (target: AudioTarget) => {
    setError(null);
    try {
      await apiRequest(`/api/core/audio-targets/${encodeURIComponent(target.id)}/key-down`, {
        method: 'POST',
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to release target.');
    }
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/core/scheduler', {
        method: 'POST',
        body: {
          name,
          kind,
          schedule,
          enabled: true,
          actionType,
          targetAudioId: targetAudioId || null,
          payload,
        },
      });
      setName('');
      setPayload('');
      await onRefresh();
      setNotice('Scheduled job registered.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create scheduled job.');
    }
  };

  const handleRunNow = async (jobId: string) => {
    setError(null);
    setNotice(null);
    try {
      const result = await apiRequest<ScheduledJob>(`/api/core/scheduler/${encodeURIComponent(jobId)}/run`, {
        method: 'POST',
      });
      await onRefresh();
      setNotice(`Executed "${result.name}": ${result.lastOutput || 'OK'}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Job execution failed.');
    }
  };

  const handleToggleJob = async (job: ScheduledJob) => {
    setError(null);
    try {
      await apiRequest(`/api/core/scheduler/${encodeURIComponent(job.id)}`, {
        method: 'PATCH',
        body: { enabled: !job.enabled },
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update job.');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/core/scheduler/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete job.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          Core Scheduler & Audio Target Registry
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Unified audio bus for ASL3, DVSwitch, and Diagnostic plugins paired with cron and interval scheduling for Announcements and Weather Alerts.
        </p>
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

      {/* Audio Target Registry */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736]">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            Audio Target Registry ({audioTargets.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
            Standard audio interface exposed by voice plugins so Announcements & Weather Alerts key up cleanly with mutex protection
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                <th className="py-2.5 px-4">Target ID & Name</th>
                <th className="py-2.5 px-4">Mode / Channel</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-4 text-right">TX Count</th>
                <th className="py-2.5 px-4 text-right">Manual Key-Up Test</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs">
              {audioTargets.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-4 text-center text-slate-500 dark:text-[#8B98A9]">
                    No audio targets registered. Enable RF Loopback & Diagnostics (or ASL3 / DVSwitch) to expose audio endpoints.
                  </td>
                </tr>
              ) : (
                audioTargets.map((target) => (
                  <tr key={target.id}>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{target.name}</div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                        {target.id} · plugin: {target.pluginId} · {target.sampleRate} Hz
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300">
                      {target.mode} / {target.channel}
                    </td>
                    <td className="py-3 px-4 font-mono whitespace-nowrap">
                      {target.busy ? (
                        <span className="text-amber-500 font-semibold">BUSY (TX)</span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400">IDLE (Ready)</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {target.txCount}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        <input
                          type="text"
                          value={testMessages[target.id] ?? ''}
                          onChange={(e) =>
                            setTestMessages((prev) => ({ ...prev, [target.id]: e.target.value }))
                          }
                          placeholder="Announcement text..."
                          className="h-8 w-44 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                        />
                        {target.busy ? (
                          <button
                            type="button"
                            onClick={() => handleKeyDown(target)}
                            className="h-8 px-3 text-xs font-semibold bg-rose-500 text-white rounded-md whitespace-nowrap cursor-pointer"
                          >
                            Release PTT
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleKeyUp(target)}
                            className="h-8 px-3 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            <Radio className="w-3.5 h-3.5" />
                            <span>Key Up</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Core Scheduler Table & New Job Form */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736]">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Scheduled Jobs ({jobs.length})
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                  <th className="py-2.5 px-4">Job & Owner</th>
                  <th className="py-2.5 px-4">Schedule</th>
                  <th className="py-2.5 px-4">Target Audio</th>
                  <th className="py-2.5 px-4">Last Run</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs">
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{job.name}</div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                        {job.pluginId} · {job.actionType}
                      </div>
                      {job.lastOutput && (
                        <div className="text-[11px] text-slate-500 dark:text-[#8B98A9] mt-0.5 max-w-xs truncate">
                          {job.lastOutput}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {job.kind}: {job.schedule}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-[#9AA7B8]">
                      {job.targetAudioId || 'None'}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-[#8B98A9] whitespace-nowrap">
                      {job.lastRunAt ? (
                        <div>
                          <span
                            className={
                              job.lastStatus === 'error'
                                ? 'text-rose-500 font-semibold'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }
                          >
                            {job.lastStatus.toUpperCase()}
                          </span>{' '}
                          · {job.runCount}x
                        </div>
                      ) : (
                        'Never'
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleToggleJob(job)}
                          className="text-xs font-mono underline decoration-dotted underline-offset-4 text-slate-700 dark:text-slate-300 hover:text-amber-500 cursor-pointer"
                        >
                          {job.enabled ? 'Enabled' : 'Paused'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRunNow(job.id)}
                          title="Run job immediately"
                          className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-amber-500 hover:bg-amber-500/10 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteJob(job.id)}
                          title="Delete job"
                          className="p-1.5 rounded border border-slate-200 dark:border-[#243044] text-slate-400 hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Create Scheduled Job Form */}
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            <Plus className="w-4 h-4 text-amber-500" />
            <span>Add Scheduled Job</span>
          </div>

          <form onSubmit={handleCreateJob} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Job Name</label>
              <input
                type="text"
                required
                placeholder="Top-of-Hour Net Announcement"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Type</label>
                <select
                  value={kind}
                  onChange={(e) => {
                    const next = e.target.value as 'cron' | 'interval';
                    setKind(next);
                    setSchedule(next === 'cron' ? '0 * * * *' : '10m');
                  }}
                  className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                >
                  <option value="cron">Cron (5-field)</option>
                  <option value="interval">Interval</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Schedule</label>
                <input
                  type="text"
                  required
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value)}
                  placeholder={kind === 'cron' ? '0 * * * *' : '30s / 5m'}
                  className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Action Category</label>
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value as ScheduledJob['actionType'])}
                className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                <option value="announcement">Voice Announcement</option>
                <option value="weather-check">Weather Alert Check</option>
                <option value="asl-macro">ASL Schedule Macro</option>
                <option value="diagnostic-ping">Diagnostic Loopback Ping</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Audio Target (Optional)</label>
              <select
                value={targetAudioId}
                onChange={(e) => setTargetAudioId(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                <option value="">None (Background job)</option>
                {audioTargets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} — {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Message / Macro Payload</label>
              <input
                type="text"
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                placeholder="Weekly ARES net begins at 20:00 local."
                className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>

            <button
              type="submit"
              className="w-full h-9 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md cursor-pointer"
            >
              Register Scheduled Job
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
