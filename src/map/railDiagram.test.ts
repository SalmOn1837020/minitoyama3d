import assert from 'node:assert/strict';
import test from 'node:test';
import type { Feature, FeatureCollection, Point } from 'geojson';
import type { Map as MapboxMap } from 'mapbox-gl';
import type { ToyamaDataset } from '../transit/engine';
import { RailDiagram, type Coordinate } from './railDiagram.ts';
import { addRailDiagramSources } from './railDiagramLayers.ts';

const northMetres = 111319.49;
const eastMetres = northMetres * Math.cos(36.7 * Math.PI / 180);
const point = (east: number, north: number): Coordinate => [137.2 + east / eastMetres, 36.7 + north / northMetres];
const northOf = (coord: Coordinate) => (coord[1] - 36.7) * northMetres;
const pixels = (metres: number, zoom: number) => metres * 512 * 2 ** zoom / (eastMetres * 360);
const close = (actual: number, expected: number, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `expected ${expected} ± ${tolerance}, got ${actual}`);

test('three parallel routes stay eight pixels apart at wide and city zooms, including reversed coordinates', () => {
  const west = point(-1600, 0), east = point(1600, 0);
  const diagram = new RailDiagram({ trunk: [[west, east]], reverse: [[east, west]], branch: [[west, east]] });
  for (const zoom of [10, 12, 14]) {
    diagram.setZoom(zoom);
    const rendered = ['trunk', 'reverse', 'branch'].map((line) => {
      const v = diagram.vehicle(line, point(0, 0), 270);
      const track = diagram.coordinates(line, 0);
      close(v.lat, track[Math.floor(track.length / 2)][1], 1e-9);
      close(v.bearing, 270);
      return pixels(northOf([v.lng, v.lat]), zoom);
    });
    close(rendered[1] - rendered[0], 8);
    close(rendered[2] - rendered[1], 8);
    const sharedStation = diagram.station(['trunk', 'reverse', 'branch'], point(0, 0));
    close(pixels(northOf(sharedStation), zoom), 8);
    close(pixels(northOf(diagram.station(['branch'], point(0, 0))), zoom), 16);
  }
});

test('a branch tapers continuously onto its own alignment and fully converges to the geographic route at close zoom', () => {
  const trunk = [point(-2000, 0), point(0, 0), point(2000, 0)];
  const branch = [point(-2000, 0), point(0, 0), point(1600, 800)];
  const diagram = new RailDiagram({ trunk: [trunk], branch: [branch] });
  diagram.setZoom(12);
  const northShift = (x: number) => {
    const y = Math.max(x, 0) / 2;
    const v = diagram.vehicle('branch', point(x, y), x < 0 ? 90 : Math.atan2(1, 0.5) * 180 / Math.PI);
    return northOf([v.lng, v.lat]) - y;
  };
  const full = northShift(-1200);
  close(pixels(full, 12), 8);
  const shifts = Array.from({ length: 81 }, (_, i) => northShift(-400 + 10 * i));
  assert.ok(shifts.some((delta) => delta > full * 0.2 && delta < full * 0.8));
  for (let i = 1; i < shifts.length; i++) {
    assert.ok(Math.abs(shifts[i - 1] - shifts[i]) < full * 0.12, 'offset must not jump at the junction');
  }
  close(northShift(1000), 0);
  diagram.setZoom(17);
  assert.deepEqual(diagram.coordinates('branch', 0), branch);
  assert.deepEqual(diagram.station(['branch'], point(-600, 0)), point(-600, 0));
  const v = diagram.vehicle('branch', point(-600, 0), 270);
  assert.deepEqual([v.lng, v.lat], point(-600, 0));
});

test('a short crossing or a separate corridor never becomes a parallel lane', () => {
  const main = [point(-1200, 0), point(1200, 0)];
  const crossing = [point(0, -600), point(0, 600)];
  const far = [point(-1200, 350), point(1200, 350)];
  const diagram = new RailDiagram({ main: [main], crossing: [crossing], far: [far] });
  diagram.setZoom(10);
  assert.deepEqual(diagram.coordinates('crossing', 0), crossing);
  assert.deepEqual(diagram.coordinates('far', 0), far);
});

test('a smoothed live position follows the rail and falls back to the reported target after a discontinuity', () => {
  const diagram = new RailDiagram({ tram: [[point(-600, 0), point(600, 0)]] });
  diagram.setZoom(17);
  const target = point(80, 0);
  const smooth = diagram.vehicle('tram', point(30, 10), 90, target);
  close(northOf([smooth.lng, smooth.lat]), 0);
  close((smooth.lng - point(30, 0)[0]) * eastMetres, 0);
  const jump = diagram.vehicle('tram', point(30, 140), 90, target);
  assert.deepEqual([jump.lng, jump.lat], target);
});

test('opposite runs sharing a stretch of track stay on the same side of their reference route', () => {
  const west = point(-1600, 0), east = point(1600, 0);
  const through = [point(-1600, -12), point(-700, -12), point(-350, 0), point(350, 0), point(700, -12), point(1600, -12)];
  const inbound = [point(1600, 12), point(700, 12), point(350, 0), point(-350, 0), point(-700, 12), point(-1600, 12)];
  const diagram = new RailDiagram({ trunk: [[west, east], [east, west]], route: [through, inbound] });
  diagram.setZoom(14);
  const crossings = [0, 1].map((part) => {
    const coords = diagram.coordinates('route', part);
    const i = coords.findIndex((p, index) => index > 0 && (p[0] - 137.2) * (coords[index - 1][0] - 137.2) <= 0);
    assert.ok(i > 0);
    return northOf(coords[i]);
  });
  close(crossings[0], crossings[1]);
  close(Math.abs(pixels(crossings[0], 14)), 8);
});

test('platforms with the same name follow their own lines and share one railway label', () => {
  const platforms = [
    { name: '新高岡', kind: 'rail' as const, lng: 137.2, lat: 36.7, lines: ['main'] },
    { name: '新高岡', kind: 'rail' as const, lng: 137.2, lat: point(0, 6)[1], lines: ['local'] },
  ];
  const data: ToyamaDataset = {
    meta: { builtAt: '' }, calendars: {}, stopNames: ['新高岡'], shapes: {}, trips: [], stations: platforms,
    lines: [
      { code: 'main', name: '新幹線', desc: '', color: '#00f', vehicleType: 'shinkansen', feed: 'rail', hasRt: false },
      { code: 'local', name: '城端線', desc: '', color: '#0f0', vehicleType: 'rail', feed: 'rail', hasRt: false },
    ],
    lineTracks: { main: [[point(-1200, 0), point(1200, 0)]], local: [[point(-1200, 6), point(1200, 6)]] },
  };
  const features: Feature<Point>[] = [];
  const map = {
    getZoom: () => 12,
    addSource(id: string, source: { data: FeatureCollection<Point> }) {
      if (id === 'transit-stations') features.push(...source.data.features);
    },
    on() {},
  };
  const { stationPosition } = addRailDiagramSources(map as unknown as MapboxMap, data);
  assert.deepEqual(features.map((f) => [f.properties?.label, f.properties?.major]), [[true, true], [false, false]]);
  close(northOf(stationPosition(platforms[0])), 0);
  close(pixels(northOf(stationPosition(platforms[1])), 12), 8);
});

test('filtering a three-line corridor repositions the visible tracks, vehicles, and shared station together', () => {
  const west = point(-1600, 0), east = point(1600, 0), midpoint = point(0, 0);
  const diagram = new RailDiagram({ a: [[west, east]], b: [[east, west]], c: [[west, east]] });
  diagram.setZoom(12);
  const offset = (line: string) => {
    const v = diagram.vehicle(line, midpoint, 90);
    const vehicle = pixels(northOf([v.lng, v.lat]), 12);
    close(pixels(northOf(diagram.coordinates(line, 0)[0]), 12), vehicle);
    return vehicle;
  };
  const station = () => pixels(northOf(diagram.station(['a', 'b', 'c'], midpoint)), 12);
  close(offset('c'), 16);
  assert.equal(diagram.setVisibleLines(new Set(['b', 'c'])), true);
  close(offset('b'), 0);
  close(offset('c'), 8);
  close(station(), 4);
  assert.equal(diagram.setVisibleLines(new Set(['c'])), true);
  close(offset('c'), 0);
  close(station(), 0);
  assert.equal(diagram.setVisibleLines(new Set(['c', 'bus'])), false);
  assert.equal(diagram.setVisibleLines(new Set(['a', 'b', 'c', 'bus'])), true);
  close(offset('c'), 16);
  close(station(), 8);
});
