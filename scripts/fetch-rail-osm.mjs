import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { railServices } from './rail-services.mjs';
import { createTrackMatcher } from './tram-tracks.mjs';

const RAW = path.resolve('data/raw');
const STATION_ZIP = 'N02-25_GML.zip';
const STATION_SOURCE = 'https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/' + STATION_ZIP;
const JR = '西日本旅客鉄道';
const CHITETSU = '富山地方鉄道';
const sources = {
  shinkansen: [17348677, JR, ['北陸新幹線']],
  ainokaze: [4669039, 'あいの風とやま鉄道', ['あいの風とやま鉄道線']],
  jr_takayama: [1952692, JR, ['高山線']],
  jr_himi: [19228581, JR, ['氷見線']],
  jr_johana: [1871689, JR, ['城端線']],
  chitetsu_main: [1871696, CHITETSU, ['本線']],
  chitetsu_tateyama: [11911641, CHITETSU, ['本線', '立山線']],
  chitetsu_fujikoshi: [11915062, CHITETSU, ['本線', '不二越線', '上滝線']],
};
const xScale = 111320 * Math.cos(36.7 * Math.PI / 180);
const distance = (a, b) => Math.hypot((b[0] - a[0]) * xScale, (b[1] - a[1]) * 110970);
const round = (n) => Number(n.toFixed(6));

async function fetchInput(name, url) {
  const dest = path.join(RAW, name);
  if (!process.argv.includes('--refresh') && existsSync(dest)) return dest;
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  const temporary = `${dest}.${process.pid}.tmp`;
  await fs.writeFile(temporary, new Uint8Array(await response.arrayBuffer()));
  await fs.rename(temporary, dest);
  return dest;
}

function midpoint(coords) {
  const lengths = coords.slice(1).map((p, i) => distance(p, coords[i]));
  let remaining = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i] && lengths[i] > 0) {
      return coords[i].map((v, j) => v + (coords[i + 1][j] - v) * remaining / lengths[i]);
    }
    remaining -= lengths[i];
  }
  return coords.at(-1);
}

function inToyama([x, y]) {
  return x >= 136.78 && x <= 137.67 && y >= 36.4 && y <= 37.02;
}

function readRelation(elements, id) {
  const relation = elements.find((e) => e.type === 'relation' && e.id === id);
  const nodes = new Map(elements.filter((e) => e.type === 'node').map((n) => [n.id, n]));
  const ids = new Set(relation.members.filter((m) => m.type === 'way' && ['', 'forward', 'backward'].includes(m.role)).map((m) => m.ref));
  const ways = elements.filter((w) => w.type === 'way' && ids.has(w.id)).map((way) => ({
    nodes: way.nodes.map((id) => [id, nodes.get(id).lon, nodes.get(id).lat]),
    oneway: 0,
  })).filter((w) => w.nodes.some(([, x, y]) => inToyama([x, y])));
  const stops = relation.members.filter((m) => m.type === 'node').map((m) => nodes.get(m.ref))
    .filter((n) => n.tags?.name && inToyama([n.lon, n.lat]));
  return { ways, stops, version: relation.version };
}

await fs.mkdir(RAW, { recursive: true });
const zip = await fetchInput(STATION_ZIP, STATION_SOURCE);
const stations = JSON.parse(execFileSync('unzip', ['-p', zip, '*/UTF-8/N02-25_Station.geojson'], {
  maxBuffer: 32 * 1024 * 1024,
})).features.filter((s) => s.properties.N02_001 !== '21' && inToyama(s.geometry.coordinates[0]));

const corridors = {};
for (const service of railServices.filter((s) => !s.corridorId)) {
  const key = service.idPrefix;
  const [id, operator, lines] = sources[key];
  const file = await fetchInput(`rail-relation-${id}.json`, `https://api.openstreetmap.org/api/0.6/relation/${id}/full.json`);
  const relation = readRelation(JSON.parse(await fs.readFile(file)).elements, id);
  // ホーム上の停車位置が登録されていない駅は、国土数値情報の同じ会社・路線の駅中心を使う。
  const anchors = service.stationDefs.map(([name]) => {
    const station = stations.find(({ properties: p }) => p.N02_005 === name && p.N02_004 === operator && lines.includes(p.N02_003));
    if (!station) throw new Error(`Missing station: ${key} ${name}`);
    const center = midpoint(station.geometry.coordinates);
    const stop = relation.stops.find((n) => n.tags.name === name && n.tags.public_transport === 'stop_position' && distance(center, [n.lon, n.lat]) < 180);
    return stop ? [stop.lon, stop.lat] : center;
  });
  // 在来線の駅構内では、ホームの両側の線路が 12 m 以上離れる。
  const matched = createTrackMatcher({ [key]: relation.ways }, { parallelTrackMargin: 24 })(key, anchors);
  const coords = matched.map((p) => p.map(round)).filter((p, i, a) => !i || distance(p, a[i - 1]) > 0);
  const chainage = [0];
  for (let i = 1; i < coords.length; i++) chainage.push(chainage[i - 1] + distance(coords[i], coords[i - 1]));
  let previous = -1;
  const stops = {};
  for (const [i, [name]] of service.stationDefs.entries()) {
    let index = previous + 1;
    for (let j = index; j < coords.length; j++) {
      if (distance(anchors[i], coords[j]) < distance(anchors[i], coords[index])) index = j;
    }
    if (index >= coords.length || distance(anchors[i], coords[index]) > 80) throw new Error(`Unmatched stop: ${key} ${name}`);
    const [lng, lat] = coords[index];
    stops[name] = { lng, lat, along: Math.round(chainage[index]) };
    previous = index;
  }
  corridors[key] = { relation: id, version: relation.version, coords, stops };
  console.log(`${key}: ${coords.length} vertices, ${Math.round(chainage.at(-1))} m`);
}
const output = path.resolve('data/rail/rail-corridors.json');
await fs.mkdir(path.dirname(output), { recursive: true });
const temporary = `${output}.${process.pid}.tmp`;
// 路線ごとに差分を確認できるよう、各行を1路線とする。
const lines = Object.entries(corridors).map(([key, route]) => `  "${key}": ${JSON.stringify(route)}`);
await fs.writeFile(temporary, '{\n' + lines.join(',\n') + '\n}\n');
await fs.rename(temporary, output);
