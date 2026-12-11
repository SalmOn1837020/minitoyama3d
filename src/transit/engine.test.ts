import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildShapeIndex,
  computeActiveVehicles,
  computeStationDepartures,
  findNearestSignal,
  findOsmZone,
  isServiceActive,
  OSM_FLAG_BRIDGE,
  OSM_FLAG_DEDICATED,
  OSM_FLAG_EMBEDDED,
  OSM_FLAG_RAIL,
  pointAlongShape,
  resolveTripRealtime,
  snapToShape,
  type OsmZoneSegment,
  type ToyamaDataset,
} from './engine.ts';
import { LiveTracker } from './liveTracker.ts';
import { GTFS_RT_FEEDS, selectTripUpdateFeeds } from './rtFeeds.ts';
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
    assert.ok(v.lat > 36.2 && v.lat < 37.1, `lat out of Toyama bounds: ${v.lat}`);
    assert.ok(v.lng > 136.6 && v.lng < 137.9, `lng out of Toyama bounds: ${v.lng}`);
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
    // 事業者の運賃表における泊〜石動の営業キロは83.9 km。
    ['rail:ainokaze_fwd', 300, 83_600, 84_200],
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

test('railway station chainage follows the correct platforms in both directions', () => {
  for (const id of ['ainokaze', 'jr_himi', 'jr_johana', 'chitetsu_main']) {
    const fwd = dataset.trips.find((t) => t.shapeId === `rail:${id}_fwd`)!;
    const rev = dataset.trips.find((t) => t.shapeId === `rail:${id}_rev`)!;
    const shape = dataset.shapes[fwd.shapeId];
    for (const [i, stop] of fwd.stops.entries()) {
      const opposite = rev.stops[rev.stops.length - 1 - i];
      assert.equal(opposite[3], stop[3]);
      assert.equal(stop[2] + opposite[2], shape.length);
      if (i > 0) assert.ok(stop[2] > fwd.stops[i - 1][2], dataset.stopNames[stop[3]]);
    }
  }
  const trip = dataset.trips.find((t) => t.shapeId === 'rail:ainokaze_fwd')!;
  const kosugi = trip.stops.find((s) => dataset.stopNames[s[3]] === '小杉')!;
  const point = pointAlongShape(dataset.shapes[trip.shapeId].coords, shapeIndex.get(trip.shapeId)!, kosugi[2]);
  assert.ok(Math.hypot((point.lng - 137.09257) * 89_300, (point.lat - 36.72074) * 111_000) < 30);
  assert.ok(dataset.stations.some((s) => s.name === '小杉' && Math.abs(s.lng - point.lng) < 0.0001));
});

test('the bus map covers every scheduled shape, with shared edges drawn once per operator', () => {
  function edges(coords: [number, number][]) {
    return coords.slice(1).map((end, i) => [coords[i].join(','), end.join(',')].sort().join(';'));
  }
  for (const line of dataset.lines.filter((line) => line.vehicleType === 'bus')) {
    const rendered = dataset.lineTracks[line.code].flatMap(edges);
    const shapeIds = new Set(dataset.trips.filter((trip) => trip.line === line.code).map((trip) => trip.shapeId));
    const needed = new Set([...shapeIds].flatMap((id) => edges(dataset.shapes[id].coords)));
    assert.equal(new Set(rendered).size, rendered.length, line.code);
    assert.deepEqual(new Set(rendered), needed, line.code);
  }
});

test('鉄道の停車位置には所属路線の駅点があり、離れたホームは別々に表示される', () => {
  const platforms = dataset.stations.filter((s) => s.kind === 'rail');
  const checked = new Set<string>();
  for (const trip of dataset.trips) {
    if (!trip.shapeId.endsWith('_fwd') || !trip.shapeId.startsWith('rail:') || checked.has(trip.shapeId)) continue;
    checked.add(trip.shapeId);
    for (const [, , distance, nameId] of trip.stops) {
      const name = dataset.stopNames[nameId];
      const point = pointAlongShape(dataset.shapes[trip.shapeId].coords, shapeIndex.get(trip.shapeId)!, distance);
      const matches = platforms.filter((s) => s.name === name && s.lines?.includes(trip.line));
      assert.ok(matches.some((s) =>
        Math.hypot((s.lng - point.lng) * 89_300, (s.lat - point.lat) * 111_000) <= 25), `${trip.line}/${name}`);
    }
  }
  assert.deepEqual(platforms.filter((s) => s.name === '新高岡').map((s) => s.lines).sort(),
    [['jr_johana'], ['shinkansen']]);
  assert.deepEqual(platforms.find((s) => s.name === '富山' && s.lines?.includes('ainokaze'))?.lines?.slice().sort(),
    ['ainokaze', 'jr_takayama']);
});

test('新高岡ではホームを分けても発車案内に城端線と新幹線の両方が載る', () => {
  const departures = computeStationDepartures({
    dataset, lineByCode, stationName: '新高岡', epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: null, liveMode: false, visibleLines: allLines, limit: 40,
  });
  assert.ok(departures.some((departure) => departure.line === 'jr_johana'));
  assert.ok(departures.some((departure) => departure.line === 'shinkansen'));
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

test('live GTFS-RT derives real-time delay from StopTimeEvent.time and projects vehicles smoothly forward along the track', () => {
  const sampleTrip = dataset.trips.find(
    (t) => t.line === 'tram_12' && t.service === 'tram:平日' && t.stops.length >= 8 && t.start <= 8 * 3600 && t.end >= 8 * 3600,
  );
  assert.ok(sampleTrip, 'Expected an active weekday Toyama Tram trip at 08:00');
  const shape = dataset.shapes[sampleTrip.shapeId];
  const cum = shapeIndex.get(sampleTrip.shapeId)!;

  // Place GPS anchor just past stop index 2, heading toward stop index 3 (1-based stopSequence = 4)
  const prevStop = sampleTrip.stops[2];
  const targetStop = sampleTrip.stops[3];
  const anchorAlong = prevStop[2] + Math.min(40, (targetStop[2] - prevStop[2]) * 0.25);
  const anchorPt = pointAlongShape(shape.coords, cum, anchorAlong);

  const dayStartMs = Date.parse('2026-06-08T00:00:00+09:00');
  const delaySec = 240; // +4 min late, encoded via predicted arrival.time only (like buscatch.jp)
  const predArrEpochSec = Math.floor((dayStartMs + (targetStop[0] + delaySec) * 1000) / 1000);
  const anchorEpochSec = predArrEpochSec - 45;

  const rtInfo = resolveTripRealtime(sampleTrip, {
    feed: 'tram',
    tripId: sampleTrip.id,
    routeId: '',
    delay: 0,
    stopDelays: [{ stopId: '', stopSequence: 4, time: predArrEpochSec }],
  });
  assert.equal(rtInfo.delaySec, delaySec, 'Expected +240s delay derived from predicted arrival epoch');

  const rt = {
    fetchedAt: anchorEpochSec * 1000,
    feedTimestamp: anchorEpochSec,
    vehicles: [
      {
        id: 'tram:live_proj_test',
        feed: 'tram' as const,
        tripId: sampleTrip.id,
        routeId: '',
        vehicleId: 'live_proj_test',
        label: '9001',
        lat: anchorPt.lat,
        lng: anchorPt.lng,
        stopSequence: 4,
        status: 2,
        timestamp: anchorEpochSec,
      },
    ],
    tripUpdates: [
      {
        feed: 'tram' as const,
        tripId: sampleTrip.id,
        routeId: '',
        delay: 0,
        stopDelays: [{ stopId: '', stopSequence: 4, time: predArrEpochSec }],
      },
    ],
  };

  const atFix = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: anchorEpochSec * 1000,
    rt,
    liveMode: true,
    visibleLines: new Set([sampleTrip.line]),
  }).find((v) => v.tripId === sampleTrip.id);

  const after25s = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: (anchorEpochSec + 25) * 1000,
    rt,
    liveMode: true,
    visibleLines: new Set([sampleTrip.line]),
  }).find((v) => v.tripId === sampleTrip.id);

  assert.ok(atFix && after25s, 'Expected projected live vehicle at both timestamps');
  assert.equal(after25s.delaySec, delaySec);
  assert.ok(after25s.upcomingStops.length > 0);
  assert.ok(
    after25s.upcomingStops[0].lat > 36.5 && after25s.upcomingStops[0].lng > 136.9,
    'Expected upcomingStops to carry geographic coordinates for Window-View beacons',
  );

  const along0 = snapToShape(shape.coords, cum, atFix.lng, atFix.lat).along;
  const along25 = snapToShape(shape.coords, cum, after25s.lng, after25s.lat).along;
  assert.ok(
    along25 > along0 + 30,
    `Expected live tram to advance smoothly along track over 25s (got ${along0.toFixed(1)}m -> ${along25.toFixed(1)}m)`,
  );
  assert.ok(
    along25 <= targetStop[2] + 5,
    `Expected projected tram not to overshoot target stop before predicted arrival`,
  );
});

test('dataset includes tram and bus traffic signals and detects live signal-wait away from transit stops', () => {
  const signals = dataset.signals ?? [];
  assert.ok(signals.length >= 200, `Expected >= 200 corridor traffic signals, got ${signals.length}`);
  assert.ok(signals.some((s) => s.kind === 'tram'), 'Expected tram/Manyosen traffic signals');
  assert.ok(signals.some((s) => s.kind === 'bus'), 'Expected Chitetsu bus traffic signals');

  // Find a tram or bus trip segment that passes a traffic signal > 45m away from all stops on that trip
  let matchedTrip = null;
  let matchedSignal = null;
  for (const trip of dataset.trips) {
    if (trip.line !== 'tram_12' && trip.line !== 'chitetsu_bus') continue;
    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!shape || !cum) continue;
    for (const sig of signals) {
      const snap = snapToShape(shape.coords, cum, sig.lng, sig.lat);
      if (snap.distanceMeters > 20) continue;
      const minStopDist = Math.min(...trip.stops.map((s) => Math.abs(snap.along - s[2])));
      if (minStopDist > 50) {
        matchedTrip = trip;
        matchedSignal = sig;
        break;
      }
    }
    if (matchedTrip) break;
  }
  assert.ok(matchedTrip && matchedSignal, 'Expected a transit trip crossing a mid-block traffic signal');

  const hit = findNearestSignal(signals, matchedSignal.lng, matchedSignal.lat, 45);
  assert.equal(hit?.signal.id, matchedSignal.id);

  // Two consecutive GPS fixes 20s apart at the same signal -> measured speed 0 -> recognized as signal wait
  const tracker = new LiveTracker();
  const t0 = Date.parse('2026-06-08T08:15:00+09:00');
  const makeRt = (tsMs: number, status = 2) => ({
    fetchedAt: tsMs,
    feedTimestamp: Math.floor(tsMs / 1000),
    vehicles: [
      {
        id: 'sig_test_v1',
        feed: (matchedTrip!.line === 'chitetsu_bus' ? 'bus' : 'tram') as 'bus' | 'tram',
        tripId: matchedTrip!.id,
        routeId: '',
        vehicleId: 'sig_test_v1',
        label: 'TEST',
        lat: matchedSignal!.lat,
        lng: matchedSignal!.lng,
        status,
        timestamp: Math.floor(tsMs / 1000),
      },
    ],
    tripUpdates: [],
  });

  computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: t0,
    rt: makeRt(t0 - 20_000),
    liveMode: true,
    visibleLines: new Set([matchedTrip.line]),
    liveTracker: tracker,
  });

  const waiting = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: t0 + 20_000,
    rt: makeRt(t0),
    liveMode: true,
    visibleLines: new Set([matchedTrip.line]),
    liveTracker: tracker,
  }).find((v) => v.tripId === matchedTrip!.id);

  assert.ok(waiting?.waitingSignalId, 'Expected stationary vehicle near signal away from stops to be flagged as waitingSignalId');
  assert.equal(waiting.waitingSignalId, matchedSignal.id);
  assert.equal(waiting.stopped, true);

  // STOPPED_AT (status === 1) must NOT be flagged as signal wait
  const atStop = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: t0 + 21_000,
    rt: makeRt(t0, 1),
    liveMode: true,
    visibleLines: new Set([matchedTrip.line]),
    liveTracker: tracker,
  }).find((v) => v.tripId === matchedTrip!.id);
  assert.equal(atStop?.waitingSignalId, undefined, 'STOPPED_AT transit stop must not be misclassified as signal wait');
});

test('dataset includes Toyama OSM crossings and infrastructure zones with vehicle-type isolation and bridge elevation', () => {
  assert.ok((dataset.crossings?.length ?? 0) >= 30, `Expected >= 30 OSM level crossings, got ${dataset.crossings?.length ?? 0}`);
  assert.ok((dataset.osmZones?.length ?? 0) >= 1000, `Expected >= 1000 OSM zone segments, got ${dataset.osmZones?.length ?? 0}`);

  // Rail viaduct at 8.5m vs road underneath at 40 km/h (11.1 m/s) ground level: vehicles must only match their own mode
  const zones: OsmZoneSegment[] = [
    [137.210, 36.700, 137.212, 36.700, 30.6, 8.5, OSM_FLAG_RAIL | OSM_FLAG_BRIDGE],
    [137.210, 36.70002, 137.212, 36.70002, 11.1, 0, 0],
    [137.210, 36.70003, 137.212, 36.70003, 0, 0, OSM_FLAG_EMBEDDED],
    [137.230, 36.750, 137.232, 36.750, 16.7, 6, OSM_FLAG_DEDICATED | OSM_FLAG_BRIDGE],
  ];

  const railHit = findOsmZone(zones, 137.211, 36.700, 'rail');
  assert.equal(railHit?.elevOffsetM, 8.5);
  assert.equal(railHit?.maxSpeedMps, 30.6);

  const busHit = findOsmZone(zones, 137.211, 36.700, 'bus');
  assert.equal(busHit?.elevOffsetM, 0, 'Bus passing under rail viaduct must not inherit rail bridge height');
  assert.equal(busHit?.maxSpeedMps, 11.1);

  const streetTramHit = findOsmZone(zones, 137.211, 36.70003, 'tram');
  assert.equal(streetTramHit?.maxSpeedMps, 11.1, 'Street-running tram should inherit road maxspeed when untagged');

  const dedicatedTramBridge = findOsmZone(zones, 137.231, 36.750, 'tram');
  assert.equal(dedicatedTramBridge?.elevOffsetM, 6);
  assert.equal((dedicatedTramBridge?.flags ?? 0) & OSM_FLAG_DEDICATED, OSM_FLAG_DEDICATED);

  // vehicleModelAltitude lifts rail/tram/bus onto OSM bridges while keeping ground-level defaults intact
  assert.equal(vehicleModelAltitude({ vehicleType: 'rail', altitudeMeters: 6 }, 0), 6.6);
  assert.equal(vehicleModelAltitude({ vehicleType: 'tram', altitudeMeters: 6 }, 2), 8.6);
  assert.equal(vehicleModelAltitude({ vehicleType: 'shinkansen', altitudeMeters: 8.5 }, 0), 8.5);
});

test('Toyama prefecture-wide GTFS feeds cover Kaetsuno and municipal community buses within Worker subrequest budget', () => {
  assert.equal(GTFS_RT_FEEDS.length, 25);
  const allActive = GTFS_RT_FEEDS.map((f) => ({ key: f.key, vehicleCount: 2 }));
  const selectedTu = selectTripUpdateFeeds(allActive, 48 - GTFS_RT_FEEDS.length);
  assert.ok(GTFS_RT_FEEDS.length + selectedTu.length <= 48, 'Total Worker subrequests must stay <= 48 (< 50 free-tier cap)');
  assert.equal(selectedTu[0].key, 'tram');
  assert.ok(selectedTu.some((f) => f.key === 'kaetsuno'));
  assert.ok(selectedTu.some((f) => f.key === 'sekaiisan'));
  assert.ok(selectedTu.some((f) => f.key === 'maidohaya'));

  // Quiet evening: only active feeds fetch TripUpdates
  const partialActive = GTFS_RT_FEEDS.map((f) => ({ key: f.key, vehicleCount: f.key === 'imizu' || f.key === 'kaetsuno' ? 1 : 0 }));
  assert.deepEqual(selectTripUpdateFeeds(partialActive).map((f) => f.key), ['kaetsuno', 'imizu']);

  // Verify dataset contains Kaetsuno and municipal community bus trips with hasRt enabled
  const kaetsunoTrip = dataset.trips.find((t) => t.line === 'kaetsuno_bus');
  const communityTrip = dataset.trips.find((t) => t.line === 'community_bus' && t.id.startsWith('imizu:'));
  assert.ok(kaetsunoTrip, 'Expected Kaetsuno general bus trips in dataset');
  assert.ok(communityTrip, 'Expected Imizu community bus trips in dataset');
  for (const code of ['kaetsuno_bus', 'sekaiisan_bus', 'maidohaya_bus', 'community_bus']) {
    assert.equal(lineByCode.get(code)?.hasRt, true, `Expected ${code} to have hasRt enabled`);
  }

  // Verify live GTFS-RT vehicle on Imizu community bus matches its static trip and snaps cleanly
  const shape = dataset.shapes[communityTrip.shapeId];
  const mid = shape.coords[Math.floor(shape.coords.length / 2)];
  const t0 = Date.parse('2026-06-08T10:00:00+09:00');
  const live = computeActiveVehicles({
    dataset,
    shapeIndex,
    tripById,
    lineByCode,
    epochMs: t0,
    rt: {
      fetchedAt: t0,
      feedTimestamp: Math.floor(t0 / 1000),
      vehicles: [
        {
          id: 'imizu:v1',
          feed: 'imizu',
          tripId: communityTrip.id,
          routeId: '',
          vehicleId: 'v1',
          label: 'きときと1号',
          lng: mid[0],
          lat: mid[1],
          timestamp: Math.floor(t0 / 1000),
        },
      ],
      tripUpdates: [],
    },
    liveMode: true,
    visibleLines: new Set(['community_bus']),
  });
  const hit = live.find((v) => v.tripId === communityTrip.id);
  assert.ok(hit, 'Expected live Imizu community bus vehicle to match static trip');
  assert.equal(hit.source, 'live');
  assert.equal(hit.line, 'community_bus');
});
