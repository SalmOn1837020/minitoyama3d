import type { LightingMode } from '../map/lighting.ts';
import type { MapDimension, ViewPresetKey } from '../map/viewPresets.ts';
import type { WeatherMode } from '../render/WeatherOverlay.ts';

export interface CameraState {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface ParsedShareState {
  dimension: MapDimension;
  liveMode: boolean;
  view: ViewPresetKey;
  light: LightingMode;
  weather: WeatherMode;
  buildings3d: boolean;
  mountains3d: boolean;
  simSec?: number;
  lines?: string[];
  camera?: CameraState;
}

function numParam(params: URLSearchParams, key: string, min: number, max: number): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

export function parseShareState(search: string): ParsedShareState {
  const p = new URLSearchParams(search);
  const viewRaw = p.get('view');
  const view: ViewPresetKey =
    viewRaw === 'prefecture' || viewRaw === 'city' || viewRaw === 'station' || viewRaw === 'takaoka'
      ? viewRaw
      : 'city';
  const lightRaw = p.get('light');
  const light: LightingMode =
    lightRaw === 'day' || lightRaw === 'sunset' || lightRaw === 'night' ? lightRaw : 'auto';
  const weatherRaw = p.get('weather');
  const weather: WeatherMode =
    weatherRaw === 'clear' || weatherRaw === 'rain' || weatherRaw === 'snow' ? weatherRaw : 'auto';

  const lng = numParam(p, 'lng', 135, 140);
  const lat = numParam(p, 'lat', 35, 38.5);
  const zoom = numParam(p, 'z', 7, 19);
  const pitch = numParam(p, 'p', 0, 85);
  const bearing = numParam(p, 'b', -180, 360);

  const camera: CameraState | undefined =
    lng !== undefined && lat !== undefined && zoom !== undefined
      ? { lng, lat, zoom, pitch: pitch ?? 56, bearing: bearing ?? 0 }
      : undefined;

  const dimRaw = p.get('dim');
  const dimension: MapDimension = dimRaw === '2d' ? '2d' : '3d';
  const linesRaw = p.get('lines');
  const lines = linesRaw
    ? [...new Set(linesRaw.split(',').map((s) => s.trim()).filter(Boolean))]
    : undefined;

  return {
    dimension,
    liveMode: p.get('mode') !== 'rush',
    view,
    light,
    weather,
    buildings3d: p.get('bldg') !== '0',
    mountains3d: p.get('mt') !== '0',
    simSec: numParam(p, 't', 19800, 84600),
    ...(lines && lines.length > 0 ? { lines } : {}),
    camera,
  };
}

export type ShareStateInput = Omit<ParsedShareState, 'dimension'> & {
  dimension?: MapDimension;
  allLineCodes?: readonly string[];
};

export function buildShareUrl(baseHref: string, state: ShareStateInput): string {
  const u = new URL(baseHref);
  u.search = '';
  if (state.dimension === '2d') u.searchParams.set('dim', '2d');
  u.searchParams.set('mode', state.liveMode ? 'live' : 'rush');
  u.searchParams.set('view', state.view);
  u.searchParams.set('light', state.light);
  if (state.weather !== 'auto') u.searchParams.set('weather', state.weather);
  if (!state.buildings3d) u.searchParams.set('bldg', '0');
  if (!state.mountains3d) u.searchParams.set('mt', '0');
  if (state.lines && state.lines.length > 0) {
    const isAll = state.allLineCodes && state.allLineCodes.every((c) => state.lines!.includes(c));
    if (!isAll) u.searchParams.set('lines', state.lines.join(','));
  }
  if (!state.liveMode && state.simSec !== undefined) {
    u.searchParams.set('t', String(Math.round(state.simSec)));
  }
  if (state.camera) {
    u.searchParams.set('lng', state.camera.lng.toFixed(4));
    u.searchParams.set('lat', state.camera.lat.toFixed(4));
    u.searchParams.set('z', state.camera.zoom.toFixed(2));
    u.searchParams.set('p', String(Math.round(state.camera.pitch)));
    u.searchParams.set('b', String(Math.round(state.camera.bearing)));
  }
  return u.toString();
}
