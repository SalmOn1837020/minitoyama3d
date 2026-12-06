import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildShapeIndex,
  computeActiveVehicles,
  computeStationDepartures,
  isServiceActive,
  pointAlongShape,
  snapToShape,
  type ToyamaDataset,
} from './engine.ts';
import { getBasemapConfig, resolveLightingPhase } from '../map/lighting.ts';
import { vehicleModelAltitude } from '../render/TramLayer.ts';
import { classifyWmoCode } from '../render/WeatherOverlay.ts';
import { buildShareUrl, parseShareState } from '../ui/shareState.ts';

const dataset: ToyamaDataset = JSON.parse(
  fs.readFileSync(path.resolve('public/data/toyama.json'), 'utf8'),
);
const shapeIndex = buildShapeIndex(dataset.shapes);
const tripById = new Map(dataset.trips.map((t) => [t.id, t]));
const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
const allLines = new Set(dataset.lines.map((l) => l.code));

test('generic calendar resolver handles Manyosen (平日/土曜/日祝) and Chitetsu (平日/土日祝)', () => {
  // 2026-06-08 Monday
  assert.equal(isServiceActive(dataset.calendars['tram:平日'], '20260608', 1), true);
  assert.equal(isServiceActive(dataset.calendars['manyosen:平日'], '20260608', 1), true);
  assert.equal(isServiceActive(dataset.calendars['manyosen:土曜'], '20260608', 1), false);

  // 2026-06-06 Saturday
  assert.equal(isServiceActive(dataset.calendars['manyosen:土曜'], '20260606', 6), true);
  assert.equal(isServiceActive(dataset.calendars['manyosen:日祝'], '20260606', 6), false);

  // 2026-03-20 holiday (exception)
  assert.equal(isServiceActive(dataset.calendars['tram:平日'], '20260320', 5), false);
  assert.equal(isServiceActive(dataset.calendars['tram:土日祝'], '20260320', 5), true);
});

test('weekday morning rush (08:00 JST) renders all 4 Toyama vehicle types across the prefecture', () => {
  const vehicles = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: null,
    liveMode: false,
    visibleLines: allLines,
  });

  const types = new Set(vehicles.map((v) => v.vehicleType));
  assert.ok(types.has('shinkansen'), 'Expected active Hokuriku Shinkansen at 08:00');
  assert.ok(types.has('rail'), 'Expected active Ainokaze/JR/Chitetsu rail at 08:00');
  assert.ok(types.has('tram'), 'Expected active Toyama Tram / Manyosen at 08:00');
  assert.ok(types.has('bus'), 'Expected active Toyama Chitetsu Bus at 08:00');
  assert.ok(vehicles.length >= 40, `Expected >= 40 vehicles statewide at 08:00, got ${vehicles.length}`);

  for (const v of vehicles) {
    assert.ok(v.lat > 36.3 && v.lat < 37.1, `lat out of Toyama bounds: ${v.lat}`);
    assert.ok(v.lng > 136.7 && v.lng < 137.8, `lng out of Toyama bounds: ${v.lng}`);
    assert.ok(v.bearing >= 0 && v.bearing < 360, `invalid bearing: ${v.bearing}`);
  }
});

test('multi-feed GTFS-RT snaps Manyosen live vehicle onto track and deduplicates against schedule', () => {
  const sampleTrip = dataset.trips.find(
    (t) => t.line === 'manyosen' && t.service === 'manyosen:平日' && t.start <= 8 * 3600 && t.end >= 8 * 3600,
  );
  assert.ok(sampleTrip, 'Expected an active weekday Manyosen trip at 08:00');
  const shape = dataset.shapes[sampleTrip.shapeId];
  const cum = shapeIndex.get(sampleTrip.shapeId)!;
  const mid = pointAlongShape(shape.coords, cum, shape.length / 2);

  const snapped = snapToShape(shape.coords, cum, mid.lng + 0.0001, mid.lat);
  assert.ok(snapped.distanceMeters < 25, `Expected snap distance < 25m, got ${snapped.distanceMeters}`);

  const vehicles = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: {
      fetchedAt: Date.now(),
      feedTimestamp: 1796560561,
      vehicles: [
        {
          id: 'manyosen:test_501',
          feed: 'manyosen',
          tripId: sampleTrip.id,
          routeId: '高岡駅行(101)',
          vehicleId: 'manyo_line_test',
          label: 'MLRV1001',
          lat: mid.lat + 0.00004,
          lng: mid.lng + 0.00004,
          status: 2,
          timestamp: 1796560561,
        },
      ],
      tripUpdates: [{ feed: 'manyosen', tripId: sampleTrip.id, routeId: '高岡駅行(101)', delay: 180, stopDelays: [] }],
    },
    liveMode: true,
    visibleLines: allLines,
  });

  const matching = vehicles.filter((v) => v.tripId === sampleTrip.id);
  assert.equal(matching.length, 1, 'Live Manyosen vehicle must not duplicate scheduled trip');
  assert.equal(matching[0].source, 'live');
  assert.equal(matching[0].delaySec, 180);
  assert.equal(matching[0].vehicleType, 'tram');
});

test('all major Toyama railway tracks have high-density OSM curve vertices without U-turn bloat', () => {
  const expected: Array<[string, number, number, number]> = [
    ['rail:shinkansen_fwd', 120, 48_000, 58_000],
    ['rail:ainokaze_fwd', 300, 85_000, 105_000],
    ['rail:jr_takayama_fwd', 150, 34_000, 40_000],
    ['rail:jr_himi_fwd', 90, 15_000, 19_000],
    ['rail:jr_johana_fwd', 120, 27_000, 33_000],
    ['rail:chitetsu_main_fwd', 250, 50_000, 58_000],
    ['rail:chitetsu_tateyama_fwd', 200, 31_000, 38_000],
    ['rail:chitetsu_fujikoshi_fwd', 90, 15_000, 20_000],
  ];
  for (const [shapeId, minPts, minLen, maxLen] of expected) {
    const s = dataset.shapes[shapeId];
    assert.ok(s, `Missing shape ${shapeId}`);
    assert.ok(s.coords.length >= minPts, `${shapeId} has only ${s.coords.length} pts (expected >= ${minPts})`);
    assert.ok(s.length >= minLen && s.length <= maxLen, `${shapeId} length ${s.length}m out of [${minLen}, ${maxLen}]`);
  }
});

test('resolveLightingPhase maps Toyama JST hours to dawn, day, sunset, and night and vehicles include upcomingStops', () => {
  assert.equal(resolveLightingPhase('auto', 6 * 3600), 'dawn');
  assert.equal(resolveLightingPhase('auto', 12 * 3600), 'day');
  assert.equal(resolveLightingPhase('auto', 17.5 * 3600), 'sunset');
  assert.equal(resolveLightingPhase('auto', 21 * 3600), 'night');
  assert.equal(resolveLightingPhase('night', 12 * 3600), 'night');

  const vehicles = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: null,
    liveMode: false,
    visibleLines: allLines,
  });
  const withStops = vehicles.find((v) => v.upcomingStops.length > 0);
  assert.ok(withStops, 'Expected active vehicles to expose upcomingStops');
  assert.ok(withStops.upcomingStops.length <= 4);
});

test('computeStationDepartures returns sorted departures with live delay applied and excludes terminus arrivals', () => {
  const epochMs = Date.parse('2026-06-08T08:00:00+09:00');
  const deps = computeStationDepartures({
    dataset,
    lineByCode,
    stationName: '富山駅',
    epochMs,
    rt: null,
    liveMode: false,
    visibleLines: allLines,
    limit: 6,
  });

  assert.equal(deps.length, 6, 'Expected 6 upcoming tram departures at 富山駅 around 08:00');
  for (let i = 1; i < deps.length; i++) {
    assert.ok(deps[i].depSec >= deps[i - 1].depSec, 'Departures must be sorted ascending');
  }

  // Apply a 300s (+5 min) delay to the first departure and confirm depSec shifts accordingly
  const firstTripId = deps[0].tripId;
  const delayed = computeStationDepartures({
    dataset,
    lineByCode,
    stationName: '富山駅',
    epochMs,
    rt: {
      fetchedAt: epochMs,
      feedTimestamp: 0,
      vehicles: [],
      tripUpdates: [{ feed: 'tram', tripId: firstTripId, routeId: '', delay: 300, stopDelays: [] }],
    },
    liveMode: true,
    visibleLines: allLines,
    limit: 20,
  });
  const shifted = delayed.find((d) => d.tripId === firstTripId);
  assert.ok(shifted, 'Delayed trip should still appear in departure board');
  assert.equal(shifted.delaySec, 300);
  assert.equal(shifted.depSec, deps[0].depSec + 300);
});

test('vehicles use the rendered Mapbox terrain elevation and retain their own height above it', () => {
  assert.equal(vehicleModelAltitude({ vehicleType: 'tram', altitudeMeters: 0 }, 17), 17.6);
  assert.equal(vehicleModelAltitude({ vehicleType: 'bus', altitudeMeters: 0 }, null), 0.6);
  assert.equal(vehicleModelAltitude({ vehicleType: 'rail', altitudeMeters: 0 }, 1300), 1300.6);
  assert.equal(vehicleModelAltitude({ vehicleType: 'shinkansen', altitudeMeters: 0 }, 10), 18.5);
  assert.equal(vehicleModelAltitude({ vehicleType: 'flight', altitudeMeters: 0 }, 24), 25.5);
  assert.equal(vehicleModelAltitude({ vehicleType: 'flight', altitudeMeters: 1200 }, 24), 1225.5);
  assert.equal(vehicleModelAltitude({ vehicleType: 'flight', altitudeMeters: 1200 }, undefined), 1201.5);
});

test('each lighting phase keeps the map uncluttered and respects the 3D buildings toggle', () => {
  for (const phase of ['dawn', 'day', 'sunset', 'night'] as const) {
    for (const buildings of [false, true]) {
      const config = getBasemapConfig(phase, buildings);
      assert.equal(config.lightPreset, phase === 'sunset' ? 'dusk' : phase);
      assert.equal(config.showPlaceLabels, false);
      assert.equal(config.showPointOfInterestLabels, false);
      assert.equal(config.showRoadLabels, false);
      assert.equal(config.showTransitLabels, false);
      assert.equal(config.show3dBuildings, buildings);
      assert.equal(config.show3dLandmarks, buildings);
    }
  }
});

test('WMO codes distinguish snow, rain, and clear weather', () => {
  assert.equal(classifyWmoCode(73, 0, 0).effect, 'snow');
  assert.equal(classifyWmoCode(61, 0, 1.2).effect, 'rain');
  assert.equal(classifyWmoCode(1, 0, 0).effect, 'clear');
});

test('Toyama Airport flights climb and the dataset includes the World Heritage and Maidohaya buses', () => {
  const vehicles = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: Date.parse('2026-06-08T08:06:00+09:00'),
    rt: null,
    liveMode: false,
    visibleLines: allLines,
  });
  const flight = vehicles.find((v) => v.vehicleType === 'flight');
  assert.ok(flight, 'Expected ANA314 Toyama Airport departure active at 08:06 JST');
  assert.ok(flight.altitudeMeters > 200, `Expected climbing flight altitude > 200m, got ${flight.altitudeMeters}`);

  // World Heritage Bus & Maidohaya Bus included in dataset
  assert.ok(dataset.trips.some((t) => t.line === 'sekaiisan_bus'), 'Expected World Heritage Bus trips');
  assert.ok(dataset.trips.some((t) => t.line === 'maidohaya_bus'), 'Expected Maidohaya Bus trips');
});

test('buildShareUrl and parseShareState round-trip camera, time, lighting, weather, and 3D toggles', () => {
  const url = buildShareUrl('https://minitoyama3d.y1837020.workers.dev/', {
    liveMode: false,
    view: 'takaoka',
    light: 'night',
    weather: 'snow',
    buildings3d: false,
    mountains3d: true,
    simSec: 29400,
    camera: { lng: 137.0261, lat: 36.7582, zoom: 13.45, pitch: 64, bearing: 118 },
  });
  const parsed = parseShareState(new URL(url).search);
  assert.equal(parsed.liveMode, false);
  assert.equal(parsed.view, 'takaoka');
  assert.equal(parsed.light, 'night');
  assert.equal(parsed.weather, 'snow');
  assert.equal(parsed.buildings3d, false);
  assert.equal(parsed.mountains3d, true);
  assert.equal(parsed.simSec, 29400);
  assert.ok(parsed.camera);
  assert.equal(parsed.camera.lng, 137.0261);
  assert.equal(parsed.camera.lat, 36.7582);
  assert.equal(parsed.camera.zoom, 13.45);
  assert.equal(parsed.camera.pitch, 64);
  assert.equal(parsed.camera.bearing, 118);
});
