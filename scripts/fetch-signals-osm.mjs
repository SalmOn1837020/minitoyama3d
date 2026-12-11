/**
 * Fetches OSM traffic signal nodes (highway=traffic_signals) across Toyama Prefecture,
 * keeps only signals along tram / Manyosen / bus corridors, clusters multi-node
 * intersections into single centroids, and writes data/traffic/signals.json.
 */
import fs from 'node:fs';
import path from 'node:path';

const TOYAMA_JSON = path.resolve('public/data/toyama.json');
const OUT_FILE = path.resolve('data/traffic/signals.json');
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const BBOX = '36.45,136.80,36.98,137.65';
const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

const TRAM_LINES = ['tram_12', 'tram_3', 'tram_456', 'manyosen'];
const BUS_LINES = ['chitetsu_bus', 'kaetsuno_bus', 'maidohaya_bus', 'sekaiisan_bus', 'community_bus'];
const ROUTE_TOL_M = 28;
const CLUSTER_RADIUS_M = 35;

function segDistMeters(px, py, x1, y1, x2, y2) {
  const dx = (x2 - x1) * METERS_PER_LNG;
  const dy = (y2 - y1) * METERS_PER_LAT;
  const lenSq = dx * dx + dy * dy;
  const rx = (px - x1) * METERS_PER_LNG;
  const ry = (py - y1) * METERS_PER_LAT;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (rx * dx + ry * dy) / lenSq)) : 0;
  return Math.hypot(rx - t * dx, ry - t * dy);
}

// Spatial grid index (~220m cells) for fast point-to-segment distance checks
function buildSegmentGrid(polylines) {
  const cellDeg = 0.002;
  const grid = new Map();
  for (const line of polylines) {
    for (let i = 0; i < line.length - 1; i++) {
      const [x1, y1] = line[i];
      const [x2, y2] = line[i + 1];
      const minCx = Math.floor(Math.min(x1, x2) / cellDeg);
      const maxCx = Math.floor(Math.max(x1, x2) / cellDeg);
      const minCy = Math.floor(Math.min(y1, y2) / cellDeg);
      const maxCy = Math.floor(Math.max(y1, y2) / cellDeg);
      const seg = [x1, y1, x2, y2];
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cy = minCy; cy <= maxCy; cy++) {
          const k = `${cx},${cy}`;
          let arr = grid.get(k);
          if (!arr) {
            arr = [];
            grid.set(k, arr);
          }
          arr.push(seg);
        }
      }
    }
  }
  return {
    near(lng, lat, maxMeters) {
      const cx = Math.floor(lng / cellDeg);
      const cy = Math.floor(lat / cellDeg);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const arr = grid.get(`${cx + dx},${cy + dy}`);
          if (!arr) continue;
          for (const [x1, y1, x2, y2] of arr) {
            if (segDistMeters(lng, lat, x1, y1, x2, y2) <= maxMeters) return true;
          }
        }
      }
      return false;
    },
  };
}

function clusterSignals(points, radiusM) {
  const clusters = [];
  for (const pt of points) {
    let matched = null;
    for (const c of clusters) {
      const d = Math.hypot((pt.lng - c.lng) * METERS_PER_LNG, (pt.lat - c.lat) * METERS_PER_LAT);
      if (d <= radiusM) {
        matched = c;
        break;
      }
    }
    if (!matched) {
      clusters.push({
        sumLng: pt.lng,
        sumLat: pt.lat,
        count: 1,
        lng: pt.lng,
        lat: pt.lat,
        kind: pt.kind,
        name: pt.name || '',
      });
    } else {
      matched.sumLng += pt.lng;
      matched.sumLat += pt.lat;
      matched.count += 1;
      matched.lng = matched.sumLng / matched.count;
      matched.lat = matched.sumLat / matched.count;
      if (pt.kind === 'tram') matched.kind = 'tram';
      if (!matched.name && pt.name) matched.name = pt.name;
    }
  }
  return clusters
    .map((c, idx) => {
      const out = {
        id: `sig_${idx + 1}`,
        lng: Number(c.lng.toFixed(5)),
        lat: Number(c.lat.toFixed(5)),
        kind: c.kind,
      };
      if (c.name) out.name = c.name;
      return out;
    })
    .sort((a, b) => a.lat - b.lat || a.lng - b.lng)
    .map((s, idx) => ({ ...s, id: `sig_${idx + 1}` }));
}

async function main() {
  const dataset = JSON.parse(fs.readFileSync(TOYAMA_JSON, 'utf8'));
  const tramPolys = TRAM_LINES.flatMap((c) => dataset.lineTracks[c] ?? []);
  const busPolys = BUS_LINES.flatMap((c) => dataset.lineTracks[c] ?? []);
  const tramGrid = buildSegmentGrid(tramPolys);
  const busGrid = buildSegmentGrid(busPolys);

  const query = `[out:json][timeout:40];node["highway"="traffic_signals"](${BBOX});out body;`;
  console.log('Querying Overpass for Toyama traffic signals...');
  let json = null;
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
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      json = await res.json();
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`Overpass ${url} failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!json) throw lastErr ?? new Error('All Overpass endpoints failed');
  const nodes = (json.elements ?? []).filter((e) => e.type === 'node' && typeof e.lon === 'number' && typeof e.lat === 'number');
  console.log(`Fetched ${nodes.length} OSM traffic_signals nodes in Toyama bbox.`);

  const matched = [];
  for (const n of nodes) {
    const onTram = tramGrid.near(n.lon, n.lat, ROUTE_TOL_M);
    const onBus = !onTram && busGrid.near(n.lon, n.lat, ROUTE_TOL_M);
    if (!onTram && !onBus) continue;
    matched.push({
      lng: n.lon,
      lat: n.lat,
      kind: onTram ? 'tram' : 'bus',
      name: n.tags?.name || n.tags?.['name:ja'] || '',
    });
  }

  const clustered = clusterSignals(matched, CLUSTER_RADIUS_M);
  const tramCount = clustered.filter((s) => s.kind === 'tram').length;
  const busCount = clustered.filter((s) => s.kind === 'bus').length;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify({ source: 'OpenStreetMap (highway=traffic_signals)', signals: clustered }, null, 2) + '\n');
  console.log(`Wrote ${OUT_FILE}: ${clustered.length} intersections (${tramCount} tram/Manyosen, ${busCount} bus) from ${matched.length} raw nodes.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
