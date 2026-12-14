import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { store } from './store.ts';

export interface AdminSession {
  id: string;
  username: string;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
}

declare global {
  namespace Express {
    interface Request {
      adminSession?: AdminSession;
    }
  }
}

const COOKIE_NAME = 'overwatch_sid';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map<string, AdminSession>();

// Sliding-window rate limit for login attempts per IP
const loginAttempts = new Map<string, number[]>();
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 12;

export function isEnvPasswordConfigured(): boolean {
  return Boolean(process.env.OVERWATCH_ADMIN_PASSWORD && process.env.OVERWATCH_ADMIN_PASSWORD.trim().length > 0);
}

export function isAuthInitialized(): boolean {
  return isEnvPasswordConfigured() || Boolean(store.get().auth.passwordHash);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyPassword(password: string): boolean {
  const envPass = process.env.OVERWATCH_ADMIN_PASSWORD?.trim();
  if (envPass && envPass.length > 0) {
    return timingSafeStringEqual(password, envPass);
  }
  const stored = store.get().auth.passwordHash;
  if (!stored || !stored.includes(':')) {
    return false;
  }
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function claimInitialAdminPassword(username: string, password: string): { ok: boolean; error?: string } {
  if (isAuthInitialized()) {
    return { ok: false, error: 'Admin credentials are already initialized.' };
  }
  const cleanUser = username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,24}$/.test(cleanUser)) {
    return { ok: false, error: 'Username must be 3–24 characters (letters, numbers, hyphen, underscore).' };
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { ok: false, error: 'Password must be between 8 and 128 characters.' };
  }
  const state = store.get();
  state.auth.username = cleanUser;
  state.auth.passwordHash = hashPassword(password);
  state.auth.createdAt = new Date().toISOString();
  store.save();
  return { ok: true };
}

export function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const list = (loginAttempts.get(ip) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (list.length >= LOGIN_MAX_ATTEMPTS) {
    loginAttempts.set(ip, list);
    return false;
  }
  list.push(now);
  loginAttempts.set(ip, list);
  return true;
}

export function clearLoginRateLimit(ip: string): void {
  loginAttempts.delete(ip);
}

export function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.cookie;
  if (!raw) return {};
  const result: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export function createSession(username: string): AdminSession {
  const now = Date.now();
  const session: AdminSession = {
    id: crypto.randomBytes(32).toString('hex'),
    username,
    csrfToken: crypto.randomBytes(32).toString('hex'),
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  sessions.set(session.id, session);
  return session;
}

export function getSessionFromRequest(req: Request): AdminSession | null {
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(sid);
    return null;
  }
  // Rolling expiration
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return session;
}

export function revokeSession(req: Request): void {
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (sid) {
    sessions.delete(sid);
  }
}

export function setSessionCookie(res: Response, session: AdminSession): void {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  // Emit HttpOnly; Secure; SameSite=None; Partitioned so iframe preview + HTTPS proxies work seamlessly
  const cookieHeader = `${COOKIE_NAME}=${encodeURIComponent(session.id)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookieHeader);
}

export function clearSessionCookie(res: Response): void {
  const cookieHeader = `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookieHeader);
}

function isOriginAllowedFromHeaders(headers: Record<string, string | string[] | undefined>): boolean {
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  if (!origin) return true; // Non-browser or same-origin navigation without Origin header
  try {
    const parsedOrigin = new URL(origin);
    const rawForwarded = headers['x-forwarded-host'];
    const forwardedHost = (Array.isArray(rawForwarded) ? rawForwarded[0] : rawForwarded)?.split(',')[0]?.trim();
    const rawHost = headers.host;
    const expectedHost = forwardedHost || (Array.isArray(rawHost) ? rawHost[0] : rawHost);
    if (!expectedHost) return false;
    return parsedOrigin.host === expectedHost;
  } catch {
    return false;
  }
}

function isOriginAllowed(req: Request): boolean {
  return isOriginAllowedFromHeaders(req.headers);
}

/**
 * Fail-closed authentication & Origin check for HTTP->WebSocket upgrades.
 */
export function authenticateUpgradeRequest(headers: Record<string, string | string[] | undefined>): {
  ok: true;
  session: AdminSession;
} | {
  ok: false;
  statusCode: 401 | 403;
  reason: string;
} {
  if (!isAuthInitialized()) {
    return { ok: false, statusCode: 401, reason: 'Console admin credentials have not been initialized.' };
  }
  if (!isOriginAllowedFromHeaders(headers)) {
    return { ok: false, statusCode: 403, reason: 'Origin mismatch rejected.' };
  }
  const rawCookie = typeof headers.cookie === 'string' ? headers.cookie : '';
  if (!rawCookie) {
    return { ok: false, statusCode: 401, reason: 'Authentication required.' };
  }
  let sid = '';
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === COOKIE_NAME) {
      sid = decodeURIComponent(part.slice(idx + 1).trim());
      break;
    }
  }
  if (!sid) {
    return { ok: false, statusCode: 401, reason: 'Authentication required.' };
  }
  const session = sessions.get(sid);
  if (!session || Date.now() > session.expiresAt) {
    if (session) sessions.delete(sid);
    return { ok: false, statusCode: 401, reason: 'Session expired.' };
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return { ok: true, session };
}

/**
 * Fail-closed authentication middleware applied to all /api/core/*, /api/events,
 * and every dynamically mounted plugin router under /api/plugins/:pluginId/*.
 */
export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthInitialized()) {
    res.status(401).json({ error: 'Console admin credentials have not been initialized.' });
    return;
  }
  const session = getSessionFromRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.adminSession = session;
  next();
}

/**
 * Fail-closed CSRF + Origin validation middleware for all state-changing HTTP methods.
 */
export function requireCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  if (!isOriginAllowed(req)) {
    res.status(403).json({ error: 'Origin mismatch rejected by CSRF protection.' });
    return;
  }

  const session = req.adminSession || getSessionFromRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const headerToken = req.headers['x-csrf-token'];
  if (typeof headerToken !== 'string' || headerToken.length === 0) {
    res.status(403).json({ error: 'Missing X-CSRF-Token header.' });
    return;
  }

  if (!timingSafeStringEqual(headerToken, session.csrfToken)) {
    res.status(403).json({ error: 'Invalid CSRF token.' });
    return;
  }

  next();
}
