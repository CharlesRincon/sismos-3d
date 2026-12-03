// Pure data logic: no three.js and no DOM, so it can be unit-tested.

export type Quake = {
  id: string;
  mag: number;
  place: string;
  time: number;
  lat: number;
  lon: number;
  depth: number;
  url: string;
};

export const PERIODS = { hour: 'Última hora', day: 'Últimas 24 h', week: 'Últimos 7 días' } as const;
export const MAGNITUDES = {
  all: 'Todas',
  '1.0': 'M1+',
  '2.5': 'M2.5+',
  '4.5': 'M4.5+',
  significant: 'Significativos',
} as const;
export type Period = keyof typeof PERIODS;
export const PERIOD_MS: Record<Period, number> = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 };
export type MagFilter = keyof typeof MAGNITUDES;

export const feedUrl = (mag: MagFilter, period: Period) =>
  `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/${mag}_${period}.geojson`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validates the USGS GeoJSON (external input). Skips malformed events; sorted by magnitude, strongest first. */
export function parseFeed(json: unknown): Quake[] {
  if (!isObj(json) || !Array.isArray(json.features)) throw new Error('Respuesta inesperada del USGS');
  const quakes: Quake[] = [];
  for (const f of json.features) {
    if (!isObj(f) || !isObj(f.properties) || !isObj(f.geometry)) continue;
    const p = f.properties;
    const c = f.geometry.coordinates;
    if (typeof f.id !== 'string' || !isNum(p.mag) || !isNum(p.time) || !Array.isArray(c)) continue;
    const [lon, lat, depth] = c;
    if (!isNum(lon) || !isNum(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    quakes.push({
      id: f.id,
      mag: p.mag,
      place: typeof p.place === 'string' && p.place ? p.place : 'Ubicación desconocida',
      time: p.time,
      lat,
      lon,
      depth: isNum(depth) ? depth : 0,
      // Built from the id instead of trusting the feed's url field, so a link can never be javascript:.
      url: `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(f.id)}`,
    });
  }
  return quakes.sort((a, b) => b.mag - a.mag);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Point on a sphere; lon 0 / lat 0 faces +z. */
export function latLonToXYZ(lat: number, lon: number, r = 1): [number, number, number] {
  const la = (lat * Math.PI) / 180;
  const lo = (lon * Math.PI) / 180;
  return [r * Math.cos(la) * Math.sin(lo), r * Math.sin(la), r * Math.cos(la) * Math.cos(lo)];
}

/** HSL hue: cyan (0.5) for M0 down to red (0) for M7+. Kept in sync with the CSS legend. */
export const magnitudeHue = (mag: number) => 0.5 * (1 - clamp(mag, 0, 7) / 7);

/** Marker radius in globe units (globe radius = 1). */
export const markerSize = (mag: number) => 0.004 + 0.004 * clamp(mag, 0, 8);

/** Replay timeline [start, end] played in `durationMs` of real time. null = back to live (reached the end). */
export function stepReplay(cursor: number, dtMs: number, start: number, end: number, durationMs: number): number | null {
  const next = Math.max(cursor, start) + ((end - start) * dtMs) / durationMs;
  return next >= end ? null : next;
}

const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
export function timeAgo(time: number, now = Date.now()): string {
  const min = Math.round((time - now) / 60_000);
  if (Math.abs(min) < 60) return rtf.format(min, 'minute');
  const h = Math.round(min / 60);
  if (Math.abs(h) < 24) return rtf.format(h, 'hour');
  return rtf.format(Math.round(h / 24), 'day');
}
