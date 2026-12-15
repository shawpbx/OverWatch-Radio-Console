import React, { useState } from 'react';
import { ArrowLeft, Lock, Radio, ShieldCheck } from 'lucide-react';
import { apiRequest, setCsrfToken } from '../api';
import type { SessionInfo, UserRole } from '../types';

interface AuthGateProps {
  session: SessionInfo;
  onAuthenticated: (next: { username: string; role: UserRole; csrfToken: string }) => void;
  onBackToPublic?: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ session, onAuthenticated, onBackToPublic }) => {
  const isSetup = !session.initialized;
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isSetup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const data = await apiRequest<{
        authenticated: boolean;
        username: string;
        role?: UserRole;
        csrfToken: string;
      }>(endpoint, {
        method: 'POST',
        body: { username, password },
      });
      setCsrfToken(data.csrfToken);
      onAuthenticated({
        username: data.username,
        role: data.role === 'operator' ? 'operator' : 'admin',
        csrfToken: data.csrfToken,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-[#090C11] px-4 py-12">
      <div className="w-full max-w-md border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-8">
        {onBackToPublic && (
          <button
            type="button"
            onClick={onBackToPublic}
            className="mb-5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-[#8B98A9] hover:text-amber-600 dark:hover:text-amber-400 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Public Status Dashboard</span>
          </button>
        )}
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-md bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-500 shrink-0">
            <Radio className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
              OverWatch Radio Console
            </h1>
            <p className="text-xs text-slate-500 dark:text-[#8B98A9] font-mono tabular-nums">
              Station {session.stationCallsign} · Fail-Closed Admin Gate
            </p>
          </div>
        </div>

        <div className="mb-6 pb-5 border-b border-slate-200 dark:border-[#1E2736]">
          <h2 className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3]">
            {isSetup ? 'Initialize Console Admin Account' : 'Operator Sign In'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9] leading-relaxed">
            {isSetup
              ? 'First-run setup detected. Set the local admin password (stored as a salted scrypt hash) to lock all Core and plugin routes.'
              : 'Authenticate to unlock live station telemetry, Port Broker controls, systemd units, and plugin endpoints.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {isSetup ? 'Admin Username' : 'Username'}
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:ring-2 focus:ring-amber-500/50 focus:border-amber-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              minLength={isSetup ? 8 : 1}
              required
              placeholder={isSetup ? 'Minimum 8 characters' : 'Enter account password'}
              className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:ring-2 focus:ring-amber-500/50 focus:border-amber-500"
            />
          </div>

          {isSetup && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Confirm Password
              </label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
                placeholder="Repeat password"
                className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:ring-2 focus:ring-amber-500/50 focus:border-amber-500"
              />
            </div>
          )}

          {error && (
            <div className="p-3 rounded-md bg-rose-500/10 border border-rose-500/30 text-xs text-rose-600 dark:text-rose-400">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 px-4 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-semibold text-sm rounded-md transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            {isSetup ? <ShieldCheck className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            {submitting
              ? isSetup
                ? 'Initializing Console...'
                : 'Verifying...'
              : isSetup
              ? 'Set Admin Password & Enter Console'
              : 'Sign In'}
          </button>
        </form>

        <div className="mt-6 pt-4 border-t border-slate-200 dark:border-[#1E2736] text-xs text-slate-500 dark:text-[#8B98A9] flex items-center justify-between">
          <span>HttpOnly Secure Cookie · CSRF Protected</span>
          {session.envOverride && <span className="font-mono text-amber-500">ENV Override</span>}
        </div>
      </div>
    </div>
  );
};
