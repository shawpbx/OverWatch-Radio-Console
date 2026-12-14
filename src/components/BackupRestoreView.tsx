import React, { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { apiRequest } from '../api';

interface BackupRestoreViewProps {
  onRestored: () => Promise<void>;
}

interface SnapshotPayload {
  format: string;
  schemaVersion: number;
  exportedAt: string;
  checksumSha256: string;
  data: {
    station: { callsign: string; dmrId: string };
    portPools: unknown[];
    portLeases: unknown[];
    plugins: Record<string, { installed: boolean }>;
    jobs: Record<string, unknown>;
  };
}

export const BackupRestoreView: React.FC<BackupRestoreViewProps> = ({ onRestored }) => {
  const [lastSnapshot, setLastSnapshot] = useState<SnapshotPayload | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const snap = await apiRequest<SnapshotPayload>('/api/core/backup/export');
      setLastSnapshot(snap);
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `overwatch-${snap.data.station.callsign.toLowerCase()}-${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Exported verified snapshot (SHA-256 ${snap.checksumSha256.slice(0, 16)}...).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Snapshot export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawJson(String(reader.result || ''));
      setError(null);
    };
    reader.readAsText(file);
  };

  const handleRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      setError('Invalid JSON snapshot content.');
      return;
    }

    setBusy(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        summary: {
          restoredPools: number;
          restoredLeases: number;
          restoredPlugins: number;
          restoredJobs: number;
        };
      }>('/api/core/backup/restore', {
        method: 'POST',
        body: parsed,
      });
      await onRestored();
      setNotice(
        `Snapshot restored cleanly: ${res.summary.restoredPools} port pools, ${res.summary.restoredLeases} leases, ${res.summary.restoredPlugins} installed plugins, ${res.summary.restoredJobs} scheduled jobs.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          Backup & Restore
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Export and import integrity-verified JSON snapshots covering Core settings, Port Broker pools & leases, Systemd policy, Scheduler jobs, and every installed plugin&apos;s persisted state.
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

      {/* Export Section */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Export Full Console Snapshot
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-[#8B98A9]">
              Includes Station Identity, Port Broker leases, Systemd isolation policy, Scheduler jobs, and plugin state. Admin password hashes and active session tokens are excluded for safety.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleExport}
            className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-semibold text-xs rounded-md flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Snapshot JSON</span>
          </button>
        </div>

        {lastSnapshot && (
          <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] text-xs font-mono text-slate-600 dark:text-[#9AA7B8] space-y-1">
            <div>Exported At: {lastSnapshot.exportedAt}</div>
            <div className="break-all">SHA-256 Checksum: {lastSnapshot.checksumSha256}</div>
            <div>
              Contents: {lastSnapshot.data.station.callsign} (DMR {lastSnapshot.data.station.dmrId}) ·{' '}
              {lastSnapshot.data.portPools.length} pools · {lastSnapshot.data.portLeases.length} leases ·{' '}
              {Object.keys(lastSnapshot.data.jobs).length} jobs
            </div>
          </div>
        )}
      </section>

      {/* Restore Section */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
            Restore From Snapshot
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-[#8B98A9]">
            Upload an exported OverWatch snapshot JSON file or paste its contents below. SHA-256 checksum and port schemas are verified before applying.
          </p>
        </div>

        <form onSubmit={handleRestore} className="space-y-4">
          <div>
            <input
              type="file"
              accept="application/json,.json"
              onChange={handleFileUpload}
              className="block text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 dark:file:border-[#243044] file:text-xs file:font-medium file:bg-slate-100 dark:file:bg-[#18202D] file:text-slate-800 dark:file:text-slate-200 cursor-pointer"
            />
          </div>

          <textarea
            rows={8}
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            placeholder='{"format": "overwatch-core-snapshot", ...}'
            className="w-full p-3 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
          />

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || rawJson.trim().length === 0}
              className="px-4 py-2 border border-amber-500 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 disabled:opacity-50 font-semibold text-xs rounded-md flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Validate & Restore Snapshot</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
