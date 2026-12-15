import React, { useEffect, useState } from 'react';
import {
  Check,
  Edit3,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { AllStarConfig, AslSavedCommand } from '../types/dvswitch';
import { authFetch } from '../lib/auth';

interface AsteriskCommandListViewProps {
  allstar: AllStarConfig;
  onAllStarUpdated: (nextAllstar: AllStarConfig) => void;
  onNotice?: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const STARTER_COMMAND_TEMPLATES: { label: string; command: string; description: string }[] = [
  {
    label: 'Play Time / Custom Function (*722)',
    command: 'rpt fun <node> *722',
    description: 'Send DTMF function *722 to the selected local node',
  },
  {
    label: 'Show Node Link Status (lstats)',
    command: 'rpt lstats <node>',
    description: 'Display currently linked AllStar nodes for <node>',
  },
  {
    label: 'Show Node Statistics (stats)',
    command: 'rpt stats <node>',
    description: 'Display detailed app_rpt telemetry and status for <node>',
  },
  {
    label: 'Reload app_rpt Module',
    command: 'module reload app_rpt',
    description: 'Reload AllStarLink rpt.conf configuration without restarting Asterisk',
  },
  {
    label: 'Show Active Channels',
    command: 'core show channels',
    description: 'List active Asterisk audio/IAX/USRP channels',
  },
];

export function AsteriskCommandListView({
  allstar,
  onAllStarUpdated,
  onNotice,
}: AsteriskCommandListViewProps) {
  const [commands, setCommands] = useState<AslSavedCommand[]>(
    Array.isArray(allstar.savedCommands) ? allstar.savedCommands : []
  );
  const [label, setLabel] = useState('');
  const [command, setCommand] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setCommands(Array.isArray(allstar.savedCommands) ? allstar.savedCommands : []);
  }, [allstar.savedCommands]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await authFetch('/api/allstar/commands');
        if (!res.ok) return;
        const data = (await res.json()) as { commands?: AslSavedCommand[] };
        if (!cancelled && Array.isArray(data.commands)) {
          setCommands(data.commands);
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
    setLabel('');
    setCommand('');
    setDescription('');
    setEditingId(null);
    setErrorMsg(null);
  };

  const startEdit = (item: AslSavedCommand) => {
    setEditingId(item.id);
    setLabel(item.label);
    setCommand(item.command);
    setDescription(item.description ?? '');
    setConfirmDeleteId(null);
    setErrorMsg(null);
  };

  const applyTemplate = (tpl: { label: string; command: string; description: string }) => {
    setEditingId(null);
    setLabel(tpl.label);
    setCommand(tpl.command);
    setDescription(tpl.description);
    setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    const cleanCommand = command.trim();
    const cleanDesc = description.trim();

    if (!cleanLabel) {
      setErrorMsg('Please enter a label for this Asterisk CLI command.');
      return;
    }
    if (!cleanCommand) {
      setErrorMsg('Please enter the Asterisk CLI command to save.');
      return;
    }
    if (cleanCommand.startsWith('!')) {
      setErrorMsg('Shell-escape commands starting with "!" are not permitted.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const isEdit = Boolean(editingId);
      const url = isEdit
        ? `/api/allstar/commands/${encodeURIComponent(editingId!)}`
        : '/api/allstar/commands';
      const res = await authFetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: cleanLabel,
          command: cleanCommand,
          description: cleanDesc || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        commands?: AslSavedCommand[];
        allstar?: AllStarConfig;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to save command (HTTP ${res.status})`);
      }
      if (Array.isArray(data.commands)) {
        setCommands(data.commands);
      }
      if (data.allstar) {
        onAllStarUpdated(data.allstar);
      }
      onNotice?.(
        isEdit
          ? `Updated saved command "${cleanLabel}".`
          : `Added "${cleanLabel}" to Command List.`,
        'success'
      );
      resetForm();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AslSavedCommand) => {
    setDeletingId(item.id);
    setErrorMsg(null);
    try {
      const res = await authFetch(
        `/api/allstar/commands/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        commands?: AslSavedCommand[];
        allstar?: AllStarConfig;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to delete command (HTTP ${res.status})`);
      }
      if (Array.isArray(data.commands)) {
        setCommands(data.commands);
      }
      if (data.allstar) {
        onAllStarUpdated(data.allstar);
      }
      if (editingId === item.id) {
        resetForm();
      }
      setConfirmDeleteId(null);
      onNotice?.(`Removed "${item.label}" from Command List.`, 'info');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  const filteredCommands = commands.filter((item) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.command.toLowerCase().includes(q) ||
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
              <Terminal className="w-5 h-5 text-[#38BDF8]" />
              <h2 className="text-lg font-semibold text-[#E6EDF3]">Command List</h2>
            </div>
            <p className="text-xs text-[#8B98A5] mt-1 max-w-2xl">
              Save custom Asterisk CLI commands (executed via{' '}
              <code className="font-mono text-[#CBD5E1]">asterisk -rx &quot;&lt;command&gt;&quot;</code>)
              for quick execution from the <strong className="text-[#CBD5E1]">Execute</strong> box in{' '}
              <strong className="text-[#CBD5E1]">ASL Configuration → ASL Connections</strong>.
              Use <code className="font-mono text-[#38BDF8]">&lt;node&gt;</code> as an optional placeholder
              (e.g. <code className="font-mono text-[#CBD5E1]">rpt fun &lt;node&gt; *722</code>) to automatically
              substitute your selected local node before running.
            </p>
          </div>
          <div className="text-xs font-mono text-[#8B98A5] bg-[#0B0F14] border border-[#222B38] rounded-lg px-3 py-1.5">
            {commands.length} saved command{commands.length === 1 ? '' : 's'}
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
                <span>Edit Asterisk Command</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4 text-[#38BDF8]" />
                <span>Add Asterisk CLI Command</span>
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
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Command Label <span className="text-[#F87171]">*</span>
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value.slice(0, 80))}
                placeholder="e.g. Trigger DTMF *722"
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F14] border border-[#222B38] text-sm text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div className="md:col-span-8">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Asterisk CLI Command <span className="text-[#F87171]">*</span>
              </label>
              <div className="flex items-center rounded-lg bg-[#0B0F14] border border-[#222B38] focus-within:border-[#38BDF8] overflow-hidden">
                <span className="px-3 py-2 text-xs font-mono text-[#64748B] bg-[#0F141B] border-r border-[#222B38] select-none whitespace-nowrap">
                  asterisk -rx
                </span>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value.slice(0, 240))}
                  placeholder="rpt fun <node> *722"
                  required
                  className="w-full px-3 py-2 bg-transparent text-sm font-mono text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none"
                />
              </div>
            </div>

            <div className="md:col-span-12">
              <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Description / Notes <span className="text-[#64748B] font-normal">(optional)</span>
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value.slice(0, 160))}
                placeholder="e.g. Plays custom macro or toggles link function on the selected node"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F14] border border-[#222B38] text-sm text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>
          </div>

          {/* Starter Templates */}
          {!editingId && (
            <div className="pt-1">
              <div className="text-[11px] font-medium text-[#8B98A5] mb-2">
                Quick-fill examples:
              </div>
              <div className="flex flex-wrap gap-2">
                {STARTER_COMMAND_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.command}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="px-2.5 py-1 rounded-md bg-[#0B0F14] hover:bg-[#1A222D] border border-[#222B38] text-[11px] font-mono text-[#94A3B8] hover:text-[#E6EDF3] cursor-pointer transition-colors"
                    title={tpl.description}
                  >
                    {tpl.command}
                  </button>
                ))}
              </div>
            </div>
          )}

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
              disabled={saving || !label.trim() || !command.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B0F14] text-xs font-semibold disabled:opacity-40 cursor-pointer"
            >
              {editingId ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Save Command'}
            </button>
          </div>
        </div>
      </form>

      {/* Saved Commands Table */}
      <div className="bg-[#11161D] border border-[#222B38] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#222B38] bg-[#151C25] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#E6EDF3]">
            <Terminal className="w-4 h-4 text-[#38BDF8]" />
            <span>Saved Asterisk Commands</span>
          </div>
          {commands.length > 0 && (
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter commands…"
                className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#0B0F14] border border-[#222B38] text-xs text-[#E6EDF3] placeholder:text-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>
          )}
        </div>

        {commands.length === 0 ? (
          <div className="p-8 text-center">
            <Terminal className="w-8 h-8 text-[#64748B] mx-auto mb-2.5 opacity-60" />
            <p className="text-sm font-medium text-[#E6EDF3]">No Asterisk commands saved yet</p>
            <p className="text-xs text-[#8B98A5] mt-1 max-w-md mx-auto">
              Save frequently used commands such as{' '}
              <code className="font-mono text-[#CBD5E1]">rpt fun &lt;node&gt; *722</code> above. They will
              appear in the Execute panel under ASL Connections.
            </p>
          </div>
        ) : filteredCommands.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#8B98A5]">
            No saved commands match &ldquo;{searchQuery}&rdquo;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#222B38] bg-[#0F141B] text-[11px] uppercase tracking-wider text-[#8B98A5]">
                  <th className="py-2.5 px-4 font-semibold">Label</th>
                  <th className="py-2.5 px-4 font-semibold">Command</th>
                  <th className="py-2.5 px-4 font-semibold">Description</th>
                  <th className="py-2.5 px-4 font-semibold text-right w-44">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2631] text-xs">
                {filteredCommands.map((item) => {
                  const isEditing = editingId === item.id;
                  const isConfirming = confirmDeleteId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className={isEditing ? 'bg-[#162230]/60' : 'hover:bg-[#151C25]/70'}
                    >
                      <td className="py-3 px-4 font-medium text-[#E6EDF3]">{item.label}</td>
                      <td className="py-3 px-4 font-mono text-[#38BDF8] break-all">
                        {item.command}
                      </td>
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
