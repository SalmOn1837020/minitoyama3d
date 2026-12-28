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

export function getBasemapConfig(phase: LightingPhase, buildings: boolean) {
  // Standard の道路は夜間も発光するため、夜だけ道路の入力色を落とす。
  const road = phase === 'night' ? '#888891' : '#e4eaf1';
  const land = '#fbfaf9';
  return {
    lightPreset: phase === 'sunset' ? 'dusk' : phase,
    colorLand: land,
    colorCommercial: land,
    colorEducation: land,
    colorMedical: land,
    colorIndustrial: land,
    colorRoads: road,
    colorTrunks: road,
    colorMotorways: road,
    colorWater: '#9ebdff',
    colorGreenspace: '#cce8c9',
    colorBuildings: '#faf5ef',
    showPlaceLabels: false,
    showRoadLabels: false,
    showPointOfInterestLabels: false,
    showTransitLabels: false,
    showLandmarkIcons: false,
    showLandmarkIconLabels: false,
    showIndoorLabels: false,
    showPedestrianRoads: false,
    show3dTrees: false,
    show3dBuildings: buildings,
    show3dLandmarks: buildings,
  };
}

// 各時間帯の空の色は Standard に任せ、街区と建物には共通の光を当てる。
const CITY_LIGHTS = {
  dawn: {
    ambient: '#f7e3d7', ambientIntensity: 0.67, sun: '#ffd2a0', sunIntensity: 0.4,
    azimuth: 100, polar: 72, shadow: 0.35,
  },
  day: {
    ambient: '#ffffff', ambientIntensity: 0.7, sun: '#ffffff', sunIntensity: 0.3,
    azimuth: 175, polar: 60, shadow: 0.45,
  },
  sunset: {
    ambient: '#ebc5ad', ambientIntensity: 0.65, sun: '#fec286', sunIntensity: 0.5,
    azimuth: 250, polar: 75, shadow: 0.35,
  },
  night: {
    ambient: '#001638', ambientIntensity: 0.5, sun: '#4a4a4a', sunIntensity: 0.5,
    azimuth: 210, polar: 20, shadow: 0,
  },
};

export function applyMapLighting(map: Map, phase: LightingPhase): void {
  const light = CITY_LIGHTS[phase];
  map.setLights([
    { id: 'ambient', type: 'ambient', properties: { color: light.ambient, intensity: light.ambientIntensity } },
    {
      id: 'directional',
      type: 'directional',
      properties: {
        color: light.sun,
        intensity: light.sunIntensity,
        direction: [light.azimuth, light.polar],
        'cast-shadows': light.shadow > 0,
        'shadow-intensity': light.shadow,
      },
    },
  ]);
  const night = phase === 'night';
  map.setPaintProperty('rail-tracks-casing', 'line-color', night ? '#0a0f1c' : '#f5f7fa');
  map.setPaintProperty('bus-routes-line', 'line-opacity', night ? 0.45 : 0.32);
  for (const id of ['rail-stations-dot', 'tram-stations-dot']) {
    map.setPaintProperty(id, 'circle-color', night ? '#0f172a' : '#ffffff');
    map.setPaintProperty(id, 'circle-stroke-color', night ? '#e2e8f0' : '#1a1e29');
  }
  map.setPaintProperty('rail-stations-label', 'text-color', night ? '#a8b1ba' : '#55616b');
  map.setPaintProperty('rail-stations-label', 'text-halo-color', night ? '#20252b' : '#f7f8f9');
  if (map.getLayer('chase-all-stations-label')) {
    map.setPaintProperty('chase-all-stations-label', 'text-color', night ? '#f8fafc' : '#161a26');
    map.setPaintProperty('chase-all-stations-label', 'text-halo-color', night ? '#111622' : '#ffffff');
  }
  if (map.getLayer('bus-stops-dot')) {
    map.setPaintProperty('bus-stops-dot', 'circle-color', night ? '#0f172a' : '#ffffff');
    map.setPaintProperty('bus-stops-dot', 'circle-stroke-color', night ? '#cbd5e1' : '#475569');
  }
  if (map.getLayer('bus-stops-label')) {
    map.setPaintProperty('bus-stops-label', 'text-color', night ? '#cbd5e1' : '#475569');
    map.setPaintProperty('bus-stops-label', 'text-halo-color', night ? '#0f172a' : '#f7f8f9');
  }
  if (map.getLayer('selected-stops-label')) {
    map.setPaintProperty('selected-stops-label', 'text-color', night ? '#f8fafc' : '#161a26');
    map.setPaintProperty('selected-stops-label', 'text-halo-color', night ? '#0f172a' : '#ffffff');
  }
  if (map.getLayer('wifi-spots-dot')) {
    map.setPaintProperty('wifi-spots-dot', 'circle-stroke-color', night ? '#0f172a' : '#ffffff');
  }
  if (map.getLayer('wifi-spots-label')) {
    map.setPaintProperty('wifi-spots-label', 'text-color', night ? '#7dd3fc' : '#0369a1');
    map.setPaintProperty('wifi-spots-label', 'text-halo-color', night ? '#0f172a' : '#ffffff');
  }
}
