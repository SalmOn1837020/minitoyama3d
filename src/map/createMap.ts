import maplibregl from 'maplibre-gl';
import type { ActiveTram, TramDataset } from '../transit/engine';

export type ViewPresetKey = 'tateyama' | 'station' | 'iwase';

export const VIEW_PRESETS: Record<
  ViewPresetKey,
  { center: [number, number]; zoom: number; pitch: number; bearing: number }
> = {
  // Toyama City center overview with 3D buildings and tram network
  tateyama: { center: [137.2135, 36.6965], zoom: 14.0, pitch: 58, bearing: 108 },
  // Focused close-up on Toyama Station north-south tram hub and downtown buildings
  station: { center: [137.2133, 36.6995], zoom: 15.4, pitch: 56, bearing: 25 },
  // Toyama Port Line stretching north toward Iwasehama
  iwase: { center: [137.2245, 36.734], zoom: 13.8, pitch: 55, bearing: 14 },
};

const BUILDINGS_3D_LAYER_ID = 'toyama-buildings-3d';
const TRAM_HITS_SOURCE_ID = 'tram-hits';

export interface ToyamaMapHandle {
  map: maplibregl.Map;
  setBuildings3dEnabled(enabled: boolean): void;
  setLineFilter(visibleLines: Set<string>): void;
  updateHitPoints(trams: ActiveTram[]): void;
  flyToPreset(key: ViewPresetKey): void;
}

export function createToyamaMap(
  container: HTMLElement,
  dataset: TramDataset,
  initialView: ViewPresetKey,
  onSelectTram: (tramId: string) => void,
): Promise<ToyamaMapHandle> {
  const preset = VIEW_PRESETS[initialView];

  const map = new maplibregl.Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: preset.center,
    zoom: preset.zoom,
    pitch: preset.pitch,
    bearing: preset.bearing,
    maxPitch: 80,
    attributionControl: false,
  });

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  attachMiddleDragOrbit(map);

  return new Promise((resolve) => {
    map.on('load', () => {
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

      // 3D buildings extruded from OpenFreeMap OpenMapTiles building footprints (flat plain, crisp 3D skyline)
      if (map.getSource('openmaptiles')) {
        const firstSymbolId = map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;
        map.addLayer(
          {
            id: BUILDINGS_3D_LAYER_ID,
            type: 'fill-extrusion',
            source: 'openmaptiles',
            'source-layer': 'building',
            minzoom: 12.5,
            filter: ['!', ['has', 'hide_3d']],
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

      // Build GeoJSON for all 6 Toyama Chitetsu tram lines
      const lineColorByCode = new Map(dataset.lines.map((l) => [l.code, l.color]));
      const trackFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      for (const [lineCode, shapeIds] of Object.entries(dataset.lineShapes)) {
        const color = lineColorByCode.get(lineCode) ?? '#1b66c9';
        // Draw primary shapes per line
        for (const sid of shapeIds.slice(0, 2)) {
          const shape = dataset.shapes[sid];
          if (!shape) continue;
          trackFeatures.push({
            type: 'Feature',
            properties: { line: lineCode, color },
            geometry: { type: 'LineString', coordinates: shape.coords },
          });
        }
      }

      map.addSource('tram-tracks', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: trackFeatures },
      });

      map.addLayer({
        id: 'tram-tracks-casing',
        type: 'line',
        source: 'tram-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#f5f7fa',
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 8],
          'line-opacity': 0.9,
        },
      });

      map.addLayer({
        id: 'tram-tracks-line',
        type: 'line',
        source: 'tram-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 15, 4.5],
          'line-opacity': 0.92,
        },
      });

      // Stations layer
      map.addSource('tram-stations', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: dataset.stations.map((s) => ({
            type: 'Feature',
            properties: { name: s.name },
            geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
          })),
        },
      });

      map.addLayer({
        id: 'tram-stations-dot',
        type: 'circle',
        source: 'tram-stations',
        minzoom: 12,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 15, 4.5],
          'circle-color': '#f5f7fa',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 2,
        },
      });

      map.addLayer({
        id: 'tram-stations-label',
        type: 'symbol',
        source: 'tram-stations',
        minzoom: 13.4,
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

      // Invisible interactive hit-targets synced with 3D trams for reliable clicking on 3D terrain
      map.addSource(TRAM_HITS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'tram-hits-layer',
        type: 'circle',
        source: TRAM_HITS_SOURCE_ID,
        paint: {
          'circle-radius': 18,
          'circle-opacity': 0,
        },
      });

      map.on('mouseenter', 'tram-hits-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'tram-hits-layer', () => {
        map.getCanvas().style.cursor = '';
      });
      map.on('click', 'tram-hits-layer', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === 'string') onSelectTram(id);
      });

      const handle: ToyamaMapHandle = {
        map,
        setBuildings3dEnabled(enabled: boolean) {
          if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
            map.setLayoutProperty(BUILDINGS_3D_LAYER_ID, 'visibility', enabled ? 'visible' : 'none');
          }
        },
        setLineFilter(visibleLines: Set<string>) {
          const expr: maplibregl.FilterSpecification = ['in', ['get', 'line'], ['literal', [...visibleLines]]];
          map.setFilter('tram-tracks-casing', expr);
          map.setFilter('tram-tracks-line', expr);
        },
        updateHitPoints(trams: ActiveTram[]) {
          const src = map.getSource(TRAM_HITS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
          if (!src) return;
          src.setData({
            type: 'FeatureCollection',
            features: trams.map((t) => ({
              type: 'Feature',
              properties: { id: t.id },
              geometry: { type: 'Point', coordinates: [t.lng, t.lat] },
            })),
          });
        },
        flyToPreset(key: ViewPresetKey) {
          const p = VIEW_PRESETS[key];
          map.flyTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, duration: 900 });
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

