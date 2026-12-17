import React, { useEffect, useState } from 'react';
import { ArrowUpCircle, LogOut, Menu, Moon, RefreshCw, Sun } from 'lucide-react';
import type { HostHealth, StationIdentity, UserRole } from '../types';

interface TopHealthBarProps {
  station: StationIdentity;
  health: HostHealth;
  sseConnected: boolean;
  username: string;
  role: UserRole;
  darkMode: boolean;
  updateAvailable: boolean;
  commitsBehind: number | null;
  checkingUpdate: boolean;
  onCheckUpdates: () => void;
  onToggleTheme: () => void;
  onOpenMobileNav: () => void;
  onJumpToPorts: () => void;
  onJumpToSystemd: () => void;
  onLogout: () => void;
}

export const TopHealthBar: React.FC<TopHealthBarProps> = ({
  station,
  health,
  sseConnected,
  username,
  role,
  darkMode,
  updateAvailable,
  commitsBehind,
  checkingUpdate,
  onCheckUpdates,
  onToggleTheme,
  onOpenMobileNav,
  onJumpToPorts,
  onJumpToSystemd,
  onLogout,
}) => {
  const isAdmin = role === 'admin';
  const [stationClock, setStationClock] = useState('');

  useEffect(() => {
    const updateClock = () => {
      try {
        const fmt = new Intl.DateTimeFormat('en-US', {
          timeZone: station.timezone || 'UTC',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
          timeZoneName: 'short',
        });
        setStationClock(fmt.format(new Date()));
      } catch {
        setStationClock(new Date().toISOString().slice(11, 19) + ' UTC');
      }
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [station.timezone]);

  const hasConflicts = health.portConflicts > 0;

  return (
    <header className="h-12 shrink-0 border-b border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#0D1117] px-4 flex items-center justify-between gap-4 overflow-x-auto">
      {/* Left: Mobile menu + Callsign & Live Station Time */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
          className="lg:hidden p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#18202D] cursor-pointer"
        >
          <Menu className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2.5 text-sm">
          <span className="font-mono font-semibold tracking-tight text-amber-600 dark:text-amber-400 whitespace-nowrap">
            {station.callsign}
            {station.repeaterSuffix}
          </span>
          <span className="text-slate-300 dark:text-[#2B374B]" aria-hidden="true">
            /
          </span>
          <span className="font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
            {stationClock}
          </span>
        </div>
      </div>

      {/* Center: Live Host Health Metrics Strip */}
      <div className="hidden md:flex items-center gap-4 text-xs font-mono tabular-nums text-slate-600 dark:text-[#9AA7B8] shrink-0">
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-slate-400 dark:text-[#667489]">CPU</span>
          <span
            className={
              health.cpuPercent > 85
                ? 'text-rose-500 font-semibold'
                : health.cpuPercent > 65
                ? 'text-amber-500 font-semibold'
                : 'text-slate-900 dark:text-[#E6EDF3]'
            }
          >
            {health.cpuPercent.toFixed(1)}%
          </span>
        </div>

        <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
          ·
        </span>

        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-slate-400 dark:text-[#667489]">RAM</span>
          <span className="text-slate-900 dark:text-[#E6EDF3]">{health.ramPercent.toFixed(0)}%</span>
        </div>

        <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
          ·
        </span>

        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-slate-400 dark:text-[#667489]">DISK</span>
          <span className="text-slate-900 dark:text-[#E6EDF3]">{health.diskPercent.toFixed(0)}%</span>
        </div>

        <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
          ·
        </span>

        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-slate-400 dark:text-[#667489]">TEMP</span>
          <span className="text-slate-900 dark:text-[#E6EDF3]">
            {health.tempC !== null ? `${health.tempC.toFixed(1)}°C` : 'N/A'}
          </span>
        </div>

        <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
          ·
        </span>

        {isAdmin ? (
          <button
            type="button"
            onClick={onJumpToSystemd}
            className="flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <span className="text-slate-400 dark:text-[#667489]">SVC</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {health.runningServices}/{health.totalServices} Running
            </span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="text-slate-400 dark:text-[#667489]">SVC</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {health.runningServices}/{health.totalServices} Running
            </span>
          </div>
        )}

        <span className="text-slate-300 dark:text-[#243044]" aria-hidden="true">
          ·
        </span>

        {isAdmin ? (
          <button
            type="button"
            onClick={onJumpToPorts}
            className={`flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              hasConflicts
                ? 'text-rose-600 dark:text-rose-400 font-semibold'
                : 'text-emerald-600 dark:text-emerald-400 font-medium'
            }`}
          >
            <span className="text-slate-400 dark:text-[#667489] font-normal">PORTS</span>
            <span>{hasConflicts ? `${health.portConflicts} Conflict${health.portConflicts > 1 ? 's' : ''}` : 'Clear'}</span>
          </button>
        ) : (
          <div
            className={`flex items-center gap-1.5 whitespace-nowrap ${
              hasConflicts
                ? 'text-rose-600 dark:text-rose-400 font-semibold'
                : 'text-emerald-600 dark:text-emerald-400 font-medium'
            }`}
          >
            <span className="text-slate-400 dark:text-[#667489] font-normal">PORTS</span>
            <span>{hasConflicts ? `${health.portConflicts} Conflict${health.portConflicts > 1 ? 's' : ''}` : 'Clear'}</span>
          </div>
        )}
      </div>

      {/* Right: SSE Live Stream + GitHub Update Check + Theme + Sign Out */}
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="hidden xl:flex items-center gap-1.5 text-xs font-mono whitespace-nowrap">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              sseConnected ? 'bg-emerald-500' : 'bg-rose-500'
            }`}
            aria-hidden="true"
          />
          <span className={sseConnected ? 'text-slate-600 dark:text-[#9AA7B8]' : 'text-rose-500'}>
            {sseConnected ? 'SSE Live' : 'Reconnecting'}
          </span>
        </div>

        <button
          type="button"
          onClick={onCheckUpdates}
          disabled={checkingUpdate}
          title={
            updateAvailable
              ? `New update available on GitHub (${commitsBehind ? `${commitsBehind} commits behind` : 'main'})`
              : 'Check GitHub (shawpbx/OverWatch-Radio-Console) for software updates'
          }
          className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
            updateAvailable
              ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
              : 'border-slate-200 dark:border-[#1E2736] text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-[#161E2B]'
          }`}
        >
          {checkingUpdate ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>
            {checkingUpdate
              ? 'Checking...'
              : updateAvailable
              ? commitsBehind && commitsBehind > 0
                ? `Update (${commitsBehind})`
                : 'Update Available'
              : 'Check Updates'}
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Toggle light and dark theme"
          className="p-1.5 rounded-md text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#18202D] transition-colors cursor-pointer"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onLogout}
          title={`Signed in as ${username} (${isAdmin ? 'Administrator' : 'Standard Operator'})`}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-[#9AA7B8] hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-[#1E2736] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </header>
  );
};
