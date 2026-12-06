import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveTracker } from './liveTracker.ts';
import type { TransitTrip } from './engine.ts';

const MOCK_TRIP: TransitTrip = {
  id: 'tram:test_trip',
  line: 'tram_12',
  service: 'tram:平日',
  headsign: '富山駅',
  shapeId: 'tram:shape',
  start: 28800,
  end: 29400,
  stops: [
    [28800, 28800, 0, 0],
    [28920, 28940, 400, 1],
    [29060, 29080, 800, 2],
    [29200, 29220, 1200, 3],
  ],
};

test('LiveTracker never rolls backward when a tram stops at a red light after advancing', () => {
  const tracker = new LiveTracker();
  const t0 = 1_700_000_000_000;

  // Fix 1 at 100m, glide forward for 20 seconds (60fps simulation)
  let prev = tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 100,
    gpsTimeMs: t0 - 40_000,
    nowMs: t0,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 1,
  }).along;

  for (let s = 1; s <= 20; s++) {
    const res = tracker.update({
      key: MOCK_TRIP.id,
      trip: MOCK_TRIP,
      vehicleType: 'tram',
      snappedAlong: 100,
      gpsTimeMs: t0 - 40_000,
      nowMs: t0 + s * 1000,
      status: 2,
      liveSpeedMps: undefined,
      seqIdx: 1,
    });
    assert.ok(res.along >= prev, `Expected monotonic progress, got ${res.along} < ${prev}`);
    prev = res.along;
  }
  assert.ok(prev > 150, `Expected forward glide past 150m, got ${prev}`);

  // Fix 2 arrives 20s later, but tram barely moved (110m — stopped at a traffic light!)
  for (let s = 21; s <= 35; s++) {
    const res = tracker.update({
      key: MOCK_TRIP.id,
      trip: MOCK_TRIP,
      vehicleType: 'tram',
      snappedAlong: 110,
      gpsTimeMs: t0 - 20_000,
      nowMs: t0 + s * 1000,
      status: 2,
      liveSpeedMps: undefined,
      seqIdx: 1,
    });
    assert.ok(res.along >= prev, `Must NEVER roll back on slower GPS fix (${res.along} < ${prev})`);
    prev = res.along;
  }
});

test('LiveTracker ignores stale out-of-order GPS timestamps and smoothly catches up on newer fixes', () => {
  const tracker = new LiveTracker();
  const t0 = 1_700_000_000_000;

  tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 500,
    gpsTimeMs: t0 - 30_000,
    nowMs: t0,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 2,
  });

  // Stale cached response arrives with older timestamp and earlier position (350m)
  const stale = tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 350,
    gpsTimeMs: t0 - 60_000,
    nowMs: t0 + 5_000,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 1,
  });
  assert.ok(stale.along >= 500, `Stale GPS fix must not roll back vehicle (got ${stale.along})`);

  // Newer GPS fix arrives ahead at 680m — should catch up smoothly over frames rather than teleporting
  const step1 = tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 680,
    gpsTimeMs: t0,
    nowMs: t0 + 6_000,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 2,
  });
  assert.ok(step1.along > stale.along && step1.along < 680, `Expected smooth catch-up step, got ${step1.along}`);
});
