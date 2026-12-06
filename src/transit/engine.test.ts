import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildShapeIndex,
  computeActiveVehicles,
  isServiceActive,
  pointAlongShape,
  snapToShape,
  type ToyamaDataset,
} from './engine.ts';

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
