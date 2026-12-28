import test from 'node:test';
import assert from 'node:assert/strict';
import { buildShareUrl, parseShareState } from './shareState.ts';

test('parseShareState defaults to 3d and parses dim=2d', () => {
  const def = parseShareState('');
  assert.equal(def.dimension, '3d');
  assert.equal(def.liveMode, true);
  assert.equal(def.view, 'city');

  const twoD = parseShareState('?dim=2d&mode=rush&view=takaoka&light=night&t=28800');
  assert.equal(twoD.dimension, '2d');
  assert.equal(twoD.liveMode, false);
  assert.equal(twoD.view, 'takaoka');
  assert.equal(twoD.light, 'night');
  assert.equal(twoD.simSec, 28800);
});

test('buildShareUrl serializes dim=2d and omits dim for default 3d', () => {
  const url2d = buildShareUrl('https://example.com/', {
    dimension: '2d',
    liveMode: true,
    view: 'station',
    light: 'auto',
    weather: 'auto',
    buildings3d: true,
    mountains3d: true,
  });
  const parsed2d = parseShareState(new URL(url2d).search);
  assert.equal(parsed2d.dimension, '2d');
  assert.equal(parsed2d.view, 'station');

  const url3d = buildShareUrl('https://example.com/', {
    dimension: '3d',
    liveMode: true,
    view: 'city',
    light: 'auto',
    weather: 'auto',
    buildings3d: true,
    mountains3d: true,
  });
  assert.equal(new URL(url3d).searchParams.get('dim'), null);
  assert.equal(parseShareState(new URL(url3d).search).dimension, '3d');
});

test('shareState round-trips subset line filter and omits lines when all are visible', () => {
  const all = ['shinkansen', 'tram_12', 'chitetsu_bus'];
  const subsetUrl = buildShareUrl('https://example.com/', {
    dimension: '2d',
    liveMode: true,
    view: 'city',
    light: 'auto',
    weather: 'auto',
    buildings3d: true,
    mountains3d: true,
    lines: ['tram_12', 'chitetsu_bus'],
    allLineCodes: all,
  });
  assert.equal(new URL(subsetUrl).searchParams.get('lines'), 'tram_12,chitetsu_bus');
  assert.deepEqual(parseShareState(new URL(subsetUrl).search).lines, ['tram_12', 'chitetsu_bus']);

  const allUrl = buildShareUrl('https://example.com/', {
    dimension: '2d',
    liveMode: true,
    view: 'city',
    light: 'auto',
    weather: 'auto',
    buildings3d: true,
    mountains3d: true,
    lines: all,
    allLineCodes: all,
  });
  assert.equal(new URL(allUrl).searchParams.get('lines'), null);
});
