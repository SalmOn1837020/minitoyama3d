import mapboxgl from 'mapbox-gl';
import type { Feature, LineString } from 'geojson';
import { addRailDiagramSources } from './railDiagramLayers';
import type { Coordinate, RailDiagram } from './railDiagram';
import { applyMapLighting, getBasemapConfig, type LightingPhase } from './lighting';
import type { ToyamaDataset, TransitStation } from '../transit/engine';
import type { WifiSpot } from '../transit/wifiSpots';

import { VIEW_PRESETS, type MapDimension, type ViewPresetKey } from './viewPresets.ts';
import type { BaseToyamaMapHandle, ChaseStopMarker, SelectedRouteOverlay } from './mapTypes.ts';
export { VIEW_PRESETS, type MapDimension, type ViewPresetKey, type ChaseStopMarker, type SelectedRouteOverlay };

const TERRAIN_SOURCE_ID = 'toyama-terrain';
const STATION_HIT_RADIUS = { rail: 20, tram: 18, bus: 14 } as const;
const WIFI_HIT_RADIUS = 16;

export class MapboxAuthorizationError extends Error {
  constructor() {
    super('Mapbox の地図を利用する権限がありません。');
    this.name = 'MapboxAuthorizationError';
  }
}

export type MapDimensionAlias = MapDimension;

export interface ToyamaMap3DHandle extends BaseToyamaMapHandle {
  readonly dimension: '3d';
  map: mapboxgl.Map;
}

export type ToyamaMapHandle = ToyamaMap3DHandle;

export interface InitialMapOptions {
  accessToken: string;
  onAuthorizationError: () => void;
  lightingPhase?: LightingPhase;
  view: ViewPresetKey;
  camera?: { lng: number; lat: number; zoom: number; pitch: number; bearing: number };
  buildings3d?: boolean;
  mountains3d?: boolean;
  signalsEnabled?: boolean;
  trafficEnabled?: boolean;
  visibleLines?: Set<string>;
  busStops?: TransitStation[];
  wifiSpots?: WifiSpot[];
  wifiEnabled?: boolean;
}

export async function createToyamaMap(
  container: HTMLElement,
  dataset: ToyamaDataset,
  options: InitialMapOptions,
  vehicleAt: (point: mapboxgl.Point) => string | null,
  onSelectVehicle: (vehicleId: string) => void,
  onSelectStation: (station: TransitStation) => void,
  onEmptyMapClick?: () => void,
  onSelectWifi?: (spot: WifiSpot) => void,
): Promise<ToyamaMapHandle> {
  const preset = VIEW_PRESETS[options.view];
  const camera = options.camera;
  const phase = options.lightingPhase ?? 'day';
  let buildingsEnabled = options.buildings3d !== false;
  let map: mapboxgl.Map;
  try {
    map = new mapboxgl.Map({
      container,
      accessToken: options.accessToken,
      style: 'mapbox://styles/mapbox/standard',
      config: { basemap: getBasemapConfig(phase, buildingsEnabled) },
      language: 'ja',
      projection: 'mercator',
      antialias: true,
      center: camera ? [camera.lng, camera.lat] : preset.center,
      zoom: camera?.zoom ?? preset.zoom,
      pitch: camera?.pitch ?? preset.pitch,
      bearing: camera?.bearing ?? preset.bearing,
      maxPitch: 85,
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
    const busFeatures: Feature<LineString>[] = [];
    const flightFeatures: Feature<LineString>[] = [];

    for (const [lineCode, polylines] of Object.entries(dataset.lineTracks)) {
      const meta = lineByCode.get(lineCode);
      if (!meta || (meta.vehicleType !== 'flight' && meta.vehicleType !== 'bus')) continue;
      for (const coords of polylines) {
        const feature: Feature<LineString> = {
          type: 'Feature',
          properties: { line: lineCode, color: meta.color },
          geometry: { type: 'LineString', coordinates: coords },
        };
        if (meta.vehicleType === 'flight') flightFeatures.push(feature);
        else busFeatures.push(feature);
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

    const { diagram, stationPosition, setVisibleLines } = addRailDiagramSources(map, dataset);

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

    // OSM traffic signals & railway level crossings along tram, Manyosen, and bus corridors
    map.addSource('traffic-signals', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          ...(dataset.signals ?? []).map((sig) => ({
            type: 'Feature' as const,
            properties: { id: sig.id, kind: sig.kind, name: sig.name ?? '' },
            geometry: { type: 'Point' as const, coordinates: [sig.lng, sig.lat] },
          })),
          ...(dataset.crossings ?? []).map((crs) => ({
            type: 'Feature' as const,
            properties: { id: crs.id, kind: 'crossing', name: crs.name ?? '' },
            geometry: { type: 'Point' as const, coordinates: [crs.lng, crs.lat] },
          })),
        ],
      },
    });

    map.addLayer({
      id: 'tram-signals-dot',
      type: 'circle',
      slot: 'top',
      source: 'traffic-signals',
      filter: ['==', ['get', 'kind'], 'tram'],
      minzoom: 13.0,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.2, 16, 4.2],
        'circle-color': '#16a34a',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1.2,
      },
    });

    map.addLayer({
      id: 'bus-signals-dot',
      type: 'circle',
      slot: 'top',
      source: 'traffic-signals',
      filter: ['==', ['get', 'kind'], 'bus'],
      minzoom: 14.0,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2.0, 16, 3.6],
        'circle-color': '#16a34a',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1.0,
        'circle-opacity': 0.85,
      },
    });

    const emptySignalFilter: mapboxgl.FilterSpecification = ['in', ['get', 'id'], ['literal', []]];

    map.addLayer({
      id: 'traffic-signals-waiting-halo',
      type: 'circle',
      slot: 'top',
      source: 'traffic-signals',
      filter: emptySignalFilter,
      minzoom: 11.5,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 9, 16, 15],
        'circle-color': '#ef4444',
        'circle-opacity': 0.34,
      },
    });

    map.addLayer({
      id: 'traffic-signals-waiting-dot',
      type: 'circle',
      slot: 'top',
      source: 'traffic-signals',
      filter: emptySignalFilter,
      minzoom: 11.5,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4.0, 16, 6.2],
        'circle-color': '#ef4444',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.8,
      },
    });

    map.addLayer({
      id: 'level-crossings-dot',
      type: 'circle',
      slot: 'top',
      source: 'traffic-signals',
      filter: ['==', ['get', 'kind'], 'crossing'],
      minzoom: 12.5,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 2.4, 16, 4.4],
        'circle-color': '#f59e0b',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1.4,
      },
    });

    // Clip out Mapbox Standard 3D buildings inside loaded PLATEAU (Takaoka/Imizu) footprints to avoid Z-fighting
    map.addSource('plateau-building-clip', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addLayer({
      id: 'plateau-building-clip-layer',
      type: 'clip',
      source: 'plateau-building-clip',
      minzoom: 12.5,
      layout: {
        'clip-layer-types': ['model'],
      },
    });

    const signalLayerIds = [
      'tram-signals-dot',
      'bus-signals-dot',
      'level-crossings-dot',
      'traffic-signals-waiting-halo',
      'traffic-signals-waiting-dot',
    ];
    let lastWaitingKey = '';

    // Stations: rail stations visible at wide zooms, tram stops visible closer in
    map.addLayer({
      id: 'rail-stations-dot',
      type: 'circle',
      slot: 'top',
      source: 'transit-stations',
      filter: ['==', ['get', 'kind'], 'rail'],
      minzoom: 9.8,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 1.8, 14, 3.4],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1.25,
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
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 1.4, 15, 2.6],
        'circle-color': '#f5f7fa',
        'circle-stroke-color': '#1a1e29',
        'circle-stroke-width': 1,
      },
    });

    map.addLayer({
      id: 'rail-stations-label',
      type: 'symbol',
      slot: 'top',
      source: 'transit-stations',
      minzoom: 9.8,
      filter: ['step', ['zoom'], ['==', ['get', 'major'], true], 13, ['==', ['get', 'label'], true]],
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 15, 11.5],
        'text-anchor': 'top',
        'text-offset': [0, 0.65],
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#55616b',
        'text-halo-color': '#f7f8f9',
        'text-halo-width': 1,
      },
    });

    // Window-View high-visibility labels for ALL nearby rail stations and tram stops (hidden outside chase mode)
    map.addLayer({
      id: 'chase-all-stations-label',
      type: 'symbol',
      slot: 'top',
      source: 'transit-stations',
      minzoom: 12.5,
      layout: {
        visibility: 'none',
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 12, 17, 14.5],
        'text-anchor': 'bottom',
        'text-offset': [0, -1.1],
        'text-padding': 4,
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#161a26',
        'text-halo-color': '#ffffff',
        'text-halo-width': 2.4,
      },
    });

    // Window-View upcoming stops for the boarded vehicle (works for rail, tram, AND bus stops)
    map.addSource('chase-upcoming-stops', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    // Selected vehicle route highlight (visible in both normal and chase views)
    map.addSource('selected-route', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addLayer({
      id: 'selected-route-casing',
      type: 'line',
      slot: 'top',
      source: 'selected-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': '#ffffff',
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 6.5, 14, 10.5],
        'line-opacity': 0.9,
      },
    });

    map.addLayer({
      id: 'selected-route-line',
      type: 'line',
      slot: 'top',
      source: 'selected-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4.0, 14, 6.5],
        'line-opacity': 0.98,
      },
    });

    map.addSource('selected-stops', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addLayer({
      id: 'selected-stops-dot',
      type: 'circle',
      slot: 'top',
      source: 'selected-stops',
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['case', ['==', ['get', 'isNext'], true], 6.5, 4.5],
        'circle-color': ['case', ['==', ['get', 'isNext'], true], '#2563eb', '#f59e0b'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.0,
      },
    });

    map.addLayer({
      id: 'selected-stops-label',
      type: 'symbol',
      slot: 'top',
      source: 'selected-stops',
      minzoom: 11.2,
      layout: {
        'text-field': [
          'case',
          ['==', ['get', 'isNext'], true],
          ['concat', '▶ ', ['get', 'name'], ' ', ['get', 'eta']],
          ['get', 'name'],
        ],
        'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'],
        'text-size': ['case', ['==', ['get', 'isNext'], true], 12.5, 11],
        'text-anchor': 'bottom',
        'text-offset': [0, -0.9],
        'text-allow-overlap': true,
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#161a26',
        'text-halo-color': '#ffffff',
        'text-halo-width': 2.2,
      },
    });

    // Bus stops layer (derived from GTFS trips/shapes; stays on real road coords)
    const busStops = options.busStops ?? [];
    map.addSource('transit-bus-stops', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: busStops.map((stop, id) => ({
          type: 'Feature' as const,
          id,
          properties: { name: stop.name, lines: stop.lines ?? [] },
          geometry: { type: 'Point' as const, coordinates: [stop.lng, stop.lat] },
        })),
      },
    });

    map.addLayer({
      id: 'bus-stops-dot',
      type: 'circle',
      slot: 'top',
      source: 'transit-bus-stops',
      minzoom: 13.8,
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.8, 2.2, 16, 4.0],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#475569',
        'circle-stroke-width': 1.4,
      },
    });

    map.addLayer({
      id: 'bus-stops-label',
      type: 'symbol',
      slot: 'top',
      source: 'transit-bus-stops',
      minzoom: 15.2,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': 10.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.55],
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#475569',
        'text-halo-color': '#f7f8f9',
        'text-halo-width': 1.2,
      },
    });

    map.addLayer({
      id: 'chase-upcoming-dot',
      type: 'circle',
      slot: 'top',
      source: 'chase-upcoming-stops',
      layout: { visibility: 'none' },
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['case', ['==', ['get', 'isNext'], true], 7.5, 5.0],
        'circle-color': ['case', ['==', ['get', 'isNext'], true], '#2563eb', '#f59e0b'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.2,
      },
    });

    map.addLayer({
      id: 'chase-upcoming-label',
      type: 'symbol',
      slot: 'top',
      source: 'chase-upcoming-stops',
      layout: {
        visibility: 'none',
        'text-field': [
          'case',
          ['==', ['get', 'isNext'], true],
          ['concat', '▶ ', ['get', 'name'], ' ', ['get', 'eta']],
          ['get', 'name'],
        ],
        'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'],
        'text-size': ['case', ['==', ['get', 'isNext'], true], 15.5, 13.5],
        'text-anchor': 'bottom',
        'text-offset': ['case', ['==', ['get', 'isNext'], true], ['literal', [0, -1.9]], ['literal', [0, -1.4]]],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#ffffff',
        'text-halo-color': ['case', ['==', ['get', 'isNext'], true], '#1b66c9', '#161a26'],
        'text-halo-width': ['case', ['==', ['get', 'isNext'], true], 3.0, 2.4],
      },
    });

    const wifiSpots = options.wifiSpots ?? [];
    const wifiLayerIds = ['wifi-spots-dot', 'wifi-spots-label'];
    const wifiVis = options.wifiEnabled !== false ? 'visible' : 'none';

    map.addSource('toyama-wifi', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: wifiSpots.map((spot, id) => ({
          type: 'Feature' as const,
          id,
          properties: { name: spot.name, ssid: spot.ssid },
          geometry: { type: 'Point' as const, coordinates: [spot.lng, spot.lat] },
        })),
      },
    });

    map.addLayer({
      id: 'wifi-spots-dot',
      type: 'circle',
      slot: 'top',
      source: 'toyama-wifi',
      minzoom: 16.0,
      layout: { visibility: wifiVis },
      paint: {
        'circle-emissive-strength': 1,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 16.0, 4.2, 18.0, 6.8],
        'circle-color': '#0ea5e9',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.8,
      },
    });

    map.addLayer({
      id: 'wifi-spots-label',
      type: 'symbol',
      slot: 'top',
      source: 'toyama-wifi',
      minzoom: 16.5,
      layout: {
        visibility: wifiVis,
        'text-field': ['get', 'name'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': 10.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.7],
      },
      paint: {
        'text-emissive-strength': 1,
        'text-color': '#0369a1',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.5,
      },
    });

    let lastChaseActive = false;
    let lastChaseStopsKey = '';
    let lastSelectedRouteKey = '';

    attachTransitSelection(
      map,
      dataset.stations,
      busStops,
      wifiSpots,
      stationPosition,
      vehicleAt,
      onSelectVehicle,
      onSelectStation,
      onEmptyMapClick,
      onSelectWifi,
    );

    let currentPhase = phase;
    applyMapLighting(map, phase);
    if (options.signalsEnabled === false) {
      for (const id of signalLayerIds) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
      }
    }
    if (options.trafficEnabled) {
      setTrafficLayerEnabled(map, true);
    }
    if (options.visibleLines) {
      setVisibleLines(options.visibleLines);
      const expr: mapboxgl.FilterSpecification = ['in', ['get', 'line'], ['literal', [...options.visibleLines]]];
      map.setFilter('rail-tracks-casing', expr);
      map.setFilter('rail-tracks-line', expr);
      map.setFilter('bus-routes-line', expr);
      map.setFilter('flight-routes-line', expr);
    }
    return {
      dimension: '3d',
      map,
      railDiagram: diagram,
      setBuildings3dEnabled(enabled) {
        buildingsEnabled = enabled;
        map.setConfigProperty('basemap', 'show3dBuildings', enabled);
        map.setConfigProperty('basemap', 'show3dLandmarks', enabled);
      },
      setPlateauClipBounds(boundsList) {
        const src = map.getSource<mapboxgl.GeoJSONSource>('plateau-building-clip');
        if (!src) return;
        src.setData({
          type: 'FeatureCollection',
          features: boundsList.map(([w, s, e, n]) => ({
            type: 'Feature' as const,
            properties: {},
            geometry: {
              type: 'Polygon' as const,
              coordinates: [
                [
                  [w, s],
                  [e, s],
                  [e, n],
                  [w, n],
                  [w, s],
                ],
              ],
            },
          })),
        });
      },
      setMountains3dEnabled(enabled) {
        setTerrainEnabled(map, enabled);
      },
      setSignalsEnabled(enabled) {
        const vis = enabled ? 'visible' : 'none';
        for (const id of signalLayerIds) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
        }
      },
      setTrafficEnabled(enabled) {
        setTrafficLayerEnabled(map, enabled);
      },
      setWifiEnabled(enabled) {
        const vis = enabled ? 'visible' : 'none';
        for (const id of wifiLayerIds) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
        }
      },
      setChaseMode(active) {
        if (lastChaseActive === active) return;
        lastChaseActive = active;
        const chaseVis = active ? 'visible' : 'none';
        const normalVis = active ? 'none' : 'visible';
        if (map.getLayer('rail-stations-label')) {
          map.setLayoutProperty('rail-stations-label', 'visibility', normalVis);
        }
        for (const id of ['chase-all-stations-label', 'chase-upcoming-dot', 'chase-upcoming-label']) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', chaseVis);
        }
      },
      setChaseStops(stops) {
        const key = stops.map((s) => `${s.name}:${s.eta}:${s.isNext ? 1 : 0}:${s.lng.toFixed(4)},${s.lat.toFixed(4)}`).join('|');
        if (key === lastChaseStopsKey) return;
        lastChaseStopsKey = key;
        const src = map.getSource<mapboxgl.GeoJSONSource>('chase-upcoming-stops');
        if (!src) return;
        src.setData({
          type: 'FeatureCollection',
          features: stops.map((s) => ({
            type: 'Feature' as const,
            properties: { name: s.name, eta: s.eta, isNext: s.isNext },
            geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] },
          })),
        });
      },
      setSelectedRoute(route: SelectedRouteOverlay | null) {
        const key = route
          ? `${route.color}:${route.coords.length}:${route.coords[0]?.[0].toFixed(4)}:${route.stops.map((s) => s.name + s.eta).join(',')}`
          : '';
        if (key === lastSelectedRouteKey) return;
        lastSelectedRouteKey = key;
        const routeSrc = map.getSource<mapboxgl.GeoJSONSource>('selected-route');
        routeSrc?.setData({
          type: 'FeatureCollection',
          features:
            route && route.coords.length >= 2
              ? [
                  {
                    type: 'Feature' as const,
                    properties: { color: route.color },
                    geometry: { type: 'LineString' as const, coordinates: route.coords },
                  },
                ]
              : [],
        });
        const stopSrc = map.getSource<mapboxgl.GeoJSONSource>('selected-stops');
        stopSrc?.setData({
          type: 'FeatureCollection',
          features: route
            ? route.stops.map((s) => ({
                type: 'Feature' as const,
                properties: { name: s.name, eta: s.eta, isNext: s.isNext },
                geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] },
              }))
            : [],
        });
      },
      setWaitingSignals(signalIds) {
        const sorted = [...signalIds].sort();
        const key = sorted.join(',');
        if (key === lastWaitingKey) return;
        lastWaitingKey = key;
        const expr: mapboxgl.FilterSpecification = ['in', ['get', 'id'], ['literal', sorted]];
        map.setFilter('traffic-signals-waiting-halo', expr);
        map.setFilter('traffic-signals-waiting-dot', expr);
      },
      setLighting(nextPhase) {
        if (currentPhase === nextPhase) return;
        currentPhase = nextPhase;
        map.setConfig('basemap', getBasemapConfig(nextPhase, buildingsEnabled));
        applyMapLighting(map, nextPhase);
      },
      setLineFilter(visibleLines: Set<string>) {
        setVisibleLines(visibleLines);
        const expr: mapboxgl.FilterSpecification = ['in', ['get', 'line'], ['literal', [...visibleLines]]];
        map.setFilter('rail-tracks-casing', expr);
        map.setFilter('rail-tracks-line', expr);
        map.setFilter('bus-routes-line', expr);
        map.setFilter('flight-routes-line', expr);
      },
      flyToPreset(key: ViewPresetKey) {
        const p = VIEW_PRESETS[key];
        map.flyTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, duration: 900 });
      },
      flyToPoint(lng: number, lat: number, zoom = 14.8) {
        map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), zoom), duration: 800 });
      },
      destroy() {
        map.remove();
      },
    };
  } catch (error) {
    map.remove();
    if (error instanceof MapboxAuthorizationError) throw error;
    throw new Error('地図を読み込めませんでした。');
  }
}

function attachTransitSelection(
  map: mapboxgl.Map,
  stations: TransitStation[],
  busStops: TransitStation[],
  wifiSpots: WifiSpot[],
  stationPosition: (station: TransitStation) => Coordinate,
  vehicleAt: (point: mapboxgl.Point) => string | null,
  onSelectVehicle: (id: string) => void,
  onSelectStation: (station: TransitStation) => void,
  onEmptyMapClick?: () => void,
  onSelectWifi?: (spot: WifiSpot) => void,
): void {
  const stationLayers = ['rail-stations-dot', 'tram-stations-dot', 'bus-stops-dot'];
  const wifiLayers = ['wifi-spots-label', 'wifi-spots-dot'];
  const selectionLayers = ['rail-stations-label', 'bus-stops-label', ...stationLayers, ...wifiLayers];
  const resolveFeatureStation = (feature: { id?: string | number; layer?: { id?: string } } | undefined): TransitStation | undefined => {
    if (!feature || typeof feature.id !== 'number') return undefined;
    if (feature.layer?.id === 'bus-stops-dot' || feature.layer?.id === 'bus-stops-label') {
      return busStops[feature.id];
    }
    if (feature.layer?.id === 'wifi-spots-dot' || feature.layer?.id === 'wifi-spots-label') {
      return undefined;
    }
    return stations[feature.id];
  };
  const resolveFeatureWifi = (feature: { id?: string | number; layer?: { id?: string } } | undefined): WifiSpot | undefined => {
    if (!feature || typeof feature.id !== 'number') return undefined;
    if (feature.layer?.id === 'wifi-spots-dot' || feature.layer?.id === 'wifi-spots-label') {
      return wifiSpots[feature.id];
    }
    return undefined;
  };
  const posForStation = (st: TransitStation): Coordinate =>
    st.kind === 'bus' ? [st.lng, st.lat] : stationPosition(st);
  const canHover = window.matchMedia('(any-hover: hover)');
  const label = document.createElement('button');
  label.type = 'button';
  const popup = new mapboxgl.Popup({
    className: 'station-name-popup', closeButton: false, closeOnClick: false, focusAfterOpen: false,
  }).setDOMContent(label);
  let hovered: TransitStation | undefined;
  let hoveredWifi: WifiSpot | undefined;

  function clearHover(): void {
    hovered = undefined;
    hoveredWifi = undefined;
    popup.remove();
    map.getCanvas().style.cursor = '';
  }

  label.addEventListener('click', () => {
    if (hovered) onSelectStation(hovered);
    else if (hoveredWifi) onSelectWifi?.(hoveredWifi);
    clearHover();
  });
  popup.on('open', () => {
    popup.getElement()?.addEventListener('pointerleave', clearHover, { once: true });
  });
  map.on('mousemove', ({ point }) => {
    if (!canHover.matches) return;
    const vehicle = vehicleAt(point);
    const feature = vehicle ? undefined : map.queryRenderedFeatures(point, { layers: selectionLayers })[0];
    const station = resolveFeatureStation(feature);
    const wifi = station ? undefined : resolveFeatureWifi(feature);
    if (station !== hovered || wifi !== hoveredWifi) {
      clearHover();
      if (station) {
        hovered = station;
        const position = posForStation(station);
        const { x, y } = map.project(position);
        // 衝突回避で名前が省略された鉄道駅にも、電停と同じ操作で駅名を表示する。
        const alreadyLabeled = station.kind === 'rail' && map.queryRenderedFeatures(
          [[x - 8, y - 2], [x + 8, y + 24]], { layers: ['rail-stations-label'] },
        ).some((hit) => hit.id === feature?.id);
        if (!alreadyLabeled) {
          label.textContent = station.kind === 'bus' ? `${station.name}（バス停）` : station.name;
          popup.setLngLat(position).addTo(map);
        }
      } else if (wifi) {
        hoveredWifi = wifi;
        label.textContent = `${wifi.name}（Free Wi-Fi）`;
        popup.setLngLat([wifi.lng, wifi.lat]).addTo(map);
      }
    }
    map.getCanvas().style.cursor = vehicle || station || wifi ? 'pointer' : '';
  });
  map.on('mouseout', ({ originalEvent }) => {
    if (originalEvent.relatedTarget instanceof Node && popup.getElement()?.contains(originalEvent.relatedTarget)) return;
    clearHover();
  });
  map.on('movestart', clearHover);
  map.on('touchstart', clearHover);
  map.on('click', ({ point }) => {
    clearHover();
    const vehicle = vehicleAt(point);
    if (vehicle) {
      onSelectVehicle(vehicle);
      return;
    }
    const stationLabel = map.queryRenderedFeatures(point, { layers: ['rail-stations-label', 'bus-stops-label'] })[0];
    const labelStation = resolveFeatureStation(stationLabel);
    if (labelStation) {
      onSelectStation(labelStation);
      return;
    }
    const wifiLabel = map.queryRenderedFeatures(point, { layers: ['wifi-spots-label'] })[0];
    const labelWifi = resolveFeatureWifi(wifiLabel);
    if (labelWifi) {
      onSelectWifi?.(labelWifi);
      return;
    }
    // 小さな点の周囲もタップできるようにし、近接する電停は画面上で最も近い方を選ぶ。
    const radius = Math.max(STATION_HIT_RADIUS.rail, STATION_HIT_RADIUS.tram, STATION_HIT_RADIUS.bus);
    const features = map.queryRenderedFeatures(
      [[point.x - radius, point.y - radius], [point.x + radius, point.y + radius]],
      { layers: stationLayers },
    );
    let nearest: TransitStation | undefined;
    let minDistance = Infinity;
    for (const feature of features) {
      const station = resolveFeatureStation(feature);
      if (!station) continue;
      const distance = map.project(posForStation(station)).dist(point);
      const hitRadius = STATION_HIT_RADIUS[station.kind];
      if (distance <= hitRadius && distance < minDistance) {
        nearest = station;
        minDistance = distance;
      }
    }
    if (nearest) {
      onSelectStation(nearest);
      return;
    }
    const wifiFeatures = map.queryRenderedFeatures(
      [[point.x - WIFI_HIT_RADIUS, point.y - WIFI_HIT_RADIUS], [point.x + WIFI_HIT_RADIUS, point.y + WIFI_HIT_RADIUS]],
      { layers: ['wifi-spots-dot'] },
    );
    let nearestWifi: WifiSpot | undefined;
    let minWifiDist = Infinity;
    for (const feature of wifiFeatures) {
      const spot = resolveFeatureWifi(feature);
      if (!spot) continue;
      const distance = map.project([spot.lng, spot.lat]).dist(point);
      if (distance <= WIFI_HIT_RADIUS && distance < minWifiDist) {
        nearestWifi = spot;
        minWifiDist = distance;
      }
    }
    if (nearestWifi) onSelectWifi?.(nearestWifi);
    else onEmptyMapClick?.();
  });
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

const FLAT_DEM_BOUNDS: [number, number, number, number] = [136.65, 36.15, 137.95, 37.05];

function setTerrainEnabled(map: mapboxgl.Map, enabled: boolean): void {
  if (enabled && !map.getSource(TERRAIN_SOURCE_ID)) {
    map.addSource(TERRAIN_SOURCE_ID, {
      type: 'raster-dem',
      tiles: [`${window.location.origin}/data/dem/{z}/{x}/{y}.png`],
      encoding: 'terrarium',
      tileSize: 256,
      minzoom: 8,
      maxzoom: 11,
      bounds: FLAT_DEM_BOUNDS,
    });
  }
  map.setTerrain(enabled ? { source: TERRAIN_SOURCE_ID, exaggeration: 1.35 } : null);
}

const TRAFFIC_SOURCE_ID = 'mapbox-traffic';
const TRAFFIC_LAYER_ID = 'mapbox-traffic-line';

function setTrafficLayerEnabled(map: mapboxgl.Map, enabled: boolean): void {
  if (enabled && !map.getSource(TRAFFIC_SOURCE_ID)) {
    map.addSource(TRAFFIC_SOURCE_ID, {
      type: 'vector',
      url: 'mapbox://mapbox.mapbox-traffic-v1',
    });
    map.addLayer({
      id: TRAFFIC_LAYER_ID,
      type: 'line',
      slot: 'bottom',
      source: TRAFFIC_SOURCE_ID,
      'source-layer': 'traffic',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-emissive-strength': 1,
        'line-color': [
          'match',
          ['get', 'congestion'],
          'low',
          '#22c55e',
          'moderate',
          '#f59e0b',
          'heavy',
          '#ef4444',
          'severe',
          '#991b1b',
          '#64748b',
        ],
        'line-opacity': ['match', ['get', 'congestion'], 'low', 0.42, 0.85],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 14, 3.0, 16, 4.8],
        // Offset to the left side for Japan's left-hand traffic
        'line-offset': ['interpolate', ['linear'], ['zoom'], 12, -0.8, 15, -2.0],
      },
    });
  }
  if (map.getLayer(TRAFFIC_LAYER_ID)) {
    map.setLayoutProperty(TRAFFIC_LAYER_ID, 'visibility', enabled ? 'visible' : 'none');
  }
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
    if (e.button !== 1 || !map.dragRotate.isEnabled()) return;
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
