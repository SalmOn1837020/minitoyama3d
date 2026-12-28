import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type FilterSpecification,
} from 'maplibre-gl';
import type { Feature, LineString } from 'geojson';
import { VIEW_PRESETS, type ViewPresetKey } from './viewPresets';
import type { BaseToyamaMapHandle, ChaseStopMarker, SelectedRouteOverlay } from './mapTypes';
import { addRailDiagramSources } from './railDiagramLayers';
import type { Coordinate, RailDiagram } from './railDiagram';
import type { LightingPhase } from './lighting';
import { loadOpenFreeMapStyle, resolveOpenFreeMapTheme } from './openFreeMapStyle';
import type { ToyamaDataset, TransitStation } from '../transit/engine';
import type { WifiSpot } from '../transit/wifiSpots';

setWorkerUrl(maplibreWorkerUrl);

const STATION_HIT_RADIUS = { rail: 20, tram: 18, bus: 14 } as const;
const WIFI_HIT_RADIUS = 16;

export interface InitialMap2DOptions {
  lightingPhase?: LightingPhase;
  view: ViewPresetKey;
  camera?: { lng: number; lat: number; zoom: number };
  signalsEnabled?: boolean;
  visibleLines?: Set<string>;
  busStops?: TransitStation[];
  wifiSpots?: WifiSpot[];
  wifiEnabled?: boolean;
}

export interface ToyamaMap2DHandle extends BaseToyamaMapHandle {
  readonly dimension: '2d';
  map: MapLibreMap;
}

export async function createToyamaMap2D(
  container: HTMLElement,
  dataset: ToyamaDataset,
  options: InitialMap2DOptions,
  vehicleAt: (point: { x: number; y: number }) => string | null,
  onSelectVehicle: (vehicleId: string) => void,
  onSelectStation: (station: TransitStation) => void,
  onEmptyMapClick?: () => void,
  onSelectWifi?: (spot: WifiSpot) => void,
): Promise<ToyamaMap2DHandle> {
  const preset = VIEW_PRESETS[options.view];
  const camera = options.camera;
  let currentPhase: LightingPhase = options.lightingPhase ?? 'day';
  let currentTheme = resolveOpenFreeMapTheme(currentPhase);
  let signalsVisible = options.signalsEnabled !== false;
  let wifiVisible = options.wifiEnabled !== false;
  let currentVisibleLines = options.visibleLines
    ? new Set(options.visibleLines)
    : new Set(dataset.lines.map((l) => l.code));
  let currentWaitingIds: string[] = [];
  let currentSelectedRoute: SelectedRouteOverlay | null = null;
  let lastSelectedRouteKey = '';
  let destroyed = false;
  const busStops = options.busStops ?? [];
  const wifiSpots = options.wifiSpots ?? [];
  const wifiLayerIds = ['wifi-spots-dot', 'wifi-spots-label'];

  const initialStyle = await loadOpenFreeMapStyle(currentTheme);

  let map: MapLibreMap;
  try {
    map = new MapLibreMap({
      container,
      style: initialStyle,
      center: camera ? [camera.lng, camera.lat] : preset.center,
      zoom: camera?.zoom ?? preset.zoom,
      pitch: 0,
      bearing: 0,
      maxPitch: 0,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
  } catch {
    throw new Error('2D地図の描画を初期化できませんでした。');
  }

  map.touchZoomRotate.disableRotation();
  map.on('styleimagemissing', ({ id }) => {
    if (id && !map.hasImage(id)) {
      map.addImage(id, { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) });
    }
  });

  try {
    await waitForInitialMapLibre(map);
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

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

    const signalFeatures = [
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
    ];

    const signalLayerIds = [
      'tram-signals-dot',
      'bus-signals-dot',
      'level-crossings-dot',
      'traffic-signals-waiting-halo',
      'traffic-signals-waiting-dot',
    ];

    let activeDiagram!: RailDiagram;
    let activeStationPosition!: (station: TransitStation) => Coordinate;
    let activeSetVisibleLines!: (lines: ReadonlySet<string>) => void;

    const mountTransitOverlays = (): void => {
      const isNight = currentTheme === 'dark';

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
          'line-opacity': 0.6,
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
        minzoom: 11.5,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.1, 15, 2.4],
          'line-opacity': isNight ? 0.48 : 0.36,
        },
      });

      const { diagram, stationPosition, setVisibleLines } = addRailDiagramSources(map, dataset);
      activeDiagram = diagram;
      activeStationPosition = stationPosition;
      activeSetVisibleLines = setVisibleLines;

      map.addLayer({
        id: 'rail-tracks-casing',
        type: 'line',
        source: 'rail-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isNight ? '#0a0f1c' : '#ffffff',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            9,
            ['*', ['get', 'weight'], 3.5],
            14,
            ['*', ['get', 'weight'], 7.2],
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
          'line-opacity': 0.95,
        },
      });

      map.addSource('traffic-signals', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: signalFeatures },
      });

      const sigVis = signalsVisible ? 'visible' : 'none';
      const waitingFilter: FilterSpecification = ['in', ['get', 'id'], ['literal', currentWaitingIds]];

      map.addLayer({
        id: 'tram-signals-dot',
        type: 'circle',
        source: 'traffic-signals',
        filter: ['==', ['get', 'kind'], 'tram'],
        minzoom: 13.0,
        layout: { visibility: sigVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.2, 16, 4.0],
          'circle-color': '#16a34a',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 1.2,
        },
      });

      map.addLayer({
        id: 'bus-signals-dot',
        type: 'circle',
        source: 'traffic-signals',
        filter: ['==', ['get', 'kind'], 'bus'],
        minzoom: 14.0,
        layout: { visibility: sigVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2.0, 16, 3.5],
          'circle-color': '#16a34a',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 1.0,
          'circle-opacity': 0.85,
        },
      });

      map.addLayer({
        id: 'traffic-signals-waiting-halo',
        type: 'circle',
        source: 'traffic-signals',
        filter: waitingFilter,
        minzoom: 11.5,
        layout: { visibility: sigVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 9, 16, 15],
          'circle-color': '#ef4444',
          'circle-opacity': 0.34,
        },
      });

      map.addLayer({
        id: 'traffic-signals-waiting-dot',
        type: 'circle',
        source: 'traffic-signals',
        filter: waitingFilter,
        minzoom: 11.5,
        layout: { visibility: sigVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4.0, 16, 6.2],
          'circle-color': '#ef4444',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.8,
        },
      });

      map.addLayer({
        id: 'level-crossings-dot',
        type: 'circle',
        source: 'traffic-signals',
        filter: ['==', ['get', 'kind'], 'crossing'],
        minzoom: 12.5,
        layout: { visibility: sigVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 2.4, 16, 4.2],
          'circle-color': '#f59e0b',
          'circle-stroke-color': '#1a1e29',
          'circle-stroke-width': 1.3,
        },
      });

      map.addLayer({
        id: 'rail-stations-dot',
        type: 'circle',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'rail'],
        minzoom: 9.5,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.2, 14, 3.8],
          'circle-color': isNight ? '#0f172a' : '#ffffff',
          'circle-stroke-color': isNight ? '#e2e8f0' : '#1a1e29',
          'circle-stroke-width': 1.4,
        },
      });

      map.addLayer({
        id: 'tram-stations-dot',
        type: 'circle',
        source: 'transit-stations',
        filter: ['==', ['get', 'kind'], 'tram'],
        minzoom: 12.2,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 1.8, 15, 3.0],
          'circle-color': isNight ? '#0f172a' : '#f5f7fa',
          'circle-stroke-color': isNight ? '#e2e8f0' : '#1a1e29',
          'circle-stroke-width': 1.1,
        },
      });

      map.addLayer({
        id: 'rail-stations-label',
        type: 'symbol',
        source: 'transit-stations',
        minzoom: 9.5,
        filter: ['step', ['zoom'], ['==', ['get', 'major'], true], 12.8, ['==', ['get', 'label'], true]],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Bold', 'Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10.5, 15, 12],
          'text-anchor': 'top',
          'text-offset': [0, 0.65],
        },
        paint: {
          'text-color': isNight ? '#e2e8f0' : '#1e293b',
          'text-halo-color': isNight ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.6,
        },
      });

      // Bus stops (real road coordinates, never offset by railDiagram)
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
        source: 'transit-bus-stops',
        minzoom: 13.8,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.8, 2.2, 16, 4.0],
          'circle-color': isNight ? '#0f172a' : '#ffffff',
          'circle-stroke-color': isNight ? '#cbd5e1' : '#475569',
          'circle-stroke-width': 1.4,
        },
      });

      map.addLayer({
        id: 'bus-stops-label',
        type: 'symbol',
        source: 'transit-bus-stops',
        minzoom: 15.2,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-anchor': 'top',
          'text-offset': [0, 0.55],
        },
        paint: {
          'text-color': isNight ? '#cbd5e1' : '#475569',
          'text-halo-color': isNight ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.4,
        },
      });

      // Selected vehicle route & upcoming stops highlight
      map.addSource('selected-route', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features:
            currentSelectedRoute && currentSelectedRoute.coords.length >= 2
              ? [
                  {
                    type: 'Feature' as const,
                    properties: { color: currentSelectedRoute.color },
                    geometry: { type: 'LineString' as const, coordinates: currentSelectedRoute.coords },
                  },
                ]
              : [],
        },
      });

      map.addLayer({
        id: 'selected-route-casing',
        type: 'line',
        source: 'selected-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isNight ? '#0f172a' : '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 6.5, 14, 10.5],
          'line-opacity': 0.9,
        },
      });

      map.addLayer({
        id: 'selected-route-line',
        type: 'line',
        source: 'selected-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4.0, 14, 6.5],
          'line-opacity': 0.98,
        },
      });

      map.addSource('selected-stops', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: currentSelectedRoute
            ? currentSelectedRoute.stops.map((s) => ({
                type: 'Feature' as const,
                properties: { name: s.name, eta: s.eta, isNext: s.isNext },
                geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] },
              }))
            : [],
        },
      });

      map.addLayer({
        id: 'selected-stops-dot',
        type: 'circle',
        source: 'selected-stops',
        paint: {
          'circle-radius': ['case', ['==', ['get', 'isNext'], true], 6.5, 4.5],
          'circle-color': ['case', ['==', ['get', 'isNext'], true], '#2563eb', '#f59e0b'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.0,
        },
      });

      map.addLayer({
        id: 'selected-stops-label',
        type: 'symbol',
        source: 'selected-stops',
        minzoom: 11.2,
        layout: {
          'text-field': [
            'case',
            ['==', ['get', 'isNext'], true],
            ['concat', '▶ ', ['get', 'name'], ' ', ['get', 'eta']],
            ['get', 'name'],
          ],
          'text-font': ['Noto Sans Bold', 'Noto Sans Regular'],
          'text-size': ['case', ['==', ['get', 'isNext'], true], 12.5, 11],
          'text-anchor': 'bottom',
          'text-offset': [0, -0.9],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': isNight ? '#f8fafc' : '#161a26',
          'text-halo-color': isNight ? '#0f172a' : '#ffffff',
          'text-halo-width': 2.0,
        },
      });

      // Toyama Prefecture Free Wi-Fi spots
      const wifiVis = wifiVisible ? 'visible' : 'none';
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
        source: 'toyama-wifi',
        minzoom: 16.0,
        layout: { visibility: wifiVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 16.0, 4.2, 18.0, 6.8],
          'circle-color': '#0ea5e9',
          'circle-stroke-color': isNight ? '#0f172a' : '#ffffff',
          'circle-stroke-width': 1.8,
        },
      });

      map.addLayer({
        id: 'wifi-spots-label',
        type: 'symbol',
        source: 'toyama-wifi',
        minzoom: 16.5,
        layout: {
          visibility: wifiVis,
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-anchor': 'top',
          'text-offset': [0, 0.7],
        },
        paint: {
          'text-color': isNight ? '#7dd3fc' : '#0369a1',
          'text-halo-color': isNight ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.5,
        },
      });

      activeSetVisibleLines(currentVisibleLines);
      const lineFilter: FilterSpecification = ['in', ['get', 'line'], ['literal', [...currentVisibleLines]]];
      map.setFilter('rail-tracks-casing', lineFilter);
      map.setFilter('rail-tracks-line', lineFilter);
      map.setFilter('bus-routes-line', lineFilter);
      map.setFilter('flight-routes-line', lineFilter);
    };

    mountTransitOverlays();

    attachTransitSelection2D(
      map,
      dataset.stations,
      busStops,
      wifiSpots,
      (st) => activeStationPosition(st),
      vehicleAt,
      onSelectVehicle,
      onSelectStation,
      onEmptyMapClick,
      onSelectWifi,
    );

    let lastWaitingKey = '';
    let themeSwitchSeq = 0;

    const handle: ToyamaMap2DHandle = {
      dimension: '2d',
      get railDiagram() {
        return activeDiagram;
      },
      map,
      setBuildings3dEnabled() {},
      setPlateauClipBounds() {},
      setMountains3dEnabled() {},
      setSignalsEnabled(enabled) {
        signalsVisible = enabled;
        const vis = enabled ? 'visible' : 'none';
        for (const id of signalLayerIds) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
        }
      },
      setTrafficEnabled() {},
      setWifiEnabled(enabled) {
        wifiVisible = enabled;
        const vis = enabled ? 'visible' : 'none';
        for (const id of wifiLayerIds) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
        }
      },
      setChaseMode() {},
      setChaseStops(_stops: ChaseStopMarker[]) {},
      setSelectedRoute(route: SelectedRouteOverlay | null) {
        currentSelectedRoute = route;
        const key = route
          ? `${route.color}:${route.coords.length}:${route.coords[0]?.[0].toFixed(4)}:${route.stops.map((s) => s.name + s.eta).join(',')}`
          : '';
        if (key === lastSelectedRouteKey) return;
        lastSelectedRouteKey = key;
        const routeSrc = map.getSource('selected-route') as { setData?: (d: unknown) => void } | undefined;
        routeSrc?.setData?.({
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
        const stopSrc = map.getSource('selected-stops') as { setData?: (d: unknown) => void } | undefined;
        stopSrc?.setData?.({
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
        currentWaitingIds = sorted;
        const expr: FilterSpecification = ['in', ['get', 'id'], ['literal', sorted]];
        if (map.getLayer('traffic-signals-waiting-halo')) map.setFilter('traffic-signals-waiting-halo', expr);
        if (map.getLayer('traffic-signals-waiting-dot')) map.setFilter('traffic-signals-waiting-dot', expr);
      },
      setLighting(nextPhase) {
        if (currentPhase === nextPhase) return;
        currentPhase = nextPhase;
        const nextTheme = resolveOpenFreeMapTheme(nextPhase);
        if (nextTheme === currentTheme) return;
        currentTheme = nextTheme;
        const seq = ++themeSwitchSeq;
        void (async () => {
          const nextStyle = await loadOpenFreeMapStyle(nextTheme);
          if (destroyed || seq !== themeSwitchSeq) return;
          map.once('styledata', () => {
            if (destroyed || seq !== themeSwitchSeq) return;
            if (!map.getSource('rail-tracks')) {
              mountTransitOverlays();
            }
          });
          map.setStyle(nextStyle);
        })();
      },
      setLineFilter(visibleLines: Set<string>) {
        currentVisibleLines = new Set(visibleLines);
        activeSetVisibleLines(visibleLines);
        const expr: FilterSpecification = ['in', ['get', 'line'], ['literal', [...visibleLines]]];
        for (const id of ['rail-tracks-casing', 'rail-tracks-line', 'bus-routes-line', 'flight-routes-line']) {
          if (map.getLayer(id)) map.setFilter(id, expr);
        }
      },
      flyToPreset(key: ViewPresetKey) {
        const p = VIEW_PRESETS[key];
        map.flyTo({ center: p.center, zoom: p.zoom, pitch: 0, bearing: 0, duration: 750 });
      },
      flyToPoint(lng: number, lat: number, zoom = 14.8) {
        map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), zoom), pitch: 0, bearing: 0, duration: 700 });
      },
      destroy() {
        destroyed = true;
        map.remove();
      },
    };

    return handle;
  } catch {
    destroyed = true;
    map.remove();
    throw new Error('2D地図（OpenFreeMap）を読み込めませんでした。ネットワーク接続を確認して再読み込みしてください。');
  }
}

function attachTransitSelection2D(
  map: MapLibreMap,
  stations: TransitStation[],
  busStops: TransitStation[],
  wifiSpots: WifiSpot[],
  stationPosition: (station: TransitStation) => Coordinate,
  vehicleAt: (point: { x: number; y: number }) => string | null,
  onSelectVehicle: (id: string) => void,
  onSelectStation: (station: TransitStation) => void,
  onEmptyMapClick?: () => void,
  onSelectWifi?: (spot: WifiSpot) => void,
): void {
  const stationLayers = ['rail-stations-dot', 'tram-stations-dot', 'bus-stops-dot'];
  const wifiLayers = ['wifi-spots-label', 'wifi-spots-dot'];
  const selectionLayers = ['rail-stations-label', 'bus-stops-label', ...stationLayers, ...wifiLayers];
  const resolveFeatureStation = (
    feature: { id?: string | number; layer?: { id?: string } } | undefined,
  ): TransitStation | undefined => {
    if (!feature || typeof feature.id !== 'number') return undefined;
    if (feature.layer?.id === 'bus-stops-dot' || feature.layer?.id === 'bus-stops-label') {
      return busStops[feature.id];
    }
    if (feature.layer?.id === 'wifi-spots-dot' || feature.layer?.id === 'wifi-spots-label') {
      return undefined;
    }
    return stations[feature.id];
  };
  const resolveFeatureWifi = (
    feature: { id?: string | number; layer?: { id?: string } } | undefined,
  ): WifiSpot | undefined => {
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
  const popup = new Popup({
    className: 'station-name-popup',
    closeButton: false,
    closeOnClick: false,
  }).setDOMContent(label);
  let hovered: TransitStation | undefined;
  let hoveredWifi: WifiSpot | undefined;

  function existingLayers(ids: readonly string[]): string[] {
    return ids.filter((id) => Boolean(map.getLayer(id)));
  }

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
    const layers = existingLayers(selectionLayers);
    const vehicle = vehicleAt(point);
    const feature =
      vehicle || layers.length === 0 ? undefined : map.queryRenderedFeatures(point, { layers })[0];
    const station = resolveFeatureStation(feature);
    const wifi = station ? undefined : resolveFeatureWifi(feature);
    if (station !== hovered || wifi !== hoveredWifi) {
      clearHover();
      if (station) {
        hovered = station;
        const position = posForStation(station);
        const { x, y } = map.project(position);
        const hasLabelLayer = Boolean(map.getLayer('rail-stations-label'));
        const alreadyLabeled =
          station.kind === 'rail' &&
          hasLabelLayer &&
          map
            .queryRenderedFeatures(
              [
                [x - 8, y - 2],
                [x + 8, y + 24],
              ],
              { layers: ['rail-stations-label'] },
            )
            .some((hit) => hit.id === feature?.id);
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
    const labelLayers = existingLayers(['rail-stations-label', 'bus-stops-label']);
    if (labelLayers.length > 0) {
      const stationLabel = map.queryRenderedFeatures(point, { layers: labelLayers })[0];
      const labelStation = resolveFeatureStation(stationLabel);
      if (labelStation) {
        onSelectStation(labelStation);
        return;
      }
    }
    const wifiLabelLayers = existingLayers(['wifi-spots-label']);
    if (wifiLabelLayers.length > 0) {
      const wifiLabel = map.queryRenderedFeatures(point, { layers: wifiLabelLayers })[0];
      const labelWifi = resolveFeatureWifi(wifiLabel);
      if (labelWifi) {
        onSelectWifi?.(labelWifi);
        return;
      }
    }
    const activeStationLayers = existingLayers(stationLayers);
    if (activeStationLayers.length > 0) {
      const radius = Math.max(STATION_HIT_RADIUS.rail, STATION_HIT_RADIUS.tram, STATION_HIT_RADIUS.bus);
      const features = map.queryRenderedFeatures(
        [
          [point.x - radius, point.y - radius],
          [point.x + radius, point.y + radius],
        ],
        { layers: activeStationLayers },
      );
      let nearest: TransitStation | undefined;
      let minDistance = Infinity;
      for (const feature of features) {
        const station = resolveFeatureStation(feature);
        if (!station) continue;
        const proj = map.project(posForStation(station));
        const distance = Math.hypot(proj.x - point.x, proj.y - point.y);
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
    }
    const activeWifiLayers = existingLayers(['wifi-spots-dot']);
    if (activeWifiLayers.length > 0) {
      const wifiFeatures = map.queryRenderedFeatures(
        [
          [point.x - WIFI_HIT_RADIUS, point.y - WIFI_HIT_RADIUS],
          [point.x + WIFI_HIT_RADIUS, point.y + WIFI_HIT_RADIUS],
        ],
        { layers: activeWifiLayers },
      );
      let nearestWifi: WifiSpot | undefined;
      let minWifiDist = Infinity;
      for (const feature of wifiFeatures) {
        const spot = resolveFeatureWifi(feature);
        if (!spot) continue;
        const proj = map.project([spot.lng, spot.lat]);
        const distance = Math.hypot(proj.x - point.x, proj.y - point.y);
        if (distance <= WIFI_HIT_RADIUS && distance < minWifiDist) {
          nearestWifi = spot;
          minWifiDist = distance;
        }
      }
      if (nearestWifi) {
        onSelectWifi?.(nearestWifi);
        return;
      }
    }
    onEmptyMapClick?.();
  });
}

function waitForInitialMapLibre(map: MapLibreMap): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let styleLoaded = false;
    map.once('styledata', () => {
      styleLoaded = true;
    });
    map.once('load', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    map.on('error', (event) => {
      const msg = event.error instanceof Error ? event.error.message : '';
      if (!settled && (msg.includes('Worker failed to load') || (!styleLoaded && !('sourceId' in event && event.sourceId)))) {
        settled = true;
        reject(new Error('OpenFreeMap のスタイルを読み込めませんでした。'));
      }
    });
  });
}
