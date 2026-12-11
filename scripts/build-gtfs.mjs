import fs from 'node:fs';
import path from 'node:path';
import { createStopProjector, optionalMeasure, polylineLength } from './stop-distances.mjs';
import { railServices } from './rail-services.mjs';
import { createTramTrackMatcher } from './tram-tracks.mjs';
import { collectBusTracks, completeBusShape, matchBusBoardings } from './bus-tracks.mjs';
import { simplifyCoords } from './osm-infra-core.mjs';

const matchTramTrack = createTramTrackMatcher();
const OUT_FILE = path.resolve('public/data/toyama.json');
const SIGNALS_FILE = path.resolve('data/traffic/signals.json');
const OSM_INFRA_FILE = path.resolve('data/traffic/osm-infra.json');
const LINES = [
  { code: 'toyama_flight', name: '富山きときと空港', desc: '羽田・札幌・国際線フライト（TOY）', color: '#0284c7', vehicleType: 'flight', feed: 'rail', hasRt: false },
  { code: 'shinkansen', name: '北陸新幹線', desc: 'かがやき・はくたか・つるぎ', color: '#004b93', vehicleType: 'shinkansen', feed: 'rail', hasRt: false },
  { code: 'ainokaze', name: 'あいの風とやま鉄道', desc: '泊 ⇄ 魚津 ⇄ 富山 ⇄ 高岡 ⇄ 石動', color: '#00a0e9', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_takayama', name: 'JR高山本線', desc: '特急ひだ・普通（富山 ⇄ 猪谷）', color: '#9a4a12', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_himi', name: 'JR氷見線', desc: '高岡 ⇄ 雨晴 ⇄ 氷見', color: '#d97706', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_johana', name: 'JR城端線', desc: '高岡 ⇄ 新高岡 ⇄ 砺波 ⇄ 城端', color: '#15803d', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'chitetsu_rail', name: '富山地鉄 鉄道線', desc: '本線・立山線・不二越上滝線', color: '#c0392b', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'tram_12', name: '富山市内電車 1・2系統', desc: '南富山駅前 ⇄ 富山駅 ⇄ 富山大学前', color: '#1b66c9', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'tram_3', name: '富山市内電車 3系統', desc: '環状線（セントラム）', color: '#1f8a5b', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'tram_456', name: '富山市内電車 4〜6系統', desc: '富山港線（ポートラム）', color: '#0e7490', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'manyosen', name: '万葉線', desc: '高岡駅 ⇄ 中新湊 ⇄ 越ノ潟', color: '#e11d48', vehicleType: 'tram', feed: 'manyosen', hasRt: true },
  { code: 'chitetsu_bus', name: '富山地鉄バス', desc: '富山市・県内路線バス', color: '#6d28d9', vehicleType: 'bus', feed: 'bus', hasRt: true },
  { code: 'kaetsuno_bus', name: '加越能バス', desc: '高岡・射水・氷見・砺波・南砺 一般路線', color: '#0d9488', vehicleType: 'bus', feed: 'kaetsuno', hasRt: true },
  { code: 'sekaiisan_bus', name: '世界遺産バス', desc: '高岡 ⇄ 五箇山 ⇄ 白川郷（加越能）', color: '#b45309', vehicleType: 'bus', feed: 'sekaiisan', hasRt: true },
  { code: 'maidohaya_bus', name: 'まいどはやバス', desc: '富山市街循環コミュニティバス', color: '#db2777', vehicleType: 'bus', feed: 'maidohaya', hasRt: true },
  { code: 'community_bus', name: '県内コミュニティバス', desc: '富山市地域・高岡・射水・魚津・黒部・滑川・砺波・南砺・小矢部・上市・立山・入善・朝日', color: '#16a34a', vehicleType: 'bus', feed: 'community', hasRt: true },
];

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return [];
  const headers = splitCsvLine(lines[0]).map((field) => field.trim());
  return lines.slice(1).map((line) => {
    const cols = splitCsvLine(line);
    const row = {};
    for (let i = 0; i < headers.length; i++) row[headers[i]] = cols[i] ?? '';
    return row;
  });
}

function timeToSec(hms) {
  const [h, m, s] = hms.split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

function roundCoords(coords, decimals = 6) {
  const rounded = coords.map(([lng, lat]) => [Number(lng.toFixed(decimals)), Number(lat.toFixed(decimals))]);
  return rounded.filter(([x, y], i) => i === 0 || x !== rounded[i - 1][0] || y !== rounded[i - 1][1]);
}

// Shared stop name table to minimize JSON size
const stopNames = [];
const stopNameIdx = new Map();
function internStopName(name) {
  const clean = name || '';
  if (stopNameIdx.has(clean)) return stopNameIdx.get(clean);
  const idx = stopNames.length;
  stopNames.push(clean);
  stopNameIdx.set(clean, idx);
  return idx;
}

const calendars = {};
const shapes = {};
const trips = [];
const lineTracks = Object.fromEntries(LINES.map((l) => [l.code, []]));
const stationGroups = new Map();
const SHARED_PLATFORM_METERS = 25;

function addStation(name, lng, lat, kind, line) {
  const key = `${kind}:${name}`;
  if (!stationGroups.has(key)) stationGroups.set(key, []);
  const clusters = stationGroups.get(key);
  const position = [lng, lat];
  // 連鎖的に遠いホームまでまとめないよう、既にまとめた全停車位置との距離を見る。
  let cluster = clusters.find(({ positions }) => positions.every((p) =>
    polylineLength([p, position]) <= SHARED_PLATFORM_METERS));
  if (!cluster) {
    cluster = { name, kind, positions: [], lines: new Set() };
    clusters.push(cluster);
  }
  if (!cluster.positions.some(([x, y]) => x === lng && y === lat)) cluster.positions.push(position);
  if (line) cluster.lines.add(line);
}

function buildStations() {
  return [...stationGroups.values()].flat().map(({ name, kind, positions, lines }) => {
    const average = (axis) => Number((positions.reduce((sum, p) => sum + p[axis], 0) / positions.length).toFixed(5));
    return { name, lng: average(0), lat: average(1), kind, ...(lines.size ? { lines: [...lines] } : {}) };
  });
}

function loadGtfsFeed({ dir, feedKey, includeStations, mapLine, completeShape, headsignPrefix, compactBus }) {
  const read = (file) => parseCsv(fs.readFileSync(path.join(dir, file), 'utf8'));
  const readOpt = (file) => (fs.existsSync(path.join(dir, file)) ? read(file) : []);
  const stopsRaw = read('stops.txt');
  const shapesRaw = readOpt('shapes.txt');
  const tripsRaw = read('trips.txt');
  const stopTimesRaw = read('stop_times.txt');
  const calRaw = readOpt('calendar.txt');
  const calDatesRaw = readOpt('calendar_dates.txt');

  for (const c of calRaw) {
    const key = `${feedKey}:${c.service_id}`;
    calendars[key] = {
      days: [
        Number(c.sunday),
        Number(c.monday),
        Number(c.tuesday),
        Number(c.wednesday),
        Number(c.thursday),
        Number(c.friday),
        Number(c.saturday),
      ],
      add: [],
      remove: [],
    };
  }
  for (const cd of calDatesRaw) {
    const key = `${feedKey}:${cd.service_id}`;
    if (!calendars[key]) calendars[key] = { days: [0, 0, 0, 0, 0, 0, 0], add: [], remove: [] };
    if (cd.exception_type === '1') calendars[key].add.push(cd.date);
    else if (cd.exception_type === '2') calendars[key].remove.push(cd.date);
  }

  const stopById = {};
  const byName = new Map();
  for (const s of stopsRaw) {
    const lat = Number(s.stop_lat);
    const lng = Number(s.stop_lon);
    stopById[s.stop_id] = { name: s.stop_name, lng, lat };
    if (includeStations) {
      if (!byName.has(s.stop_name)) byName.set(s.stop_name, { lngs: [lng], lats: [lat] });
      else {
        byName.get(s.stop_name).lngs.push(lng);
        byName.get(s.stop_name).lats.push(lat);
      }
    }
  }
  if (includeStations) {
    for (const [name, g] of byName.entries()) {
      addStation(
        name,
        g.lngs.reduce((a, b) => a + b, 0) / g.lngs.length,
        g.lats.reduce((a, b) => a + b, 0) / g.lats.length,
        'tram',
      );
    }
  }

  const shapeGroups = new Map();
  const projectByShape = new Map();
  const stopPatternDistances = new Map();
  for (const r of shapesRaw) {
    if (!shapeGroups.has(r.shape_id)) shapeGroups.set(r.shape_id, []);
    shapeGroups.get(r.shape_id).push({
      seq: Number(r.shape_pt_sequence),
      measure: optionalMeasure(r.shape_dist_traveled),
      lng: Number(r.shape_pt_lon),
      lat: Number(r.shape_pt_lat),
    });
  }
  for (const [rawId, pts] of shapeGroups.entries()) {
    pts.sort((a, b) => a.seq - b.seq);
    const rawCoords = pts.map((p) => [p.lng, p.lat]);
    const boarding = feedKey === 'bus' ? matchBusBoardings(rawCoords) : undefined;
    const coords = boarding?.path ?? rawCoords;
    const completed = completeShape ? completeShape(rawId, coords) : coords;
    const finalCoords = compactBus
      ? roundCoords(simplifyCoords(completed, 3), 5)
      : roundCoords(completed);
    const project = createStopProjector(finalCoords, boarding?.relocateMeasurePoints(pts) ?? pts);
    projectByShape.set(rawId, boarding ? (stops) => project(boarding.relocateStops(stops)) : project);
    shapes[`${feedKey}:${rawId}`] = { coords: finalCoords, length: polylineLength(finalCoords) };
  }

  const stByTrip = new Map();
  for (const r of stopTimesRaw) {
    if (!stByTrip.has(r.trip_id)) stByTrip.set(r.trip_id, []);
    stByTrip.get(r.trip_id).push({
      seq: Number(r.stop_sequence),
      stopId: r.stop_id,
      measure: optionalMeasure(r.shape_dist_traveled),
      arr: timeToSec(r.arrival_time),
      dep: timeToSec(r.departure_time),
    });
  }

  const seenTrackShapes = new Map();
  let count = 0;
  for (const t of tripsRaw) {
    const stList = stByTrip.get(t.trip_id);
    if (!stList || stList.length < 2) continue;
    stList.sort((a, b) => a.seq - b.seq);

    let shapeIdRaw = t.shape_id;
    let shapeKey = shapeIdRaw ? `${feedKey}:${shapeIdRaw}` : '';
    let shape = shapeKey ? shapes[shapeKey] : undefined;
    if (!shape) {
      // Fallback for community bus feeds without shapes.txt: build stop-to-stop polyline
      const stopCoords = roundCoords(
        stList
          .map((st) => stopById[st.stopId])
          .filter(Boolean)
          .map((info) => [info.lng, info.lat]),
      );
      if (stopCoords.length < 2) continue;
      shapeIdRaw = `auto_${stList.map((st) => st.stopId).join('_')}`;
      shapeKey = `${feedKey}:${shapeIdRaw}`;
      if (!shapes[shapeKey]) {
        shapes[shapeKey] = { coords: stopCoords, length: polylineLength(stopCoords) };
        const pts = stopCoords.map(([lng, lat]) => ({ lng, lat, measure: undefined }));
        projectByShape.set(shapeIdRaw, createStopProjector(stopCoords, pts));
      }
      shape = shapes[shapeKey];
    }

    const line = mapLine(t.route_id);
    const pattern = JSON.stringify([shapeIdRaw, ...stList.map((st) => [st.stopId, st.measure])]);
    let distances = stopPatternDistances.get(pattern);
    if (!distances) {
      const positions = stList.map((st) => {
        const info = stopById[st.stopId];
        if (!info) throw new Error(`停留所が存在しません: ${feedKey}/${t.trip_id}/${st.stopId}`);
        return { ...info, stopId: st.stopId, measure: st.measure };
      });
      distances = projectByShape.get(shapeIdRaw)(positions);
      stopPatternDistances.set(pattern, distances);
    }
    const stops = stList.map((st, i) => [
      st.arr, st.dep, distances[i], internStopName(stopById[st.stopId].name),
    ]);

    const rawHeadsign = (t.trip_headsign || t.route_id || '').trim();
    const headsign =
      headsignPrefix && !rawHeadsign.includes(headsignPrefix)
        ? rawHeadsign
          ? `${headsignPrefix} · ${rawHeadsign}`
          : headsignPrefix
        : rawHeadsign;

    trips.push({
      id: `${feedKey}:${t.trip_id}`,
      line,
      service: `${feedKey}:${t.service_id}`,
      headsign,
      shapeId: shapeKey,
      start: stops[0][0],
      end: stops[stops.length - 1][1],
      stops,
    });
    count++;

    if (!seenTrackShapes.has(line)) seenTrackShapes.set(line, new Set());
    const set = seenTrackShapes.get(line);
    if (!set.has(shapeKey)) {
      set.add(shapeKey);
      lineTracks[line].push(shape.coords);
    }
  }
  console.log(`Loaded GTFS [${feedKey}]: ${count} trips, ${shapeGroups.size} shapes`);
}

// 富山市内電車と万葉線の GTFS 経路点を、接続した実軌道に沿って結ぶ。
loadGtfsFeed({
  dir: path.resolve('data/raw/chitetsu_tram'),
  feedKey: 'tram',
  completeShape: (_id, coords) => matchTramTrack('tram', coords),
  includeStations: true,
  mapLine(routeId) {
    const m = routeId.match(/\(300(\d)-/);
    const n = m ? m[1] : '1';
    if (n === '3') return 'tram_3';
    if (n === '4' || n === '5' || n === '6') return 'tram_456';
    return 'tram_12';
  },
});

loadGtfsFeed({
  dir: path.resolve('data/raw/manyosen'),
  feedKey: 'manyosen',
  completeShape: (_id, coords) => matchTramTrack('manyosen', coords),
  includeStations: true,
  mapLine: () => 'manyosen',
});

// 乗り場への補正を含む同一形状を、車両の運行計算と路線の描画に使う。
const BUS_FEEDS = [
  ['chitetsubus', 'bus', 'chitetsu_bus', ''],
  ['kaetsuno', 'kaetsuno', 'kaetsuno_bus', ''],
  ['kaetsuno_himi', 'kaetsuno_himi', 'kaetsuno_bus', '氷見周遊バス'],
  ['sekaiisan', 'sekaiisan', 'sekaiisan_bus', ''],
  ['maidohaya', 'maidohaya', 'maidohaya_bus', ''],
  ['takaoka', 'takaoka', 'community_bus', '高岡市公営バス'],
  ['imizu', 'imizu', 'community_bus', 'きときとバス'],
  ['kurobe', 'kurobe', 'community_bus', '黒部市バス'],
  ['uozu', 'uozu', 'community_bus', '魚津市民バス'],
  ['namerikawa', 'namerikawa', 'community_bus', 'のるmycar'],
  ['tonami', 'tonami', 'community_bus', '砺波市営バス'],
  ['nanto', 'nanto', 'community_bus', '南砺市営バス'],
  ['oyabe', 'oyabe', 'community_bus', '小矢部市営バス'],
  ['kamiichi', 'kamiichi', 'community_bus', '上市町営バス'],
  ['tateyama', 'tateyama', 'community_bus', '立山町営バス'],
  ['nyuzen', 'nyuzen', 'community_bus', 'のらんマイ・カー'],
  ['asahi', 'asahi', 'community_bus', 'あさひまちバス'],
  ['toyama_kureha', 'toyama_kureha', 'community_bus', '呉羽いきいきバス'],
  ['toyama_fuchu', 'toyama_fuchu', 'community_bus', '婦中コミバス'],
  ['toyama_yatsuo', 'toyama_yatsuo', 'community_bus', '八尾コミバス'],
  ['toyama_oyama', 'toyama_oyama', 'community_bus', '大山コミバス'],
  ['toyama_horikawa', 'toyama_horikawa', 'community_bus', '堀川南コミバス'],
  ['toyama_yamada', 'toyama_yamada', 'community_bus', '山田コミバス'],
];

const busLinesLoaded = new Set();
for (const [directory, feedKey, line, headsignPrefix] of BUS_FEEDS) {
  const dir = path.resolve('data/raw', directory);
  if (!fs.existsSync(dir)) {
    console.warn(`Skipping missing GTFS directory: ${dir}`);
    continue;
  }
  loadGtfsFeed({
    dir,
    feedKey,
    includeStations: false,
    mapLine: () => line,
    headsignPrefix,
    compactBus: line === 'kaetsuno_bus' || line === 'community_bus',
    completeShape: feedKey === 'bus' ? (_id, coords) => completeBusShape(coords) : undefined,
  });
  busLinesLoaded.add(line);
}
for (const line of busLinesLoaded) {
  lineTracks[line] = collectBusTracks(lineTracks[line]);
}

// 路線別の軌道・停車位置を使い、同名駅や分岐を別路線と混同しない。
const railCorridors = JSON.parse(fs.readFileSync(new URL('../data/rail/rail-corridors.json', import.meta.url), 'utf8'));
const drawnCorridors = new Set();

calendars['rail:daily'] = { days: [1, 1, 1, 1, 1, 1, 1], add: [], remove: [] };

function addRailCorridor({
  idPrefix,
  line,
  corridorId = idPrefix,
  stationDefs,
  departuresFwd,
  departuresRev,
  headsignFwd,
  headsignRev,
  dwellSec = 30,
}) {
  const corridor = railCorridors[corridorId];
  const fwdShapeId = `rail:${idPrefix}_fwd`;
  const revShapeId = `rail:${idPrefix}_rev`;
  const fwdCoords = corridor.coords;
  const totalLength = polylineLength(fwdCoords);
  shapes[fwdShapeId] = { coords: fwdCoords, length: totalLength };
  shapes[revShapeId] = { coords: [...fwdCoords].reverse(), length: totalLength };
  if (!drawnCorridors.has(corridorId)) {
    lineTracks[line].push(fwdCoords);
    drawnCorridors.add(corridorId);
  }
  const fwdAlongs = stationDefs.map(([name, minutes]) => {
    const { lng, lat, along } = corridor.stops[name];
    addStation(name, lng, lat, 'rail', line);
    return { name, sec: Math.round(minutes * 60), along };
  });

  const totalSec = fwdAlongs[fwdAlongs.length - 1].sec;
  const revAlongs = [...fwdAlongs].reverse().map((s) => ({
    name: s.name,
    sec: totalSec - s.sec,
    along: totalLength - s.along,
  }));

  let added = 0;
  function spawnDir(shapeId, alongs, headsign, slots, dirTag) {
    let idx = 0;
    for (const [hStart, hEnd, headwayMin, offsetMin] of slots) {
      for (let m = hStart * 60 + offsetMin; m <= hEnd * 60; m += headwayMin) {
        const baseSec = m * 60;
        const stops = alongs.map((st, i) => {
          const arr = baseSec + st.sec;
          const dep = i === 0 || i === alongs.length - 1 ? arr : arr + dwellSec;
          return [arr, dep, st.along, internStopName(st.name)];
        });
        trips.push({
          id: `rail:${idPrefix}_${dirTag}_${idx++}`,
          line,
          service: 'rail:daily',
          headsign,
          shapeId,
          start: stops[0][0],
          end: stops[stops.length - 1][1],
          stops,
        });
        added++;
      }
    }
  }

  spawnDir(fwdShapeId, fwdAlongs, headsignFwd, departuresFwd, 'f');
  spawnDir(revShapeId, revAlongs, headsignRev, departuresRev, 'r');
  console.log(`Built rail [${idPrefix}]: ${added} trips, ${fwdCoords.length} pts (${(totalLength / 1000).toFixed(1)} km)`);
}

for (const service of railServices) addRailCorridor(service);

// 富山きときと空港（TOY）発着フライト — 神通川河川敷 RWY 02/20 ⇄ 富山湾上空
(() => {
  addStation('富山きときと空港', 137.1875, 36.6483, 'rail', 'toyama_flight');

  // Departure from Runway 02 (northbound over Jinzu River -> Toyama Bay -> east toward Haneda/Sapporo)
  const depCoords = [
    [137.1856, 36.6398],
    [137.1875, 36.6483],
    [137.1894, 36.6568],
    [137.1935, 36.6780],
    [137.2000, 36.7150],
    [137.2120, 36.7680],
    [137.2450, 36.8200],
    [137.3100, 36.8550],
    [137.4100, 36.8750],
    [137.5400, 36.8750],
  ];
  // Arrival onto Runway 20 (from Toyama Bay -> final approach over Toyama City -> Jinzu River runway)
  const arrCoords = [
    [137.5200, 36.8900],
    [137.3900, 36.8850],
    [137.2850, 36.8550],
    [137.2220, 36.8050],
    [137.2010, 36.7420],
    [137.1930, 36.6880],
    [137.1894, 36.6568],
    [137.1875, 36.6483],
    [137.1856, 36.6398],
  ];

  const depLen = polylineLength(depCoords);
  const arrLen = polylineLength(arrCoords);
  shapes['rail:flight_dep'] = { coords: depCoords, length: depLen };
  shapes['rail:flight_arr'] = { coords: arrCoords, length: arrLen };
  lineTracks['toyama_flight'].push(depCoords, arrCoords);

  const airportIdx = internStopName('富山きときと空港');
  const bayIdx = internStopName('富山湾上空');
  const hndIdx = internStopName('羽田・各地方面');

  // Realistic published Toyama Airport departure & arrival slots (JST minutes from midnight)
  const depSlots = [
    [7 * 60 + 25, '羽田行（ANA312便）'],
    [8 * 60 + 2, '羽田行（ANA314便）'],
    [10 * 60 + 45, '羽田行（ANA316便）'],
    [12 * 60 + 20, '札幌・新千歳行（ANA1181便）'],
    [13 * 60 + 15, '台北行（中華航空）'],
    [15 * 60 + 45, '羽田行（ANA318便）'],
    [18 * 60 + 5, '羽田行（ANA320便）'],
    [20 * 60 + 15, '羽田行（ANA322便）'],
  ];
  const arrSlots = [
    [7 * 60 + 56, '羽田発 富山着（ANA311便）'],
    [9 * 60 + 55, '羽田発 富山着（ANA313便）'],
    [11 * 60 + 40, '札幌発 富山着（ANA1182便）'],
    [12 * 60 + 10, '台北発 富山着（中華航空）'],
    [14 * 60 + 55, '羽田発 富山着（ANA315便）'],
    [17 * 60 + 15, '羽田発 富山着（ANA317便）'],
    [19 * 60 + 30, '羽田発 富山着（ANA319便）'],
    [21 * 60 + 40, '羽田発 富山着（ANA321便）'],
  ];

  depSlots.forEach(([min, headsign], idx) => {
    const t0 = min * 60;
    const stops = [
      [t0, t0 + 40, 0, airportIdx],
      [t0 + 260, t0 + 260, Math.round(depLen * 0.45), bayIdx],
      [t0 + 520, t0 + 520, depLen, hndIdx],
    ];
    trips.push({
      id: `rail:flight_dep_${idx}`,
      line: 'toyama_flight',
      service: 'rail:daily',
      headsign,
      shapeId: 'rail:flight_dep',
      start: stops[0][0],
      end: stops[stops.length - 1][1],
      stops,
    });
  });

  arrSlots.forEach(([min, headsign], idx) => {
    const tLand = min * 60;
    const t0 = tLand - 520;
    const stops = [
      [t0, t0, 0, hndIdx],
      [t0 + 260, t0 + 260, Math.round(arrLen * 0.55), bayIdx],
      [tLand, tLand + 45, arrLen, airportIdx],
    ];
    trips.push({
      id: `rail:flight_arr_${idx}`,
      line: 'toyama_flight',
      service: 'rail:daily',
      headsign,
      shapeId: 'rail:flight_arr',
      start: stops[0][0],
      end: stops[stops.length - 1][1],
      stops,
    });
  });
  console.log(`Built flights [toyama_flight]: ${depSlots.length + arrSlots.length} flights`);
})();

const stations = buildStations();
const signals = fs.existsSync(SIGNALS_FILE)
  ? (JSON.parse(fs.readFileSync(SIGNALS_FILE, 'utf8')).signals ?? [])
  : [];
const osmInfra = fs.existsSync(OSM_INFRA_FILE)
  ? JSON.parse(fs.readFileSync(OSM_INFRA_FILE, 'utf8'))
  : { crossings: [], osmZones: [] };
const crossings = osmInfra.crossings ?? [];
const osmZones = osmInfra.osmZones ?? [];
const payload = {
  meta: {
    builtAt: new Date().toISOString(),
  },
  lines: LINES,
  stopNames,
  calendars,
  lineTracks,
  stations,
  signals,
  crossings,
  osmZones,
  shapes,
  trips,
};

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(
  `Built ${OUT_FILE} (${kb} KB): ${trips.length} trips, ${stations.length} stations, ${signals.length} signals, ${crossings.length} crossings, ${osmZones.length} osmZones, ${Object.keys(shapes).length} shapes, ${stopNames.length} unique stop names`,
);
