import fs from 'node:fs';
import path from 'node:path';

const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
];
async function fetchQuery(query, label) {
  console.log(`Fetching ${label}...`);
  let json = null;
  for (const url of OVERPASS_URLS) {
    try {
      const requestUrl = new URL(url);
      requestUrl.searchParams.set('data', query);
      const res = await fetch(requestUrl, {
        signal: AbortSignal.timeout(65_000),
        headers: {
          'User-Agent': 'MiniToyama3D/0.3 (https://github.com/SalmOn1837020/minitoyama3d)',
        },
      });
      if (!res.ok) {
        console.log(`  ${url} -> HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      if (text.trim().startsWith('{')) {
        const data = JSON.parse(text);
        if (Array.isArray(data.elements) && data.elements.length && !data.remark) {
          json = data;
          break;
        }
      }
    } catch (err) {
      console.log(`  ${url} -> ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!json) throw new Error(`Overpass failed for ${label}`);
  return json;
}

function saveFile(outFile, content) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const temp = `${outFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, outFile);
  console.log(`Saved ${outFile}`);
}

const TRAM_REGIONS = {
  tram: [36.65, 137.17, 36.78, 137.25],
  manyosen: [36.73, 137.0, 36.81, 137.13],
};

const tramTrackQuery = `[out:json][timeout:45];(${Object.values(TRAM_REGIONS)
  .map((bbox) => `way["railway"~"^(tram|light_rail)$"](${bbox.join(',')});`).join('')});out body geom;`;

function serializeTramTracks(response) {
  const networks = Object.fromEntries(Object.keys(TRAM_REGIONS).map((key) => [key, []]));
  for (const way of response.elements) {
    if (way.type !== 'way' || !['tram', 'light_rail'].includes(way.tags?.railway)) continue;
    if (['yard', 'spur', 'siding'].includes(way.tags.service)) continue;
    const region = Object.entries(TRAM_REGIONS).find(([, [south, west, north, east]]) =>
      way.geometry.some(({ lat, lon }) => lat >= south && lat <= north && lon >= west && lon <= east));
    if (!region) continue;
    if (way.nodes.length < 2 || way.nodes.length !== way.geometry.length) {
      throw new Error(`Incomplete OSM railway way ${way.id}`);
    }
    networks[region[0]].push({
      id: way.id,
      oneway: way.tags.oneway === '-1' ? -1 : ['yes', 'true', '1'].includes(way.tags.oneway) ? 1 : 0,
      nodes: way.nodes.map((id, i) => [id, way.geometry[i].lon, way.geometry[i].lat]),
    });
  }
  const credit = {
    attribution: '© OpenStreetMap contributors',
    license: 'https://www.openstreetmap.org/copyright',
    timestamp: response.osm3s.timestamp_osm_base,
  };
  const sections = Object.entries(networks).map(([key, ways]) => {
    if (!ways.length) throw new Error(`No OSM railway ways for ${key}`);
    ways.sort((a, b) => a.id - b.id);
    return `    "${key}": [\n${ways.map((way) => '      ' + JSON.stringify(way)).join(',\n')}\n    ]`;
  });
  return `{\n  "source": ${JSON.stringify(credit)},\n  "networks": {\n${sections.join(',\n')}\n  }\n}\n`;
}

const data = await fetchQuery(tramTrackQuery, '富山市内電車・万葉線の実線路');
saveFile(path.resolve('data/rail/tram-tracks.json'), serializeTramTracks(data));
