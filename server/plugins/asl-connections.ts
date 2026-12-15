import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { Asl3NodeEntry, Asl3PluginConfig } from './allstarlink3.ts';
import { DATA_DIR, store } from '../store.ts';
import type { PluginManifest, PluginRuntimeContext } from '../types.ts';

const execFileAsync = promisify(execFile);

const NODE_NUM_REGEX = /^\d{3,7}$/;
const HOST_RPT_D_DIR = '/etc/asterisk/rpt.d';
const HOST_RPT_CONF_PATH = '/etc/asterisk/rpt.conf';
const DEFAULT_CRON_SCRIPT_PATH = '/etc/asterisk/local/asl_scheduled_link.sh';
const CRON_BLOCK_BEGIN = '# BEGIN OVERWATCH ASL SCHEDULES';
const CRON_BLOCK_END = '# END OVERWATCH ASL SCHEDULES';

const ASTERISK_BIN_CANDIDATES = ['/usr/sbin/asterisk', '/usr/bin/asterisk'];

export type AslConnectionActionType =
  | 'connect'
  | 'permanent-connect'
  | 'monitor'
  | 'permanent-monitor'
  | 'disconnect'
  | 'permanent-disconnect'
  | 'disconnect-all'
  | 'lat-enable'
  | 'lat-disable';

export type AslScheduleConnectMode =
  | 'connect'
  | 'permanent-connect'
  | 'monitor'
  | 'permanent-monitor';

export type AslScheduleAfterAction = 'enable_lat' | 'disconnect' | 'none';

export interface AslConnectedPeer {
  nodeNumber: string;
  linkType: 'AllStar' | 'EchoLink' | 'Private' | 'USRP';
  ipAddress: string;
  direction: 'IN' | 'OUT' | 'LOCAL';
  mode: string;
  elapsed: string;
  isKeyed: boolean;
}

export interface AslNodeConnectionStatus {
  nodeNumber: string;
  label: string;
  isPrivate: boolean;
  rxChannel: string;
  startupMacro?: string;
  lnkActEnable: boolean;
  lnkActTime: number;
  lnkActMacro: string;
  lnkActTimerWarn: string;
  connectedNodes: AslConnectedPeer[];
  queryError?: string | null;
}

export interface AslLoopConflictInfo {
  loopDetected: true;
  localNode: string;
  targetNode: string;
  requestedAction: AslConnectionActionType;
  reason: 'already_linked' | 'local_sibling_bridge_loop' | 'shared_hub_ring_loop';
  conflictingNode: string;
  chain: string[];
  chainDisplay: string;
  summary: string;
  localTreeCount: number;
  targetTreeCount: number;
  targetQueryStatus: 'ok' | 'unavailable';
}

export interface AslFavoriteNode {
  id: string;
  nodeNumber: string;
  label: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AslSavedCommand {
  id: string;
  label: string;
  command: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AslScheduledConnection {
  id: string;
  label: string;
  localNode: string;
  targetNode: string;
  connectMode: AslScheduleConnectMode;
  daysOfWeek: number[];
  hour: number;
  minute: number;
  durationMinutes: number;
  afterDurationAction: AslScheduleAfterAction;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AslConnectionsPluginConfig {
  favorites: AslFavoriteNode[];
  savedCommands: AslSavedCommand[];
  scheduledConnections: AslScheduledConnection[];
}

// ============================================================================
// Pure Helpers & Parsers (exported for unit tests)
// ============================================================================

export function classifyPeerLinkType(
  nodeNumber: string,
  rxHint = ''
): 'AllStar' | 'EchoLink' | 'Private' | 'USRP' {
  if (/usrp/i.test(rxHint)) return 'USRP';
  const clean = nodeNumber.replace(/\D/g, '');
  if (/^3\d{6}$/.test(clean)) return 'EchoLink';
  const num = Number.parseInt(clean, 10);
  if (Number.isInteger(num) && num < 2000) return 'Private';
  return 'AllStar';
}

/**
 * Parses `asterisk -rx "rpt lstats <node>"` tabular output into connected peer rows.
 * Example ASL3 output:
 * NODE      PEER                RECONNECTS  DIRECTION  CONNECT TIME        CONNECT STATE
 * ----      ----                ----------  ---------  ------------        -------------
 * 55553     192.0.2.10          0           OUT        01:23:45            ESTABLISHED
 * Also handles keyed/mode columns if present across app_rpt builds.
 */
export function parseRptLstatsOutput(
  output: string,
  localNode: string
): AslConnectedPeer[] {
  const peers: AslConnectedPeer[] = [];
  const seen = new Set<string>();
  const lines = output.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(NODE\b|---|===|No\s+links|Not\s+connected|Unable\s+to\s+connect)/i.test(line)) {
      continue;
    }

    // Match leading node number (possibly prefixed by T/M/C mode char in some outputs)
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;

    let rawNode = cols[0];
    let inferredMode = 'Transceive';
    if (/^[TMC]\d{3,7}$/i.test(rawNode)) {
      const prefix = rawNode[0].toUpperCase();
      if (prefix === 'M') inferredMode = 'Monitor';
      else if (prefix === 'C') inferredMode = 'Connecting';
      rawNode = rawNode.slice(1);
    }

    if (!NODE_NUM_REGEX.test(rawNode) || rawNode === localNode || seen.has(rawNode)) {
      continue;
    }
    seen.add(rawNode);

    const rest = cols.slice(1);
    let ipAddress = '';
    let direction: 'IN' | 'OUT' | 'LOCAL' = 'OUT';
    let elapsed = '';
    let isKeyed = false;

    for (const token of rest) {
      if (!ipAddress && /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?$/.test(token)) {
        ipAddress = token;
      } else if (/^(IN|OUT|LOCAL)$/i.test(token)) {
        direction = token.toUpperCase() as 'IN' | 'OUT' | 'LOCAL';
      } else if (!elapsed && /^\d{1,3}:\d{2}:\d{2}$/.test(token)) {
        elapsed = token;
      } else if (/^MON/i.test(token)) {
        inferredMode = 'Monitor';
      } else if (/^TRANS/i.test(token)) {
        inferredMode = 'Transceive';
      } else if (/^(YES|KEYED)$/i.test(token)) {
        isKeyed = true;
      }
    }

    const linkType =
      ipAddress.startsWith('127.0.0.1') && Number(rawNode) < 2000
        ? 'Private'
        : classifyPeerLinkType(rawNode);

    peers.push({
      nodeNumber: rawNode,
      linkType,
      ipAddress,
      direction,
      mode: inferredMode,
      elapsed,
      isKeyed,
    });
  }

  return peers;
}

/**
 * Parses `rpt nodes <node>` or `rpt xnode <node>` output for linked node tokens
 * such as `T55553`, `M2060`, `C41234`, `R51234` or comma/space-separated node IDs.
 */
export function parseRptNodesAndXnodeOutput(
  output: string,
  selfNode: string
): { nodes: string[]; modeByNode: Map<string, string>; keyedSet: Set<string> } {
  const nodes: string[] = [];
  const seen = new Set<string>();
  const modeByNode = new Map<string, string>();
  const keyedSet = new Set<string>();

  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(Unable to connect|No such command|Node \d+ is not|Usage:)/i.test(line)) continue;

    // Look for tokens like T55553, M2060, C1999, K55553, or comma-separated tokens
    const tokens = line.split(/[\s,]+/).filter(Boolean);
    for (const tok of tokens) {
      const m = tok.match(/^([TMCRK])?(\d{3,7})$/i);
      if (!m) continue;
      const flag = (m[1] || '').toUpperCase();
      const num = m[2];
      if (num === selfNode) continue;

      if (flag === 'M') modeByNode.set(num, 'Monitor');
      else if (flag === 'T') modeByNode.set(num, 'Transceive');
      else if (flag === 'C') modeByNode.set(num, 'Connecting');
      else if (flag === 'K') keyedSet.add(num);

      if (!seen.has(num)) {
        seen.add(num);
        nodes.push(num);
      }
    }
  }

  return { nodes, modeByNode, keyedSet };
}

/**
 * Pure pre-flight audio loop detector comparing a local node's active link tree,
 * sibling local nodes' link trees, and (when available) the target node's link tree.
 */
export function detectAudioLoop(params: {
  localNode: string;
  targetNode: string;
  requestedAction: AslConnectionActionType;
  localTreeNodes: string[];
  targetTreeNodes: string[];
  targetQueryStatus: 'ok' | 'unavailable';
  siblingTrees?: Record<string, string[]>;
}): AslLoopConflictInfo | null {
  const {
    localNode,
    targetNode,
    requestedAction,
    localTreeNodes,
    targetTreeNodes,
    targetQueryStatus,
    siblingTrees = {},
  } = params;

  const localSet = new Set(localTreeNodes.filter((n) => n !== localNode));
  const targetSet = new Set(targetTreeNodes.filter((n) => n !== targetNode));

  // 1. Direct or indirect link already exists in local node's xnode tree
  if (localSet.has(targetNode)) {
    const chain = [localNode, targetNode];
    const chainDisplay = `Local ${localNode} ↔ Target ${targetNode}`;
    return {
      loopDetected: true,
      localNode,
      targetNode,
      requestedAction,
      reason: 'already_linked',
      conflictingNode: targetNode,
      chain,
      chainDisplay,
      summary: `Node ${targetNode} is already present in Local Node ${localNode}'s active link tree. Establishing another transceive link would double-link audio.`,
      localTreeCount: localSet.size,
      targetTreeCount: targetSet.size,
      targetQueryStatus,
    };
  }

  // 2. Target tree already contains localNode (reverse path)
  if (targetSet.has(localNode)) {
    const chain = [localNode, targetNode];
    const chainDisplay = `Local ${localNode} ↔ Target ${targetNode}`;
    return {
      loopDetected: true,
      localNode,
      targetNode,
      requestedAction,
      reason: 'already_linked',
      conflictingNode: localNode,
      chain,
      chainDisplay,
      summary: `Target Node ${targetNode} already includes Local Node ${localNode} in its link tree.`,
      localTreeCount: localSet.size,
      targetTreeCount: targetSet.size,
      targetQueryStatus,
    };
  }

  // 3. Shared hub / ring loop (intersection between localTree and targetTree)
  for (const hub of localSet) {
    if (targetSet.has(hub)) {
      const chain = [localNode, hub, targetNode];
      const chainDisplay = `Local ${localNode} ↔ ${hub} ↔ Target ${targetNode}`;
      return {
        loopDetected: true,
        localNode,
        targetNode,
        requestedAction,
        reason: 'shared_hub_ring_loop',
        conflictingNode: hub,
        chain,
        chainDisplay,
        summary: `Local Node ${localNode} and Target Node ${targetNode} are both linked through Node ${hub}. Connecting directly in transceive mode would close an audio ring loop.`,
        localTreeCount: localSet.size,
        targetTreeCount: targetSet.size,
        targetQueryStatus,
      };
    }
  }

  // 4. Local sibling bridge loop (another local node is linked to localNode and also to targetNode or shared hub)
  for (const [siblingNode, sibNodes] of Object.entries(siblingTrees)) {
    if (siblingNode === localNode) continue;
    const sibSet = new Set(sibNodes.filter((n) => n !== siblingNode));
    const bridgedToLocal = localSet.has(siblingNode) || sibSet.has(localNode);
    if (!bridgedToLocal) continue;

    if (sibSet.has(targetNode)) {
      const chain = [localNode, siblingNode, targetNode];
      const chainDisplay = `Local ${localNode} ↔ ${siblingNode} ↔ Target ${targetNode}`;
      return {
        loopDetected: true,
        localNode,
        targetNode,
        requestedAction,
        reason: 'local_sibling_bridge_loop',
        conflictingNode: siblingNode,
        chain,
        chainDisplay,
        summary: `Local Node ${localNode} is bridged with sibling Local Node ${siblingNode}, which is already linked to Target Node ${targetNode}.`,
        localTreeCount: localSet.size,
        targetTreeCount: targetSet.size,
        targetQueryStatus,
      };
    }

    for (const hub of sibSet) {
      if (hub !== localNode && targetSet.has(hub)) {
        const chain = [localNode, siblingNode, hub, targetNode];
        const chainDisplay = `Local ${localNode} ↔ ${siblingNode} ↔ ${hub} ↔ Target ${targetNode}`;
        return {
          loopDetected: true,
          localNode,
          targetNode,
          requestedAction,
          reason: 'local_sibling_bridge_loop',
          conflictingNode: hub,
          chain,
          chainDisplay,
          summary: `Sibling Local Node ${siblingNode} connects Local Node ${localNode} to Hub ${hub}, which is also linked to Target Node ${targetNode}.`,
          localTreeCount: localSet.size,
          targetTreeCount: targetSet.size,
          targetQueryStatus,
        };
      }
    }
  }

  return null;
}

const ALLOWED_ASTERISK_CLI_PREFIXES = [
  'rpt ',
  'core show ',
  'module show ',
  'module reload app_rpt',
  'module reload chan_simpleusb',
  'module reload chan_usrp',
  'module reload chan_dahdi',
  'module reload chan_iax2',
  'iax2 show ',
  'iax2 reload',
  'susb ',
  'echolink ',
  'dahdi show ',
  'database show ',
];

/**
 * Strictly validates an Asterisk CLI command before saving or executing via `asterisk -rx`.
 * Blocks shell escapes (`!`), control characters, shell metacharacters, and non-allowlisted commands.
 */
export function validateAsteriskCliCommand(
  rawCommand: string,
  options: { allowNodePlaceholder?: boolean } = {}
): { ok: true; command: string } | { ok: false; error: string } {
  const trimmed = String(rawCommand ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Asterisk CLI command cannot be empty.' };
  }
  if (trimmed.length > 240) {
    return { ok: false, error: 'Asterisk CLI command must be 240 characters or fewer.' };
  }
  if (trimmed.startsWith('!')) {
    return { ok: false, error: 'Shell-escape commands starting with "!" are not permitted.' };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: 'Control characters and newlines are not permitted.' };
  }

  // Temporarily strip valid `<node>` placeholder when saving templates
  const inspectText = options.allowNodePlaceholder
    ? trimmed.replace(/<node>/gi, '1999')
    : trimmed;

  if (/[;&|`$<>\\]/.test(inspectText)) {
    return {
      ok: false,
      error: 'Shell metacharacters (;, &, |, `, $, <, >, \\) are not permitted in Asterisk CLI commands.',
    };
  }

  const lower = inspectText.toLowerCase();
  const allowed = ALLOWED_ASTERISK_CLI_PREFIXES.some(
    (prefix) => lower === prefix.trim() || lower.startsWith(prefix)
  );
  if (!allowed) {
    return {
      ok: false,
      error:
        'Command prefix is not in the permitted radio CLI allowlist (allowed: rpt, susb, iax2 show/reload, echolink, core show, module show, module reload app_rpt/chan_*, dahdi show, database show).',
    };
  }

  return { ok: true, command: trimmed };
}

/**
 * Generates deterministic crontab lines for a list of scheduled ASL connections.
 */
export function buildScheduleCronLines(
  schedules: AslScheduledConnection[],
  scriptPath: string
): string[] {
  const lines: string[] = [];
  for (const sched of schedules) {
    if (!sched.enabled) continue;
    if (!NODE_NUM_REGEX.test(sched.localNode) || !NODE_NUM_REGEX.test(sched.targetNode)) {
      continue;
    }
    const safeId = sched.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'sched';
    const sortedDays = Array.from(
      new Set(sched.daysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
    ).sort((a, b) => a - b);
    const startDow = sortedDays.length === 0 || sortedDays.length === 7 ? '*' : sortedDays.join(',');
    const hour = Math.max(0, Math.min(23, Math.floor(sched.hour)));
    const minute = Math.max(0, Math.min(59, Math.floor(sched.minute)));
    const duration = Math.max(0, Math.min(1440, Math.floor(sched.durationMinutes)));

    const connectPhase =
      duration === 0 && sched.afterDurationAction === 'enable_lat'
        ? 'connect_and_lat'
        : 'connect';

    lines.push(
      `${minute} ${hour} * * ${startDow} ${scriptPath} ${connectPhase} ${safeId} ${sched.localNode} ${sched.targetNode} ${sched.connectMode} ${sched.afterDurationAction}`
    );

    if (duration > 0 && sched.afterDurationAction !== 'none') {
      const total = hour * 60 + minute + duration;
      const dayOffset = Math.floor(total / 1440);
      const rem = total % 1440;
      const endH = Math.floor(rem / 60);
      const endM = rem % 60;
      const shifted = Array.from(
        new Set(
          (sortedDays.length > 0 ? sortedDays : [0, 1, 2, 3, 4, 5, 6]).map(
            (d) => (d + dayOffset) % 7
          )
        )
      ).sort((a, b) => a - b);
      const endDow = shifted.length === 7 ? '*' : shifted.join(',');

      lines.push(
        `${endM} ${endH} * * ${endDow} ${scriptPath} finish ${safeId} ${sched.localNode} ${sched.targetNode} ${sched.connectMode} ${sched.afterDurationAction}`
      );
    }
  }
  return lines;
}

/**
 * Surgically updates or inserts `lnkactenable`, `lnkacttime`, `lnkactmacro`, and `lnkacttimerwarn`
 * inside the `[<nodeNumber>]` stanza of an Asterisk rpt.conf / rpt.d/<node>.conf text.
 */
export function upsertLinkActivityTimerInRptConf(
  existingText: string,
  nodeNumber: string,
  settings: {
    lnkActEnable: boolean;
    lnkActTime: number;
    lnkActMacro: string;
    lnkActTimerWarn: string;
  }
): { nextText: string; updatedStanza: boolean } {
  const safeTime = Math.max(60, Math.min(86400, Math.round(settings.lnkActTime || 1800)));
  const safeMacro = settings.lnkActMacro.replace(/[\r\n;[\]]/g, '').trim().slice(0, 64);
  const safeWarn = settings.lnkActTimerWarn.replace(/[\r\n;[\]]/g, '').trim().slice(0, 160);

  const desiredLines = [
    `lnkactenable = ${settings.lnkActEnable ? 1 : 0}`,
    `lnkacttime = ${safeTime}`,
    safeMacro ? `lnkactmacro = ${safeMacro}` : `; lnkactmacro = *52`,
    safeWarn ? `lnkacttimerwarn = ${safeWarn}` : `; lnkacttimerwarn = 30seconds`,
  ];

  const lines = existingText.replace(/\r\n/g, '\n').split('\n');
  let stanzaStart = -1;
  let stanzaEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const m = trimmed.match(/^\[([a-zA-Z0-9_-]{1,48})\]/);
    if (!m) continue;
    if (stanzaStart === -1) {
      if (m[1] === nodeNumber) {
        stanzaStart = i;
      }
    } else {
      stanzaEnd = i;
      break;
    }
  }

  if (stanzaStart === -1) {
    return { nextText: existingText, updatedStanza: false };
  }

  const before = lines.slice(0, stanzaStart + 1);
  const body = lines.slice(stanzaStart + 1, stanzaEnd);
  const after = lines.slice(stanzaEnd);

  const latKeyRegex = /^;?\s*(lnkactenable|lnkacttime|lnkactmacro|lnkacttimerwarn)\s*=/i;
  const filteredBody = body.filter((line) => !latKeyRegex.test(line.trim()));

  // Remove trailing blank lines inside stanza before appending LAT block
  while (filteredBody.length > 0 && filteredBody[filteredBody.length - 1].trim() === '') {
    filteredBody.pop();
  }

  const nextLines = [
    ...before,
    ...filteredBody,
    ...desiredLines,
    ...(after.length > 0 ? [''] : []),
    ...after,
  ];

  let result = nextLines.join('\n').replace(/\n{3,}/g, '\n\n');
  if (!result.endsWith('\n')) result += '\n';
  return { nextText: result, updatedStanza: true };
}

// ============================================================================
// Host Execution Helpers (Asterisk CLI, Crontab, File Permissions)
// ============================================================================

function findAsteriskBinary(): string | null {
  for (const candidate of ASTERISK_BIN_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

function isLiveAsteriskHost(): boolean {
  return Boolean(findAsteriskBinary()) || fs.existsSync('/etc/asterisk');
}

async function runAsteriskRx(
  command: string,
  timeoutMs = 8000
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  const bin = findAsteriskBinary() || 'asterisk';
  try {
    const { stdout, stderr } = await execFileAsync(bin, ['-rx', command], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    const combined = `${stdout || ''}\n${stderr || ''}`;
    if (/Unable to connect to remote asterisk/i.test(combined)) {
      // Retry via passwordless sudo if socket permissions require root/asterisk
      try {
        const sudoRes = await execFileAsync('sudo', ['-n', bin, '-rx', command], {
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024,
        });
        const sudoCombined = `${sudoRes.stdout || ''}\n${sudoRes.stderr || ''}`;
        if (/Unable to connect to remote asterisk/i.test(sudoCombined)) {
          return {
            ok: false,
            stdout: sudoRes.stdout || '',
            stderr: sudoRes.stderr || '',
            error: 'Asterisk is not running or /var/run/asterisk/asterisk.ctl is unreachable.',
          };
        }
        return { ok: true, stdout: sudoRes.stdout || '', stderr: sudoRes.stderr || '' };
      } catch {
        return {
          ok: false,
          stdout: stdout || '',
          stderr: stderr || '',
          error: 'Unable to connect to Asterisk control socket (/var/run/asterisk/asterisk.ctl).',
        };
      }
    }
    return { ok: true, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    // Fallback to sudo -n asterisk -rx
    try {
      const sudoRes = await execFileAsync('sudo', ['-n', bin, '-rx', command], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      const sudoCombined = `${sudoRes.stdout || ''}\n${sudoRes.stderr || ''}`;
      if (/Unable to connect to remote asterisk/i.test(sudoCombined)) {
        return {
          ok: false,
          stdout: sudoRes.stdout || '',
          stderr: sudoRes.stderr || '',
          error: 'Asterisk is not running or control socket is unreachable.',
        };
      }
      return { ok: true, stdout: sudoRes.stdout || '', stderr: sudoRes.stderr || '' };
    } catch {
      const msg = err instanceof Error ? err.message : 'Asterisk CLI execution failed.';
      return { ok: false, stdout: '', stderr: msg, error: msg };
    }
  }
}

function writeFilePreservingPermissions(filePath: string, content: string): void {
  let existingMode = 0o660;
  let existingUid: number | null = null;
  let existingGid: number | null = null;
  try {
    const st = fs.statSync(filePath);
    existingMode = st.mode & 0o777;
    existingUid = st.uid;
    existingGid = st.gid;
  } catch {
    // new file
  }

  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: existingMode });
  try {
    fs.chmodSync(tmpPath, existingMode);
  } catch {
    // ignore
  }
  if (existingUid !== null && existingGid !== null) {
    try {
      fs.chownSync(tmpPath, existingUid, existingGid);
    } catch {
      // ignore if non-root
    }
  }
  fs.renameSync(tmpPath, filePath);
}

function buildCronRunnerScript(): string {
  return [
    '#!/usr/bin/env bash',
    '# Managed by OverWatch Radio Console — ASL Scheduled Node Link Runner',
    'set -euo pipefail',
    '',
    'PHASE="${1:-}"',
    'SCHED_ID="${2:-}"',
    'LOCAL_NODE="${3:-}"',
    'TARGET_NODE="${4:-}"',
    'CONNECT_MODE="${5:-connect}"',
    'AFTER_ACTION="${6:-none}"',
    '',
    'if ! [[ "$LOCAL_NODE" =~ ^[0-9]{3,7}$ ]] || ! [[ "$TARGET_NODE" =~ ^[0-9]{3,7}$ ]]; then',
    '  echo "Invalid node numbers" >&2',
    '  exit 1',
    'fi',
    '',
    'AST_BIN="/usr/sbin/asterisk"',
    '[ -x "$AST_BIN" ] || AST_BIN="$(command -v asterisk || true)"',
    'if [ -z "$AST_BIN" ]; then',
    '  echo "asterisk binary not found" >&2',
    '  exit 1',
    'fi',
    '',
    'run_ast() {',
    '  "$AST_BIN" -rx "$1" >/dev/null 2>&1 || sudo -n "$AST_BIN" -rx "$1" >/dev/null 2>&1 || true',
    '}',
    '',
    'case "$CONNECT_MODE" in',
    '  permanent-connect) ILINK_CODE="13" ;;',
    '  monitor) ILINK_CODE="2" ;;',
    '  permanent-monitor) ILINK_CODE="12" ;;',
    '  *) ILINK_CODE="3" ;;',
    'esac',
    '',
    'case "$PHASE" in',
    '  connect)',
    '    run_ast "rpt cmd ${LOCAL_NODE} ilink ${ILINK_CODE} ${TARGET_NODE}"',
    '    ;;',
    '  connect_and_lat)',
    '    run_ast "rpt cmd ${LOCAL_NODE} ilink ${ILINK_CODE} ${TARGET_NODE}"',
    '    sleep 2',
    '    run_ast "rpt cmd ${LOCAL_NODE} cop 45 0"',
    '    ;;',
    '  finish)',
    '    if [ "$AFTER_ACTION" = "enable_lat" ]; then',
    '      run_ast "rpt cmd ${LOCAL_NODE} cop 45 0"',
    '    elif [ "$AFTER_ACTION" = "disconnect" ]; then',
    '      run_ast "rpt cmd ${LOCAL_NODE} ilink 1 ${TARGET_NODE}"',
    '      sleep 1',
    '      run_ast "rpt cmd ${LOCAL_NODE} ilink 11 ${TARGET_NODE}"',
    '    fi',
    '    ;;',
    '  *)',
    '    echo "Unknown phase: $PHASE" >&2',
    '    exit 1',
    '    ;;',
    'esac',
    '',
  ].join('\n');
}

function resolveWritableCronScriptPath(): string {
  const localDir = path.dirname(DEFAULT_CRON_SCRIPT_PATH);
  try {
    if (!fs.existsSync(localDir)) {
      fs.mkdirSync(localDir, { recursive: true, mode: 0o770 });
    }
    fs.accessSync(localDir, fs.constants.W_OK);
    return DEFAULT_CRON_SCRIPT_PATH;
  } catch {
    return path.join(DATA_DIR, 'asl_scheduled_link.sh');
  }
}

async function syncHostCrontab(
  schedules: AslScheduledConnection[]
): Promise<{
  mode: 'live-debian' | 'workbench';
  scriptPath: string;
  crontabPreview: string[];
  synced: boolean;
  warning?: string;
}> {
  const live = isLiveAsteriskHost();
  const scriptPath = live ? resolveWritableCronScriptPath() : DEFAULT_CRON_SCRIPT_PATH;
  const cronLines = buildScheduleCronLines(schedules, scriptPath);

  if (!live) {
    return {
      mode: 'workbench',
      scriptPath,
      crontabPreview: cronLines,
      synced: false,
    };
  }

  // Write runner script
  try {
    fs.writeFileSync(scriptPath, buildCronRunnerScript(), { encoding: 'utf-8', mode: 0o750 });
    fs.chmodSync(scriptPath, 0o750);
  } catch (err) {
    return {
      mode: 'live-debian',
      scriptPath,
      crontabPreview: cronLines,
      synced: false,
      warning: `Saved schedule to OverWatch config, but could not write ${scriptPath}: ${
        err instanceof Error ? err.message : 'permission denied'
      }`,
    };
  }

  // Read existing user crontab
  let existingCrontab = '';
  try {
    const res = await execFileAsync('crontab', ['-l'], { timeout: 5000 });
    existingCrontab = res.stdout || '';
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (!/no crontab for/i.test(msg)) {
      return {
        mode: 'live-debian',
        scriptPath,
        crontabPreview: cronLines,
        synced: false,
        warning: `Saved schedule to OverWatch config, but crontab is unavailable on this host (${msg}).`,
      };
    }
  }

  // Replace managed section cleanly
  const existingLines = existingCrontab.replace(/\r\n/g, '\n').split('\n');
  const preserved: string[] = [];
  let insideBlock = false;
  for (const line of existingLines) {
    if (line.trim() === CRON_BLOCK_BEGIN) {
      insideBlock = true;
      continue;
    }
    if (line.trim() === CRON_BLOCK_END) {
      insideBlock = false;
      continue;
    }
    if (!insideBlock) preserved.push(line);
  }
  while (preserved.length > 0 && preserved[preserved.length - 1].trim() === '') {
    preserved.pop();
  }

  const nextBlock =
    cronLines.length > 0 ? [CRON_BLOCK_BEGIN, ...cronLines, CRON_BLOCK_END] : [];
  const nextCrontab = [...preserved, ...(preserved.length > 0 && nextBlock.length > 0 ? [''] : []), ...nextBlock]
    .join('\n')
    .concat('\n');

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('crontab', ['-'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `crontab exited with code ${code}`));
      });
      child.stdin.end(nextCrontab);
    });
    return {
      mode: 'live-debian',
      scriptPath,
      crontabPreview: cronLines,
      synced: true,
    };
  } catch (err) {
    return {
      mode: 'live-debian',
      scriptPath,
      crontabPreview: cronLines,
      synced: false,
      warning: `Saved schedule, but failed to install crontab: ${
        err instanceof Error ? err.message : 'crontab error'
      }`,
    };
  }
}

// ============================================================================
// Plugin Config Helpers
// ============================================================================

function getAsl3NodesFromStore(): Asl3NodeEntry[] {
  const asl3Record = store.get().plugins.allstarlink3;
  const cfg = asl3Record?.config as Partial<Asl3PluginConfig> | undefined;
  return Array.isArray(cfg?.nodes) ? cfg.nodes : [];
}

function getPluginConfig(ctx: PluginRuntimeContext): AslConnectionsPluginConfig {
  const raw = ctx.getConfig() as Partial<AslConnectionsPluginConfig> | undefined;
  return {
    favorites: Array.isArray(raw?.favorites) ? raw.favorites : [],
    savedCommands: Array.isArray(raw?.savedCommands) ? raw.savedCommands : [],
    scheduledConnections: Array.isArray(raw?.scheduledConnections)
      ? raw.scheduledConnections
      : [],
  };
}

function savePluginConfig(
  ctx: PluginRuntimeContext,
  next: AslConnectionsPluginConfig
): AslConnectionsPluginConfig {
  ctx.setConfig(next as unknown as Record<string, unknown>);
  return next;
}

function resolveRxChannelString(node: Asl3NodeEntry): string {
  if (node.channelDriver === 'SimpleUSB') return `SimpleUSB/${node.nodeNumber}`;
  if (node.channelDriver === 'USRP') {
    const port = node.usrpPort || 50001;
    return `USRP/127.0.0.1:${port}:${port}`;
  }
  return 'DAHDI/pseudo';
}

function getIlinkActionCommand(
  localNode: string,
  action: AslConnectionActionType,
  targetNode?: string
): { cmd: string; description: string } {
  switch (action) {
    case 'connect':
      return {
        cmd: `rpt cmd ${localNode} ilink 3 ${targetNode}`,
        description: `Transceive connect Node ${localNode} → ${targetNode}`,
      };
    case 'permanent-connect':
      return {
        cmd: `rpt cmd ${localNode} ilink 13 ${targetNode}`,
        description: `Permanent Transceive connect Node ${localNode} → ${targetNode}`,
      };
    case 'monitor':
      return {
        cmd: `rpt cmd ${localNode} ilink 2 ${targetNode}`,
        description: `Monitor-only connect Node ${localNode} → ${targetNode}`,
      };
    case 'permanent-monitor':
      return {
        cmd: `rpt cmd ${localNode} ilink 12 ${targetNode}`,
        description: `Permanent Monitor connect Node ${localNode} → ${targetNode}`,
      };
    case 'disconnect':
      return {
        cmd: `rpt cmd ${localNode} ilink 1 ${targetNode}`,
        description: `Disconnect Node ${targetNode} from Node ${localNode}`,
      };
    case 'permanent-disconnect':
      return {
        cmd: `rpt cmd ${localNode} ilink 11 ${targetNode}`,
        description: `Permanent disconnect Node ${targetNode} from Node ${localNode}`,
      };
    case 'disconnect-all':
      return {
        cmd: `rpt cmd ${localNode} ilink 6 0`,
        description: `Disconnect all links on Node ${localNode}`,
      };
    case 'lat-enable':
      return {
        cmd: `rpt cmd ${localNode} cop 45 0`,
        description: `Enable Link Activity Timer on Node ${localNode}`,
      };
    case 'lat-disable':
      return {
        cmd: `rpt cmd ${localNode} cop 46 0`,
        description: `Disable Link Activity Timer on Node ${localNode}`,
      };
  }
}

// ============================================================================
// Plugin Manifest & Express Router
// ============================================================================

export const aslConnectionsPlugin: PluginManifest = {
  id: 'asl-connections',
  name: 'ASL Connections',
  version: '1.0.0',
  category: 'Repeater Core',
  description:
    'Live AllStarLink 3 node connections dashboard with pre-flight audio loop detection, favorites Quick-Pick list, Asterisk CLI command runner, recurring crontab link schedules, and per-node Link Activity Timer configuration.',
  dependencies: ['allstarlink3'],
  requiredBinaries: ['asterisk'],
  allowMissingBinariesOnInstall: true,
  ports: [],
  systemdUnits: [],
  uiComponent: 'AslConnectionsPanel',

  routerFactory(ctx: PluginRuntimeContext): express.Router {
    const router = express.Router();
    // ------------------------------------------------------------------------
    // GET /connections — Live ASL3 nodes & connected peers
    // ------------------------------------------------------------------------
    router.get('/connections', async (_req, res) => {
      const configuredNodes = getAsl3NodesFromStore();
      const pluginCfg = getPluginConfig(ctx);
      const liveHost = isLiveAsteriskHost();

      const nodeMap = new Map<string, AslNodeConnectionStatus>();
      for (const cn of configuredNodes) {
        const clean = String(cn.nodeNumber || '').replace(/\D/g, '').trim();
        if (!NODE_NUM_REGEX.test(clean)) continue;
        nodeMap.set(clean, {
          nodeNumber: clean,
          label: cn.label || `Node ${clean}`,
          isPrivate: cn.nodeType === 'private' || Number(clean) < 2000,
          rxChannel: resolveRxChannelString(cn),
          startupMacro: cn.startupMacro || '',
          lnkActEnable: Boolean(cn.lnkActEnable),
          lnkActTime:
            typeof cn.lnkActTime === 'number' && cn.lnkActTime >= 60 ? cn.lnkActTime : 1800,
          lnkActMacro: cn.lnkActMacro ?? '',
          lnkActTimerWarn: cn.lnkActTimerWarn ?? '',
          connectedNodes: [],
          queryError: null,
        });
      }

      let asteriskLive = false;
      let statusMessage: string | null = null;

      if (liveHost) {
        // Discover any additional running local Asterisk nodes not yet listed in store
        const localNodesRes = await runAsteriskRx('rpt localnodes', 5000);
        if (localNodesRes.ok) {
          asteriskLive = true;
          const matches = localNodesRes.stdout.match(/\b\d{3,7}\b/g) || [];
          for (const discovered of matches) {
            if (!nodeMap.has(discovered)) {
              nodeMap.set(discovered, {
                nodeNumber: discovered,
                label: `Discovered Local Node ${discovered}`,
                isPrivate: Number(discovered) < 2000,
                rxChannel: 'Asterisk Local',
                startupMacro: '',
                lnkActEnable: false,
                lnkActTime: 1800,
                lnkActMacro: '',
                lnkActTimerWarn: '',
                connectedNodes: [],
                queryError: null,
              });
            }
          }
        } else {
          statusMessage =
            localNodesRes.error ||
            'Unable to reach Asterisk control socket. Ensure asterisk.service is running.';
        }

        // Query live linked peers for every node in parallel
        await Promise.all(
          Array.from(nodeMap.values()).map(async (node) => {
            const [lstatsRes, nodesRes] = await Promise.all([
              runAsteriskRx(`rpt lstats ${node.nodeNumber}`, 5000),
              runAsteriskRx(`rpt nodes ${node.nodeNumber}`, 5000),
            ]);

            if (lstatsRes.ok || nodesRes.ok) {
              asteriskLive = true;
            } else {
              node.queryError =
                lstatsRes.error || nodesRes.error || 'Unable to query Asterisk rpt lstats.';
              return;
            }

            const peers = lstatsRes.ok
              ? parseRptLstatsOutput(lstatsRes.stdout, node.nodeNumber)
              : [];
            const rptNodesParsed = nodesRes.ok
              ? parseRptNodesAndXnodeOutput(nodesRes.stdout, node.nodeNumber)
              : { nodes: [], modeByNode: new Map<string, string>(), keyedSet: new Set<string>() };

            const peerByNum = new Map<string, AslConnectedPeer>();
            for (const p of peers) {
              const modeOverride = rptNodesParsed.modeByNode.get(p.nodeNumber);
              if (modeOverride) p.mode = modeOverride;
              if (rptNodesParsed.keyedSet.has(p.nodeNumber)) p.isKeyed = true;
              peerByNum.set(p.nodeNumber, p);
            }

            // Include any nodes visible in `rpt nodes` that didn't appear in `rpt lstats`
            for (const n of rptNodesParsed.nodes) {
              if (!peerByNum.has(n)) {
                peerByNum.set(n, {
                  nodeNumber: n,
                  linkType: classifyPeerLinkType(n),
                  ipAddress: '',
                  direction: 'OUT',
                  mode: rptNodesParsed.modeByNode.get(n) || 'Transceive',
                  elapsed: '',
                  isKeyed: rptNodesParsed.keyedSet.has(n),
                });
              }
            }

            node.connectedNodes = Array.from(peerByNum.values());
          })
        );
      } else {
        // Workbench / standby preview mode: show any simulated links stored in allstarlink3 config
        const asl3Raw = store.get().plugins.allstarlink3?.config as
          | { linkedNodes?: { nodeNumber: string; mode: string; connectedAt: string }[]; activeNodeNumber?: string }
          | undefined;
        const activeNum = asl3Raw?.activeNodeNumber || Array.from(nodeMap.keys())[0];
        if (activeNum && nodeMap.has(activeNum) && Array.isArray(asl3Raw?.linkedNodes)) {
          const target = nodeMap.get(activeNum)!;
          target.connectedNodes = asl3Raw.linkedNodes.map((ln) => ({
            nodeNumber: ln.nodeNumber,
            linkType: classifyPeerLinkType(ln.nodeNumber),
            ipAddress: '',
            direction: 'OUT',
            mode: ln.mode === 'monitor' ? 'Monitor' : 'Transceive',
            elapsed: 'standby',
            isKeyed: false,
          }));
        }
      }

      res.json({
        available: liveHost ? asteriskLive : true,
        isLiveHost: liveHost,
        asteriskLive,
        message: statusMessage,
        nodes: Array.from(nodeMap.values()),
        favorites: pluginCfg.favorites,
        savedCommands: pluginCfg.savedCommands,
        schedulesCount: pluginCfg.scheduledConnections.length,
        queriedAt: new Date().toISOString(),
      });
    });

    // ------------------------------------------------------------------------
    // POST /connections/action — Connect / Monitor / Disconnect / LAT + Loop Check
    // ------------------------------------------------------------------------
    router.post('/connections/action', async (req, res) => {
      const body = (req.body || {}) as {
        localNode?: string;
        targetNode?: string;
        action?: AslConnectionActionType;
        force?: boolean;
      };

      const localNode = String(body.localNode ?? '').replace(/\D/g, '').trim();
      const targetNode = String(body.targetNode ?? '').replace(/\D/g, '').trim();
      const action = body.action;
      const force = Boolean(body.force);

      const allowedActions: AslConnectionActionType[] = [
        'connect',
        'permanent-connect',
        'monitor',
        'permanent-monitor',
        'disconnect',
        'permanent-disconnect',
        'disconnect-all',
        'lat-enable',
        'lat-disable',
      ];

      if (!NODE_NUM_REGEX.test(localNode)) {
        res.status(400).json({ error: 'Valid numeric localNode is required.' });
        return;
      }
      if (!action || !allowedActions.includes(action)) {
        res.status(400).json({ error: 'Invalid ASL connection action.' });
        return;
      }

      const needsTarget =
        action === 'connect' ||
        action === 'permanent-connect' ||
        action === 'monitor' ||
        action === 'permanent-monitor' ||
        action === 'disconnect' ||
        action === 'permanent-disconnect';

      if (needsTarget && !NODE_NUM_REGEX.test(targetNode)) {
        res.status(400).json({ error: 'Valid numeric targetNode is required.' });
        return;
      }
      if (needsTarget && localNode === targetNode) {
        res.status(400).json({ error: 'Local node and target node cannot be the same.' });
        return;
      }

      const liveHost = isLiveAsteriskHost();

      // Pre-Flight Audio Loop Detection for transceive connects unless forced
      if (
        liveHost &&
        !force &&
        (action === 'connect' || action === 'permanent-connect')
      ) {
        const configuredNums = getAsl3NodesFromStore()
          .map((n) => String(n.nodeNumber || '').replace(/\D/g, '').trim())
          .filter((n) => NODE_NUM_REGEX.test(n));

        const [localXnode, targetXnode] = await Promise.all([
          runAsteriskRx(`rpt xnode ${localNode}`, 5000),
          runAsteriskRx(`rpt xnode ${targetNode}`, 5000),
        ]);

        const localTree = localXnode.ok
          ? parseRptNodesAndXnodeOutput(localXnode.stdout, localNode).nodes
          : [];
        const targetTree = targetXnode.ok
          ? parseRptNodesAndXnodeOutput(targetXnode.stdout, targetNode).nodes
          : [];

        const siblingTrees: Record<string, string[]> = {};
        const siblings = configuredNums.filter((n) => n !== localNode);
        await Promise.all(
          siblings.map(async (sib) => {
            const sibRes = await runAsteriskRx(`rpt xnode ${sib}`, 4000);
            if (sibRes.ok) {
              siblingTrees[sib] = parseRptNodesAndXnodeOutput(sibRes.stdout, sib).nodes;
            }
          })
        );

        const conflict = detectAudioLoop({
          localNode,
          targetNode,
          requestedAction: action,
          localTreeNodes: localTree,
          targetTreeNodes: targetTree,
          targetQueryStatus: targetXnode.ok && targetTree.length > 0 ? 'ok' : 'unavailable',
          siblingTrees,
        });

        if (conflict) {
          res.status(409).json({
            ok: false,
            ...conflict,
            error: `Audio loop detected: ${conflict.chainDisplay}`,
          });
          return;
        }
      }

      const { cmd, description } = getIlinkActionCommand(localNode, action, targetNode);

      if (!liveHost) {
        // Workbench standby mode simulation
        const asl3Record = store.get().plugins.allstarlink3;
        if (asl3Record?.config) {
          const cfg = asl3Record.config as Record<string, unknown>;
          const existingLinks = Array.isArray(cfg.linkedNodes)
            ? (cfg.linkedNodes as { nodeNumber: string; mode: 'transceive' | 'monitor'; connectedAt: string }[])
            : [];
          if (action === 'connect' || action === 'permanent-connect' || action === 'monitor' || action === 'permanent-monitor') {
            const mode = action === 'monitor' || action === 'permanent-monitor' ? 'monitor' : 'transceive';
            const filtered = existingLinks.filter((l) => l.nodeNumber !== targetNode);
            filtered.push({ nodeNumber: targetNode, mode, connectedAt: new Date().toISOString() });
            cfg.linkedNodes = filtered;
            store.save();
          } else if (action === 'disconnect' || action === 'permanent-disconnect') {
            cfg.linkedNodes = existingLinks.filter((l) => l.nodeNumber !== targetNode);
            store.save();
          } else if (action === 'disconnect-all') {
            cfg.linkedNodes = [];
            store.save();
          }
        }
        res.json({
          ok: true,
          mode: 'workbench',
          command: cmd,
          message: `${description} (standby preview — live host runs: asterisk -rx "${cmd}").`,
        });
        return;
      }

      const execRes = await runAsteriskRx(cmd, 8000);
      if (!execRes.ok) {
        res.status(502).json({
          ok: false,
          error: execRes.error || `Failed to execute: ${cmd}`,
          command: cmd,
        });
        return;
      }

      // If standard disconnect (`ilink 1`) was requested, verify and auto-fallback to `ilink 11` if still linked (permanent link)
      let finalCmd = cmd;
      if (action === 'disconnect') {
        const check = await runAsteriskRx(`rpt nodes ${localNode}`, 4000);
        if (check.ok) {
          const stillLinked = parseRptNodesAndXnodeOutput(check.stdout, localNode).nodes.includes(
            targetNode
          );
          if (stillLinked) {
            const permCmd = `rpt cmd ${localNode} ilink 11 ${targetNode}`;
            await runAsteriskRx(permCmd, 6000);
            finalCmd = permCmd;
          }
        }
      }

      ctx.emitEvent('asl-connection-action', {
        localNode,
        targetNode: targetNode || null,
        action,
        command: finalCmd,
      });

      res.json({
        ok: true,
        mode: 'live-debian',
        command: finalCmd,
        output: execRes.stdout.trim(),
        message: `${description} — sent to Asterisk (${finalCmd}).`,
      });
    });

    // ------------------------------------------------------------------------
    // Favorites (ASL Connections List) CRUD
    // ------------------------------------------------------------------------
    router.get('/favorites', (_req, res) => {
      const cfg = getPluginConfig(ctx);
      res.json({ ok: true, favorites: cfg.favorites });
    });

    router.post('/favorites', (req, res) => {
      const body = (req.body || {}) as {
        nodeNumber?: string;
        label?: string;
        description?: string;
      };
      const nodeNumber = String(body.nodeNumber ?? '').replace(/\D/g, '').trim();
      const label = String(body.label ?? '').trim().slice(0, 80);
      const description = String(body.description ?? '').trim().slice(0, 160);

      if (!NODE_NUM_REGEX.test(nodeNumber)) {
        res.status(400).json({ error: 'Enter a valid 3 to 7 digit numeric AllStarLink node number.' });
        return;
      }
      if (!label) {
        res.status(400).json({ error: 'Enter a label or name for this favorite node.' });
        return;
      }

      const cfg = getPluginConfig(ctx);
      if (cfg.favorites.some((f) => f.nodeNumber === nodeNumber)) {
        res.status(409).json({ error: `Node ${nodeNumber} is already in your ASL Connections List.` });
        return;
      }

      const now = new Date().toISOString();
      const entry: AslFavoriteNode = {
        id: `fav-${crypto.randomBytes(6).toString('hex')}`,
        nodeNumber,
        label,
        ...(description ? { description } : {}),
        createdAt: now,
        updatedAt: now,
      };
      const next = savePluginConfig(ctx, {
        ...cfg,
        favorites: [...cfg.favorites, entry],
      });
      res.status(201).json({ ok: true, favorite: entry, favorites: next.favorites });
    });

    router.put('/favorites/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const body = (req.body || {}) as {
        nodeNumber?: string;
        label?: string;
        description?: string;
      };
      const cfg = getPluginConfig(ctx);
      const existing = cfg.favorites.find((f) => f.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Favorite node not found.' });
        return;
      }

      const nodeNumber =
        body.nodeNumber !== undefined
          ? String(body.nodeNumber).replace(/\D/g, '').trim()
          : existing.nodeNumber;
      const label =
        body.label !== undefined ? String(body.label).trim().slice(0, 80) : existing.label;
      const description =
        body.description !== undefined
          ? String(body.description).trim().slice(0, 160)
          : existing.description || '';

      if (!NODE_NUM_REGEX.test(nodeNumber)) {
        res.status(400).json({ error: 'Enter a valid numeric AllStarLink node number.' });
        return;
      }
      if (!label) {
        res.status(400).json({ error: 'Label cannot be empty.' });
        return;
      }
      if (cfg.favorites.some((f) => f.id !== id && f.nodeNumber === nodeNumber)) {
        res.status(409).json({ error: `Another favorite already uses Node ${nodeNumber}.` });
        return;
      }

      const updated: AslFavoriteNode = {
        ...existing,
        nodeNumber,
        label,
        ...(description ? { description } : { description: undefined }),
        updatedAt: new Date().toISOString(),
      };
      const next = savePluginConfig(ctx, {
        ...cfg,
        favorites: cfg.favorites.map((f) => (f.id === id ? updated : f)),
      });
      res.json({ ok: true, favorite: updated, favorites: next.favorites });
    });

    router.delete('/favorites/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      if (!cfg.favorites.some((f) => f.id === id)) {
        res.status(404).json({ error: 'Favorite node not found.' });
        return;
      }
      const next = savePluginConfig(ctx, {
        ...cfg,
        favorites: cfg.favorites.filter((f) => f.id !== id),
      });
      res.json({ ok: true, favorites: next.favorites });
    });

    // ------------------------------------------------------------------------
    // Saved Asterisk CLI Commands (Command List) CRUD + Execute
    // ------------------------------------------------------------------------
    router.get('/commands', (_req, res) => {
      const cfg = getPluginConfig(ctx);
      res.json({ ok: true, commands: cfg.savedCommands });
    });

    router.post('/commands', (req, res) => {
      const body = (req.body || {}) as {
        label?: string;
        command?: string;
        description?: string;
      };
      const label = String(body.label ?? '').trim().slice(0, 80);
      const description = String(body.description ?? '').trim().slice(0, 160);
      const check = validateAsteriskCliCommand(String(body.command ?? ''), {
        allowNodePlaceholder: true,
      });

      if (!label) {
        res.status(400).json({ error: 'Enter a label for this Asterisk CLI command.' });
        return;
      }
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }

      const cfg = getPluginConfig(ctx);
      const now = new Date().toISOString();
      const entry: AslSavedCommand = {
        id: `cmd-${crypto.randomBytes(6).toString('hex')}`,
        label,
        command: check.command,
        ...(description ? { description } : {}),
        createdAt: now,
        updatedAt: now,
      };
      const next = savePluginConfig(ctx, {
        ...cfg,
        savedCommands: [...cfg.savedCommands, entry],
      });
      res.status(201).json({ ok: true, command: entry, commands: next.savedCommands });
    });

    router.put('/commands/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const body = (req.body || {}) as {
        label?: string;
        command?: string;
        description?: string;
      };
      const cfg = getPluginConfig(ctx);
      const existing = cfg.savedCommands.find((c) => c.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Saved command not found.' });
        return;
      }

      const label =
        body.label !== undefined ? String(body.label).trim().slice(0, 80) : existing.label;
      const description =
        body.description !== undefined
          ? String(body.description).trim().slice(0, 160)
          : existing.description || '';
      const rawCmd = body.command !== undefined ? String(body.command) : existing.command;
      const check = validateAsteriskCliCommand(rawCmd, { allowNodePlaceholder: true });

      if (!label) {
        res.status(400).json({ error: 'Command label cannot be empty.' });
        return;
      }
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }

      const updated: AslSavedCommand = {
        ...existing,
        label,
        command: check.command,
        ...(description ? { description } : { description: undefined }),
        updatedAt: new Date().toISOString(),
      };
      const next = savePluginConfig(ctx, {
        ...cfg,
        savedCommands: cfg.savedCommands.map((c) => (c.id === id ? updated : c)),
      });
      res.json({ ok: true, command: updated, commands: next.savedCommands });
    });

    router.delete('/commands/:id', (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      if (!cfg.savedCommands.some((c) => c.id === id)) {
        res.status(404).json({ error: 'Saved command not found.' });
        return;
      }
      const next = savePluginConfig(ctx, {
        ...cfg,
        savedCommands: cfg.savedCommands.filter((c) => c.id !== id),
      });
      res.json({ ok: true, commands: next.savedCommands });
    });

    router.post('/asterisk-cli', async (req, res) => {
      const body = (req.body || {}) as { command?: string };
      const check = validateAsteriskCliCommand(String(body.command ?? ''), {
        allowNodePlaceholder: false,
      });
      if (!check.ok) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }

      const executedAt = new Date().toISOString();
      if (!isLiveAsteriskHost()) {
        res.json({
          ok: true,
          mode: 'workbench',
          command: check.command,
          output: `[Standby preview] Would execute on live Debian 13 ASL3 host:\n$ asterisk -rx "${check.command}"`,
          executedAt,
        });
        return;
      }

      const result = await runAsteriskRx(check.command, 10000);
      if (!result.ok) {
        res.status(502).json({
          ok: false,
          mode: 'live-debian',
          command: check.command,
          output: result.stderr || result.error || 'Asterisk CLI command failed.',
          error: result.error || 'Asterisk CLI command failed.',
          executedAt,
        });
        return;
      }

      res.json({
        ok: true,
        mode: 'live-debian',
        command: check.command,
        output: result.stdout.trim() || '(Command completed with no output)',
        executedAt,
      });
    });

    // ------------------------------------------------------------------------
    // Scheduled Node Connections (Crontab)
    // ------------------------------------------------------------------------
    router.get('/schedules', (_req, res) => {
      const cfg = getPluginConfig(ctx);
      const live = isLiveAsteriskHost();
      const scriptPath = live ? resolveWritableCronScriptPath() : DEFAULT_CRON_SCRIPT_PATH;
      res.json({
        mode: live ? 'live-debian' : 'workbench',
        scriptPath,
        schedules: cfg.scheduledConnections,
        crontabPreview: buildScheduleCronLines(cfg.scheduledConnections, scriptPath),
      });
    });

    router.post('/schedules', async (req, res) => {
      const body = (req.body || {}) as Partial<AslScheduledConnection>;
      const localNode = String(body.localNode ?? '').replace(/\D/g, '').trim();
      const targetNode = String(body.targetNode ?? '').replace(/\D/g, '').trim();
      const label = String(body.label ?? '').trim().slice(0, 80);

      const allowedModes: AslScheduleConnectMode[] = [
        'connect',
        'permanent-connect',
        'monitor',
        'permanent-monitor',
      ];
      const allowedAfter: AslScheduleAfterAction[] = ['enable_lat', 'disconnect', 'none'];

      const connectMode = allowedModes.includes(body.connectMode as AslScheduleConnectMode)
        ? (body.connectMode as AslScheduleConnectMode)
        : 'connect';
      const afterDurationAction = allowedAfter.includes(
        body.afterDurationAction as AslScheduleAfterAction
      )
        ? (body.afterDurationAction as AslScheduleAfterAction)
        : 'enable_lat';

      if (!NODE_NUM_REGEX.test(localNode) || !NODE_NUM_REGEX.test(targetNode)) {
        res.status(400).json({ error: 'Valid numeric localNode and targetNode are required.' });
        return;
      }
      if (localNode === targetNode) {
        res.status(400).json({ error: 'Local node and target node cannot be the same.' });
        return;
      }

      const rawDays = Array.isArray(body.daysOfWeek) ? body.daysOfWeek : [];
      const daysOfWeek = Array.from(
        new Set(rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
      ).sort((a, b) => a - b);
      if (daysOfWeek.length === 0) {
        res.status(400).json({ error: 'Select at least one day of the week.' });
        return;
      }

      const hour = Math.max(0, Math.min(23, Math.floor(Number(body.hour ?? 20) || 0)));
      const minute = Math.max(0, Math.min(59, Math.floor(Number(body.minute ?? 0) || 0)));
      const durationMinutes = Math.max(
        0,
        Math.min(1440, Math.floor(Number(body.durationMinutes ?? 60) || 0))
      );

      const now = new Date().toISOString();
      const entry: AslScheduledConnection = {
        id: `sched-${crypto.randomBytes(6).toString('hex')}`,
        label,
        localNode,
        targetNode,
        connectMode,
        daysOfWeek,
        hour,
        minute,
        durationMinutes,
        afterDurationAction,
        enabled: body.enabled !== false,
        createdAt: now,
        updatedAt: now,
      };

      const cfg = getPluginConfig(ctx);
      const next = savePluginConfig(ctx, {
        ...cfg,
        scheduledConnections: [...cfg.scheduledConnections, entry],
      });
      const syncResult = await syncHostCrontab(next.scheduledConnections);

      res.status(201).json({
        ok: true,
        schedule: entry,
        schedules: next.scheduledConnections,
        scriptPath: syncResult.scriptPath,
        crontabPreview: syncResult.crontabPreview,
        mode: syncResult.mode,
        warning: syncResult.warning,
        message: syncResult.warning
          ? syncResult.warning
          : syncResult.synced
          ? `Installed crontab schedule for Node ${localNode} → ${targetNode}.`
          : `Saved schedule for Node ${localNode} → ${targetNode} (crontab preview ready for Debian 13 host).`,
      });
    });

    router.put('/schedules/:id', async (req, res) => {
      const id = String(req.params.id || '').trim();
      const body = (req.body || {}) as Partial<AslScheduledConnection>;
      const cfg = getPluginConfig(ctx);
      const existing = cfg.scheduledConnections.find((s) => s.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Scheduled connection not found.' });
        return;
      }

      const updated: AslScheduledConnection = {
        ...existing,
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
        label: body.label !== undefined ? String(body.label).trim().slice(0, 80) : existing.label,
        updatedAt: new Date().toISOString(),
      };

      const next = savePluginConfig(ctx, {
        ...cfg,
        scheduledConnections: cfg.scheduledConnections.map((s) => (s.id === id ? updated : s)),
      });
      const syncResult = await syncHostCrontab(next.scheduledConnections);

      res.json({
        ok: true,
        schedule: updated,
        schedules: next.scheduledConnections,
        scriptPath: syncResult.scriptPath,
        crontabPreview: syncResult.crontabPreview,
        warning: syncResult.warning,
        message:
          syncResult.warning ||
          (updated.enabled
            ? `Enabled scheduled connection Node ${updated.localNode} → ${updated.targetNode}.`
            : `Paused scheduled connection Node ${updated.localNode} → ${updated.targetNode}.`),
      });
    });

    router.delete('/schedules/:id', async (req, res) => {
      const id = String(req.params.id || '').trim();
      const cfg = getPluginConfig(ctx);
      const existing = cfg.scheduledConnections.find((s) => s.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Scheduled connection not found.' });
        return;
      }

      const next = savePluginConfig(ctx, {
        ...cfg,
        scheduledConnections: cfg.scheduledConnections.filter((s) => s.id !== id),
      });
      const syncResult = await syncHostCrontab(next.scheduledConnections);

      res.json({
        ok: true,
        schedules: next.scheduledConnections,
        scriptPath: syncResult.scriptPath,
        crontabPreview: syncResult.crontabPreview,
        warning: syncResult.warning,
        message:
          syncResult.warning ||
          `Deleted scheduled connection Node ${existing.localNode} → ${existing.targetNode}.`,
      });
    });

    router.post('/schedules/:id/run', async (req, res) => {
      const id = String(req.params.id || '').trim();
      const phase = (req.body as { phase?: 'connect' | 'finish' } | undefined)?.phase || 'connect';
      const cfg = getPluginConfig(ctx);
      const sched = cfg.scheduledConnections.find((s) => s.id === id);
      if (!sched) {
        res.status(404).json({ error: 'Scheduled connection not found.' });
        return;
      }

      let action: AslConnectionActionType;
      if (phase === 'finish') {
        if (sched.afterDurationAction === 'enable_lat') action = 'lat-enable';
        else if (sched.afterDurationAction === 'disconnect') action = 'disconnect';
        else {
          res.json({ ok: true, message: 'No post-duration action configured for this schedule.' });
          return;
        }
      } else {
        action = sched.connectMode;
      }

      const { cmd, description } = getIlinkActionCommand(
        sched.localNode,
        action,
        sched.targetNode
      );

      if (!isLiveAsteriskHost()) {
        res.json({
          ok: true,
          mode: 'workbench',
          command: cmd,
          message: `Test ${phase}: ${description} (standby preview — live host runs: asterisk -rx "${cmd}").`,
        });
        return;
      }

      const result = await runAsteriskRx(cmd, 8000);
      if (!result.ok) {
        res.status(502).json({
          ok: false,
          error: result.error || `Failed to run scheduled action (${cmd}).`,
        });
        return;
      }

      res.json({
        ok: true,
        mode: 'live-debian',
        command: cmd,
        message: `Executed ${phase}: ${description}.`,
      });
    });

    // ------------------------------------------------------------------------
    // PUT /nodes/:nodeNumber/link-activity-timer — Save LAT & Reload rpt
    // ------------------------------------------------------------------------
    router.put('/nodes/:nodeNumber/link-activity-timer', async (req, res) => {
      const nodeNumber = String(req.params.nodeNumber || '').replace(/\D/g, '').trim();
      if (!NODE_NUM_REGEX.test(nodeNumber)) {
        res.status(400).json({ error: 'Invalid ASL3 node number.' });
        return;
      }

      const body = (req.body || {}) as {
        lnkActEnable?: boolean;
        lnkActTime?: number;
        lnkActMacro?: string;
        lnkActTimerWarn?: string;
      };

      const lnkActEnable = Boolean(body.lnkActEnable);
      const lnkActTime = Math.max(60, Math.min(86400, Math.round(Number(body.lnkActTime) || 1800)));
      const lnkActMacro = String(body.lnkActMacro ?? '')
        .replace(/[\r\n;[\]]/g, '')
        .trim()
        .slice(0, 64);
      const lnkActTimerWarn = String(body.lnkActTimerWarn ?? '')
        .replace(/[\r\n;[\]]/g, '')
        .trim()
        .slice(0, 160);

      const asl3Record = store.get().plugins.allstarlink3;
      const asl3Cfg = asl3Record?.config as Partial<Asl3PluginConfig> | undefined;
      const nodes = Array.isArray(asl3Cfg?.nodes) ? asl3Cfg.nodes : [];
      const idx = nodes.findIndex(
        (n) => String(n.nodeNumber || '').replace(/\D/g, '').trim() === nodeNumber
      );

      if (idx === -1) {
        res.status(404).json({
          error: `Node ${nodeNumber} is not configured under AllStarLink 3 (ASL3).`,
        });
        return;
      }

      nodes[idx] = {
        ...nodes[idx],
        lnkActEnable,
        lnkActTime,
        lnkActMacro,
        lnkActTimerWarn,
      };
      store.save();

      let targetFile: string | null = null;
      let warning: string | undefined;

      if (isLiveAsteriskHost()) {
        const modularPath = path.resolve(HOST_RPT_D_DIR, `${nodeNumber}.conf`);
        if (!modularPath.startsWith(`${HOST_RPT_D_DIR}${path.sep}`)) {
          res.status(400).json({ error: 'Invalid rpt.d path.' });
          return;
        }

        const candidateFiles = [modularPath, HOST_RPT_CONF_PATH];
        for (const candidate of candidateFiles) {
          if (!fs.existsSync(candidate)) continue;
          try {
            const current = fs.readFileSync(candidate, 'utf-8');
            const updated = upsertLinkActivityTimerInRptConf(current, nodeNumber, {
              lnkActEnable,
              lnkActTime,
              lnkActMacro,
              lnkActTimerWarn,
            });
            if (updated.updatedStanza) {
              writeFilePreservingPermissions(candidate, updated.nextText);
              targetFile = candidate;
              break;
            }
          } catch (err) {
            warning = `Saved to OverWatch state, but could not update ${candidate}: ${
              err instanceof Error ? err.message : 'permission denied'
            }`;
          }
        }

        if (targetFile) {
          const reloadRes = await runAsteriskRx('rpt reload', 8000);
          if (!reloadRes.ok) {
            warning = `Updated ${targetFile}, but "asterisk -rx rpt reload" failed: ${
              reloadRes.error || 'Asterisk unreachable'
            }`;
          }
        } else if (!warning) {
          warning = `Saved to OverWatch state, but stanza [${nodeNumber}] was not found in /etc/asterisk/rpt.d/${nodeNumber}.conf or /etc/asterisk/rpt.conf.`;
        }
      }

      res.json({
        ok: true,
        nodeNumber,
        settings: { lnkActEnable, lnkActTime, lnkActMacro, lnkActTimerWarn },
        targetFile,
        warning,
        message: warning
          ? warning
          : targetFile
          ? `Saved Link Activity Timer for Node ${nodeNumber} to ${targetFile} and reloaded app_rpt.`
          : `Saved Link Activity Timer settings for Node ${nodeNumber} (will apply to /etc/asterisk/rpt.d/${nodeNumber}.conf on live host).`,
      });
    });

    return router;
  },
};
