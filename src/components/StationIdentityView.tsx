import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, Loader2, Save, Search } from 'lucide-react';
import { apiRequest } from '../api';
import type { StationIdentity } from '../types';

interface StationIdentityViewProps {
  station: StationIdentity;
  onUpdated: (next: StationIdentity) => void;
}

interface CallsignLookupResponse {
  callsign: string;
  dmrId: string | null;
  dmrIds: { id: string; city?: string; state?: string; name?: string }[];
  nxdnId: string | null;
  nxdnIds: { id: string; city?: string; state?: string; name?: string }[];
  source: string;
}

interface ZipLookupResponse {
  zipCode: string;
  locationName: string;
  county: string;
  nwsCountyZone: string | null;
  state: string;
  gridSquare: string;
  timezone: string;
  latitude: number;
  longitude: number;
  sources: string[];
}

const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Puerto_Rico',
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export const StationIdentityView: React.FC<StationIdentityViewProps> = ({ station, onUpdated }) => {
  const [form, setForm] = useState<StationIdentity>({
    ...station,
    nxdnId: station.nxdnId ?? '',
  });
  const [saving, setSaving] = useState(false);

  // Callsign auto-lookup state
  const [lookingUpCallsign, setLookingUpCallsign] = useState(false);
  const [callsignNote, setCallsignNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [dmrChoices, setDmrChoices] = useState<CallsignLookupResponse['dmrIds']>([]);
  const [nxdnChoices, setNxdnChoices] = useState<CallsignLookupResponse['nxdnIds']>([]);
  const lastLookedUpCallsign = useRef<string>(station.callsign.trim().toUpperCase());

  // ZIP auto-lookup state
  const [lookingUpZip, setLookingUpZip] = useState(false);
  const [zipNote, setZipNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const lastLookedUpZip = useRef<string>(station.zipCode.trim());

  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setForm({
      ...station,
      nxdnId: station.nxdnId ?? '',
    });
    lastLookedUpCallsign.current = station.callsign.trim().toUpperCase();
    lastLookedUpZip.current = station.zipCode.trim();
  }, [station]);

  const runCallsignLookup = useCallback(async (rawCallsign: string) => {
    const clean = rawCallsign.trim().toUpperCase();
    if (!/^[A-Z0-9]{3,10}$/.test(clean)) return;

    lastLookedUpCallsign.current = clean;
    setLookingUpCallsign(true);
    setCallsignNote(null);
    try {
      const res = await apiRequest<CallsignLookupResponse>(
        `/api/core/station/callsign-lookup?callsign=${encodeURIComponent(clean)}`
      );
      setDmrChoices(res.dmrIds);
      setNxdnChoices(res.nxdnIds);

      setForm((prev) => ({
        ...prev,
        dmrId: res.dmrId ?? prev.dmrId,
        nxdnId: res.nxdnId ?? '',
      }));

      const parts: string[] = [];
      parts.push(
        res.dmrId
          ? `DMR ${res.dmrId}${res.dmrIds.length > 1 ? ` (${res.dmrIds.length} IDs found)` : ''}`
          : 'No DMR ID registered'
      );
      parts.push(
        res.nxdnId
          ? `NXDN ${res.nxdnId}${res.nxdnIds.length > 1 ? ` (${res.nxdnIds.length} IDs found)` : ''}`
          : 'No NXDN ID registered'
      );
      setCallsignNote({
        kind: res.dmrId || res.nxdnId ? 'ok' : 'err',
        text: `${res.source} (${res.callsign}): ${parts.join(' · ')}`,
      });
    } catch (err) {
      setCallsignNote({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Callsign lookup failed.',
      });
    } finally {
      setLookingUpCallsign(false);
    }
  }, []);

  const runZipLookup = useCallback(async (rawZip: string) => {
    const clean = rawZip.trim();
    if (!/^\d{5}$/.test(clean)) return;

    lastLookedUpZip.current = clean;
    setLookingUpZip(true);
    setZipNote(null);
    try {
      const res = await apiRequest<ZipLookupResponse>(
        `/api/core/station/zip-lookup?zip=${encodeURIComponent(clean)}`
      );
      setForm((prev) => ({
        ...prev,
        zipCode: res.zipCode,
        locationName: res.locationName || prev.locationName,
        county: res.county || prev.county,
        nwsCountyZone: res.nwsCountyZone || undefined,
        state: res.state || prev.state,
        gridSquare: res.gridSquare || prev.gridSquare,
        timezone: res.timezone || prev.timezone,
      }));
      setZipNote({
        kind: 'ok',
        text: `Auto-filled from ${res.sources.join(' + ')}: ${res.locationName}, ${res.state}${
          res.county ? ` · ${res.county}` : ''
        }${res.nwsCountyZone ? ` (${res.nwsCountyZone})` : ''} · Grid ${res.gridSquare} · ${res.timezone}`,
      });
    } catch (err) {
      setZipNote({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to resolve ZIP code.',
      });
    } finally {
      setLookingUpZip(false);
    }
  }, []);

  // Debounced automatic Callsign lookup when operator edits the callsign
  useEffect(() => {
    const clean = form.callsign.trim().toUpperCase();
    if (!/^[A-Z0-9]{3,10}$/.test(clean) || clean === lastLookedUpCallsign.current) {
      return;
    }
    const timer = setTimeout(() => {
      void runCallsignLookup(clean);
    }, 650);
    return () => clearTimeout(timer);
  }, [form.callsign, runCallsignLookup]);

  // Automatic ZIP lookup as soon as a new 5-digit ZIP code is entered
  useEffect(() => {
    const clean = form.zipCode.trim();
    if (!/^\d{5}$/.test(clean) || clean === lastLookedUpZip.current) {
      return;
    }
    const timer = setTimeout(() => {
      void runZipLookup(clean);
    }, 400);
    return () => clearTimeout(timer);
  }, [form.zipCode, runZipLookup]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await apiRequest<StationIdentity>('/api/core/station', {
        method: 'PUT',
        body: form,
      });
      onUpdated(updated);
      setFeedback({ kind: 'ok', text: 'Station identity saved and broadcast across plugins.' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save station identity.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
          Station Identity
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
          Shared RF identity consumed by AllStarLink 3, DVSwitch cross-mode bridges, Weather Alerts, and scheduled ID announcements.
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-6 space-y-6"
      >
        {/* Section 1: RF Callsign & Digital Voice IDs */}
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              RF Callsign & Digital Voice IDs
            </h2>
            <span className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Auto-populates DMR & NXDN IDs via RadioID.net
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Station Callsign
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.callsign}
                  onChange={(e) =>
                    setForm({ ...form, callsign: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })
                  }
                  required
                  maxLength={10}
                  placeholder="W1AW"
                  className="w-full h-10 px-3 text-sm font-mono uppercase bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => void runCallsignLookup(form.callsign)}
                  disabled={lookingUpCallsign || !/^[A-Z0-9]{3,10}$/.test(form.callsign.trim())}
                  className="px-3 h-10 border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 text-slate-700 dark:text-slate-200 rounded-md text-xs font-medium whitespace-nowrap flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {lookingUpCallsign ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  <span>{lookingUpCallsign ? 'Looking up...' : 'Lookup IDs'}</span>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Repeater Suffix
              </label>
              <input
                type="text"
                value={form.repeaterSuffix}
                onChange={(e) => setForm({ ...form, repeaterSuffix: e.target.value })}
                placeholder="-R, /R, A, B"
                maxLength={6}
                className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                7-Digit DMR ID
              </label>
              <input
                type="text"
                value={form.dmrId}
                onChange={(e) =>
                  setForm({ ...form, dmrId: e.target.value.replace(/\D/g, '').slice(0, 7) })
                }
                required
                pattern="\d{7}"
                placeholder="3109478"
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                NXDN ID (Optional)
              </label>
              <input
                type="text"
                value={form.nxdnId}
                onChange={(e) =>
                  setForm({ ...form, nxdnId: e.target.value.replace(/\D/g, '').slice(0, 5) })
                }
                pattern="^$|\d{1,5}"
                placeholder="1–65535"
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            {dmrChoices.length > 1 && (
              <div className="lg:col-span-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-[#8B98A9]">Registered DMR IDs:</span>
                {dmrChoices.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, dmrId: choice.id }))}
                    className={`px-2 py-1 font-mono rounded border transition-colors cursor-pointer ${
                      form.dmrId === choice.id
                        ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold'
                        : 'border-slate-300 dark:border-[#243044] text-slate-600 dark:text-slate-300 hover:border-amber-500/50'
                    }`}
                  >
                    {choice.id}
                  </button>
                ))}
              </div>
            )}

            {nxdnChoices.length > 1 && (
              <div className="lg:col-span-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-[#8B98A9]">Registered NXDN IDs:</span>
                {nxdnChoices.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, nxdnId: choice.id }))}
                    className={`px-2 py-1 font-mono rounded border transition-colors cursor-pointer ${
                      form.nxdnId === choice.id
                        ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold'
                        : 'border-slate-300 dark:border-[#243044] text-slate-600 dark:text-slate-300 hover:border-amber-500/50'
                    }`}
                  >
                    {choice.id}
                  </button>
                ))}
              </div>
            )}
          </div>

          {callsignNote && (
            <div
              className={`text-xs font-mono ${
                callsignNote.kind === 'ok'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {callsignNote.text}
            </div>
          )}
        </div>

        {/* Section 2: Location & Timezone (ZIP Code first -> auto-fills City, County, State, Grid, IANA Timezone) */}
        <div className="pt-5 border-t border-slate-200 dark:border-[#1E2736] space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Station Location, Grid Square & Timezone
            </h2>
            <span className="text-xs text-slate-500 dark:text-[#8B98A9]">
              Enter a 5-digit ZIP to auto-fill all location fields
            </span>
          </div>

          {/* Relocated ZIP / Postal Code Row ABOVE City / Site Location */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                ZIP / Postal Code
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.zipCode}
                  onChange={(e) => setForm({ ...form, zipCode: e.target.value.slice(0, 12) })}
                  placeholder="06111"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => void runZipLookup(form.zipCode)}
                  disabled={lookingUpZip || !/^\d{5}$/.test(form.zipCode.trim())}
                  title="Auto-fill City, County, State, Grid Square, and IANA Timezone from ZIP"
                  className="px-3 h-10 border border-slate-300 dark:border-[#243044] hover:bg-slate-100 dark:hover:bg-[#18202D] disabled:opacity-50 text-slate-700 dark:text-slate-200 rounded-md text-xs font-medium whitespace-nowrap flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {lookingUpZip ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Compass className="w-3.5 h-3.5" />
                  )}
                  <span>{lookingUpZip ? 'Resolving...' : 'Lookup ZIP'}</span>
                </button>
              </div>
            </div>

            <div className="md:col-span-2 pb-2">
              {zipNote ? (
                <div
                  className={`text-xs font-mono ${
                    zipNote.kind === 'ok'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {zipNote.text}
                </div>
              ) : (
                <div className="text-xs text-slate-500 dark:text-[#8B98A9]">
                  Auto-fills City, NWS Weather Alert County{form.nwsCountyZone ? ` (${form.nwsCountyZone})` : ''}, State, 6-character Maidenhead Grid Square, and IANA Timezone.
                </div>
              )}
            </div>
          </div>

          {/* Populated Location Fields */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                City / Site Location
              </label>
              <input
                type="text"
                value={form.locationName}
                onChange={(e) => setForm({ ...form, locationName: e.target.value })}
                placeholder="Newington"
                className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                County (Weather Alerts)
              </label>
              <input
                type="text"
                value={form.county}
                onChange={(e) => setForm({ ...form, county: e.target.value })}
                placeholder="Hartford County"
                className="w-full h-10 px-3 text-sm bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                State / Region
              </label>
              <input
                type="text"
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })}
                placeholder="CT"
                maxLength={8}
                className="w-full h-10 px-3 text-sm font-mono uppercase bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Maidenhead Grid Square
              </label>
              <input
                type="text"
                value={form.gridSquare}
                onChange={(e) => setForm({ ...form, gridSquare: e.target.value })}
                placeholder="FN31pq"
                maxLength={8}
                className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="lg:col-span-3">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                IANA Timezone
              </label>
              <select
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                className="w-full h-10 px-3 text-sm font-mono bg-slate-50 dark:bg-[#090C11] border border-slate-300 dark:border-[#243044] rounded-md text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-amber-500"
              >
                {!COMMON_TIMEZONES.includes(form.timezone) && (
                  <option value={form.timezone}>{form.timezone}</option>
                )}
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-[#1E2736] gap-4 flex-wrap">
          <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={form.autoDetectTimezone}
              onChange={(e) => setForm({ ...form, autoDetectTimezone: e.target.checked })}
              className="rounded border-slate-300 dark:border-[#243044] text-amber-500 focus:ring-amber-500"
            />
            <span>Auto-detect timezone & location metadata from ZIP code</span>
          </label>

          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-semibold text-xs rounded-md transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Station Identity'}</span>
          </button>
        </div>

        {feedback && (
          <div
            className={`p-3 rounded-md text-xs border ${
              feedback.kind === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-400'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </form>
    </div>
  );
};
