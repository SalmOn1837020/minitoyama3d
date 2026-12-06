import assert from 'node:assert/strict';
import test from 'node:test';
import { collectBusTracks, completeBusShape } from './bus-tracks.mjs';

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
