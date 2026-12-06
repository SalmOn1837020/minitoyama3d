import assert from 'node:assert/strict';
import test from 'node:test';
import { collectBusTracks, completeBusShape, matchBusBoardings } from './bus-tracks.mjs';
import { createStopProjector, polylineLength } from './stop-distances.mjs';

// 地鉄バス 310_1_2 の末尾2点。変換前の GTFS の精度のまま照合する。
const junction = [137.014597044286, 36.74318392];
const terminal = [137.015770937143, 36.7423737];

test('高岡駅降車場への進入路を丸め前の端点から補い、公式端点を保つ', () => {
  const path = completeBusShape([junction, terminal]);
  assert.deepEqual(path[0], junction);
  assert.deepEqual(path.at(-1), terminal);
  assert.ok(path.some(([lng, lat]) => lng === 137.0152285 && lat === 36.7422991));
  assert.deepEqual(completeBusShape(path), path);
});

test('反対方向と事業者が中間点を追加した区間は公式形状を採用する', () => {
  const reverse = [terminal, junction];
  const revised = [junction, [137.01524, 36.74231], terminal];
  assert.deepEqual(completeBusShape(reverse), reverse);
  assert.deepEqual(completeBusShape(revised), revised);
});

test('往復と区間便で共有する道路を1度だけ描き、分岐をすべて残す', () => {
  const a = [137, 36], b = [137.01, 36], c = [137.02, 36], d = [137.01, 36.01];
  const tracks = collectBusTracks([[a, b, c], [c, b, a], [d, b, b, c]]);
  assert.deepEqual(tracks, [[a, b, c], [d, b]]);
});

const hospital = [137.440177394032, 36.8722585530892];
const station = [137.434327277143, 36.8705502599999];
const stop = (stopId, [lng, lat]) => ({ stopId, lng, lat });

test('黒崎から小中へ進む便は国道東側で停車し、最勝寺発着の別経路を保持する', () => {
  const kurosaki = [137.20971445, 36.65092553];
  const yard = [137.210564451905, 36.6423958199998];
  const intersection = [137.209464486204, 36.6424371280595];
  const konaka = [137.209342218571, 36.63726346];
  const boarding = matchBusBoardings([kurosaki, yard, intersection, konaka]);
  const [, arrival] = boarding.relocateStops([stop('313_01', kurosaki), stop('314_01', yard)]);
  assert.ok(Math.abs(arrival.lat - 36.644221) < 0.000001);
  assert.ok(boarding.path.every(([lng]) => lng < 137.20972));
  assert.ok(boarding.path.every((p, i) => i === 0 || p[1] < boarding.path[i - 1][1]));
  assert.ok(boarding.path.some(([lng, lat]) => lng === arrival.lng && lat === arrival.lat));
  assert.equal(matchBusBoardings([yard, intersection, konaka]), undefined);
  assert.equal(matchBusBoardings([konaka, intersection, yard]), undefined);
});

test('黒部駅を再訪する便では病院からの到着だけを北向きの乗り場に合わせる', () => {
  const raw = [station, hospital, station];
  const boarding = matchBusBoardings(raw);
  const positions = [stop('2228_01', station), stop('2230_02', hospital), stop('2228_01', station)];
  const corrected = boarding.relocateStops(positions);
  assert.deepEqual(corrected.slice(0, 2), positions.slice(0, 2));
  const bay = [corrected[2].lng, corrected[2].lat];
  assert.deepEqual(boarding.path.at(-1), bay);
  assert.ok(boarding.path.at(-2)[1] < bay[1]);
  assert.ok(Math.abs(bay[0] - 137.434579) < 0.000001 && Math.abs(bay[1] - 36.869947) < 0.000001);
  const distances = createStopProjector(boarding.path)(corrected);
  assert.equal(distances[0], 0);
  assert.equal(distances[2], polylineLength(boarding.path));
  assert.deepEqual(boarding.relocateMeasurePoints(positions)[2], corrected[2]);
});

test('黒部の経由便は広場の北端で公道に復帰し、公式の進入路が更新されたら補正を外す', () => {
  const island = [137.434677722023, 36.8703748279532];
  const road = [137.433786780221, 36.8727938570797];
  const boarding = matchBusBoardings([hospital, station, island, road]);
  assert.deepEqual(boarding.path.at(-1), road);
  assert.ok(boarding.path.some(([lng, lat]) => lng === 137.4345905 && lat === 36.8706303));
  assert.ok(!boarding.path.includes(island));
  assert.equal(matchBusBoardings([station, hospital]), undefined);
  assert.equal(matchBusBoardings([hospital, road, station]), undefined);
  assert.equal(matchBusBoardings([hospital, station, road]), undefined);
  assert.equal(matchBusBoardings(boarding.path), undefined);
});
