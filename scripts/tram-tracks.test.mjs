import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrackMatcher, createTramTrackMatcher } from './tram-tracks.mjs';

function coord(x, y = 0) {
  return [137 + x / 90_000, 36.7 + y / 111_000];
}

function way(nodes, oneway = 0) {
  return { nodes: nodes.map(([id, x, y]) => [id, ...coord(x, y)]), oneway };
}

function metres(points) {
  return points.map(([x, y]) => [Math.round((x - 137) * 90_000), Math.round((y - 36.7) * 111_000) || 0]);
}

test('停留場が線分の途中でも端点へ延長せず、次の停留場まで線路上で折り返せる', () => {
  const match = createTrackMatcher({ line: [way([[1, 0], [2, 300]])] });
  const path = match('line', [coord(40, 3), coord(210, 3), coord(120, 3)]);
  assert.deepEqual(metres(path), [[40, 0], [120, 0], [210, 0], [120, 0]]);
});

test('平行な上下線では、停留場に近い逆方向線から飛ばずに進行可能な線を通る', () => {
  const match = createTrackMatcher({ line: [
    way([[1, 0], [2, 150], [3, 300]], 1),
    way([[4, 0, 4], [5, 150, 4], [6, 300, 4]], -1),
  ] });
  assert.deepEqual(metres(match('line', [coord(290), coord(10)])), [[290, 4], [150, 4], [10, 4]]);
});

test('幅のある鉄道ホームでは候補の探索幅を広げて反対側の本線につなぐ', () => {
  const networks = { rail: [
    way([[1, 0], [2, 300]], 1),
    way([[3, 0, 20], [4, 300, 20]], -1),
  ] };
  const stops = [coord(290), coord(10)];
  assert.throws(() => createTrackMatcher(networks)('rail', stops), /No connected rail track/);
  assert.deepEqual(metres(createTrackMatcher(networks, { parallelTrackMargin: 24 })('rail', stops)),
    [[290, 20], [10, 20]]);
});

test('始終点が同じ環状線は、GTFS の順序どおりに一周する', () => {
  const match = createTrackMatcher({ loop: [way([[1, 0, 0], [2, 200, 0], [3, 200, 200], [4, 0, 200], [1, 0, 0]], 1)] });
  assert.deepEqual(metres(match('loop', [coord(0), coord(200, 200), coord(0)])),
    [[0, 0], [200, 0], [200, 200], [0, 200], [0, 0]]);
});

test('立体交差で座標が一致しても別の OSM ノードには乗り移らない', () => {
  const match = createTrackMatcher({ line: [
    way([[1, -200], [2, 0], [3, 200]]),
    way([[4, 0, -200], [5, 0, 0], [6, 0, 200]]),
  ] });
  assert.throws(() => match('line', [coord(-150), coord(0, 150)]), /No connected line track/);
});

test('万葉線の中新湊・東新湊間では旧 GTFS の直線から約182m離れた実軌道の曲線を通る', () => {
  const match = createTramTrackMatcher();
  const path = match('manyosen', [[137.08866, 36.77515], [137.09871, 36.77799]]);
  const distanceToCurve = Math.min(...path.map(([lng, lat]) =>
    Math.hypot((lng - 137.0922102) * 89_000, (lat - 36.7744106) * 111_000)));
  assert.ok(distanceToCurve < 3);
});
