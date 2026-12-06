import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createStopProjector, optionalMeasure, polylineLength } from './stop-distances.mjs';

const point = ([lng, lat], measure) => ({ lng, lat, measure });
const a = [137, 36.7];
const b = [137.01, 36.7];
const c = [137.01, 36.71];
const d = [137, 36.71];

test('環状線の起点が終端の座標に近くても全停留所を順に通る', () => {
  const loop = [a, b, c, d, [137, 36.70002]];
  const distances = createStopProjector(loop)([loop[4], b, c, d, loop[4]].map((p) => point(p)));
  assert.deepEqual(distances, loop.map((_, i) => polylineLength(loop.slice(0, i + 1))));
});

test('折り返しで同じ線路を再度通る区間便は、乗降順に対応する復路だけを使う', () => {
  const coords = [a, b, c, b, a];
  const distances = createStopProjector(coords)([c, b].map((p) => point(p)));
  assert.deepEqual(distances, [polylineLength([a, b, c]), polylineLength([a, b, c, b])]);
});

test('分岐で同じ停留所を通り直す便は、支線を往復してから次の停留所に着く', () => {
  const coords = [a, b, c, b, [137.02, 36.7]];
  const distances = createStopProjector(coords)(coords.map((p) => point(p)));
  assert.deepEqual(distances, coords.map((_, i) => polylineLength(coords.slice(0, i + 1))));
});

test('GTFS の独自距離単位を使い、同じ駅の復路を指定できる', () => {
  const coords = [a, b, c, b, a];
  const raw = coords.map((p, i) => point(p, i * 10));
  const distances = createStopProjector(coords, raw)([point(b, 30), point(a)]);
  assert.deepEqual(distances, [polylineLength(coords.slice(0, 4)), polylineLength(coords)]);
});

test('補正後の軌道では未採番の中間点を通り、閉じた経路の途中の測距値を補間する', () => {
  const corrected = [a, b, c, d, a];
  const raw = [point(a, 0), point(c), point(d), point(a, 2)];
  const distances = createStopProjector(corrected, raw)([point(a, 0), point(a, 1), point(a, 2)]);
  assert.deepEqual(distances, [0, Math.round(polylineLength(corrected) / 2), polylineLength(corrected)]);
});

test('欠損した測距値とゼロを区別する', () => {
  assert.equal(optionalMeasure(' 0 '), 0);
  for (const value of [undefined, '', '  ', 'NaN', '-1']) assert.equal(optionalMeasure(value), undefined);
});

test('距離指定のない停留所が測距済みの区間外にある場合は区間内の最近点を使う', () => {
  const coords = [a, b];
  const raw = [point(a, 0), point(b, 10)];
  const distances = createStopProjector(coords, raw)([point(a, 2), point(a), point(b, 6)]);
  assert.deepEqual(distances, [0.2, 0.2, 0.6].map((t) => Math.round(polylineLength(coords) * t)));
});

test('公開データの岩瀬浜循環、まいどはや循環、黒部の循環便は全停留所間を進む', () => {
  const data = JSON.parse(readFileSync(new URL('../public/data/toyama.json', import.meta.url), 'utf8'));
  for (const id of ['tram:3006-1', 'maidohaya:SHP0002', 'bus:501_1_1']) {
    const trip = data.trips.find((item) => item.shapeId === id);
    assert.ok(trip, id);
    assert.ok(trip.stops[0][2] < 30, id);
    assert.ok(trip.stops.at(-1)[2] > data.shapes[id].length - 30, id);
    assert.ok(trip.stops.every((stop, i) => i === 0 || stop[2] > trip.stops[i - 1][2]), id);
  }
});
