import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWifiSparqlTriples, type WifiSpot } from './wifiSpots.ts';

const base = 'http://www.pref.toyama.jp/cms_pfile/00015716/01466646.csv#';
const triple = (s: string, p: string, o: string) => ({
  s: { type: 'uri', value: s },
  p: { type: 'uri', value: `${base}${encodeURIComponent(p)}` },
  o: { type: 'literal', value: o },
});

test('parseWifiSparqlTriples repairs Toyama CSV typos, filters invalid rows, and sanitizes URLs', () => {
  const json = {
    results: {
      bindings: [
        triple('row1', 'ＮＯ', '1'),
        triple('row1', '名称', 'マリエとやま'),
        triple('row1', '緯度', '36.70052'),
        triple('row1', '経度', '37.21397'),
        triple('row1', 'ＳＳＩＤ', 'TOYAMA Free Wi-Fi'),
        triple('row1', 'ＵＲＬ', 'http://www.marier-toyama.co.jp/'),
        triple('row2', 'ＮＯ', '2'),
        triple('row2', '名称', 'ゆずの郷やまぶき'),
        triple('row2', '緯度', '36.581,1'),
        triple('row2', '経度', '136.9926'),
        triple('row2', 'ＵＲＬ', 'javascript:alert(1)'),
        triple('row3', 'ＮＯ', '3'),
        triple('row3', '名称', '範囲外'),
        triple('row3', '緯度', '35.0'),
        triple('row3', '経度', '135.0'),
        triple('row4', 'ＮＯ', '4'),
        triple('row4', '緯度', '36.7'),
        triple('row4', '経度', '137.2'),
      ],
    },
  };

  const spots = parseWifiSparqlTriples(json);
  assert.equal(spots.length, 2);

  const marier = spots.find((s) => s.name === 'マリエとやま');
  assert.ok(marier);
  assert.equal(marier.lng, 137.21397);
  assert.equal(marier.lat, 36.70052);
  assert.equal(marier.url, 'http://www.marier-toyama.co.jp/');

  const yuzu = spots.find((s) => s.name === 'ゆずの郷やまぶき');
  assert.ok(yuzu);
  assert.equal(yuzu.lat, 36.5811);
  assert.equal(yuzu.lng, 136.9926);
  assert.equal(yuzu.url, undefined);
});

test('public/data/wifi.json contains valid Toyama Free Wi-Fi spots including repaired records', () => {
  const data = JSON.parse(
    fs.readFileSync(new URL('../../public/data/wifi.json', import.meta.url), 'utf8'),
  ) as { spots: WifiSpot[] };

  assert.ok(data.spots.length >= 155, `Expected >= 155 Wi-Fi spots, got ${data.spots.length}`);

  for (const s of data.spots) {
    assert.ok(s.id.length > 0);
    assert.ok(s.name.length > 0);
    assert.ok(s.ssid.length > 0);
    assert.ok(s.lat >= 36.1 && s.lat <= 37.1, `Out-of-range lat ${s.lat} for ${s.name}`);
    assert.ok(s.lng >= 136.5 && s.lng <= 137.9, `Out-of-range lng ${s.lng} for ${s.name}`);
    if (s.url) assert.match(s.url, /^https?:\/\//i);
  }

  const marier = data.spots.find((s) => s.name === 'マリエとやま');
  assert.ok(marier, 'Expected マリエとやま in wifi.json');
  assert.equal(marier.lng, 137.21397);

  const kaiwo = data.spots.find((s) => s.name === '海王丸パーク');
  assert.ok(kaiwo, 'Expected 海王丸パーク in wifi.json');
});
