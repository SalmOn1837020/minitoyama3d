import type { Map } from 'mapbox-gl';

export type LightingMode = 'auto' | 'day' | 'sunset' | 'night';
export type LightingPhase = 'dawn' | 'day' | 'sunset' | 'night';

export function resolveLightingPhase(mode: LightingMode, secOfDay: number): LightingPhase {
  if (mode !== 'auto') return mode;
  const h = (((secOfDay % 86400) + 86400) % 86400) / 3600;
  if (h >= 5.25 && h < 7.25) return 'dawn';
  if (h >= 7.25 && h < 16.5) return 'day';
  if (h >= 16.5 && h < 18.5) return 'sunset';
  return 'night';
}

// Compute sun direction vector in local ENU meters (+X East, +Y North, +Z Up)
export function getSunVector(phase: LightingPhase, secOfDay: number): [number, number, number] {
  if (phase === 'night') return [-60, 80, 180]; // cool moonlight from north-west
  const h = phase === 'dawn' ? 6.2 : phase === 'sunset' ? 17.6 : Math.max(7, Math.min(17, (secOfDay % 86400) / 3600));
  const t = (h - 6) / 12; // 0 = sunrise East, 0.5 = noon South, 1 = sunset West
  const az = Math.PI * (0.5 - t); // +pi/2 East -> 0 South -> -pi/2 West
  const elev = Math.max(0.18, Math.sin(Math.PI * Math.max(0.05, Math.min(0.95, t))) * 1.15);
  const r = 240;
  return [
    Math.sin(az) * Math.cos(elev) * r,
    -Math.cos(az) * Math.cos(elev) * r,
    Math.sin(elev) * r,
  ];
}

export function toMapboxLightPreset(phase: LightingPhase): 'dawn' | 'day' | 'dusk' | 'night' {
  return phase === 'sunset' ? 'dusk' : phase;
}

export function applyMapLighting(map: Map, phase: LightingPhase): void {
  const night = phase === 'night';
  map.setPaintProperty('rail-tracks-casing', 'line-color', night ? '#0a0f1c' : '#f5f7fa');
  map.setPaintProperty('bus-routes-line', 'line-opacity', night ? 0.45 : 0.32);
  for (const id of ['rail-stations-dot', 'tram-stations-dot']) {
    map.setPaintProperty(id, 'circle-color', night ? '#0f172a' : '#ffffff');
    map.setPaintProperty(id, 'circle-stroke-color', night ? '#e2e8f0' : '#1a1e29');
  }
  for (const id of ['rail-stations-label', 'tram-stations-label']) {
    map.setPaintProperty(id, 'text-color', night ? '#e8eff8' : '#1a1e29');
    map.setPaintProperty(id, 'text-halo-color', night ? '#0a101d' : '#f5f7fa');
  }
}
