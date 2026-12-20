import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { ToyamaDataset, TransitStation } from '../transit/engine';
import { RailDiagram, type Coordinate } from './railDiagram.ts';

export interface DiagramMapAdapter {
  getZoom(): number;
  addSource(id: string, source: { type: 'geojson'; data: FeatureCollection; tolerance?: number }): void;
  getSource(id: string): unknown;
  on(type: 'zoom', listener: () => void): unknown;
}

const MAJOR_RAIL_STATIONS = new Set(['富山', '高岡', '新高岡', '魚津', '黒部宇奈月温泉']);

/** 駅・車両・軌道が同じ縮尺の線形を使えるように、表示座標をまとめて更新する。 */
export function addRailDiagramSources(map: DiagramMapAdapter, dataset: ToyamaDataset) {
  const lines = dataset.lines.filter((line) => ['rail', 'shinkansen', 'tram'].includes(line.vehicleType));
  const tracks = Object.fromEntries(lines.map((line) => [line.code, dataset.lineTracks[line.code] ?? []]));
  const diagram = new RailDiagram(tracks);
  const kinds = new Map(lines.map((line) => [line.code, line.vehicleType === 'tram' ? 'tram' : 'rail']));
  const highSpeed = new Set(lines.filter((line) => line.vehicleType === 'shinkansen').map((line) => line.code));
  const labeledStations = new Map<string, TransitStation>();
  for (const station of dataset.stations) {
    if (station.kind !== 'rail') continue;
    // 離れたホームはそれぞれを選択できるが、駅名は新幹線側を優先して一度だけ表示する。
    if (!labeledStations.has(station.name) || station.lines?.some((line) => highSpeed.has(line))) {
      labeledStations.set(station.name, station);
    }
  }
  const services = new Map<string, Set<string>>();
  for (const trip of dataset.trips) {
    const kind = kinds.get(trip.line);
    if (!kind) continue;
    for (const [, , , nameId] of trip.stops) {
      const key = kind + ':' + dataset.stopNames[nameId];
      const serving = services.get(key);
      if (serving) serving.add(trip.line);
      else services.set(key, new Set([trip.line]));
    }
  }

  const stationPosition = (station: TransitStation): Coordinate =>
    diagram.station(station.lines ?? services.get(station.kind + ':' + station.name) ?? [], [station.lng, station.lat]);

  const railData = (): FeatureCollection<LineString> => ({
    type: 'FeatureCollection',
    features: lines.flatMap((line) => tracks[line.code].map((_, part): Feature<LineString> => ({
      type: 'Feature',
      properties: {
        line: line.code, color: line.color,
        weight: line.vehicleType === 'shinkansen' ? 1.5 : line.vehicleType === 'rail' ? 1.15 : 0.9,
      },
      geometry: { type: 'LineString', coordinates: diagram.coordinates(line.code, part) },
    }))),
  });
  const stationData = (): FeatureCollection<Point> => ({
    type: 'FeatureCollection',
    features: dataset.stations.map((station, id) => {
      const label = labeledStations.get(station.name) === station;
      return {
        type: 'Feature',
        id,
        properties: { name: station.name, kind: station.kind, label, major: label && MAJOR_RAIL_STATIONS.has(station.name) },
        geometry: { type: 'Point', coordinates: stationPosition(station) },
      };
    }),
  });

  diagram.setZoom(map.getZoom());
  map.addSource('rail-tracks', { type: 'geojson', data: railData(), tolerance: 0 });
  map.addSource('transit-stations', { type: 'geojson', data: stationData() });
  function setGeoJsonSourceData(id: string, data: FeatureCollection): void {
    const src = map.getSource(id) as { setData?: (d: FeatureCollection) => void } | undefined;
    src?.setData?.(data);
  }
  function refreshSources(): void {
    setGeoJsonSourceData('rail-tracks', railData());
    setGeoJsonSourceData('transit-stations', stationData());
  }
  map.on('zoom', () => {
    if (diagram.setZoom(map.getZoom())) refreshSources();
  });
  function setVisibleLines(lines: ReadonlySet<string>): void {
    if (diagram.setVisibleLines(lines)) refreshSources();
  }
  return { diagram, stationPosition, setVisibleLines };
}
