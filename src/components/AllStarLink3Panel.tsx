import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  Unlink,
  Usb,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';
import { AslConnectionsPanel } from './AslConnectionsPanel';
import { Sa818Panel } from './Sa818Panel';
import { SimpleUsbTunePanel } from './SimpleUsbTunePanel';
import type { AudioTarget, ManagedInstance, PortLease } from '../types';

type Asl3ChannelDriver = 'USRP' | 'DAHDI/pseudo' | 'SimpleUSB';
type SimpleUsbPresetId = 'cm108' | 'shari' | 'allscan-uci' | 'custom';

interface SimpleUsbSettings {
  preset: SimpleUsbPresetId;
  devstr: string;
  carrierfrom: 'usbinvert' | 'usb' | 'no' | 'vox';
  ctcssfrom: 'no' | 'usb' | 'usbinvert';
  invertptt: 0 | 1;
  rxboost: 0 | 1;
  plfilter: 0 | 1;
  deemphasis: 0 | 1;
  preemphasis: 0 | 1;
  rxmixerset: number;
  txmixaset: number;
  txmixbset: number;
}

interface SimpleUsbPresetDef extends Omit<SimpleUsbSettings, 'preset' | 'devstr'> {
  label: string;
  notes: string;
}

interface Asl3NodeEntry {
  nodeNumber: string;
  nodeType: 'private' | 'public';
  label: string;
  channelDriver: Asl3ChannelDriver;
  duplexMode: 0 | 1 | 2 | 3 | 4;
  telemetryMode: 'full' | 'timed' | 'minimal';
  allowConnections: boolean;
  startupMacro: string;
  hangtime?: number | null;
  althangtime?: number | null;
  usrpPort: number | null;
  simpleUsb: SimpleUsbSettings;
  hasRegistrationPassword?: boolean;
  registrationVerified?: boolean;
  registrationSummary?: string;
}

interface Asl3PluginConfig {
  activeNodeNumber: string;
  nodelistRefreshMinutes: number;
  nodes: Asl3NodeEntry[];
}

interface Asl3LinkedNode {
  nodeNumber: string;
  mode: 'transceive' | 'monitor';
  connectedAt: string;
}

interface UsbAudioDeviceInfo {
  devstr: string;
  vendorId: string;
  productId: string;
  vidPid: string;
  manufacturer: string;
  product: string;
  chipHint: string;
  isCm108Compatible: boolean;
  inUseByNodes?: string[];
}

interface NodeValidationResult {
  nodeNumber: string;
  valid: boolean;
  nodeType: 'private' | 'public' | 'invalid';
  authVerified: boolean;
  passwordRequired: boolean;
  registerServerReachable: boolean;
  registeredOnServer: boolean;
  iaxPort: number | null;
  resolvedIps: string[];
  statsFound: boolean;
  detail: string;
}

interface Asl3HostPreflight {
  osPrettyName: string;
  osId: string;
  osVersionId: string;
  osCodename: string;
  isDebian13Trixie: boolean;
  isRoot: boolean;
  passwordlessSudo: boolean;
  canExecuteNativeInstall: boolean;
  packages: {
    name: string;
    description: string;
    installed: boolean;
    version: string | null;
  }[];
  binaries: {
    name: string;
    available: boolean;
    path: string | null;
  }[];
  repoDebUrl: string;
  commands: string[];
  checkedAt: string;
}

interface Asl3InstallRun {
  ranAt: string;
  mode: 'native' | 'preflight-only';
  succeeded: boolean;
  summary: string;
  steps: {
    id: string;
    command: string;
    status: 'pending' | 'ok' | 'skipped' | 'error';
    output: string;
    durationMs: number;
  }[];
}

interface Asl3StatusPayload {
  pluginId: string;
  pluginConfig: Asl3PluginConfig;
  presets: Record<'cm108' | 'shari' | 'allscan-uci', SimpleUsbPresetDef>;
  linkedNodes: Asl3LinkedNode[];
  leases: PortLease[];
  instances: ManagedInstance[];
  targets: AudioTarget[];
  preflight: Asl3HostPreflight;
  usbScan: {
    devices: UsbAudioDeviceInfo[];
    scannedAt: string;
    source: string;
    devstrBindings?: Record<string, string[]>;
  };
  lastInstallRun: Asl3InstallRun | null;
  configs: {
    rptConf: string;
    rptDFiles?: Record<string, string>;
    iaxConf: string;
    simpleUsbConf: string;
  };
}

type Asl3ConfirmModal =
  | null
  | {
      kind: 'devstr-conflict';
      nodeNumber: string;
      devstr: string;
      conflictingNodes: string[];
    }
  | {
      kind: 'driver-switch-remove';
      nodeNumber: string;
      nextDriver: Asl3ChannelDriver;
    }
  | {
      kind: 'delete-simpleusb-node';
      nodeNumber: string;
      label: string;
    };

type Asl3Tab =
  | 'config'
  | 'installer'
  | 'links'
  | 'files'
  | 'asl-connections'
  | 'simpleusb-tune'
  | 'sa818';

function makeBlankSimpleUsb(presetDef: SimpleUsbPresetDef, preset: SimpleUsbPresetId = 'cm108'): SimpleUsbSettings {
  return {
    preset,
    devstr: '',
    carrierfrom: presetDef.carrierfrom,
    ctcssfrom: presetDef.ctcssfrom,
    invertptt: presetDef.invertptt,
    rxboost: presetDef.rxboost,
    plfilter: presetDef.plfilter,
    deemphasis: presetDef.deemphasis,
    preemphasis: presetDef.preemphasis,
    rxmixerset: presetDef.rxmixerset,
    txmixaset: presetDef.txmixaset,
    txmixbset: presetDef.txmixbset,
  };
}

function classifyClientNode(raw: string): 'private' | 'public' | 'invalid' {
  const clean = raw.trim();
  if (!/^\d{4,7}$/.test(clean)) return 'invalid';
  const n = Number.parseInt(clean, 10);
  if (n >= 1001 && n <= 1999) return 'private';
  if (n >= 2000 && n <= 9999999) return 'public';
  return 'invalid';
}

export const AllStarLink3Panel: React.FC<{
  onRefreshCore: () => Promise<void>;
  aslConnectionsEnabled?: boolean;
  sa818Enabled?: boolean;
  simpleUsbTuneEnabled?: boolean;
}> = ({
  onRefreshCore,
  aslConnectionsEnabled = false,
  sa818Enabled = false,
  simpleUsbTuneEnabled = false,
}) => {
  const [tab, setTab] = useState<Asl3Tab>('config');
  useEffect(() => {
    if (
      (!aslConnectionsEnabled && tab === 'asl-connections') ||
      (!sa818Enabled && tab === 'sa818') ||
      (!simpleUsbTuneEnabled && tab === 'simpleusb-tune')
    ) {
      setTab('config');
    }
  }, [aslConnectionsEnabled, sa818Enabled, simpleUsbTuneEnabled, tab]);
  const [data, setData] = useState<Asl3StatusPayload | null>(null);

  // Multi-node editor state
  const [isAddingNode, setIsAddingNode] = useState(false);
  const [draft, setDraft] = useState<Asl3NodeEntry | null>(null);
  const [registrationPassword, setRegistrationPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [nodelistInterval, setNodelistInterval] = useState('30');
  const [validation, setValidation] = useState<NodeValidationResult | null>(null);
  const [validatedCredentialKey, setValidatedCredentialKey] = useState<string>('');
  const [validatingNode, setValidatingNode] = useState(false);
  const lastPrivateAutoCheckRef = useRef<string>('');

  // Links & DTMF state
  const [selectedLocalNode, setSelectedLocalNode] = useState('');
  const [targetNode, setTargetNode] = useState('');
  const [linkMode, setLinkMode] = useState<'transceive' | 'monitor'>('transceive');
  const [dtmfInput, setDtmfInput] = useState('');

  // UI feedback
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<Asl3ConfirmModal>(null);

  const loadStatus = useCallback(async (selectNode?: string) => {
    try {
      const payload = await apiRequest<Asl3StatusPayload>('/api/plugins/allstarlink3/status');
      setData(payload);
      setNodelistInterval(String(payload.pluginConfig.nodelistRefreshMinutes));
      const targetNum = selectNode || payload.pluginConfig.activeNodeNumber;
      const found =
        payload.pluginConfig.nodes.find((n) => n.nodeNumber === targetNum) ||
        payload.pluginConfig.nodes[0];
      if (found) {
        setDraft({ ...found, simpleUsb: { ...found.simpleUsb } });
        setSelectedLocalNode(found.nodeNumber);
        setIsAddingNode(false);
        setRegistrationPassword('');
        setShowPassword(false);
        lastPrivateAutoCheckRef.current = found.nodeNumber;
        if (found.nodeType === 'private' || (found.registrationVerified && found.hasRegistrationPassword)) {
          setValidatedCredentialKey(`${found.nodeNumber}:__stored__`);
        } else {
          setValidatedCredentialKey('');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AllStarLink 3 status.');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const validateNodeCredentials = useCallback(
    async (rawNode: string, rawPass: string, allowStoredPassword = false) => {
      const clean = rawNode.trim();
      const cleanPass = rawPass.trim();
      const kind = classifyClientNode(clean);

      if (kind === 'invalid') {
        setValidatedCredentialKey('');
        setValidation({
          nodeNumber: clean,
          valid: false,
          nodeType: 'invalid',
          authVerified: false,
          passwordRequired: false,
          registerServerReachable: false,
          registeredOnServer: false,
          iaxPort: null,
          resolvedIps: [],
          statsFound: false,
          detail: 'Node number must be 1001–1999 (Private) or 2000+ (Public).',
        });
        return;
      }

      if (kind === 'public' && !cleanPass && !allowStoredPassword) {
        setValidatedCredentialKey('');
        setValidation({
          nodeNumber: clean,
          valid: false,
          nodeType: 'public',
          authVerified: false,
          passwordRequired: true,
          registerServerReachable: false,
          registeredOnServer: false,
          iaxPort: 4569,
          resolvedIps: [],
          statsFound: false,
          detail: `Enter the register.allstarlink.org registration password for public node ${clean}, then click Validate.`,
        });
        return;
      }

      setValidatingNode(true);
      setError(null);
      try {
        const res = await apiRequest<NodeValidationResult>('/api/plugins/allstarlink3/validate-node', {
          method: 'POST',
          body: {
            nodeNumber: clean,
            password: cleanPass,
            useStoredPassword: allowStoredPassword && !cleanPass,
          },
        });
        setValidation(res);
        setDraft((prev) =>
          prev
            ? {
                ...prev,
                nodeType: res.nodeType === 'private' ? 'private' : 'public',
              }
            : prev
        );
        if (res.valid && res.authVerified) {
          const credKey =
            res.nodeType === 'private'
              ? `${clean}:__private__`
              : `${clean}:${cleanPass || '__stored__'}`;
          setValidatedCredentialKey(credKey);
        } else {
          setValidatedCredentialKey('');
        }
      } catch (err) {
        setValidatedCredentialKey('');
        setValidation({
          nodeNumber: clean,
          valid: false,
          nodeType: kind,
          authVerified: false,
          passwordRequired: kind === 'public',
          registerServerReachable: false,
          registeredOnServer: false,
          iaxPort: kind === 'public' ? 4569 : null,
          resolvedIps: [],
          statsFound: false,
          detail: err instanceof Error ? err.message : 'Node validation failed.',
        });
      } finally {
        setValidatingNode(false);
      }
    },
    []
  );

  // Auto-update node type & auto-validate private nodes (1001-1999); public nodes require explicit password validation
  useEffect(() => {
    if (!draft) return;
    const clean = draft.nodeNumber.trim();
    const kind = classifyClientNode(clean);
    if (kind === 'private' && clean !== lastPrivateAutoCheckRef.current) {
      lastPrivateAutoCheckRef.current = clean;
      const timer = setTimeout(() => {
        void validateNodeCredentials(clean, '', false);
      }, 300);
      return () => clearTimeout(timer);
    }
    if (kind === 'public' && draft.nodeType !== 'public') {
      setDraft((prev) => (prev ? { ...prev, nodeType: 'public' } : prev));
    }
  }, [draft?.nodeNumber, draft?.nodeType, validateNodeCredentials]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Clipboard write failed in this browser context.');
    }
  };

  const handleStartAddNode = () => {
    if (!data) return;
    setError(null);
    setNotice(null);
    setValidation(null);
    setValidatedCredentialKey('');
    setRegistrationPassword('');
    setShowPassword(false);
    lastPrivateAutoCheckRef.current = '';
    setIsAddingNode(true);
    setDraft({
      nodeNumber: '',
      nodeType: 'public',
      label: '',
      channelDriver: 'SimpleUSB',
      duplexMode: 1,
      telemetryMode: 'timed',
      allowConnections: true,
      startupMacro: '',
      hangtime: 100,
      althangtime: 100,
      usrpPort: null,
      simpleUsb: makeBlankSimpleUsb(data.presets.cm108, 'cm108'),
      hasRegistrationPassword: false,
      registrationVerified: false,
    });
  };

  const handleSelectExistingNode = (node: Asl3NodeEntry) => {
    setError(null);
    setNotice(null);
    setIsAddingNode(false);
    setRegistrationPassword('');
    setShowPassword(false);
    setDraft({ ...node, simpleUsb: { ...node.simpleUsb } });
    setSelectedLocalNode(node.nodeNumber);
    lastPrivateAutoCheckRef.current = node.nodeNumber;
    const isPreVerified =
      node.nodeType === 'private' || Boolean(node.registrationVerified && node.hasRegistrationPassword);
    setValidatedCredentialKey(isPreVerified ? `${node.nodeNumber}:__stored__` : '');
    setValidation(
      node.registrationSummary
        ? {
            nodeNumber: node.nodeNumber,
            valid: isPreVerified,
            nodeType: node.nodeType,
            authVerified: isPreVerified,
            passwordRequired: node.nodeType === 'public',
            registerServerReachable: node.nodeType === 'public',
            registeredOnServer: Boolean(node.registrationVerified),
            iaxPort: node.nodeType === 'public' ? 4569 : null,
            resolvedIps: [],
            statsFound: Boolean(node.registrationVerified),
            detail: node.registrationSummary,
          }
        : null
    );
  };

  const handleApplySimpleUsbPreset = (presetId: 'cm108' | 'shari' | 'allscan-uci') => {
    if (!data || !draft) return;
    const p = data.presets[presetId];
    setDraft({
      ...draft,
      simpleUsb: {
        ...draft.simpleUsb,
        preset: presetId,
        carrierfrom: p.carrierfrom,
        ctcssfrom: p.ctcssfrom,
        invertptt: p.invertptt,
        rxboost: p.rxboost,
        plfilter: p.plfilter,
        deemphasis: p.deemphasis,
        preemphasis: p.preemphasis,
        rxmixerset: p.rxmixerset,
        txmixaset: p.txmixaset,
        txmixbset: p.txmixbset,
      },
    });
  };

  const handleScanUsb = async () => {
    setBusy('usb-scan');
    setError(null);
    try {
      const usbScan = await apiRequest<Asl3StatusPayload['usbScan']>(
        '/api/plugins/allstarlink3/usb-devices'
      );
      setData((prev) => (prev ? { ...prev, usbScan } : prev));
      setNotice(
        usbScan.devices.length > 0
          ? `Detected ${usbScan.devices.length} USB audio device(s) on host.`
          : 'USB scan completed: 0 physical USB audio devices currently attached to this host.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'USB sound card scan failed.');
    } finally {
      setBusy(null);
    }
  };

  const getConflictingNodesForDevstr = (devstr: string, currentNodeNumber: string): string[] => {
    const cleanDev = devstr.trim();
    if (!cleanDev || !data) return [];
    const owners = new Set<string>();
    const bindings = data.usbScan.devstrBindings || {};
    for (const owner of bindings[cleanDev] || []) {
      owners.add(owner);
    }
    for (const node of data.pluginConfig.nodes) {
      if (node.channelDriver === 'SimpleUSB' && node.simpleUsb?.devstr?.trim() === cleanDev) {
        owners.add(node.nodeNumber);
      }
    }
    owners.delete(currentNodeNumber.trim());
    return Array.from(owners).sort();
  };

  const executeSaveNode = async (confirmDevstrConflict = false) => {
    if (!draft) return;
    setConfirmModal(null);
    setBusy('save-node');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        node: Asl3NodeEntry;
        validation: NodeValidationResult;
        simpleUsbSync?: {
          action: 'provisioned' | 'removed' | 'updated' | 'none';
          hostFileUpdated: boolean;
          rptConfUpdated?: boolean;
          simpleUsbConfUpdated?: boolean;
          iaxConfUpdated?: boolean;
          reloaded: boolean;
          permissionWarning?: string | null;
          detail: string;
        };
      }>('/api/plugins/allstarlink3/nodes', {
        method: 'POST',
        body: {
          ...draft,
          registrationPassword: registrationPassword.trim() || undefined,
          confirmDevstrConflict,
        },
      });

      // Also persist nodelist interval if edited
      await apiRequest('/api/plugins/allstarlink3/settings', {
        method: 'PUT',
        body: {
          activeNodeNumber: res.node.nodeNumber,
          nodelistRefreshMinutes: Number(nodelistInterval) || 30,
        },
      });

      setRegistrationPassword('');
      setShowPassword(false);
      setValidation(res.validation);
      await loadStatus(res.node.nodeNumber);
      await onRefreshCore();
      if (res.simpleUsbSync?.permissionWarning) {
        setError(res.simpleUsbSync.permissionWarning);
        setNotice(`Saved ${res.node.nodeType} node ${res.node.nodeNumber} in OverWatch state.`);
      } else {
        const syncSuffix = res.simpleUsbSync?.detail ? ` ${res.simpleUsbSync.detail}` : '';
        setNotice(
          `Saved ${res.node.nodeType} node ${res.node.nodeNumber} (${res.node.channelDriver}).${syncSuffix}`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save ASL3 node.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || !data) return;

    const kind = classifyClientNode(draft.nodeNumber);
    if (kind === 'invalid') {
      setError('Node number must be 1001–1999 (Private) or 2000+ (Public).');
      return;
    }

    if (kind === 'public') {
      const expectedKey = `${draft.nodeNumber.trim()}:${registrationPassword.trim() || '__stored__'}`;
      const hasValidated =
        validation?.valid === true &&
        validation?.authVerified === true &&
        validatedCredentialKey === expectedKey;
      const canUseExisting =
        !isAddingNode &&
        Boolean(draft.hasRegistrationPassword && draft.registrationVerified) &&
        registrationPassword.trim().length === 0;

      if (!hasValidated && !canUseExisting) {
        setError(
          'Public nodes (2000+) cannot be added or saved until the node number and registration password pass validation against register.allstarlink.org.'
        );
        return;
      }
    }

    // 1. Destructive confirmation when switching an existing SimpleUSB node to another channel driver
    const existingSavedNode = !isAddingNode
      ? data.pluginConfig.nodes.find((n) => n.nodeNumber === draft.nodeNumber.trim())
      : undefined;
    if (existingSavedNode?.channelDriver === 'SimpleUSB' && draft.channelDriver !== 'SimpleUSB') {
      setConfirmModal({
        kind: 'driver-switch-remove',
        nodeNumber: existingSavedNode.nodeNumber,
        nextDriver: draft.channelDriver,
      });
      return;
    }

    // 2. Duplicate USB devstr conflict confirmation
    if (draft.channelDriver === 'SimpleUSB' && draft.simpleUsb.devstr.trim()) {
      const conflicts = getConflictingNodesForDevstr(draft.simpleUsb.devstr, draft.nodeNumber);
      if (conflicts.length > 0) {
        setConfirmModal({
          kind: 'devstr-conflict',
          nodeNumber: draft.nodeNumber.trim(),
          devstr: draft.simpleUsb.devstr.trim(),
          conflictingNodes: conflicts,
        });
        return;
      }
    }

    await executeSaveNode(false);
  };

  const executeDeleteNode = async (nodeNumber: string) => {
    setConfirmModal(null);
    setBusy(`delete:${nodeNumber}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        simpleUsbSync?: {
          action: 'removed' | 'updated' | 'none';
          hostFileUpdated: boolean;
          reloaded: boolean;
          permissionWarning?: string | null;
          detail: string;
        };
      }>(`/api/plugins/allstarlink3/nodes/${encodeURIComponent(nodeNumber)}`, {
        method: 'DELETE',
      });
      await loadStatus();
      await onRefreshCore();
      if (res.simpleUsbSync?.permissionWarning) {
        setError(res.simpleUsbSync.permissionWarning);
        setNotice(`Removed ASL3 node ${nodeNumber} from OverWatch state.`);
      } else {
        const syncSuffix = res.simpleUsbSync?.detail ? ` ${res.simpleUsbSync.detail}` : '';
        setNotice(`Removed ASL3 node ${nodeNumber}.${syncSuffix}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete node.');
    } finally {
      setBusy(null);
    }
  };

  const handleRequestDeleteNode = (node: Asl3NodeEntry) => {
    if (node.channelDriver === 'SimpleUSB') {
      setConfirmModal({
        kind: 'delete-simpleusb-node',
        nodeNumber: node.nodeNumber,
        label: node.label,
      });
      return;
    }
    void executeDeleteNode(node.nodeNumber);
  };

  const handleRunInstaller = async () => {
    setBusy('install');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        preflight: Asl3HostPreflight;
        installRun: Asl3InstallRun;
      }>('/api/plugins/allstarlink3/install-packages', { method: 'POST' });

      setData((prev) =>
        prev ? { ...prev, preflight: res.preflight, lastInstallRun: res.installRun } : prev
      );
      if (res.installRun.succeeded) setNotice(res.installRun.summary);
      else setError(res.installRun.summary);
      await onRefreshCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Installer execution failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRecheckPreflight = async () => {
    setBusy('preflight');
    setError(null);
    try {
      const preflight = await apiRequest<Asl3HostPreflight>('/api/plugins/allstarlink3/preflight');
      setData((prev) => (prev ? { ...prev, preflight } : prev));
      setNotice('Host OS and Debian 13 ASL3 package check refreshed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preflight check failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleUpdateNodelist = async () => {
    setBusy('nodelist');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; output: string }>(
        '/api/plugins/allstarlink3/nodelist/update',
        { method: 'POST' }
      );
      if (res.ok) setNotice(res.output);
      else setError(res.output);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Nodelist update failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleConnectNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('connect');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ linkedNodes: Asl3LinkedNode[]; note: string }>(
        '/api/plugins/allstarlink3/nodes/connect',
        {
          method: 'POST',
          body: { localNode: selectedLocalNode, targetNode, mode: linkMode },
        }
      );
      setData((prev) => (prev ? { ...prev, linkedNodes: res.linkedNodes } : prev));
      setTargetNode('');
      setNotice(`Node ${selectedLocalNode} linked ${targetNode} (${linkMode}). ${res.note}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect node.');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnectNode = async (nodeNumber: string) => {
    setBusy(`disconnect:${nodeNumber}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ linkedNodes: Asl3LinkedNode[] }>(
        '/api/plugins/allstarlink3/nodes/disconnect',
        {
          method: 'POST',
          body: { localNode: selectedLocalNode, targetNode: nodeNumber },
        }
      );
      setData((prev) => (prev ? { ...prev, linkedNodes: res.linkedNodes } : prev));
      setNotice(`Disconnected node ${nodeNumber}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect node.');
    } finally {
      setBusy(null);
    }
  };

  const handleSendDtmf = async (command: string) => {
    setBusy(`dtmf:${command}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ command: string; output: string }>(
        '/api/plugins/allstarlink3/dtmf',
        {
          method: 'POST',
          body: { localNode: selectedLocalNode, command },
        }
      );
      setNotice(`Node ${selectedLocalNode} DTMF ${res.command}: ${res.output}`);
      setDtmfInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DTMF command failed.');
    } finally {
      setBusy(null);
    }
  };

  if (!data || !draft) {
    return (
      <div className="p-6 text-xs font-mono text-slate-500">
        Loading AllStarLink 3 configuration and hardware scanner...
      </div>
    );
  }

  const iaxLease = data.leases.find((l) => l.poolId === 'asl-iax');
  const installScriptText = data.preflight.commands.join('\n');

  const updateSimpleUsbField = <K extends keyof SimpleUsbSettings>(
    key: K,
    value: SimpleUsbSettings[K]
  ) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            simpleUsb: {
              ...prev.simpleUsb,
              [key]: value,
              preset: key === 'devstr' ? prev.simpleUsb.preset : 'custom',
            },
          }
        : prev
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Tab Strip */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            AllStarLink 3 (ASL3)
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            Plugin #1 · Target OS: Debian 13 (Trixie) · {data.pluginConfig.nodes.length} Configured Node
            {data.pluginConfig.nodes.length !== 1 ? 's' : ''} · IAX2 UDP {iaxLease?.port || 4569}
          </p>
        </div>

        <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md overflow-x-auto shrink-0">
          {(
            [
              { id: 'config' as const, label: 'Node Configuration' },
              { id: 'installer' as const, label: 'Debian 13 Installer' },
              { id: 'links' as const, label: 'Node Links & DTMF' },
              { id: 'files' as const, label: 'Generated Configs' },
              ...(aslConnectionsEnabled
                ? [{ id: 'asl-connections' as const, label: 'ASL Connections' }]
                : []),
              ...(simpleUsbTuneEnabled ? [{ id: 'simpleusb-tune' as const, label: 'SimpleUSB Tune' }] : []),
              ...(sa818Enabled ? [{ id: 'sa818' as const, label: 'SA818 Radios' }] : []),
            ]
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === t.id
                  ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                  : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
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

      {/* TAB 1: NODE CONFIGURATION (+ ADD NODE, PRIVATE/PUBLIC VALIDATION, SIMPLEUSB PRESETS, CM108 SCANNER, STARTUP MACRO) */}
      {tab === 'config' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Column: Configured Nodes List + Add Node */}
          <section className="xl:col-span-4 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Configured Nodes ({data.pluginConfig.nodes.length})
              </h2>
              <button
                type="button"
                onClick={handleStartAddNode}
                className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Node</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
              {data.pluginConfig.nodes.map((node) => {
                const selected = !isAddingNode && draft.nodeNumber === node.nodeNumber;
                return (
                  <div
                    key={node.nodeNumber}
                    onClick={() => handleSelectExistingNode(node)}
                    className={`px-4 py-3 flex items-start justify-between gap-3 cursor-pointer transition-colors ${
                      selected
                        ? 'bg-amber-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-[#141B27]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">
                          Node {node.nodeNumber}
                        </span>
                        <span className="text-slate-400" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className={
                            node.nodeType === 'private'
                              ? 'text-slate-500 dark:text-[#8B98A9]'
                              : 'text-emerald-600 dark:text-emerald-400 font-medium'
                          }
                        >
                          {node.nodeType === 'private' ? 'Private' : 'Public'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 dark:text-[#9AA7B8] truncate mt-0.5">
                        {node.label}
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-[#7B8899]">
                        {node.channelDriver}
                        {node.channelDriver === 'SimpleUSB'
                          ? ` (${node.simpleUsb.preset})`
                          : node.channelDriver === 'USRP' && node.usrpPort
                          ? ` · UDP ${node.usrpPort}`
                          : ''}
                        {node.startupMacro ? ` · macro ${node.startupMacro}` : ''}
                      </div>
                    </div>

                    {data.pluginConfig.nodes.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRequestDeleteNode(node);
                        }}
                        disabled={busy !== null}
                        title={`Remove Node ${node.nodeNumber}`}
                        className="p-1 text-slate-400 hover:text-rose-500 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="p-4 border-t border-slate-200 dark:border-[#1E2736] space-y-2 text-xs">
              <div className="font-medium text-slate-700 dark:text-slate-300">
                Node Number Range Rules
              </div>
              <div className="font-mono text-[11px] text-slate-500 dark:text-[#8B98A9] space-y-1">
                <div>1001–1999 · Private (local only, no registration)</div>
                <div>2000+ · Public (validated via register.allstarlink.org)</div>
              </div>
            </div>
          </section>

          {/* Right Column: Add / Edit Node Form */}
          <form
            onSubmit={handleSaveNode}
            className="xl:col-span-8 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-6"
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#1E2736]">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  {isAddingNode ? 'Add New AllStarLink 3 Node' : `Configure Node ${draft.nodeNumber}`}
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Automatically writes modular{' '}
                  <span className="font-mono">/etc/asterisk/rpt.d/{draft.nodeNumber.trim() || '<node#>'}.conf</span>{' '}
                  (loaded via <span className="font-mono">#tryinclude rpt.d/*.conf</span>),{' '}
                  <span className="font-mono">simpleusb.conf</span>, and{' '}
                  <span className="font-mono">iax.conf</span>, then restarts{' '}
                  <span className="font-mono">asterisk.service</span>.
                </p>
              </div>
              {isAddingNode && (
                <button
                  type="button"
                  onClick={() => handleSelectExistingNode(data.pluginConfig.nodes[0])}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>

            {/* Node Number + Label + Public Registration Password & register.allstarlink.org Validation */}
            {(() => {
              const draftKind = classifyClientNode(draft.nodeNumber);
              const showPasswordField = draftKind === 'public' || (isAddingNode && draft.nodeNumber.trim().length < 4);
              const hasStoredValid = !isAddingNode && Boolean(draft.hasRegistrationPassword && draft.registrationVerified);
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Node Number (1001–1999 Private · 2000+ Public)
                      </label>
                      <input
                        type="text"
                        required
                        pattern="\d{4,7}"
                        value={draft.nodeNumber}
                        readOnly={!isAddingNode}
                        onChange={(e) => {
                          const nextNum = e.target.value.replace(/\D/g, '').slice(0, 7);
                          const nextKind = classifyClientNode(nextNum);
                          setValidatedCredentialKey('');
                          setValidation(null);
                          setDraft({
                            ...draft,
                            nodeNumber: nextNum,
                            nodeType: nextKind === 'private' ? 'private' : 'public',
                          });
                        }}
                        placeholder="e.g. 1999 or 55553"
                        className={`w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md ${
                          !isAddingNode ? 'opacity-75 cursor-not-allowed' : ''
                        }`}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Node Label / Description
                      </label>
                      <input
                        type="text"
                        value={draft.label}
                        onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                        placeholder="2m Repeater / SHARI Hotspot / USRP Bridge"
                        maxLength={64}
                        className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                      />
                    </div>
                  </div>

                  {showPasswordField && (
                    <div className="p-4 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-[#E6EDF3]">
                          <KeyRound className="w-3.5 h-3.5 text-amber-500" />
                          <span>Registration Password (register.allstarlink.org)</span>
                        </label>
                        {hasStoredValid && !registrationPassword && (
                          <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                            Verified password stored on host
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="relative flex-1">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            required={draftKind === 'public' && !hasStoredValid}
                            value={registrationPassword}
                            onChange={(e) => {
                              setRegistrationPassword(e.target.value);
                              setValidatedCredentialKey('');
                              if (validation?.nodeType === 'public') {
                                setValidation(null);
                              }
                            }}
                            placeholder={
                              hasStoredValid
                                ? 'Leave blank to keep stored password, or enter new password to re-validate'
                                : 'Enter AllStarLink portal node password'
                            }
                            maxLength={128}
                            className="w-full h-10 pl-3 pr-10 text-sm font-mono bg-white dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={
                            validatingNode ||
                            draftKind !== 'public' ||
                            (!registrationPassword.trim() && !hasStoredValid)
                          }
                          onClick={() =>
                            void validateNodeCredentials(
                              draft.nodeNumber,
                              registrationPassword,
                              hasStoredValid
                            )
                          }
                          className="px-4 h-10 bg-slate-900 dark:bg-[#1A2434] hover:bg-slate-800 dark:hover:bg-[#233046] border border-slate-700 dark:border-[#2E3D56] disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {validatingNode ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                          )}
                          <span>{validatingNode ? 'Validating...' : 'Validate with AllStarLink'}</span>
                        </button>
                      </div>

                      <p className="text-[11px] text-slate-500 dark:text-[#8B98A9]">
                        Tests your node number and password live against{' '}
                        <span className="font-mono">register.allstarlink.org:4569</span> (IAX2 MD5 challenge-response).
                        Public nodes (2000+) cannot be added unless validation succeeds.
                      </p>
                    </div>
                  )}

                  {/* Live Validation Output */}
                  {validation && (
                    <div
                      className={`p-3 rounded-md border text-xs font-mono flex items-start gap-2.5 ${
                        !validation.valid || (validation.nodeType === 'public' && !validation.authVerified)
                          ? 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                          : validation.nodeType === 'private'
                          ? 'border-slate-300 dark:border-[#243044] bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300'
                          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {validation.valid && validation.authVerified ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span>{validation.detail}</span>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Core Node Settings: RX Channel Driver, Duplex, Telemetry, Startup Macro */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  RX Channel Driver (rxchannel)
                </label>
                <select
                  value={draft.channelDriver}
                  onChange={(e) => {
                    const nextDriver = e.target.value as Asl3ChannelDriver;
                    setDraft({
                      ...draft,
                      channelDriver: nextDriver,
                      duplexMode: isAddingNode
                        ? nextDriver === 'USRP'
                          ? 0
                          : 1
                        : draft.duplexMode,
                    });
                  }}
                  className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                >
                  <option value="USRP">USRP (Cross-Mode / DVSwitch Bridge)</option>
                  <option value="DAHDI/pseudo">DAHDI / pseudo (Hub / Software Node)</option>
                  <option value="SimpleUSB">SimpleUSB (CM108 / SHARI / AllScan UCI)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Duplex Mode
                </label>
                <select
                  value={draft.duplexMode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      duplexMode: Number(e.target.value) as Asl3NodeEntry['duplexMode'],
                    })
                  }
                  className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                >
                  <option value={0}>0 — Half-duplex, no telemetry or hang time</option>
                  <option value={1}>1 — Half-duplex with telemetry & hang time</option>
                  <option value={2}>2 — Full-duplex with telemetry (Repeater)</option>
                  <option value={3}>3 — Full-duplex, no repeat audio</option>
                  <option value={4}>4 — Full-duplex, repeat audio during telemetry</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Startup Macro (<span className="font-mono">startup_macro =</span>)
                </label>
                <input
                  type="text"
                  value={draft.startupMacro}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      startupMacro: e.target.value.toUpperCase(),
                    })
                  }
                  placeholder="e.g. *355553 or *81"
                  maxLength={64}
                  className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#7B8899]">
                  DTMF sequence executed automatically when Asterisk initializes this node.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Telemetry Policy
                  </label>
                  <select
                    value={draft.telemetryMode}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        telemetryMode: e.target.value as Asl3NodeEntry['telemetryMode'],
                      })
                    }
                    className="w-full h-10 px-2.5 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                  >
                    <option value="timed">Timed</option>
                    <option value="full">Full</option>
                    <option value="minimal">Minimal</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Nodelist Sync (m)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={nodelistInterval}
                    onChange={(e) => setNodelistInterval(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Hang Time (<span className="font-mono">hangtime =</span>)
                </label>
                <input
                  type="number"
                  min={0}
                  max={60000}
                  step={1}
                  value={draft.hangtime ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === '') {
                      setDraft({ ...draft, hangtime: null });
                      return;
                    }
                    const parsed = Number.parseInt(raw, 10);
                    if (!Number.isNaN(parsed)) {
                      setDraft({ ...draft, hangtime: parsed });
                    }
                  }}
                  placeholder="e.g. 100 (ms)"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#7B8899]">
                  Squelch tail hang time in milliseconds (0–60000; typical 100 simplex / 1000 repeater). Leave blank to omit.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Alternate Hang Time (<span className="font-mono">althangtime =</span>)
                </label>
                <input
                  type="number"
                  min={0}
                  max={60000}
                  step={1}
                  value={draft.althangtime ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === '') {
                      setDraft({ ...draft, althangtime: null });
                      return;
                    }
                    const parsed = Number.parseInt(raw, 10);
                    if (!Number.isNaN(parsed)) {
                      setDraft({ ...draft, althangtime: parsed });
                    }
                  }}
                  placeholder="e.g. 100 or 4000 (ms)"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#7B8899]">
                  Alternate hang time in milliseconds (0–60000; used when longer tail is triggered). Leave blank to omit.
                </p>
              </div>
            </div>

            {/* SIMPLEUSB SECTION (Presets + CM108 USB Sound Card Detection + 10 Parameters) */}
            {draft.channelDriver === 'SimpleUSB' && (
              <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      SimpleUSB Hardware Profile &amp; CM108 Detection
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                      Choose a hardware preset to load default <span className="font-mono">simpleusb.conf</span> parameters, then scan USB audio cards for <span className="font-mono">devstr</span>.
                    </p>
                  </div>

                  {/* Preset Profile Selector */}
                  <div className="flex items-center p-1 bg-slate-100 dark:bg-[#090C11] border border-slate-200 dark:border-[#1E2736] rounded-md shrink-0">
                    {(['cm108', 'shari', 'allscan-uci'] as const).map((pid) => (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => handleApplySimpleUsbPreset(pid)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                          draft.simpleUsb.preset === pid
                            ? 'bg-amber-500 text-slate-950 font-semibold'
                            : 'text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {data.presets[pid].label}
                      </button>
                    ))}
                  </div>
                </div>

                {draft.simpleUsb.preset !== 'custom' && (
                  <div className="text-xs text-slate-600 dark:text-[#9AA7B8]">
                    Active preset: <span className="font-semibold text-slate-900 dark:text-[#E6EDF3]">{data.presets[draft.simpleUsb.preset].label}</span> — {data.presets[draft.simpleUsb.preset].notes}
                  </div>
                )}

                {/* USB Sound Card Detection (CM108) & devstr */}
                <div className="p-4 rounded-md border border-slate-200 dark:border-[#1E2736] bg-slate-50 dark:bg-[#0B0F17] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      <Usb className="w-4 h-4 text-amber-500" />
                      <span>USB Sound Card Detection (CM108 / C-Media)</span>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={handleScanUsb}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-200/60 dark:hover:bg-[#18202D] text-slate-800 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy === 'usb-scan' ? 'animate-spin' : ''}`} />
                      <span>Scan USB Audio Devices</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
                    <div>
                      <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">
                        Selected USB Identifier (<span className="font-mono">devstr =</span>)
                      </label>
                      <input
                        type="text"
                        value={draft.simpleUsb.devstr}
                        onChange={(e) => updateSimpleUsbField('devstr', e.target.value)}
                        placeholder="e.g. 1-1.2:1.0"
                        className="w-full h-9 px-3 text-xs font-mono bg-white dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                      />
                    </div>
                    {data.usbScan.devices.length > 0 ? (
                      <div>
                        <label className="block text-xs text-slate-600 dark:text-[#9AA7B8] mb-1">
                          Detected USB Audio Interfaces ({data.usbScan.devices.length})
                        </label>
                        <select
                          value={
                            data.usbScan.devices.some((d) => d.devstr === draft.simpleUsb.devstr)
                              ? draft.simpleUsb.devstr
                              : ''
                          }
                          onChange={(e) => {
                            if (e.target.value) updateSimpleUsbField('devstr', e.target.value);
                          }}
                          className="w-full h-9 px-2.5 text-xs font-mono bg-white dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                        >
                          <option value="">-- Select scanned USB interface --</option>
                          {data.usbScan.devices.map((dev) => {
                            const otherOwners = getConflictingNodesForDevstr(dev.devstr, draft.nodeNumber);
                            const ownerSuffix =
                              otherOwners.length > 0
                                ? ` (In use by Node ${otherOwners.join(', ')})`
                                : '';
                            return (
                              <option key={dev.devstr} value={dev.devstr}>
                                {dev.devstr}
                                {ownerSuffix} — {dev.chipHint}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    ) : (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-[#7B8899] pb-2">
                        Source: {data.usbScan.source} · {data.usbScan.devices.length} USB audio device(s) found
                      </div>
                    )}
                  </div>

                  {/* Live Duplicate USB devstr Conflict Warning Banner */}
                  {(() => {
                    const activeConflicts = getConflictingNodesForDevstr(
                      draft.simpleUsb.devstr,
                      draft.nodeNumber
                    );
                    if (activeConflicts.length === 0) return null;
                    return (
                      <div className="p-3 rounded-md border border-amber-500/50 bg-amber-500/10 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold">
                            Duplicate USB Interface Conflict ({draft.simpleUsb.devstr.trim()} is in use by Node{' '}
                            {activeConflicts.join(', ')})
                          </div>
                          <p className="mt-0.5 text-[11px] opacity-90">
                            Sharing a single USB audio interface across multiple SimpleUSB nodes will cause audio and PTT contention. Select a different USB port/interface or confirm explicitly when saving.
                          </p>
                        </div>
                      </div>
                    );
                  })()}

                  {data.usbScan.devices.length > 0 ? (
                    <div className="divide-y divide-slate-200 dark:divide-[#1E2736] border-t border-slate-200 dark:border-[#1E2736] pt-2">
                      {data.usbScan.devices.map((dev) => {
                        const otherOwners = getConflictingNodesForDevstr(dev.devstr, draft.nodeNumber);
                        const isInUse = otherOwners.length > 0;
                        return (
                          <div
                            key={dev.devstr}
                            className="py-2 flex items-center justify-between gap-3 text-xs font-mono"
                          >
                            <div className="min-w-0">
                              <span className="font-semibold text-amber-600 dark:text-amber-400">
                                {dev.devstr}
                              </span>
                              {isInUse && (
                                <span className="ml-2 text-amber-600 dark:text-amber-400 font-semibold">
                                  (In use by Node {otherOwners.join(', ')})
                                </span>
                              )}{' '}
                              <span className="text-slate-500">({dev.vidPid})</span>{' '}
                              <span className="font-sans text-slate-700 dark:text-slate-300">
                                {dev.chipHint} — {dev.product}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => updateSimpleUsbField('devstr', dev.devstr)}
                              className={`px-2.5 py-1 text-xs font-sans font-medium border rounded whitespace-nowrap cursor-pointer ${
                                isInUse
                                  ? 'border-amber-500/60 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15'
                                  : 'border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                              }`}
                            >
                              {isInUse ? 'Select (In Use)' : 'Use devstr'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500 dark:text-[#8B98A9]">
                      No physical CM108/USB audio FOB detected on this host. Connect a CM108 / SHARI / AllScan UCI device and click <strong>Scan USB Audio Devices</strong>, or enter a <span className="font-mono">devstr</span> manually above.
                    </div>
                  )}
                </div>

                {/* 10 simpleusb.conf Parameter Controls */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  <div>
                    <label className="block text-[11px] font-mono text-slate-600 dark:text-[#9AA7B8] mb-1">
                      carrierfrom
                    </label>
                    <select
                      value={draft.simpleUsb.carrierfrom}
                      onChange={(e) =>
                        updateSimpleUsbField(
                          'carrierfrom',
                          e.target.value as SimpleUsbSettings['carrierfrom']
                        )
                      }
                      className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                    >
                      <option value="usbinvert">usbinvert</option>
                      <option value="usb">usb</option>
                      <option value="no">no</option>
                      <option value="vox">vox</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-600 dark:text-[#9AA7B8] mb-1">
                      ctcssfrom
                    </label>
                    <select
                      value={draft.simpleUsb.ctcssfrom}
                      onChange={(e) =>
                        updateSimpleUsbField(
                          'ctcssfrom',
                          e.target.value as SimpleUsbSettings['ctcssfrom']
                        )
                      }
                      className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                    >
                      <option value="no">no</option>
                      <option value="usb">usb</option>
                      <option value="usbinvert">usbinvert</option>
                    </select>
                  </div>

                  {(
                    [
                      { key: 'invertptt', label: 'invertptt' },
                      { key: 'rxboost', label: 'rxboost' },
                      { key: 'plfilter', label: 'plfilter' },
                      { key: 'deemphasis', label: 'deemphasis' },
                      { key: 'preemphasis', label: 'preemphasis' },
                    ] as const
                  ).map((item) => (
                    <div key={item.key}>
                      <label className="block text-[11px] font-mono text-slate-600 dark:text-[#9AA7B8] mb-1">
                        {item.label}
                      </label>
                      <select
                        value={draft.simpleUsb[item.key]}
                        onChange={(e) =>
                          updateSimpleUsbField(item.key, Number(e.target.value) as 0 | 1)
                        }
                        className="w-full h-9 px-2 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                      >
                        <option value={0}>0 (Off)</option>
                        <option value={1}>1 (On)</option>
                      </select>
                    </div>
                  ))}

                  {(
                    [
                      { key: 'rxmixerset', label: 'rxmixerset' },
                      { key: 'txmixaset', label: 'txmixaset' },
                      { key: 'txmixbset', label: 'txmixbset' },
                    ] as const
                  ).map((item) => (
                    <div key={item.key}>
                      <label className="block text-[11px] font-mono text-slate-600 dark:text-[#9AA7B8] mb-1">
                        {item.label}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={999}
                        value={draft.simpleUsb[item.key]}
                        onChange={(e) => updateSimpleUsbField(item.key, Number(e.target.value))}
                        className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(() => {
              const draftKind = classifyClientNode(draft.nodeNumber);
              const expectedKey = `${draft.nodeNumber.trim()}:${registrationPassword.trim() || '__stored__'}`;
              const publicValidated =
                validation?.valid === true &&
                validation?.authVerified === true &&
                validatedCredentialKey === expectedKey;
              const existingVerifiedUnchanged =
                !isAddingNode &&
                draftKind === 'public' &&
                Boolean(draft.hasRegistrationPassword && draft.registrationVerified) &&
                registrationPassword.trim().length === 0;
              const submitBlocked =
                busy !== null ||
                validatingNode ||
                draftKind === 'invalid' ||
                (draftKind === 'public' && !publicValidated && !existingVerifiedUnchanged);

              return (
                <div className="pt-4 border-t border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="text-xs font-mono">
                    {draftKind === 'private' ? (
                      <span className="text-slate-500 dark:text-[#8B98A9]">
                        Mode: Private Node (local only — no registration required)
                      </span>
                    ) : draftKind === 'public' && (publicValidated || existingVerifiedUnchanged) ? (
                      <span className="text-emerald-600 dark:text-emerald-400">
                        Mode: Public Node · register.allstarlink.org verified
                      </span>
                    ) : draftKind === 'public' ? (
                      <span className="text-amber-600 dark:text-amber-400">
                        Validation required: pass register.allstarlink.org test to enable save
                      </span>
                    ) : (
                      <span className="text-slate-500 dark:text-[#8B98A9]">
                        Enter a valid node number (1001–1999 or 2000+)
                      </span>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submitBlocked}
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs rounded-md flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>
                      {busy === 'save-node'
                        ? 'Saving Node...'
                        : isAddingNode
                        ? 'Create Node & Generate Configs'
                        : 'Save Node & Regenerate Configs'}
                    </span>
                  </button>
                </div>
              );
            })()}
          </form>
        </div>
      )}

      {/* TAB 2: DEBIAN 13 (TRIXIE) INSTALLER */}
      {tab === 'installer' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
            <section className="xl:col-span-3 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Debian 13 (Trixie) ASL3 Installation Pipeline
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                    Configures the official AllStarLink APT repository and installs{' '}
                    <span className="font-mono">asl3</span> and{' '}
                    <span className="font-mono">asl3-update-nodelist</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => copyText('commands', installScriptText)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedKey === 'commands' ? 'Copied' : 'Copy Commands'}</span>
                </button>
              </div>

              <pre className="bg-[#090C11] border border-[#1E2736] rounded-md p-4 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
                {installScriptText}
              </pre>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">
                  Host OS:{' '}
                  <span className="text-slate-900 dark:text-[#E6EDF3] font-medium">
                    {data.preflight.osPrettyName}
                  </span>{' '}
                  ·{' '}
                  <span
                    className={
                      data.preflight.isDebian13Trixie
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-amber-600 dark:text-amber-400 font-semibold'
                    }
                  >
                    {data.preflight.isDebian13Trixie
                      ? 'Debian 13 Trixie Verified'
                      : 'Non-Trixie / Container Host'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleRecheckPreflight}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy === 'preflight' ? 'animate-spin' : ''}`} />
                    <span>Re-check Host</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleUpdateNodelist}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] text-slate-700 dark:text-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Run Nodelist Updater
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleRunInstaller}
                    className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {busy === 'install'
                        ? 'Running Installer...'
                        : data.preflight.canExecuteNativeInstall
                        ? 'Install ASL3 Packages'
                        : 'Run Preflight & Verify'}
                    </span>
                  </button>
                </div>
              </div>
            </section>

            <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Included Packages &amp; Host Readiness
              </h2>

              <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {data.preflight.packages.map((pkg) => (
                  <div key={pkg.name} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div>
                      <div className="font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                        {pkg.name}
                      </div>
                      <div className="text-slate-500 dark:text-[#8B98A9] mt-0.5">{pkg.description}</div>
                    </div>
                    <div className="font-mono shrink-0 flex items-center gap-1.5">
                      {pkg.installed ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {pkg.version || 'Installed'}
                          </span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-3.5 h-3.5 text-slate-400" />
                          <span className="text-slate-500 dark:text-[#8B98A9]">Not installed</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-[#1E2736]">
                <div className="text-xs font-medium text-slate-500 dark:text-[#8B98A9] mb-2">
                  Host Tooling &amp; Binaries
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                  {data.preflight.binaries.map((b) => (
                    <div key={b.name} className="flex items-center gap-1.5">
                      {b.available ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      <span className="text-slate-800 dark:text-slate-200 truncate">{b.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {data.lastInstallRun && (
            <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  <Terminal className="w-4 h-4 text-amber-500" />
                  <span>
                    Last Installer Run ({data.lastInstallRun.mode}) —{' '}
                    {new Date(data.lastInstallRun.ranAt).toLocaleTimeString([], { hour12: false })}
                  </span>
                </div>
                <span
                  className={`text-xs font-mono font-semibold ${
                    data.lastInstallRun.succeeded
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {data.lastInstallRun.succeeded ? 'SUCCEEDED' : 'PREFLIGHT / ACTION REQUIRED'}
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {data.lastInstallRun.steps.map((step) => (
                  <div key={step.id} className="px-5 py-3 text-xs font-mono space-y-1">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-slate-900 dark:text-[#E6EDF3] font-semibold">
                        $ {step.command}
                      </span>
                      <span
                        className={
                          step.status === 'ok'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : step.status === 'error'
                            ? 'text-rose-500'
                            : 'text-slate-500 dark:text-[#8B98A9]'
                        }
                      >
                        {step.status.toUpperCase()}
                        {step.durationMs > 0 ? ` · ${step.durationMs}ms` : ''}
                      </span>
                    </div>
                    <div className="text-slate-500 dark:text-[#8B98A9] whitespace-pre-wrap break-words">
                      {step.output}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 3: NODE LINKS & DTMF */}
      {tab === 'links' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-500 dark:text-[#8B98A9]">Active Local Node:</span>
            <select
              value={selectedLocalNode}
              onChange={(e) => setSelectedLocalNode(e.target.value)}
              className="h-8 px-2.5 font-mono bg-white dark:bg-[#10151E] border border-slate-300 dark:border-[#243044] rounded-md"
            >
              {data.pluginConfig.nodes.map((n) => (
                <option key={n.nodeNumber} value={n.nodeNumber}>
                  Node {n.nodeNumber} ({n.nodeType} · {n.channelDriver})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <section className="xl:col-span-2 border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2736] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                    Linked AllStarLink Nodes ({data.linkedNodes.length})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-[#8B98A9]">
                    Dispatches fixed-argument asterisk -rx rpt fun commands (*3 transceive, *2 monitor, *1 disconnect)
                  </p>
                </div>

                <form onSubmit={handleConnectNode} className="flex items-center gap-2">
                  <input
                    type="text"
                    required
                    pattern="\d{4,7}"
                    value={targetNode}
                    onChange={(e) => setTargetNode(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="Node # (e.g. 55553)"
                    className="h-8 w-36 px-2.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                  />
                  <select
                    value={linkMode}
                    onChange={(e) => setLinkMode(e.target.value as 'transceive' | 'monitor')}
                    className="h-8 px-2 text-xs bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                  >
                    <option value="transceive">Transceive (*3)</option>
                    <option value="monitor">Monitor (*2)</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busy !== null}
                    className="h-8 px-3 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Connect</span>
                  </button>
                </form>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1E2736] text-xs font-medium text-slate-500 dark:text-[#8B98A9]">
                      <th className="py-2.5 px-4">Remote Node</th>
                      <th className="py-2.5 px-4">Link Mode</th>
                      <th className="py-2.5 px-4">Connected Since</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#171F2C] text-xs font-mono tabular-nums">
                    {data.linkedNodes.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="py-8 px-4 text-center font-sans text-slate-500 dark:text-[#8B98A9]"
                        >
                          No active remote AllStarLink links. Enter a 4–7 digit node number above to connect.
                        </td>
                      </tr>
                    ) : (
                      data.linkedNodes.map((n) => (
                        <tr key={n.nodeNumber}>
                          <td className="py-3 px-4 font-semibold text-slate-900 dark:text-[#E6EDF3]">
                            Node {n.nodeNumber}
                          </td>
                          <td className="py-3 px-4 text-emerald-600 dark:text-emerald-400">
                            {n.mode === 'transceive' ? 'Transceive (*3)' : 'Monitor (*2)'}
                          </td>
                          <td className="py-3 px-4 text-slate-500 dark:text-[#8B98A9]">
                            {new Date(n.connectedAt).toLocaleTimeString([], { hour12: false })}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => handleDisconnectNode(n.nodeNumber)}
                              className="px-2.5 py-1 text-xs border border-rose-500/40 text-rose-500 hover:bg-rose-500/10 rounded inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Unlink className="w-3 h-3" />
                              <span>Disconnect</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Quick DTMF Macro Dispatch
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Dispatched to Node {selectedLocalNode}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {[
                  { code: '*70', label: 'Node Connection Status (*70)' },
                  { code: '*80', label: 'Force Station ID (*80)' },
                  { code: '*81', label: 'Announce Station Time (*81)' },
                  { code: '*76', label: 'Disconnect All Links (*76)' },
                ].map((m) => (
                  <button
                    key={m.code}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleSendDtmf(m.code)}
                    className="px-3 py-2 text-left text-xs font-mono border border-slate-200 dark:border-[#243044] hover:border-amber-500/50 hover:bg-amber-500/5 text-slate-800 dark:text-slate-200 rounded-md transition-colors cursor-pointer"
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (dtmfInput.trim()) void handleSendDtmf(dtmfInput.trim());
                }}
                className="pt-3 border-t border-slate-200 dark:border-[#1E2736] flex gap-2"
              >
                <input
                  type="text"
                  value={dtmfInput}
                  onChange={(e) => setDtmfInput(e.target.value.toUpperCase())}
                  placeholder="Custom DTMF (*99...)"
                  maxLength={16}
                  className="flex-1 h-9 px-2.5 text-xs font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md"
                />
                <button
                  type="submit"
                  disabled={busy !== null || !dtmfInput.trim()}
                  className="h-9 px-3 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-md whitespace-nowrap cursor-pointer"
                >
                  Send
                </button>
              </form>
            </section>
          </div>
        </div>
      )}

      {/* TAB 4: GENERATED CONFIGS (rpt.d/<node#>.conf / rpt.conf / simpleusb.conf / iax.conf) */}
      {tab === 'files' && (
        <div className="space-y-6">
          {data.configs.rptDFiles && Object.keys(data.configs.rptDFiles).length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-600 dark:text-[#9AA7B8]">
                Modular Node Files (<span className="font-mono">/etc/asterisk/rpt.d/&lt;node#&gt;.conf</span>)
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                {Object.entries(data.configs.rptDFiles).map(([filename, content]) => {
                  const key = `rptd-${filename}`;
                  return (
                    <section
                      key={key}
                      className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden flex flex-col"
                    >
                      <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
                          <FileCode2 className="w-4 h-4 text-amber-500 shrink-0" />
                          <span className="truncate">/etc/asterisk/rpt.d/{filename}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyText(key, content)}
                          className="text-xs font-medium text-slate-500 hover:text-amber-500 whitespace-nowrap cursor-pointer"
                        >
                          {copiedKey === key ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-4 overflow-x-auto max-h-[420px] overflow-y-auto leading-relaxed flex-1">
                        {content}
                      </pre>
                    </section>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            {(
              [
                { key: 'rpt', file: 'rpt.conf', content: data.configs.rptConf },
                { key: 'simpleusb', file: 'simpleusb.conf', content: data.configs.simpleUsbConf },
                { key: 'iax', file: 'iax.conf', content: data.configs.iaxConf },
              ] as const
            ).map((doc) => (
              <section
                key={doc.key}
                className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden flex flex-col"
              >
                <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
                    <FileCode2 className="w-4 h-4 text-amber-500 shrink-0" />
                    <span className="truncate">{doc.file}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(doc.key, doc.content)}
                    className="text-xs font-medium text-slate-500 hover:text-amber-500 whitespace-nowrap cursor-pointer"
                  >
                    {copiedKey === doc.key ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-4 overflow-x-auto max-h-[540px] overflow-y-auto leading-relaxed flex-1">
                  {doc.content}
                </pre>
              </section>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5 (PLUGIN): ASL CONNECTIONS */}
      {tab === 'asl-connections' && aslConnectionsEnabled && (
        <AslConnectionsPanel embedded onRefreshCore={onRefreshCore} />
      )}

      {/* TAB 6 (OPTIONAL PLUGIN): SIMPLEUSB TUNE GRAPHICAL CALIBRATOR */}
      {tab === 'simpleusb-tune' && simpleUsbTuneEnabled && (
        <SimpleUsbTunePanel embeddedInAsl onRefreshCore={onRefreshCore} />
      )}

      {/* TAB 6 (OPTIONAL PLUGIN #2): SA818 RADIO CONFIGURATOR */}
      {tab === 'sa818' && sa818Enabled && (
        <Sa818Panel
          embeddedInAsl
          aslNodes={data.pluginConfig.nodes.map((n) => ({
            nodeNumber: n.nodeNumber,
            label: n.label,
          }))}
          onRefreshCore={onRefreshCore}
        />
      )}

      {/* IN-APP CONFIRMATION DIALOGS (DEVSTR CONFLICT & DESTRUCTIVE SIMPLEUSB STANZA REMOVAL) */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70">
          <div className="w-full max-w-md border border-slate-300 dark:border-[#243044] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-4 shadow-xl">
            {confirmModal.kind === 'devstr-conflict' && (
              <>
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      USB Interface Already Assigned
                    </h3>
                    <p className="mt-1 text-xs text-slate-600 dark:text-[#9AA7B8]">
                      USB device <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">{confirmModal.devstr}</span> is already bound to{' '}
                      <strong>Node {confirmModal.conflictingNodes.join(', ')}</strong> in{' '}
                      <span className="font-mono">/etc/asterisk/simpleusb.conf</span>.
                    </p>
                    <p className="mt-2 text-xs text-slate-600 dark:text-[#9AA7B8]">
                      Sharing a single USB audio interface across multiple SimpleUSB nodes will cause <strong>audio and PTT contention</strong>. Are you sure you want to assign it to Node{' '}
                      <span className="font-mono">{confirmModal.nodeNumber}</span>?
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] cursor-pointer"
                  >
                    Cancel &amp; Pick Another USB
                  </button>
                  <button
                    type="button"
                    onClick={() => void executeSaveNode(true)}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md cursor-pointer"
                  >
                    Confirm &amp; Save Anyway
                  </button>
                </div>
              </>
            )}

            {confirmModal.kind === 'driver-switch-remove' && (
              <>
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      Permanently Remove SimpleUSB Stanza [{confirmModal.nodeNumber}]?
                    </h3>
                    <p className="mt-1 text-xs text-slate-600 dark:text-[#9AA7B8]">
                      Switching Node <span className="font-mono font-semibold">{confirmModal.nodeNumber}</span> from{' '}
                      <span className="font-mono">SimpleUSB</span> to{' '}
                      <span className="font-mono font-semibold">{confirmModal.nextDriver}</span> will{' '}
                      <strong>permanently delete</strong> the{' '}
                      <span className="font-mono">[{confirmModal.nodeNumber}]</span> stanza and any custom audio, mixer, or logic tuning values from{' '}
                      <span className="font-mono">/etc/asterisk/simpleusb.conf</span>, then reload{' '}
                      <span className="font-mono">chan_simpleusb</span> and <span className="font-mono">app_rpt</span>.
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void executeSaveNode(false)}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-md cursor-pointer"
                  >
                    Delete Stanza &amp; Switch Driver
                  </button>
                </div>
              </>
            )}

            {confirmModal.kind === 'delete-simpleusb-node' && (
              <>
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      Delete SimpleUSB Node {confirmModal.nodeNumber}?
                    </h3>
                    <p className="mt-1 text-xs text-slate-600 dark:text-[#9AA7B8]">
                      Deleting <strong>{confirmModal.label}</strong> (Node{' '}
                      <span className="font-mono">{confirmModal.nodeNumber}</span>) will{' '}
                      <strong>permanently delete</strong> the{' '}
                      <span className="font-mono">[{confirmModal.nodeNumber}]</span> stanza and any custom audio/logic tuning values in{' '}
                      <span className="font-mono">/etc/asterisk/simpleusb.conf</span> and reload Asterisk so the device is removed from SimpleUSB Tune.
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#1E2736]">
                  <button
                    type="button"
                    onClick={() => setConfirmModal(null)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#243044] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18202D] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void executeDeleteNode(confirmModal.nodeNumber)}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-md cursor-pointer"
                  >
                    Delete Node &amp; Remove Stanza
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
