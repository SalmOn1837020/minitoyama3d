import test from 'node:test';
import assert from 'node:assert/strict';
import { computeNextPollDelayMs, LiveTracker } from './liveTracker.ts';
import { snapToShape, type TransitTrip } from './engine.ts';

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

test('LiveTracker resets dwell-polluted speed on stopSequence departure and fuses TripUpdates arrival time', () => {
  const tracker = new LiveTracker();
  const t0 = 1_700_000_000_000;

  // Vehicle stopped at stop 1 (400m)
  tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 400,
    gpsTimeMs: t0 - 20_000,
    nowMs: t0,
    status: 1,
    liveSpeedMps: 0,
    seqIdx: 1,
  });

  // 20s later: departed stop 1 -> seqIdx advances to 2, only 15m past stop (low 2-point avg = 0.75 m/s)
  // TripUpdates predicts arriving at stop 2 (800m) in 50s -> ~7.7 m/s expected speed
  const stopTimes = new Map<number, number>([[2, 29050]]);
  let along = 400;
  for (let s = 1; s <= 12; s++) {
    const res = tracker.update({
      key: MOCK_TRIP.id,
      trip: MOCK_TRIP,
      vehicleType: 'tram',
      snappedAlong: 415,
      gpsTimeMs: t0,
      nowMs: t0 + s * 1000,
      status: 2,
      liveSpeedMps: undefined,
      seqIdx: 2,
      stopTimeByIdx: stopTimes,
      gpsSecOfDay: 29000,
    });
    along = res.along;
  }
  assert.ok(along > 475, `Departed vehicle should accelerate using TripUpdates speed instead of crawling (got ${along})`);
});

test('LiveTracker caps slow road approach before upcoming traffic signal and flags stale GPS age', () => {
  const tracker = new LiveTracker();
  const t0 = 1_700_000_000_000;

  tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 100,
    gpsTimeMs: t0 - 20_000,
    nowMs: t0,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 1,
  });

  // Slow crawl (2.0 m/s) approaching traffic signal at 165m
  let res = tracker.update({
    key: MOCK_TRIP.id,
    trip: MOCK_TRIP,
    vehicleType: 'tram',
    snappedAlong: 140,
    gpsTimeMs: t0,
    nowMs: t0 + 1_000,
    status: 2,
    liveSpeedMps: undefined,
    seqIdx: 1,
    nextSignalAlong: 165,
  });
  for (let s = 2; s <= 50; s++) {
    res = tracker.update({
      key: MOCK_TRIP.id,
      trip: MOCK_TRIP,
      vehicleType: 'tram',
      snappedAlong: 140,
      gpsTimeMs: t0,
      nowMs: t0 + s * 1000,
      status: 2,
      liveSpeedMps: undefined,
      seqIdx: 1,
      nextSignalAlong: 165,
    });
  }
  assert.ok(res.along <= 165.01, `Slowly approaching tram must cap at signal stop line 165m (got ${res.along})`);
  assert.equal(res.gpsAgeSec, 50);
  assert.equal(res.stale, true);
});

test('snapToShape prefers the matching-direction lane when preferredBearing is given', () => {
  // Out-and-back parallel corridor: northbound (along 0..200m) then southbound (along 205..405m) ~5m apart
  const coords: [number, number][] = [
    [137.2130, 36.7000],
    [137.2130, 36.7018],
    [137.21306, 36.7018],
    [137.21306, 36.7000],
  ];
  const cum = [0, 200, 205, 405];
  // Point sits slightly closer to northbound lane, but vehicle heading is due south (180 deg)
  const snappedSouth = snapToShape(coords, cum, 137.21301, 36.7009, 0, Infinity, 180);
  assert.ok(snappedSouth.along > 205, `Southbound bearing should snap to southbound lane (got along=${snappedSouth.along})`);
  const snappedNorth = snapToShape(coords, cum, 137.21305, 36.7009, 0, Infinity, 1);
  assert.ok(snappedNorth.along < 200, `Northbound bearing should snap to northbound lane (got along=${snappedNorth.along})`);
});

test('computeNextPollDelayMs schedules right after expected upstream publish cadence', () => {
  const base = 1_700_000_000_000;
  // Last feed was 14s ago on a 20s cycle -> target is +21.5s -> 7.5s remaining
  const delay1 = computeNextPollDelayMs({
    lastFeedTimeMs: base,
    estimatedPeriodMs: 20_000,
    serverNowMs: base + 14_000,
    hadFreshUpdate: true,
  });
  assert.equal(delay1, 7_500);

  // Already past expected publish without fresh update -> quick 3s retry
  const delay2 = computeNextPollDelayMs({
    lastFeedTimeMs: base,
    estimatedPeriodMs: 20_000,
    serverNowMs: base + 23_000,
    hadFreshUpdate: false,
  });
  assert.equal(delay2, 3_000);
});

test('LiveTracker allows higher tram speed on dedicated right-of-way than street-running track', () => {
  const dedicated = new LiveTracker();
  const street = new LiveTracker();
  const t0 = 1_700_000_000_000;

  // Simulate fast Portram/Manyosen movement (15 m/s = 54 km/h) on dedicated vs street-running zone
  const run = (tracker: LiveTracker, dedicatedTrack: boolean, zoneMaxSpeedMps: number): number => {
    tracker.update({
      key: MOCK_TRIP.id,
      trip: MOCK_TRIP,
      vehicleType: 'tram',
      snappedAlong: 50,
      gpsTimeMs: t0 - 20_000,
      nowMs: t0,
      status: 2,
      liveSpeedMps: 15,
      seqIdx: 1,
      zoneMaxSpeedMps,
      dedicatedTrack,
    });
    let along = 50;
    for (let s = 1; s <= 15; s++) {
      along = tracker.update({
        key: MOCK_TRIP.id,
        trip: MOCK_TRIP,
        vehicleType: 'tram',
        snappedAlong: 50,
        gpsTimeMs: t0,
        nowMs: t0 + s * 1000,
        status: 2,
        liveSpeedMps: 15,
        seqIdx: 1,
        zoneMaxSpeedMps,
        dedicatedTrack,
      }).along;
    }
    return along;
  };

  const dedicatedAlong = run(dedicated, true, 16.7);
  const streetAlong = run(street, false, 11.1);
  assert.ok(dedicatedAlong > streetAlong + 20, `Dedicated tram (${dedicatedAlong}) should advance faster than street tram (${streetAlong})`);
});
