import type maplibregl from 'maplibre-gl';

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

interface SavedLayerPaint {
  id: string;
  type: string;
  props: Record<string, unknown>;
}

const CUSTOM_LAYER_IDS = new Set([
  'tateyama-hillshade',
  'toyama-buildings-3d',
  'flight-routes-line',
  'bus-routes-line',
  'rail-tracks-casing',
  'rail-tracks-line',
  'rail-stations-dot',
  'rail-stations-label',
  'tram-stations-dot',
  'tram-stations-label',
  'vehicle-hits-layer',
  'toyama-vehicles-3d',
]);

export class MapLightingController {
  private map: maplibregl.Map;
  private savedBase: SavedLayerPaint[] = [];
  private lastPhase: LightingPhase | null = null;

  constructor(map: maplibregl.Map) {
    this.map = map;
    this.captureBasePaint();
  }

  private captureBasePaint(): void {
    const layers = this.map.getStyle().layers ?? [];
    for (const layer of layers) {
      if (CUSTOM_LAYER_IDS.has(layer.id)) continue;
      const paintKeys =
        layer.type === 'background'
          ? ['background-color']
          : layer.type === 'fill'
            ? ['fill-color', 'fill-outline-color']
            : layer.type === 'line'
              ? ['line-color']
              : layer.type === 'symbol'
                ? ['text-color', 'text-halo-color']
                : [];
      if (paintKeys.length === 0) continue;
      const props: Record<string, unknown> = {};
      for (const k of paintKeys) {
        const val = this.map.getPaintProperty(layer.id, k);
        if (val !== undefined) props[k] = val;
      }
      this.savedBase.push({ id: layer.id, type: layer.type, props });
    }
  }

  apply(phase: LightingPhase): void {
    if (this.lastPhase === phase) return;
    this.lastPhase = phase;

    const isNight = phase === 'night';
    const isSunset = phase === 'sunset';
    const isDawn = phase === 'dawn';

    // Sky atmosphere
    if (typeof this.map.setSky === 'function') {
      if (isNight) {
        this.map.setSky({
          'sky-color': '#070c17',
          'sky-horizon-blend': 0.55,
          'horizon-color': '#131d33',
          'horizon-fog-blend': 0.7,
          'fog-color': '#0f1728',
          'fog-ground-blend': 0.85,
        });
      } else if (isSunset) {
        this.map.setSky({
          'sky-color': '#5c729c',
          'sky-horizon-blend': 0.55,
          'horizon-color': '#e7a078',
          'horizon-fog-blend': 0.65,
          'fog-color': '#dfbfa9',
          'fog-ground-blend': 0.85,
        });
      } else if (isDawn) {
        this.map.setSky({
          'sky-color': '#93aed1',
          'sky-horizon-blend': 0.55,
          'horizon-color': '#f0cdb8',
          'horizon-fog-blend': 0.6,
          'fog-color': '#e6d8d0',
          'fog-ground-blend': 0.85,
        });
      } else {
        this.map.setSky({
          'sky-color': '#cbd7e6',
          'sky-horizon-blend': 0.5,
          'horizon-color': '#e9edf2',
          'horizon-fog-blend': 0.6,
          'fog-color': '#e4e8ee',
          'fog-ground-blend': 0.85,
        });
      }
    }

    // Basemap layers: midnight slate at night, restored original Positron for daylight/dawn/sunset
    for (const saved of this.savedBase) {
      if (!this.map.getLayer(saved.id)) continue;
      if (!isNight) {
        for (const [k, v] of Object.entries(saved.props)) {
          this.map.setPaintProperty(saved.id, k, v);
        }
        continue;
      }

      if (saved.type === 'background') {
        this.map.setPaintProperty(saved.id, 'background-color', '#0e1524');
      } else if (saved.type === 'fill') {
        if (saved.id.includes('water')) {
          this.map.setPaintProperty(saved.id, 'fill-color', '#080d18');
        } else if (saved.id.includes('park') || saved.id.includes('wood')) {
          this.map.setPaintProperty(saved.id, 'fill-color', '#101c28');
        } else if (saved.id.includes('building')) {
          this.map.setPaintProperty(saved.id, 'fill-color', '#162033');
          if ('fill-outline-color' in saved.props) {
            this.map.setPaintProperty(saved.id, 'fill-outline-color', '#1e2c44');
          }
        } else {
          this.map.setPaintProperty(saved.id, 'fill-color', '#121b2d');
        }
      } else if (saved.type === 'line') {
        if (saved.id.includes('water')) {
          this.map.setPaintProperty(saved.id, 'line-color', '#10203a');
        } else if (saved.id.includes('motorway')) {
          this.map.setPaintProperty(saved.id, 'line-color', '#2d3f5e');
        } else if (saved.id.includes('major')) {
          this.map.setPaintProperty(saved.id, 'line-color', '#23324c');
        } else if (saved.id.includes('railway')) {
          this.map.setPaintProperty(saved.id, 'line-color', '#1f2d45');
        } else {
          this.map.setPaintProperty(saved.id, 'line-color', '#192438');
        }
      } else if (saved.type === 'symbol') {
        this.map.setPaintProperty(saved.id, 'text-color', '#94a7c2');
        if ('text-halo-color' in saved.props) {
          this.map.setPaintProperty(saved.id, 'text-halo-color', '#0c1321');
        }
      }
    }

    // 3D buildings palette
    if (this.map.getLayer('toyama-buildings-3d')) {
      const bldgColors = isNight
        ? ['#192438', '#253552', '#354b73']
        : isSunset
          ? ['#e6d5c8', '#d6bfb0', '#c0a394']
          : isDawn
            ? ['#e2dce6', '#d3d5e3', '#bec6db']
            : ['#dce2ea', '#cfd8e3', '#b8c5d6'];
      this.map.setPaintProperty('toyama-buildings-3d', 'fill-extrusion-color', [
        'interpolate',
        ['linear'],
        ['coalesce', ['get', 'render_height'], 10],
        0,
        bldgColors[0],
        20,
        bldgColors[1],
        50,
        bldgColors[2],
      ]);
      this.map.setPaintProperty('toyama-buildings-3d', 'fill-extrusion-opacity', isNight ? 0.92 : 0.88);
    }

    // Tateyama mountain hillshade tone
    if (this.map.getLayer('tateyama-hillshade')) {
      this.map.setPaintProperty('tateyama-hillshade', 'hillshade-shadow-color', isNight ? '#060a14' : '#4d5d73');
      this.map.setPaintProperty(
        'tateyama-hillshade',
        'hillshade-highlight-color',
        isNight ? '#283958' : isSunset ? '#ffd8bd' : '#ffffff',
      );
      this.map.setPaintProperty('tateyama-hillshade', 'hillshade-exaggeration', isNight ? 0.55 : 0.42);
    }

    // Track casing, bus visibility, and station pins/labels
    if (this.map.getLayer('rail-tracks-casing')) {
      this.map.setPaintProperty('rail-tracks-casing', 'line-color', isNight ? '#0a0f1c' : '#f5f7fa');
    }
    if (this.map.getLayer('bus-routes-line')) {
      this.map.setPaintProperty('bus-routes-line', 'line-opacity', isNight ? 0.45 : 0.32);
    }
    for (const dotId of ['rail-stations-dot', 'tram-stations-dot']) {
      if (!this.map.getLayer(dotId)) continue;
      this.map.setPaintProperty(dotId, 'circle-color', isNight ? '#0f172a' : '#ffffff');
      this.map.setPaintProperty(dotId, 'circle-stroke-color', isNight ? '#e2e8f0' : '#1a1e29');
    }
    for (const labelId of ['rail-stations-label', 'tram-stations-label']) {
      if (!this.map.getLayer(labelId)) continue;
      this.map.setPaintProperty(labelId, 'text-color', isNight ? '#e8eff8' : '#1a1e29');
      this.map.setPaintProperty(labelId, 'text-halo-color', isNight ? '#0a101d' : '#f5f7fa');
    }
  }
}
