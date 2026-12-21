import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveBusStops } from './busStops.ts';
import { computeStationDepartures, type ToyamaDataset } from './engine.ts';

const dataset = JSON.parse(
  fs.readFileSync(new URL('../../public/data/toyama.json', import.meta.url), 'utf8'),
) as ToyamaDataset;
const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
const allLines = new Set(dataset.lines.map((l) => l.code));

test('deriveBusStops extracts unique Toyama bus stops with valid coordinates and serving lines', () => {
  const stops = deriveBusStops(dataset);
  assert.ok(stops.length >= 2000, `Expected >= 2000 bus stops, got ${stops.length}`);

  for (const s of stops) {
    assert.equal(s.kind, 'bus');
    assert.ok(s.name.length > 0);
    assert.ok(s.lines.length >= 1);
    assert.ok(s.lng >= 136.5 && s.lng <= 137.9, `Out-of-range lng ${s.lng} for ${s.name}`);
    assert.ok(s.lat >= 36.1 && s.lat <= 37.1, `Out-of-range lat ${s.lat} for ${s.name}`);
  }

  const busSample = stops.find((s) => s.lines.includes('chitetsu_bus'));
  assert.ok(busSample, 'Expected at least one Chitetsu Bus stop');

  const deps = computeStationDepartures({
    dataset,
    lineByCode,
    stationName: busSample.name,
    epochMs: Date.parse('2026-06-08T08:00:00+09:00'),
    rt: null,
    liveMode: false,
    visibleLines: allLines,
    limit: 5,
  });
  assert.ok(Array.isArray(deps));
});
