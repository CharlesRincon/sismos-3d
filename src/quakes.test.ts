import { describe, expect, it } from 'vitest';
import { latLonToXYZ, magnitudeHue, parseFeed, stepReplay, timeAgo } from './quakes';

describe('stepReplay', () => {
  it('advances proportionally to the replay duration', () => {
    // 1000 ms period played in 100 ms: 10 ms of real time = 100 ms of period.
    expect(stepReplay(200, 10, 0, 1000, 100)).toBe(300);
  });
  it('clamps a cursor before the start', () => {
    expect(stepReplay(-50, 10, 0, 1000, 100)).toBe(100);
  });
  it('returns to live at the end', () => {
    expect(stepReplay(950, 10, 0, 1000, 100)).toBeNull();
  });
});

const feature = (over: Record<string, unknown> = {}) => ({
  id: 'us7000abcd',
  properties: { mag: 4.6, time: 1_700_000_000_000, place: '10 km N of Somewhere' },
  geometry: { coordinates: [-70.5, -33.4, 12.3] },
  ...over,
});

describe('parseFeed', () => {
  it('maps a valid feature', () => {
    const [q] = parseFeed({ features: [feature()] });
    expect(q).toMatchObject({ id: 'us7000abcd', mag: 4.6, lat: -33.4, lon: -70.5, depth: 12.3 });
    expect(q.url).toBe('https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd');
  });

  it('skips malformed features and sorts strongest first', () => {
    const quakes = parseFeed({
      features: [
        feature({ id: 'a', properties: { mag: 2, time: 1 } }),
        feature({ id: 'b', properties: { mag: null, time: 1 } }),
        feature({ id: 'c', geometry: { coordinates: [0, 95, 0] } }),
        feature({ id: 'd', properties: { mag: 5, time: 1 } }),
        null,
      ],
    });
    expect(quakes.map((q) => q.id)).toEqual(['d', 'a']);
    expect(quakes[0].place).toBe('Ubicación desconocida');
  });

  it('never trusts the url from the feed', () => {
    const [q] = parseFeed({ features: [feature({ properties: { mag: 1, time: 1, url: 'javascript:alert(1)' } })] });
    expect(q.url.startsWith('https://earthquake.usgs.gov/')).toBe(true);
  });

  it('rejects a response without features', () => {
    expect(() => parseFeed({ error: 'x' })).toThrow();
  });
});

describe('geometry and scales', () => {
  it('places lat/lon on the unit sphere', () => {
    const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]));
    near(latLonToXYZ(0, 0), [0, 0, 1]);
    near(latLonToXYZ(90, 0), [0, 1, 0]);
    near(latLonToXYZ(0, 90), [1, 0, 0]);
  });

  it('maps magnitude to hue from cyan to red, clamped', () => {
    expect(magnitudeHue(-1)).toBe(0.5);
    expect(magnitudeHue(7)).toBe(0);
    expect(magnitudeHue(9)).toBe(0);
  });

  it('formats relative time in Spanish', () => {
    const now = 10 * 86_400_000;
    expect(timeAgo(now - 5 * 60_000, now)).toBe('hace 5 minutos');
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('hace 3 horas');
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe('anteayer');
  });
});
