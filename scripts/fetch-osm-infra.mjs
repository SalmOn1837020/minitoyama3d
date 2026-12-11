/**
 * Fetches Toyama OSM transit infrastructure via Overpass API:
 * - Railway level crossings along tram/Manyosen/bus corridors
 * - Dedicated vs street-running tram tracks, rail/road bridges/viaducts/tunnels, and maxspeed tags
 * Writes compact data/traffic/osm-infra.json for embedding into public/data/toyama.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSegmentGrid,
  classifyOsmWay,
  clusterPoints,
  OSM_FLAG_BRIDGE,
  OSM_FLAG_DEDICATED,
  OSM_FLAG_EMBEDDED,
  OSM_FLAG_RAIL,
  OSM_FLAG_TUNNEL,
  simplifyCoords,
} from './osm-infra-core.mjs';

const TOYAMA_JSON = path.resolve('public/data/toyama.json');
const OUT_FILE = path.resolve('data/traffic/osm-infra.json');
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const BBOX = '36.45,136.80,36.98,137.65';
const TRAM_LINES = ['tram_12', 'tram_3', 'tram_456', 'manyosen'];
const BUS_LINES = ['chitetsu_bus', 'kaetsuno_bus', 'maidohaya_bus', 'sekaiisan_bus', 'community_bus'];
const RAIL_LINES = ['shinkansen', 'ainokaze', 'jr_takayama', 'jr_himi', 'jr_johana', 'chitetsu_main', 'chitetsu_tateyama', 'chitetsu_fujikoshi'];
const ROUTE_TOL_M = 28;
const CROSSING_CLUSTER_M = 25;

async function queryOverpass(query, label) {
  console.log(`Querying Overpass (${label})...`);
  let lastErr = null;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'MiniToyama3D/1.0',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(65_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      console.warn(`  Overpass ${url} failed (${label}): ${err instanceof Error ? err.message : err}`);
    }
  }
  throw lastErr ?? new Error(`All Overpass endpoints failed for ${label}`);
}

async function main() {
  const dataset = JSON.parse(fs.readFileSync(TOYAMA_JSON, 'utf8'));
  const tramPolys = TRAM_LINES.flatMap((c) => dataset.lineTracks[c] ?? []);
  const busPolys = BUS_LINES.flatMap((c) => dataset.lineTracks[c] ?? []);
  const railPolys = RAIL_LINES.flatMap((c) => dataset.lineTracks[c] ?? []);

  const tramGrid = buildSegmentGrid(tramPolys);
  const busGrid = buildSegmentGrid(busPolys);
  const allTransitGrid = buildSegmentGrid([...tramPolys, ...busPolys, ...railPolys]);

  // 1. Level crossings + rail/tram ways (dedicated/embedded, bridges/viaducts/tunnels, maxspeed)
  const railData = await queryOverpass(
    `[out:json][timeout:55];(node["railway"="level_crossing"](${BBOX});way["railway"~"^(tram|light_rail|rail)$"](${BBOX}););out body geom;`,
    'crossings & rail/tram ways',
  );

  // 2. Road ways with maxspeed or bridge/tunnel along bus/tram corridors
  const roadData = await queryOverpass(
    `[out:json][timeout:55];(way["highway"~"^(trunk|primary|secondary|tertiary|unclassified)$"]["maxspeed"](${BBOX});way["highway"~"^(trunk|primary|secondary|tertiary|unclassified)$"]["bridge"](${BBOX}););out body geom;`,
    'road maxspeed & bridges',
  );

  // Build spatial grid of arterial roads to detect street-running (併用軌道) tram segments even when OSM omits embedded_rails=yes
  const roadPolys = (roadData.elements ?? [])
    .filter((el) => el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2)
    .map((el) => el.geometry.map((g) => [g.lon, g.lat]));
  const roadGrid = buildSegmentGrid(roadPolys);

  const crossingRaw = [];
  const zones = [];
  const seenWays = new Set();

  for (const el of railData.elements ?? []) {
    if (el.type === 'node' && typeof el.lon === 'number' && typeof el.lat === 'number') {
      const onTram = tramGrid.near(el.lon, el.lat, ROUTE_TOL_M);
      const onBus = !onTram && busGrid.near(el.lon, el.lat, ROUTE_TOL_M);
      if (!onTram && !onBus) continue;
      crossingRaw.push({
        lng: el.lon,
        lat: el.lat,
        kind: onTram ? 'tram' : 'bus',
        name: el.tags?.name || el.tags?.['name:ja'] || '',
      });
    } else if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2) {
      seenWays.add(el.id);
      const isTram = el.tags?.railway === 'tram' || el.tags?.railway === 'light_rail';
      const rawCoords = el.geometry.map((g) => [g.lon, g.lat]);
      const nearAny = rawCoords.some(([x, y]) => allTransitGrid.near(x, y, ROUTE_TOL_M));
      if (!nearAny) continue;

      const simple = simplifyCoords(rawCoords, 8);
      for (let i = 0; i < simple.length - 1; i++) {
        const [x1, y1] = simple[i];
        const [x2, y2] = simple[i + 1];
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        if (!allTransitGrid.near(mx, my, ROUTE_TOL_M) && !allTransitGrid.near(x1, y1, ROUTE_TOL_M)) continue;
        const onStreetRoad = isTram && roadGrid.near(mx, my, 12);
        const { maxSpeedMps, elevOffsetM, flags } = classifyOsmWay(el.tags, onStreetRoad);
        const hasUsefulRailAttr = elevOffsetM > 0 || (flags & (OSM_FLAG_BRIDGE | OSM_FLAG_TUNNEL)) !== 0 || maxSpeedMps > 0;
        if (!isTram && !hasUsefulRailAttr) continue;
        zones.push([
          Number(x1.toFixed(5)),
          Number(y1.toFixed(5)),
          Number(x2.toFixed(5)),
          Number(y2.toFixed(5)),
          maxSpeedMps,
          elevOffsetM,
          flags,
        ]);
      }
    }
  }

  for (const el of roadData.elements ?? []) {
    if (el.type !== 'way' || seenWays.has(el.id) || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const { maxSpeedMps, elevOffsetM, flags } = classifyOsmWay(el.tags);
    if (maxSpeedMps === 0 && elevOffsetM === 0 && flags === 0) continue;

    const rawCoords = el.geometry.map((g) => [g.lon, g.lat]);
    const nearRoadTransit = rawCoords.some(([x, y]) => busGrid.near(x, y, 22) || tramGrid.near(x, y, 22));
    if (!nearRoadTransit) continue;

    const simple = simplifyCoords(rawCoords, 12);
    for (let i = 0; i < simple.length - 1; i++) {
      const [x1, y1] = simple[i];
      const [x2, y2] = simple[i + 1];
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      if (!busGrid.near(mx, my, 22) && !tramGrid.near(mx, my, 22)) continue;
      zones.push([
        Number(x1.toFixed(5)),
        Number(y1.toFixed(5)),
        Number(x2.toFixed(5)),
        Number(y2.toFixed(5)),
        maxSpeedMps,
        elevOffsetM,
        flags,
      ]);
    }
  }

  const crossings = clusterPoints(crossingRaw, CROSSING_CLUSTER_M, 'crs');
  const dedicatedCount = zones.filter((z) => (z[6] & OSM_FLAG_DEDICATED) !== 0).length;
  const embeddedCount = zones.filter((z) => (z[6] & OSM_FLAG_EMBEDDED) !== 0).length;
  const railCount = zones.filter((z) => (z[6] & OSM_FLAG_RAIL) !== 0).length;
  const bridgeCount = zones.filter((z) => (z[6] & OSM_FLAG_BRIDGE) !== 0).length;
  const tunnelCount = zones.filter((z) => (z[6] & OSM_FLAG_TUNNEL) !== 0).length;
  const speedCount = zones.filter((z) => z[4] > 0).length;

  const payload = {
    source: 'OpenStreetMap (level_crossing, railway, highway maxspeed/bridge/tunnel)',
    crossings,
    osmZones: zones,
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  const text = JSON.stringify(payload);
  fs.writeFileSync(OUT_FILE, text + '\n');
  console.log(
    `Wrote ${OUT_FILE} (${(text.length / 1024).toFixed(1)} KB): ${crossings.length} crossings, ${zones.length} zone segments ` +
      `(dedicatedTram=${dedicatedCount}, streetTram=${embeddedCount}, rail=${railCount}, bridge=${bridgeCount}, tunnel=${tunnelCount}, maxspeed=${speedCount}).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
