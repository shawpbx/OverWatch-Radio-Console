export interface CallsignLookupResult {
  callsign: string;
  dmrId: string | null;
  dmrIds: { id: string; city?: string; state?: string; name?: string }[];
  nxdnId: string | null;
  nxdnIds: { id: string; city?: string; state?: string; name?: string }[];
  source: string;
}

export interface ZipLocationLookupResult {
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

const REQUEST_HEADERS = {
  'User-Agent': 'OverWatchRadioConsole/1.0 (amateur-radio-operations-console)',
  Accept: 'application/json',
};

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 6000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Converts WGS84 latitude/longitude into a 6-character Maidenhead Grid Square (e.g. FN31pq).
 */
export function latLonToMaidenhead(lat: number, lon: number): string {
  const adjLon = lon + 180;
  const adjLat = lat + 90;

  const fieldLon = Math.min(17, Math.max(0, Math.floor(adjLon / 20)));
  const fieldLat = Math.min(17, Math.max(0, Math.floor(adjLat / 10)));

  const squareLon = Math.min(9, Math.max(0, Math.floor((adjLon % 20) / 2)));
  const squareLat = Math.min(9, Math.max(0, Math.floor(adjLat % 10)));

  const subLon = Math.min(23, Math.max(0, Math.floor(((adjLon % 2) * 60) / 5)));
  const subLat = Math.min(23, Math.max(0, Math.floor(((adjLat % 1) * 60) / 2.5)));

  const A = 65; // 'A'
  const a = 97; // 'a'
  return (
    String.fromCharCode(A + fieldLon) +
    String.fromCharCode(A + fieldLat) +
    String(squareLon) +
    String(squareLat) +
    String.fromCharCode(a + subLon) +
    String.fromCharCode(a + subLat)
  );
}

/**
 * Fallback US IANA timezone inference from 5-digit ZIP prefix if api.weather.gov is unavailable.
 */
export function inferTimezoneFromZipPrefix(zip: string): string {
  const clean = zip.trim();
  if (!/^\d{5}$/.test(clean)) return 'UTC';
  const num = Number.parseInt(clean, 10);
  if (num >= 99500 && num <= 99999) return 'America/Anchorage';
  if (num >= 96700 && num <= 96899) return 'Pacific/Honolulu';
  if (num >= 85000 && num <= 86599) return 'America/Phoenix';
  if (num >= 90000 && num <= 99499) return 'America/Los_Angeles';
  if (num >= 80000 && num <= 89999) return 'America/Denver';
  if (num >= 50000 && num <= 79999) return 'America/Chicago';
  if (num >= 1000 && num <= 49999) return 'America/New_York';
  return 'UTC';
}

interface RadioIdApiResponse {
  count?: number;
  results?: {
    id?: number | string;
    callsign?: string;
    fname?: string;
    surname?: string;
    city?: string;
    state?: string;
  }[];
}

/**
 * Queries RadioID.net DMR and NXDN registries in parallel for a validated amateur callsign.
 */
export async function lookupCallsignIds(rawCallsign: string): Promise<CallsignLookupResult> {
  const callsign = rawCallsign.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,10}$/.test(callsign)) {
    throw new Error('Callsign must be 3–10 alphanumeric characters (e.g. W1AW).');
  }

  const encoded = encodeURIComponent(callsign);
  const dmrUrl = `https://radioid.net/api/dmr/user/?callsign=${encoded}`;
  const nxdnUrl = `https://radioid.net/api/nxdn/user/?callsign=${encoded}`;

  const [dmrSettled, nxdnSettled] = await Promise.allSettled([
    fetchJsonWithTimeout<RadioIdApiResponse>(dmrUrl, 6000),
    fetchJsonWithTimeout<RadioIdApiResponse>(nxdnUrl, 6000),
  ]);

  if (dmrSettled.status === 'rejected' && nxdnSettled.status === 'rejected') {
    throw new Error('RadioID.net lookup service is currently unreachable.');
  }

  const normalizeEntries = (resp: RadioIdApiResponse | null, maxDigits: number) => {
    const list = Array.isArray(resp?.results) ? resp!.results : [];
    const seen = new Set<string>();
    const out: { id: string; city?: string; state?: string; name?: string }[] = [];
    for (const item of list) {
      if (item.callsign && item.callsign.toUpperCase() !== callsign) continue;
      const idStr = String(item.id ?? '').trim();
      if (!/^\d+$/.test(idStr) || idStr.length > maxDigits) continue;
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      const name = [item.fname, item.surname].filter(Boolean).join(' ').trim() || undefined;
      out.push({
        id: idStr,
        city: item.city || undefined,
        state: item.state || undefined,
        name,
      });
    }
    return out;
  };

  const dmrIds =
    dmrSettled.status === 'fulfilled' ? normalizeEntries(dmrSettled.value, 7) : [];
  const nxdnIds =
    nxdnSettled.status === 'fulfilled' ? normalizeEntries(nxdnSettled.value, 5) : [];

  return {
    callsign,
    dmrId: dmrIds[0]?.id ?? null,
    dmrIds,
    nxdnId: nxdnIds[0]?.id ?? null,
    nxdnIds,
    source: 'RadioID.net',
  };
}

interface ZippopotamResponse {
  'post code'?: string;
  places?: {
    'place name'?: string;
    longitude?: string;
    latitude?: string;
    state?: string;
    'state abbreviation'?: string;
  }[];
}

interface NwsPointsResponse {
  properties?: {
    timeZone?: string;
    county?: string;
  };
}

interface NwsCountyZoneResponse {
  properties?: {
    id?: string;
    name?: string;
  };
}

function formatCountyName(rawName: string): string {
  const clean = rawName.trim();
  if (!clean) return '';
  if (/(county|parish|borough|census area|municipality|city)$/i.test(clean)) {
    return clean;
  }
  return `${clean} County`;
}

/**
 * Resolves a US 5-digit ZIP code into City, County (NWS), State, 6-char Maidenhead Grid Square,
 * and IANA Timezone using Zippopotam.us + National Weather Service (api.weather.gov).
 */
export async function lookupZipLocation(rawZip: string): Promise<ZipLocationLookupResult> {
  const zip = rawZip.trim();
  if (!/^\d{5}$/.test(zip)) {
    throw new Error('Enter a valid 5-digit US ZIP code (e.g. 06111).');
  }

  const sources: string[] = [];
  let zipData: ZippopotamResponse;
  try {
    zipData = await fetchJsonWithTimeout<ZippopotamResponse>(
      `https://api.zippopotam.us/us/${encodeURIComponent(zip)}`,
      6000
    );
    sources.push('Zippopotam.us');
  } catch {
    throw new Error(`ZIP code "${zip}" could not be found.`);
  }

  const place = zipData.places?.[0];
  if (!place) {
    throw new Error(`No location found for ZIP code "${zip}".`);
  }

  const locationName = String(place['place name'] || '').trim();
  const state = String(place['state abbreviation'] || place.state || '').trim().toUpperCase();
  const latitude = Number.parseFloat(String(place.latitude || ''));
  const longitude = Number.parseFloat(String(place.longitude || ''));

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error(`Coordinates unavailable for ZIP code "${zip}".`);
  }

  const gridSquare = latLonToMaidenhead(latitude, longitude);
  let timezone = inferTimezoneFromZipPrefix(zip);
  let county = '';
  let nwsCountyZone: string | null = null;

  // Query official NWS points endpoint for exact IANA timezone and county zone
  try {
    const latFixed = latitude.toFixed(4);
    const lonFixed = longitude.toFixed(4);
    const nwsPoint = await fetchJsonWithTimeout<NwsPointsResponse>(
      `https://api.weather.gov/points/${latFixed},${lonFixed}`,
      6000
    );
    sources.push('NWS api.weather.gov');

    if (nwsPoint.properties?.timeZone) {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: nwsPoint.properties.timeZone });
        timezone = nwsPoint.properties.timeZone;
      } catch {
        // retain fallback timezone
      }
    }

    // Strict SSRF host & path allowlist before fetching county zone metadata
    const countyUrl = nwsPoint.properties?.county;
    if (typeof countyUrl === 'string') {
      const parsed = new URL(countyUrl);
      if (
        parsed.protocol === 'https:' &&
        parsed.hostname === 'api.weather.gov' &&
        parsed.pathname.startsWith('/zones/county/')
      ) {
        const countyData = await fetchJsonWithTimeout<NwsCountyZoneResponse>(parsed.toString(), 5000);
        if (countyData.properties?.name) {
          county = formatCountyName(countyData.properties.name);
        }
        if (countyData.properties?.id) {
          nwsCountyZone = countyData.properties.id;
        }
      }
    }
  } catch {
    // Fallback timezone already populated; county remains editable
  }

  return {
    zipCode: zip,
    locationName,
    county,
    nwsCountyZone,
    state,
    gridSquare,
    timezone,
    latitude,
    longitude,
    sources,
  };
}
