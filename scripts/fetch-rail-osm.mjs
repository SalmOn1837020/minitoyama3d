import fs from 'node:fs';
import path from 'node:path';

const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
];
const OUT_RAIL = path.resolve('data/raw/toyama_rail_osm.json');
const OUT_AINO = path.resolve('data/raw/ainokaze_osm.json');

async function runQuery(query, outFile, label) {
  console.log(`Fetching ${label}...`);
  let json = null;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'MiniToyama3D/0.3 (https://github.com/SalmOn1837020/minitoyama3d)',
        },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) {
        console.log(`  ${url} -> HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      if (text.trim().startsWith('{')) {
        json = JSON.parse(text);
        break;
      }
    } catch (err) {
      console.log(`  ${url} -> ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!json) throw new Error(`Overpass failed for ${label}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(json));
  console.log(`Saved ${outFile}: ${json.elements.length} elements`);
}

if (!fs.existsSync(OUT_RAIL)) {
  await runQuery(
    `[out:json][timeout:45];(relation["type"="route"]["route"="train"](36.42,136.82,36.99,137.68);node["railway"="station"](36.42,136.82,36.99,137.68););out body;>;out skel qt;`,
    OUT_RAIL,
    'Toyama railway routes & stations',
  );
}

// Indexed railway=rail main-line query (no regex) covers Ainokaze Toyama Railway across the whole prefecture
await runQuery(
  `[out:json][timeout:45];way["railway"="rail"]["usage"="main"](36.58,136.75,37.02,137.70);out body;>;out skel qt;`,
  OUT_AINO,
  'Toyama main railway tracks (Ainokaze)',
);
