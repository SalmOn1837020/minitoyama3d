import maplibregl from 'maplibre-gl';
import { registerFlatPlainDemProtocol } from './flatPlainDem';
import { MapLightingController, type LightingPhase } from './lighting';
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

const BUILDINGS_3D_LAYER_ID = 'toyama-buildings-3d';
const TATEYAMA_DEM_SOURCE_ID = 'tateyama-flat-plain-dem';
const TATEYAMA_HILLSHADE_LAYER_ID = 'tateyama-hillshade';
const VEHICLE_HITS_SOURCE_ID = 'vehicle-hits';

export interface ToyamaMapHandle {
  map: maplibregl.Map;
  setBuildings3dEnabled(enabled: boolean): void;
  setMountains3dEnabled(enabled: boolean): void;
  setLighting(phase: LightingPhase): void;
  setLineFilter(visibleLines: Set<string>): void;
  updateHitPoints(vehicles: ActiveVehicle[]): void;
  flyToPreset(key: ViewPresetKey): void;
  flyToPoint(lng: number, lat: number, zoom?: number): void;
}

export interface InitialMapOptions {
  view: ViewPresetKey;
  camera?: { lng: number; lat: number; zoom: number; pitch: number; bearing: number };
  buildings3d?: boolean;
  mountains3d?: boolean;
}

export function createToyamaMap(
  container: HTMLElement,
  dataset: ToyamaDataset,
  options: InitialMapOptions,
  onSelectVehicle: (vehicleId: string) => void,
  onSelectStation: (station: TransitStation) => void,
  onEmptyMapClick?: () => void,
): Promise<ToyamaMapHandle> {
  registerFlatPlainDemProtocol();
  const preset = VIEW_PRESETS[options.view];
  const initCenter: [number, number] = options.camera
    ? [options.camera.lng, options.camera.lat]
    : preset.center;
  const initZoom = options.camera?.zoom ?? preset.zoom;
  const initPitch = options.camera?.pitch ?? preset.pitch;
  const initBearing = options.camera?.bearing ?? preset.bearing;

  const map = new maplibregl.Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: initCenter,
    zoom: initZoom,
    pitch: initPitch,
    bearing: initBearing,
    maxPitch: 80,
    attributionControl: false,
  });

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  attachMiddleDragOrbit(map);

  return new Promise((resolve) => {
    map.on('load', () => {
      // Flat-plain DEM: plains (<= 180m) stay strictly 0m flat, while Tateyama Alps rise in 3D on the skyline
      map.addSource(TATEYAMA_DEM_SOURCE_ID, {
        type: 'raster-dem',
        tiles: ['flat-plain-dem://{z}/{x}/{y}'],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 12,
      });

      if (options.mountains3d !== false) {
        map.setTerrain({ source: TATEYAMA_DEM_SOURCE_ID, exaggeration: 1.55 });
      }

      const firstSymbolId = map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;

      // Hillshade on the clamped DEM shades ONLY mountain ridges above 180m (plain stays completely clean)
      map.addLayer(
        {
          id: TATEYAMA_HILLSHADE_LAYER_ID,
          type: 'hillshade',
          source: TATEYAMA_DEM_SOURCE_ID,
          layout: {
            visibility: options.mountains3d === false ? 'none' : 'visible',
          },
          paint: {
            'hillshade-exaggeration': 0.42,
            'hillshade-shadow-color': '#4d5d73',
            'hillshade-highlight-color': '#ffffff',
            'hillshade-accent-color': '#64748b',
          },
        },
        firstSymbolId,
      );

      if (typeof map.setSky === 'function') {
        map.setSky({
          'sky-color': '#cbd7e6',
          'sky-horizon-blend': 0.5,
          'horizon-color': '#e9edf2',
          'horizon-fog-blend': 0.6,
          'fog-color': '#e4e8ee',
          'fog-ground-blend': 0.85,
        });
      }

      // 3D buildings extruded from OpenFreeMap OpenMapTiles building footprints
      if (map.getSource('openmaptiles')) {
        map.addLayer(
          {
            id: BUILDINGS_3D_LAYER_ID,
            type: 'fill-extrusion',
            source: 'openmaptiles',
            'source-layer': 'building',
            minzoom: 12.5,
            filter: ['!', ['has', 'hide_3d']],
            layout: {
              visibility: options.buildings3d === false ? 'none' : 'visible',
            },
            paint: {
              'fill-extrusion-color': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], 10],
                0,
                '#dce2ea',
                20,
                '#cfd8e3',
                50,
                '#b8c5d6',
              ],
              'fill-extrusion-height': [
                'interpolate',
                ['linear'],
                ['zoom'],
                12.5,
                0,
                13.0,
                ['coalesce', ['get', 'render_height'], 10],
              ],
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-opacity': 0.88,
              'fill-extrusion-vertical-gradient': true,
            },
          },
          firstSymbolId,
        );
      }

      // Separate rail/tram tracks, bus corridors, and airport flight paths
      const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
      const railTramFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      const busFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      const flightFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];

      for (const [lineCode, polylines] of Object.entries(dataset.lineTracks)) {
        const meta = lineByCode.get(lineCode);
        if (!meta) continue;
        const weight = meta.vehicleType === 'shinkansen' ? 1.5 : meta.vehicleType === 'rail' ? 1.15 : 0.9;
        for (const coords of polylines) {
          const feature: GeoJSON.Feature<GeoJSON.LineString> = {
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
        source: 'flight-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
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
        source: 'bus-routes',
        minzoom: 11.8,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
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
        source: 'rail-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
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
        source: 'rail-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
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
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'rail'],
        minzoom: 9.8,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3.0, 14, 5.2],
          'circle-color': '#ffffff',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 2.2,
        },
      });

      map.addLayer({
        id: 'rail-stations-label',
        type: 'symbol',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'rail'],
        minzoom: 10.6,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10.5, 14, 12.5],
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#1a1e29',
          'text-halo-color': '#f5f7fa',
          'text-halo-width': 2.0,
        },
      });

      map.addLayer({
        id: 'tram-stations-dot',
        type: 'circle',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'tram'],
        minzoom: 12.4,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 2.5, 15, 4.2],
          'circle-color': '#f5f7fa',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 1.8,
        },
      });

      map.addLayer({
        id: 'tram-stations-label',
        type: 'symbol',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'tram'],
        minzoom: 13.6,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#1a1e29',
          'text-halo-color': '#f5f7fa',
          'text-halo-width': 1.8,
        },
      });

      // Invisible expanded hit targets for stations so touch taps succeed reliably
      map.addLayer({
        id: 'rail-stations-hit',
        type: 'circle',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'rail'],
        minzoom: 9.8,
        paint: {
          'circle-radius': 20,
          'circle-opacity': 0,
        },
      });

      map.addLayer({
        id: 'tram-stations-hit',
        type: 'circle',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'tram'],
        minzoom: 12.4,
        paint: {
          'circle-radius': 18,
          'circle-opacity': 0,
        },
      });

      // Invisible hit targets synced with 3D vehicles (48px touch diameter)
      map.addSource(VEHICLE_HITS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'vehicle-hits-layer',
        type: 'circle',
        source: VEHICLE_HITS_SOURCE_ID,
        paint: {
          'circle-radius': 24,
          'circle-opacity': 0,
        },
      });

      map.on('mouseenter', 'vehicle-hits-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'vehicle-hits-layer', () => {
        map.getCanvas().style.cursor = '';
      });
      map.on('click', 'vehicle-hits-layer', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === 'string') onSelectVehicle(id);
      });

      const stationLayers = [
        'rail-stations-hit',
        'tram-stations-hit',
        'rail-stations-dot',
        'rail-stations-label',
        'tram-stations-dot',
        'tram-stations-label',
      ];
      for (const layerId of stationLayers) {
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      map.on('click', (e) => {
        const vehicleHits = map.queryRenderedFeatures(e.point, { layers: ['vehicle-hits-layer'] });
        if (vehicleHits.length > 0) return;
        const stationHits = map.queryRenderedFeatures(e.point, { layers: stationLayers });
        if (stationHits.length > 0) {
          const feat = stationHits[0];
          const name = feat?.properties?.name;
          const kind = feat?.properties?.kind;
          if (typeof name === 'string' && feat?.geometry.type === 'Point') {
            const [lng, lat] = feat.geometry.coordinates as [number, number];
            onSelectStation({ name, lng, lat, kind: kind === 'tram' ? 'tram' : 'rail' });
            return;
          }
        }
        onEmptyMapClick?.();
      });

      const lighting = new MapLightingController(map);

      const handle: ToyamaMapHandle = {
        map,
        setBuildings3dEnabled(enabled: boolean) {
          if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
            map.setLayoutProperty(BUILDINGS_3D_LAYER_ID, 'visibility', enabled ? 'visible' : 'none');
          }
        },
        setMountains3dEnabled(enabled: boolean) {
          map.setTerrain(enabled ? { source: TATEYAMA_DEM_SOURCE_ID, exaggeration: 1.55 } : null);
          if (map.getLayer(TATEYAMA_HILLSHADE_LAYER_ID)) {
            map.setLayoutProperty(TATEYAMA_HILLSHADE_LAYER_ID, 'visibility', enabled ? 'visible' : 'none');
          }
        },
        setLighting(phase: LightingPhase) {
          lighting.apply(phase);
        },
        setLineFilter(visibleLines: Set<string>) {
          const expr: maplibregl.FilterSpecification = ['in', ['get', 'line'], ['literal', [...visibleLines]]];
          map.setFilter('rail-tracks-casing', expr);
          map.setFilter('rail-tracks-line', expr);
          map.setFilter('bus-routes-line', expr);
          map.setFilter('flight-routes-line', expr);
        },
        updateHitPoints(vehicles: ActiveVehicle[]) {
          const src = map.getSource(VEHICLE_HITS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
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

      resolve(handle);
    });
  });
}

// Google Earth-style middle-mouse-button drag to orbit (bearing) and tilt (pitch)
function attachMiddleDragOrbit(map: maplibregl.Map): void {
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
