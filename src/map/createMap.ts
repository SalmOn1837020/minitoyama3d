import mapboxgl from 'mapbox-gl';
import type { Feature, LineString } from 'geojson';
import { applyMapLighting, toMapboxLightPreset, type LightingPhase } from './lighting';
import type { ActiveVehicle, ToyamaDataset, TransitStation } from '../transit/engine';

export type ViewPresetKey = 'prefecture' | 'city' | 'station' | 'takaoka';

export const VIEW_PRESETS: Record<
  ViewPresetKey,
  { center: [number, number]; zoom: number; pitch: number; bearing: number }
> = {
  // Toyama Prefecture wide view: Takaoka, Toyama City, Uozu, and Tateyama lines
  prefecture: { center: [137.17, 36.71], zoom: 10.7, pitch: 52, bearing: 18 },
  // Toyama City center with 3D buildings, Shinkansen, Ainokaze, trams, and buses
  city: { center: [137.2135, 36.6965], zoom: 13.8, pitch: 58, bearing: 108 },
  // Toyama Station hub close-up
  station: { center: [137.2133, 36.6995], zoom: 15.2, pitch: 56, bearing: 25 },
  // Takaoka Station, Shin-Takaoka Shinkansen, Manyosen tram, Himi & Johana lines
  takaoka: { center: [137.026, 36.758], zoom: 12.6, pitch: 56, bearing: 28 },
};

const TERRAIN_SOURCE_ID = 'toyama-terrain';
const VEHICLE_HITS_SOURCE_ID = 'vehicle-hits';

// Mini Tokyo 3D の昼の色を基準に、照明は Mapbox の時刻プリセットで変化させる。
const BASEMAP_COLORS = {
  colorLand: '#fbfaf9',
  colorWater: '#9ebdff',
  colorGreenspace: '#cce8c9',
  colorBuildings: '#faf5ef',
  colorRoads: '#e4eaf1',
  colorTrunks: '#e4eaf1',
  colorMotorways: '#e4eaf1',
  colorCommercial: '#fff6f0',
  colorEducation: '#f5f1eb',
  colorMedical: '#f6eeee',
  colorIndustrial: '#f0f1f4',
};

export class MapboxAuthorizationError extends Error {
  constructor() {
    super('Mapbox の地図を利用する権限がありません。');
    this.name = 'MapboxAuthorizationError';
  }
}

export interface ToyamaMapHandle {
  map: mapboxgl.Map;
  setBuildings3dEnabled(enabled: boolean): void;
  setMountains3dEnabled(enabled: boolean): void;
  setLighting(phase: LightingPhase): void;
  setLineFilter(visibleLines: Set<string>): void;
  updateHitPoints(vehicles: ActiveVehicle[]): void;
  flyToPreset(key: ViewPresetKey): void;
  flyToPoint(lng: number, lat: number, zoom?: number): void;
}

export interface InitialMapOptions {
  accessToken: string;
  onAuthorizationError: () => void;
  lightingPhase?: LightingPhase;
  view: ViewPresetKey;
  camera?: { lng: number; lat: number; zoom: number; pitch: number; bearing: number };
  buildings3d?: boolean;
  mountains3d?: boolean;
}

export async function createToyamaMap(
  container: HTMLElement,
  dataset: ToyamaDataset,
  options: InitialMapOptions,
  onSelectVehicle: (vehicleId: string) => void,
  onSelectStation: (station: TransitStation) => void,
): Promise<ToyamaMapHandle> {
  const preset = VIEW_PRESETS[options.view];
  const camera = options.camera;
  const phase = options.lightingPhase ?? 'day';
  const buildingsEnabled = options.buildings3d !== false;
  let map: mapboxgl.Map;
  try {
    map = new mapboxgl.Map({
      container,
      accessToken: options.accessToken,
      style: 'mapbox://styles/mapbox/standard',
      config: {
        basemap: {
          ...BASEMAP_COLORS,
          lightPreset: toMapboxLightPreset(phase),
          show3dBuildings: buildingsEnabled,
          show3dLandmarks: buildingsEnabled,
          showTransitLabels: false,
        },
      },
      language: 'ja',
      projection: 'mercator',
      antialias: true,
      center: camera ? [camera.lng, camera.lat] : preset.center,
      zoom: camera?.zoom ?? preset.zoom,
      pitch: camera?.pitch ?? preset.pitch,
      bearing: camera?.bearing ?? preset.bearing,
      maxPitch: 80,
    });
  } catch {
    throw new Error('地図の描画を初期化できませんでした。');
  }

  try {
    await waitForInitialMap(map, options.onAuthorizationError);
    map.addControl(new mapboxgl.NavigationControl({ visualizePitch: true }), 'top-right');
    attachMiddleDragOrbit(map);
    setTerrainEnabled(map, options.mountains3d !== false);
    // Separate rail/tram tracks, bus corridors, and airport flight paths
    const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
    const railTramFeatures: Feature<LineString>[] = [];
    const busFeatures: Feature<LineString>[] = [];
    const flightFeatures: Feature<LineString>[] = [];

    for (const [lineCode, polylines] of Object.entries(dataset.lineTracks)) {
      const meta = lineByCode.get(lineCode);
      if (!meta) continue;
      const weight = meta.vehicleType === 'shinkansen' ? 1.5 : meta.vehicleType === 'rail' ? 1.15 : 0.9;
      for (const coords of polylines) {
        const feature: Feature<LineString> = {
          type: 'Feature',
          properties: { line: lineCode, color: meta.color, weight },
          geometry: { type: 'LineString', coordinates: coords },
        };
        if (meta.vehicleType === 'flight') flightFeatures.push(feature);
        else if (meta.vehicleType === 'bus') busFeatures.push(feature);
        else railTramFeatures.push(feature);
      }
    }

    map.addSource('flight-routes', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: flightFeatures },
    });

    map.addLayer({
      id: 'flight-routes-line',
      type: 'line',
      slot: 'middle',
      source: 'flight-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.4, 14, 2.4],
        'line-dasharray': [4, 4],
        'line-opacity': 0.55,
      },
    });

    map.addSource('bus-routes', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: busFeatures },
    });

    map.addLayer({
      id: 'bus-routes-line',
      type: 'line',
      slot: 'middle',
      source: 'bus-routes',
      minzoom: 11.8,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.0, 15, 2.2],
        'line-opacity': 0.32,
      },
    });

    map.addSource('rail-tracks', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: railTramFeatures },
    });

    map.addLayer({
      id: 'rail-tracks-casing',
      type: 'line',
      slot: 'middle',
      source: 'rail-tracks',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': '#f5f7fa',
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          9,
          ['*', ['get', 'weight'], 3.5],
          14,
          ['*', ['get', 'weight'], 7.5],
        ],
        'line-opacity': 0.92,
      },
    });

    map.addLayer({
      id: 'rail-tracks-line',
      type: 'line',
      slot: 'middle',
      source: 'rail-tracks',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': ['get', 'color'],
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          9,
          ['*', ['get', 'weight'], 2.0],
          14,
          ['*', ['get', 'weight'], 4.4],
        ],
        'line-opacity': 0.94,
      },
    });

    // Stations: rail stations visible at wide zooms, tram stops visible closer in
    map.addSource('transit-stations', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: dataset.stations.map((s) => ({
          type: 'Feature',
          properties: { name: s.name, kind: s.kind },
          geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
        })),
      },
    });

    map.addLayer({
      id: 'rail-stations-dot',
      type: 'circle',
      slot: 'top',
      source: 'transit-stations',
      filter: ['==', ['get', 'kind'], 'rail'],
      minzoom: 9.8,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3.0, 14, 5.2],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 2.2,
      },
    });

    map.addLayer({
      id: 'rail-stations-label',
      type: 'symbol',
      slot: 'top',
      source: 'transit-stations',
      filter: ['==', ['get', 'kind'], 'rail'],
      minzoom: 10.6,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10.5, 14, 12.5],
        'text-offset': [0, 1.15],
        'text-anchor': 'top',
        'text-allow-overlap': false,
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#1a1e29',
        'text-halo-color': '#f5f7fa',
        'text-halo-width': 2.0,
      },
    });

    map.addLayer({
      id: 'tram-stations-dot',
      type: 'circle',
      slot: 'top',
      source: 'transit-stations',
      filter: ['==', ['get', 'kind'], 'tram'],
      minzoom: 12.4,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 2.5, 15, 4.2],
        'circle-color': '#f5f7fa',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1.8,
      },
    });

    map.addLayer({
      id: 'tram-stations-label',
      type: 'symbol',
      slot: 'top',
      source: 'transit-stations',
      filter: ['==', ['get', 'kind'], 'tram'],
      minzoom: 13.6,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': 11,
        'text-offset': [0, 1.15],
        'text-anchor': 'top',
        'text-allow-overlap': false,
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#1a1e29',
        'text-halo-color': '#f5f7fa',
        'text-halo-width': 1.8,
      },
    });

    // Invisible hit targets synced with 3D vehicles
    map.addSource(VEHICLE_HITS_SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addLayer({
      id: 'vehicle-hits-layer',
      type: 'circle',
      source: VEHICLE_HITS_SOURCE_ID,
      paint: {
        'circle-radius': 20,
        'circle-opacity': 0,
      },
    });

    const selectionLayers = [
      'vehicle-hits-layer', 'rail-stations-dot', 'rail-stations-label', 'tram-stations-dot', 'tram-stations-label',
    ];
    map.on('mouseenter', selectionLayers, () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', selectionLayers, () => {
      map.getCanvas().style.cursor = '';
    });
    map.on('click', selectionLayers, ({ features }) => {
      // 駅のラベル・点と車両が重なる場所でも、1 回のクリックにつき 1 件だけ選択する。
      const vehicle = features?.find((feature) => feature.layer?.id === 'vehicle-hits-layer');
      if (typeof vehicle?.properties?.id === 'string') {
        onSelectVehicle(vehicle.properties.id);
        return;
      }
      const station = features?.[0];
      const name: unknown = station?.properties?.name;
      const kind: unknown = station?.properties?.kind;
      if (station?.geometry.type === 'Point' && typeof name === 'string' && (kind === 'rail' || kind === 'tram')) {
        const [lng, lat] = station.geometry.coordinates;
        onSelectStation({ name, lng, lat, kind });
      }
    });

    let currentPhase = phase;
    applyMapLighting(map, phase);
    return {
      map,
      setBuildings3dEnabled(enabled) {
        map.setConfigProperty('basemap', 'show3dBuildings', enabled);
        map.setConfigProperty('basemap', 'show3dLandmarks', enabled);
      },
      setMountains3dEnabled(enabled) {
        setTerrainEnabled(map, enabled);
      },
      setLighting(nextPhase) {
        if (currentPhase === nextPhase) return;
        currentPhase = nextPhase;
        map.setConfigProperty('basemap', 'lightPreset', toMapboxLightPreset(nextPhase));
        applyMapLighting(map, nextPhase);
      },
      setLineFilter(visibleLines: Set<string>) {
        const expr: mapboxgl.FilterSpecification = ['in', ['get', 'line'], ['literal', [...visibleLines]]];
        map.setFilter('rail-tracks-casing', expr);
        map.setFilter('rail-tracks-line', expr);
        map.setFilter('bus-routes-line', expr);
        map.setFilter('flight-routes-line', expr);
      },
      updateHitPoints(vehicles: ActiveVehicle[]) {
        const src = map.getSource<mapboxgl.GeoJSONSource>(VEHICLE_HITS_SOURCE_ID);
        if (!src) return;
        src.setData({
          type: 'FeatureCollection',
          features: vehicles.map((v) => ({
            type: 'Feature',
            properties: { id: v.id },
            geometry: { type: 'Point', coordinates: [v.lng, v.lat] },
          })),
        });
      },
      flyToPreset(key: ViewPresetKey) {
        const p = VIEW_PRESETS[key];
        map.flyTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, duration: 900 });
      },
      flyToPoint(lng: number, lat: number, zoom = 14.8) {
        map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), zoom), duration: 800 });
      },
    };
  } catch (error) {
    map.remove();
    if (error instanceof MapboxAuthorizationError) throw error;
    throw new Error('地図を読み込めませんでした。');
  }
}

function waitForInitialMap(map: mapboxgl.Map, onAuthorizationError: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let loading = true;
    let styleLoaded = false;
    let warned = false;
    map.once('style.load', () => { styleLoaded = true; });
    map.once('load', () => {
      loading = false;
      resolve();
    });
    map.on('error', (event) => {
      const { error } = event;
      // セッション認証が後から取り消された場合、SDK は HTTP ステータスを付けずに通知する。
      if (('status' in error && (error.status === 401 || error.status === 403))
          || error.message.startsWith('A valid Mapbox access token is required to use Mapbox GL JS.')) {
        if (loading) reject(new MapboxAuthorizationError());
        else onAuthorizationError();
        return;
      }
      if (loading && !styleLoaded && !('tile' in event) && !('sourceId' in event)) {
        reject(new Error('地図スタイルを読み込めませんでした。'));
        return;
      }
      // SDK のエラーにはトークン付き URL が入るため、個別のタイル失敗は固定文で通知する。
      if (!warned) {
        warned = true;
        console.warn('一部の地図データを読み込めませんでした。');
      }
    });
  });
}

function setTerrainEnabled(map: mapboxgl.Map, enabled: boolean): void {
  if (enabled && !map.getSource(TERRAIN_SOURCE_ID)) {
    map.addSource(TERRAIN_SOURCE_ID, {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    });
  }
  map.setTerrain(enabled ? { source: TERRAIN_SOURCE_ID, exaggeration: 1 } : null);
}

// Google Earth-style middle-mouse-button drag to orbit (bearing) and tilt (pitch)
function attachMiddleDragOrbit(map: mapboxgl.Map): void {
  const target = map.getCanvasContainer();
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startBearing = 0;
  let startPitch = 0;

  const onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    map.stop();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startBearing = map.getBearing();
    startPitch = map.getPitch();
    map.getCanvas().style.cursor = 'grabbing';
  };

  const onMouseMove = (e: MouseEvent): void => {
    if (!dragging) return;
    e.preventDefault();
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const maxPitch = map.getMaxPitch();
    const bearing = startBearing + dx * 0.35;
    const pitch = Math.max(0, Math.min(maxPitch, startPitch - dy * 0.25));
    map.jumpTo({ bearing, pitch });
  };

  const stopDrag = (): void => {
    if (!dragging) return;
    dragging = false;
    map.getCanvas().style.cursor = '';
  };

  const onAuxClick = (e: MouseEvent): void => {
    if (e.button === 1) e.preventDefault();
  };

  target.addEventListener('mousedown', onMouseDown, { capture: true });
  target.addEventListener('auxclick', onAuxClick, { capture: true });
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopDrag);
  window.addEventListener('blur', stopDrag);

  map.on('remove', () => {
    target.removeEventListener('mousedown', onMouseDown, { capture: true });
    target.removeEventListener('auxclick', onAuxClick, { capture: true });
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', stopDrag);
    window.removeEventListener('blur', stopDrag);
  });
}
