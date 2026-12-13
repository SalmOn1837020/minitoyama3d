import test from 'node:test';
import assert from 'node:assert/strict';
import type { StyleSpecification } from 'maplibre-gl';
import { customizeOpenFreeMapStyle, resolveOpenFreeMapTheme } from './openFreeMapStyle.ts';

test('resolveOpenFreeMapTheme chooses dark basemap at night and light basemap otherwise', () => {
  assert.equal(resolveOpenFreeMapTheme('day'), 'light');
  assert.equal(resolveOpenFreeMapTheme('dawn'), 'light');
  assert.equal(resolveOpenFreeMapTheme('sunset'), 'light');
  assert.equal(resolveOpenFreeMapTheme('night'), 'dark');
});

test('customizeOpenFreeMapStyle removes cluttered POI symbol layers and switches place labels to Japanese-first', () => {
  const input = {
    version: 8,
    sources: {},
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#ffffff' } },
      {
        id: 'poi_transit',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'poi',
        layout: { 'text-field': '{name}' },
      },
      {
        id: 'airport_label',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'aerodrome_label',
        layout: { 'text-field': '{name}' },
      },
      {
        id: 'place_city',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        layout: { 'text-field': '{name:latin}\n{name:nonlatin}', 'text-font': ['Noto Sans Regular'] },
      },
    ],
  } as unknown as StyleSpecification;

  const out = customizeOpenFreeMapStyle(input);
  assert.deepEqual(
    out.layers.map((l) => l.id),
    ['background', 'place_city'],
  );

  const cityLayer = out.layers[1];
  assert.equal(cityLayer.type, 'symbol');
  assert.deepEqual(cityLayer.layout?.['text-field'], ['coalesce', ['get', 'name:ja'], ['get', 'name']]);
});
