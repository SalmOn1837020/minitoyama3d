import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildShapeIndex,
  computeActiveTrams,
  pointAlongShape,
  resolveServiceId,
  snapToShape,
  type TramDataset,
} from './engine.ts';

const dataset: TramDataset = JSON.parse(
  fs.readFileSync(path.resolve('public/data/tram.json'), 'utf8'),
);
const shapeIndex = buildShapeIndex(dataset.shapes);
const holidays = new Set(dataset.holidayDates);
const tripById = new Map(dataset.trips.map((t) => [t.id, t]));
const lineColorByCode = new Map(dataset.lines.map((l) => [l.code, l.color]));
const allLines = new Set(dataset.lines.map((l) => l.code));

test('resolveServiceId distinguishes weekdays, weekends, and holidays in JST', () => {
  // 2026-06-08 (Mon) 08:00 JST -> 平日
  assert.equal(resolveServiceId(Date.parse('2026-06-08T08:00:00+09:00'), holidays), '平日');
  // 2026-06-07 (Sun) 08:00 JST -> 土日祝
  assert.equal(resolveServiceId(Date.parse('2026-06-07T08:00:00+09:00'), holidays), '土日祝');
  // 2026-03-20 (Vernal Equinox holiday) -> 土日祝
  assert.equal(resolveServiceId(Date.parse('2026-03-20T08:00:00+09:00'), holidays), '土日祝');
});

test('weekday morning rush (08:00 JST) has active scheduled trams on multiple lines', () => {
  const trams = computeActiveTrams({
    dataset,
    shapeIndex,
    holidays,
    tripById,
    lineColorByCode,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: null,
    liveMode: false,
    visibleLines: allLines,
  });
  assert.ok(trams.length >= 10, `Expected >= 10 morning rush trams, got ${trams.length}`);
  for (const t of trams) {
    assert.ok(t.lat > 36.6 && t.lat < 36.8, `lat out of Toyama bounds: ${t.lat}`);
    assert.ok(t.lng > 137.1 && t.lng < 137.3, `lng out of Toyama bounds: ${t.lng}`);
    assert.ok(t.bearing >= 0 && t.bearing < 360, `invalid bearing: ${t.bearing}`);
  }
});

test('GTFS-RT live vehicle snaps to track shape and overrides scheduled entry for same trip', () => {
  const sampleTrip = dataset.trips.find((t) => t.service === '平日' && t.start <= 8 * 3600 && t.end >= 8 * 3600);
  assert.ok(sampleTrip, 'Expected at least one active weekday trip at 08:00');
  const shape = dataset.shapes[sampleTrip.shapeId];
  const cum = shapeIndex.get(sampleTrip.shapeId)!;
  const mid = pointAlongShape(shape.coords, cum, shape.length / 2);

  // Offset GPS slightly (~10m) to verify track snapping
  const snapped = snapToShape(shape.coords, cum, mid.lng + 0.0001, mid.lat);
  assert.ok(snapped.distanceMeters < 20, `Expected snap distance < 20m, got ${snapped.distanceMeters}`);

  const trams = computeActiveTrams({
    dataset,
    shapeIndex,
    holidays,
    tripById,
    lineColorByCode,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: {
      fetchedAt: Date.now(),
      feedTimestamp: 1796557623,
      vehicles: [
        {
          id: 'VPtest',
          tripId: sampleTrip.id,
          routeId: sampleTrip.routeId,
          vehicleId: 'chitetsu_tram_test',
          label: '9001',
          lat: mid.lat + 0.00005,
          lng: mid.lng + 0.00005,
          status: 2,
          timestamp: 1796557623,
        },
      ],
      tripUpdates: [{ tripId: sampleTrip.id, routeId: sampleTrip.routeId, delay: 120, stopDelays: [] }],
    },
    liveMode: true,
    visibleLines: allLines,
  });

  const matching = trams.filter((t) => t.tripId === sampleTrip.id);
  assert.equal(matching.length, 1, 'Live trip must not be duplicated with schedule trip');
  assert.equal(matching[0].source, 'live');
  assert.equal(matching[0].delaySec, 120);
});
