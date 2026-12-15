import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  Edit3,
  Plus,
  Radio,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AllStarConfig, AslFavoriteNode } from '../types/dvswitch';
import { authFetch } from '../lib/auth';

interface AslConnectionsListViewProps {
  allstar: AllStarConfig;
  onAllStarUpdated: (nextAllstar: AllStarConfig) => void;
  onNotice?: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export function AslConnectionsListView({
  allstar,
  onAllStarUpdated,
  onNotice,
}: AslConnectionsListViewProps) {
  const [favorites, setFavorites] = useState<AslFavoriteNode[]>(
    Array.isArray(allstar.favoriteNodes) ? allstar.favoriteNodes : []
  );
  const [nodeNumber, setNodeNumber] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFavorites(Array.isArray(allstar.favoriteNodes) ? allstar.favoriteNodes : []);
  }, [allstar.favoriteNodes]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await authFetch('/api/allstar/favorites');
        if (!res.ok) return;
        const data = (await res.json()) as { favorites?: AslFavoriteNode[] };
        if (!cancelled && Array.isArray(data.favorites)) {
          setFavorites(data.favorites);
        }
      } catch {
        // Non-fatal fallback to snapshot state
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const resetForm = () => {
    setNodeNumber('');
    setLabel('');
    setDescription('');
    setEditingId(null);
    setErrorMsg(null);
  };

  const startEdit = (item: AslFavoriteNode) => {
    setEditingId(item.id);
    setNodeNumber(item.nodeNumber);
    setLabel(item.label);
    setDescription(item.description ?? '');
    setConfirmDeleteId(null);
    setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNum = nodeNumber.replace(/\D/g, '').trim();
    const cleanLabel = label.trim();
    const cleanDesc = description.trim();

    if (!cleanNum) {
      setErrorMsg('Please enter a valid numeric AllStarLink node number.');
      return;
    }
    if (!cleanLabel) {
      setErrorMsg('Please enter a label or name for this node.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const isEdit = Boolean(editingId);
      const url = isEdit
        ? `/api/allstar/favorites/${encodeURIComponent(editingId!)}`
        : '/api/allstar/favorites';
      const res = await authFetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeNumber: cleanNum,
          label: cleanLabel,
          description: cleanDesc || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        favorites?: AslFavoriteNode[];
        allstar?: AllStarConfig;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to save favorite node (HTTP ${res.status})`);
      }
      if (Array.isArray(data.favorites)) {
        setFavorites(data.favorites);
      }
      if (data.allstar) {
        onAllStarUpdated(data.allstar);
      }
      onNotice?.(
        isEdit
          ? `Updated favorite node ${cleanNum} (${cleanLabel}).`
          : `Added node ${cleanNum} (${cleanLabel}) to ASL Connections List.`,
        'success'
      );
      resetForm();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AslFavoriteNode) => {
    setDeletingId(item.id);
    setErrorMsg(null);
    try {
      const res = await authFetch(
        `/api/allstar/favorites/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        favorites?: AslFavoriteNode[];
        allstar?: AllStarConfig;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to delete favorite node (HTTP ${res.status})`);
      }
      if (Array.isArray(data.favorites)) {
        setFavorites(data.favorites);
      }
      if (data.allstar) {
        onAllStarUpdated(data.allstar);
      }
      if (editingId === item.id) {
        resetForm();
      }
      setConfirmDeleteId(null);
      onNotice?.(`Removed node ${item.nodeNumber} (${item.label}) from ASL Connections List.`, 'info');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  const filteredFavorites = favorites.filter((item) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.nodeNumber.toLowerCase().includes(q) ||
      item.label.toLowerCase().includes(q) ||
      (item.description ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-[#11161D] border border-[#222B38] rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Bookmark className="w-5 h-5 text-[#38BDF8]" />
              <h2 className="text-lg font-semibold text-[#E6EDF3]">ASL Connections List</h2>
            </div>
            <p className="text-xs text-[#8B98A5] mt-1 max-w-2xl">
              Manage your saved favorite AllStarLink nodes (public hubs, repeaters, club nets, or private nodes).
              Saved nodes automatically populate the <strong className="text-[#CBD5E1]">Quick-Pick</strong> dropdown
              in <strong className="text-[#CBD5E1]">ASL Configuration → ASL Connections</strong> for one-click connecting.
            </p>
          </div>
          <div className="text-xs font-mono text-[#8B98A5] bg-[#0B0F14] border border-[#222B38] rounded-lg px-3 py-1.5">
            {favorites.length} saved node{favorites.length === 1 ? '' : 's'}
          </div>
        </div>
      </div>

      {/* Add / Edit Form */}
      <form
        onSubmit={handleSubmit}
        className="bg-[#11161D] border border-[#222B38] rounded-xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-[#222B38] bg-[#151C25] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#E6EDF3]">
            {editingId ? (
              <>
                <Edit3 className="w-4 h-4 text-[#38BDF8]" />
                <span>Edit Favorite Node</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4 text-[#38BDF8]" />
                <span>Add Favorite Node</span>
              </>
            )}
          </div>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 text-xs text-[#8B98A5] hover:text-[#E6EDF3] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Cancel Edit
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Node Number <span className="text-[#F87171]">*</span>
              </label>
              <input
                type="text"
                value={nodeNumber}
                onChange={(e) => setNodeNumber(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="e.g. 55553 or 2060"
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F14] border border-[#222B38] text-sm font-mono text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Label / Name <span className="text-[#F87171]">*</span>
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value.slice(0, 80))}
                placeholder="e.g. East Coast Reflector"
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F14] border border-[#222B38] text-sm text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Description <span className="text-[#64748B] font-normal">(optional)</span>
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value.slice(0, 160))}
                placeholder="e.g. Weekly tech net Fridays 20:00"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F14] border border-[#222B38] text-sm text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="text-xs text-[#F87171] bg-[#2A1519] border border-[#5B212A] rounded-lg px-3 py-2">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="px-3.5 py-2 rounded-lg bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-xs font-medium text-[#CBD5E1] cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving || !nodeNumber.trim() || !label.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B0F14] text-xs font-semibold disabled:opacity-40 cursor-pointer"
            >
              {editingId ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Add Favorite Node'}
            </button>
          </div>
        </div>
      </form>

      {/* Saved Favorites Table */}
      <div className="bg-[#11161D] border border-[#222B38] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#222B38] bg-[#151C25] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#E6EDF3]">
            <Radio className="w-4 h-4 text-[#38BDF8]" />
            <span>Saved Favorite Nodes</span>
          </div>
          {favorites.length > 0 && (
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by node or label…"
                className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#0B0F14] border border-[#222B38] text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>
          )}
        </div>

        {favorites.length === 0 ? (
          <div className="p-8 text-center">
            <Bookmark className="w-8 h-8 text-[#64748B] mx-auto mb-2.5 opacity-60" />
            <p className="text-sm font-medium text-[#E6EDF3]">No favorite nodes saved yet</p>
            <p className="text-xs text-[#8B98A5] mt-1 max-w-md mx-auto">
              Add frequently used AllStarLink hubs, repeaters, or private nodes above. They will immediately appear in
              the Quick-Pick dropdown inside ASL Connections.
            </p>
          </div>
        ) : filteredFavorites.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#8B98A5]">
            No saved nodes match &ldquo;{searchQuery}&rdquo;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#222B38] bg-[#0F141B] text-[11px] uppercase tracking-wider text-[#8B98A5]">
                  <th className="py-2.5 px-4 font-semibold w-32">Node</th>
                  <th className="py-2.5 px-4 font-semibold">Label</th>
                  <th className="py-2.5 px-4 font-semibold">Description</th>
                  <th className="py-2.5 px-4 font-semibold text-right w-44">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2631] text-xs">
                {filteredFavorites.map((item) => {
                  const isEditing = editingId === item.id;
                  const isConfirming = confirmDeleteId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className={isEditing ? 'bg-[#162230]/60' : 'hover:bg-[#151C25]/70'}
                    >
                      <td className="py-3 px-4 font-mono font-semibold text-[#38BDF8] tabular-nums">
                        {item.nodeNumber}
                      </td>
                      <td className="py-3 px-4 font-medium text-[#E6EDF3]">{item.label}</td>
                      <td className="py-3 px-4 text-[#8B98A5]">
                        {item.description || <span className="text-[#475569]">—</span>}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDelete(item)}
                              disabled={deletingId === item.id}
                              className="px-2.5 py-1 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              {deletingId === item.id ? 'Removing…' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 rounded-md bg-[#1A222D] hover:bg-[#222B38] text-[#CBD5E1] text-[11px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startEdit(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1A222D] hover:bg-[#222B38] border border-[#2D3848] text-[#CBD5E1] text-[11px] font-medium cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(item.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1A222D] hover:bg-[#2A1519] border border-[#5B212A]/80 text-[#FCA5A5] text-[11px] font-medium cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
