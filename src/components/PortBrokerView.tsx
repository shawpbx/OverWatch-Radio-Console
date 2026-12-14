import React, { useMemo, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiRequest } from '../api';
import type { PortBrokerSummary, Protocol } from '../types';

interface PortBrokerViewProps {
  ports: PortBrokerSummary;
  onRefresh: () => Promise<void>;
}

export const PortBrokerView: React.FC<PortBrokerViewProps> = ({ ports, onRefresh }) => {
  const [scanning, setScanning] = useState(false);
  const [protoFilter, setProtoFilter] = useState<'all' | 'tcp' | 'udp'>('all');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Allocate from pool form
  const [allocPoolId, setAllocPoolId] = useState(ports.pools[0]?.id || 'md380-emu');
  const [allocOwner, setAllocOwner] = useState('dvswitch-test');
  const [allocLabel, setAllocLabel] = useState('MD380 Vocoder Channel');

  // Manual lease form
  const [manualPort, setManualPort] = useState('50001');
  const [manualProto, setManualProto] = useState<Protocol>('udp');
  const [manualOwner, setManualOwner] = useState('manual');
  const [manualLabel, setManualLabel] = useState('Custom Bridge Port');

  // New pool modal/inline toggle
  const [showPoolForm, setShowPoolForm] = useState(false);
  const [newPoolId, setNewPoolId] = useState('');
  const [newPoolName, setNewPoolName] = useState('');
  const [newPoolProto, setNewPoolProto] = useState<Protocol>('udp');
  const [newPoolStart, setNewPoolStart] = useState('31000');
  const [newPoolEnd, setNewPoolEnd] = useState('31049');
  const [newPoolDesc, setNewPoolDesc] = useState('');

  const filteredSockets = useMemo(() => {
    return ports.hostSockets.filter((s) => protoFilter === 'all' || s.protocol === protoFilter);
  }, [ports.hostSockets, protoFilter]);

  const conflictLeaseIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of ports.conflicts) {
      for (const id of c.leaseIds) ids.add(id);
    }
    return ids;
  }, [ports.conflicts]);

  const handleScan = async () => {
    setScanning(true);
    setError(null);
    try {
      await apiRequest('/api/core/ports/scan', { method: 'POST' });
      await onRefresh();
      setNotice('Live host socket scan completed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Host scan failed.');
    } finally {
      setScanning(false);
    }
  };

  const handleAllocateFromPool = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const lease = await apiRequest<{ port: number; protocol: string }>('/api/core/ports/allocate', {
        method: 'POST',
        body: {
          poolId: allocPoolId,
          ownerPlugin: allocOwner,
          label: allocLabel,
        },
      });
      await onRefresh();
      setNotice(`Allocated free port ${lease.protocol.toUpperCase()} ${lease.port} from pool "${allocPoolId}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pool allocation failed.');
    }
  };

  const handleManualLease = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const lease = await apiRequest<{ port: number; protocol: string }>('/api/core/ports/leases', {
        method: 'POST',
        body: {
          port: Number(manualPort),
          protocol: manualProto,
          ownerPlugin: manualOwner,
          label: manualLabel,
        },
      });
      await onRefresh();
      setNotice(`Registered lease for ${lease.protocol.toUpperCase()} ${lease.port}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create lease.');
    }
  };

  const handleReleaseLease = async (leaseId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/core/ports/leases/${encodeURIComponent(leaseId)}`, { method: 'DELETE' });
      await onRefresh();
      setNotice('Port lease released.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to release lease.');
    }
  };

  const handleCreatePool = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/core/ports/pools', {
        method: 'POST',
        body: {
          id: newPoolId,
          name: newPoolName,
          protocol: newPoolProto,
          startPort: Number(newPoolStart),
          endPort: Number(newPoolEnd),
          description: newPoolDesc,
        },
      });
      setShowPoolForm(false);
      setNewPoolId('');
      setNewPoolName('');
      setNewPoolDesc('');
      await onRefresh();
      setNotice('Named port pool created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create port pool.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Central Port Broker
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            Global UDP/TCP lease registry, named port pools, live host socket scanning ({ports.scanSource}), and conflict detection.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowPoolForm((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Pool</span>
          </button>
          <button
            type="button"
            onClick={handleScan}
            disabled={scanning}
            className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>Rescan Host Sockets</span>
          </button>
        </div>
      </div>

      {/* Conflict Alert Banner */}
      {ports.conflicts.length > 0 && (
        <div className="border border-rose-500/40 bg-rose-500/10 rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {ports.conflicts.length} Port Conflict{ports.conflicts.length > 1 ? 's' : ''} Detected
            </span>
          </div>
          <ul className="space-y-1 text-xs font-mono text-rose-700 dark:text-rose-300">
            {ports.conflicts.map((c) => (
              <li key={c.id}>{c.detail}</li>
            ))}
          </ul>
        </div>
      )}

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

      {/* Optional Add Pool Form */}
      {showPoolForm && (
        <form
          onSubmit={handleCreatePool}
          className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end"
        >
          <div>
            <label className="block text-xs text-slate-500 dark:text-[#8B98A9] mb-1">Pool ID</label>
            <input
              type="text"
              required
              placeholder="ysf-bridge"
              value={newPoolId}
              onChange={(e) => setNewPoolId(e.target.value)}
              className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-500 dark:text-[#8B98A9] mb-1">Pool Name</label>
            <input
              type="text"
              required
              placeholder="YSF Reflector Bridge Pool"
              value={newPoolName}
              onChange={(e) => setNewPoolName(e.target.value)}
              className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 dark:text-[#8B98A9] mb-1">Proto</label>
            <select
              value={newPoolProto}
              onChange={(e) => setNewPoolProto(e.target.value as Protocol)}
              className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            >
              <option value="udp">UDP</option>
              <option value="tcp">TCP</option>
            </select>
          </div>
          <div className="flex gap-2">
            <div>
              <label className="block text-xs text-slate-500 dark:text-[#8B98A9] mb-1">Start</label>
              <input
                type="number"
                required
                min={1024}
                max={65534}
                value={newPoolStart}
                onChange={(e) => setNewPoolStart(e.target.value)}
                className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 dark:text-[#8B98A9] mb-1">End</label>
              <input
                type="number"
                required
                min={1025}
                max={65535}
                value={newPoolEnd}
                onChange={(e) => setNewPoolEnd(e.target.value)}
                className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
          </div>
          <button
            type="submit"
            className="h-9 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md whitespace-nowrap cursor-pointer"
          >
            Create Pool
          </button>
          <div className="md:col-span-6">
            <input
              type="text"
              placeholder="Description (e.g. Reserved UDP ports for YSF/DMR bridge instances)"
              value={newPoolDesc}
              onChange={(e) => setNewPoolDesc(e.target.value)}
              className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
          </div>
        </form>
      )}

      {/* Named Port Pools + Dynamic Free-Port Allocation */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736]">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">Named Port Pools</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                  <th className="py-2.5 px-4">Pool ID</th>
                  <th className="py-2.5 px-4">Protocol & Range</th>
                  <th className="py-2.5 px-4">Description</th>
                  <th className="py-2.5 px-4 text-right">Leased</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs">
                {ports.pools.map((pool) => {
                  const total = pool.endPort - pool.startPort + 1;
                  const used = ports.leases.filter((l) => l.poolId === pool.id).length;
                  return (
                    <tr key={pool.id} className="hover:bg-slate-50 dark:hover:bg-[#141B27]">
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap">
                        {pool.id}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                        {pool.protocol.toUpperCase()} {pool.startPort}–{pool.endPort}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-[#9AA7B8]">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{pool.name}</div>
                        <div className="text-[11px]">{pool.description}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {used} / {total}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Dynamic Allocator Form */}
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Dynamic Free-Port Allocator
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
              Scans active leases and live host sockets to assign the next uncontested port.
            </p>
          </div>
          <form onSubmit={handleAllocateFromPool} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Target Pool</label>
              <select
                value={allocPoolId}
                onChange={(e) => setAllocPoolId(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              >
                {ports.pools.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} ({p.protocol.toUpperCase()} {p.startPort}–{p.endPort})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Owner Plugin / Service</label>
              <input
                type="text"
                required
                value={allocOwner}
                onChange={(e) => setAllocOwner(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">Lease Purpose Label</label>
              <input
                type="text"
                required
                value={allocLabel}
                onChange={(e) => setAllocLabel(e.target.value)}
                className="w-full h-9 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
              />
            </div>
            <button
              type="submit"
              className="w-full h-9 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-md cursor-pointer"
            >
              Allocate Next Free Port
            </button>
          </form>
        </section>
      </div>

      {/* Global Lease Registry + Manual Lease */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Global UDP/TCP Lease Registry ({ports.leases.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Every port claimed by OverWatch Core, installed plugins, or manual operator reservations
            </p>
          </div>

          <form onSubmit={handleManualLease} className="flex flex-wrap items-center gap-2">
            <select
              value={manualProto}
              onChange={(e) => setManualProto(e.target.value as Protocol)}
              className="h-8 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            >
              <option value="udp">UDP</option>
              <option value="tcp">TCP</option>
            </select>
            <input
              type="number"
              min={1}
              max={65535}
              required
              value={manualPort}
              onChange={(e) => setManualPort(e.target.value)}
              placeholder="Port"
              className="w-24 h-8 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
            <input
              type="text"
              required
              value={manualOwner}
              onChange={(e) => setManualOwner(e.target.value)}
              placeholder="Owner"
              className="w-28 h-8 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
            <input
              type="text"
              required
              value={manualLabel}
              onChange={(e) => setManualLabel(e.target.value)}
              placeholder="Label"
              className="w-40 h-8 px-2.5 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
            />
            <button
              type="submit"
              className="h-8 px-3 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-800 dark:text-slate-200 rounded-md whitespace-nowrap cursor-pointer"
            >
              Reserve Port
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                <th className="py-2.5 px-4">Port</th>
                <th className="py-2.5 px-4">Proto</th>
                <th className="py-2.5 px-4">Owner</th>
                <th className="py-2.5 px-4">Pool</th>
                <th className="py-2.5 px-4">Label</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono tabular-nums">
              {ports.leases.map((lease) => {
                const conflicted = conflictLeaseIds.has(lease.id);
                return (
                  <tr
                    key={lease.id}
                    className={
                      conflicted
                        ? 'bg-rose-500/5'
                        : 'hover:bg-slate-50 dark:hover:bg-[#141B27]'
                    }
                  >
                    <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      {lease.port}
                    </td>
                    <td className="py-2.5 px-4 uppercase text-slate-600 dark:text-slate-300">
                      {lease.protocol}
                    </td>
                    <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">
                      {lease.ownerPlugin}
                      {lease.instanceSlug ? `@${lease.instanceSlug}` : ''}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 dark:text-[#8B98A9]">
                      {lease.poolId || 'direct'}
                    </td>
                    <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">
                      {lease.label}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {conflicted ? (
                        <span className="text-rose-500 font-semibold">Conflict</span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400">Clear</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {lease.id !== 'lease-core-webui' ? (
                        <button
                          type="button"
                          onClick={() => handleReleaseLease(lease.id)}
                          aria-label={`Release port ${lease.port}`}
                          className="p-1 text-slate-400 hover:text-rose-500 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">Protected</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Host Socket Scan Table */}
      <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Live Host Socket Table ({filteredSockets.length})
            </h2>
            <p className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
              Source: {ports.scanSource} · Last scanned {new Date(ports.scannedAt).toLocaleTimeString([], { hour12: false })}
            </p>
          </div>
          <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded-md">
            {(['all', 'tcp', 'udp'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setProtoFilter(f)}
                className={`px-2.5 py-1 text-xs font-mono uppercase rounded transition-colors cursor-pointer ${
                  protoFilter === f
                    ? 'bg-white dark:bg-[#1B2433] text-slate-900 dark:text-[#E6EDF3]'
                    : 'text-slate-500 dark:text-[#8B98A9]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                <th className="py-2 px-4">Protocol</th>
                <th className="py-2 px-4">Family</th>
                <th className="py-2 px-4">Bind Address</th>
                <th className="py-2 px-4">Port</th>
                <th className="py-2 px-4">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono tabular-nums">
              {filteredSockets.map((sock, idx) => (
                <tr key={`${sock.protocol}-${sock.localAddress}-${sock.port}-${idx}`}>
                  <td className="py-2 px-4 uppercase text-slate-700 dark:text-slate-300">{sock.protocol}</td>
                  <td className="py-2 px-4 text-slate-500 dark:text-[#8B98A9]">{sock.family}</td>
                  <td className="py-2 px-4 text-slate-700 dark:text-slate-300">{sock.localAddress}</td>
                  <td className="py-2 px-4 font-semibold text-slate-900 dark:text-[#E6EDF3]">{sock.port}</td>
                  <td className="py-2 px-4 text-slate-500 dark:text-[#8B98A9]">{sock.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
