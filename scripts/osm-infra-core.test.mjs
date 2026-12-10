import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOsmWay,
  OSM_FLAG_BRIDGE,
  OSM_FLAG_DEDICATED,
  OSM_FLAG_EMBEDDED,
  OSM_FLAG_RAIL,
  OSM_FLAG_TUNNEL,
  parseMaxSpeedMps,
  simplifyCoords,
} from './osm-infra-core.mjs';

test('parseMaxSpeedMps handles km/h, numeric strings, JP presets, and rejects invalid tags', () => {
  assert.equal(parseMaxSpeedMps('40'), 11.1);
  assert.equal(parseMaxSpeedMps('60 km/h'), 16.7);
  assert.equal(parseMaxSpeedMps('JP:urban'), 16.7);
  assert.equal(parseMaxSpeedMps('signals'), 0);
  assert.equal(parseMaxSpeedMps(undefined), 0);
});

test('classifyOsmWay distinguishes dedicated vs embedded trams, bridges, viaducts, and tunnels', () => {
  const dedicatedTram = classifyOsmWay({ railway: 'tram', maxspeed: '60' });
  assert.equal(dedicatedTram.flags, OSM_FLAG_DEDICATED);
  assert.equal(dedicatedTram.maxSpeedMps, 16.7);
  assert.equal(dedicatedTram.elevOffsetM, 0);

  const streetTram = classifyOsmWay({ railway: 'tram', embedded_rails: 'yes', maxspeed: '40' });
  assert.equal(streetTram.flags, OSM_FLAG_EMBEDDED);
  assert.equal(streetTram.maxSpeedMps, 11.1);

  const streetOverlayTram = classifyOsmWay({ railway: 'tram' }, true);
  assert.equal(streetOverlayTram.flags, OSM_FLAG_EMBEDDED);

  const riverBridge = classifyOsmWay({ railway: 'rail', bridge: 'yes', layer: '1' });
  assert.equal(riverBridge.flags, OSM_FLAG_RAIL | OSM_FLAG_BRIDGE);
  assert.equal(riverBridge.elevOffsetM, 6);

  const viaduct = classifyOsmWay({ railway: 'rail', bridge: 'viaduct', layer: '2' });
  assert.equal(viaduct.elevOffsetM, 8.5);

  const tunnel = classifyOsmWay({ railway: 'rail', tunnel: 'yes', layer: '-1' });
  assert.equal(tunnel.flags, OSM_FLAG_RAIL | OSM_FLAG_TUNNEL);
  assert.equal(tunnel.elevOffsetM, 0);
});

test('simplifyCoords reduces colinear points while keeping significant bends', () => {
  const straight = [
    [137.200, 36.700],
    [137.205, 36.700],
    [137.210, 36.700],
  ];
  assert.equal(simplifyCoords(straight, 6).length, 2);

  const bent = [
    [137.200, 36.700],
    [137.205, 36.701],
    [137.210, 36.700],
  ];
  assert.equal(simplifyCoords(bent, 6).length, 3);
});
