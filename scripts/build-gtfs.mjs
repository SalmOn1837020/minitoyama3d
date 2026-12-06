import fs from 'node:fs';
import path from 'node:path';

const OUT_FILE = path.resolve('public/data/toyama.json');
const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

const LINES = [
  { code: 'shinkansen', name: '北陸新幹線', desc: '黒部宇奈月温泉 ⇄ 富山 ⇄ 新高岡', color: '#004b93', vehicleType: 'shinkansen', feed: 'rail', hasRt: false },
  { code: 'ainokaze', name: 'あいの風とやま鉄道', desc: '泊 ⇄ 魚津 ⇄ 富山 ⇄ 高岡 ⇄ 石動', color: '#00a0e9', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_takayama', name: 'JR高山本線', desc: '富山 ⇄ 速星 ⇄ 越中八尾 ⇄ 猪谷', color: '#9a4a12', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_himi', name: 'JR氷見線', desc: '高岡 ⇄ 雨晴 ⇄ 氷見', color: '#d97706', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'jr_johana', name: 'JR城端線', desc: '高岡 ⇄ 新高岡 ⇄ 砺波 ⇄ 城端', color: '#15803d', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'chitetsu_rail', name: '富山地鉄 鉄道線', desc: '本線・立山線・不二越上滝線', color: '#c0392b', vehicleType: 'rail', feed: 'rail', hasRt: false },
  { code: 'tram_12', name: '富山市内電車 1・2系統', desc: '南富山駅前 ⇄ 富山駅 ⇄ 富山大学前', color: '#1b66c9', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'tram_3', name: '富山市内電車 3系統', desc: '環状線（セントラム）', color: '#1f8a5b', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'tram_456', name: '富山市内電車 4〜6系統', desc: '富山港線（岩瀬浜 ⇄ 富山駅 ⇄ 市内）', color: '#0e7490', vehicleType: 'tram', feed: 'tram', hasRt: true },
  { code: 'manyosen', name: '万葉線', desc: '高岡駅 ⇄ 中新湊 ⇄ 越ノ潟', color: '#e11d48', vehicleType: 'tram', feed: 'manyosen', hasRt: true },
  { code: 'chitetsu_bus', name: '富山地鉄バス', desc: '富山市・県内路線バス', color: '#6d28d9', vehicleType: 'bus', feed: 'bus', hasRt: true },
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
  const headers = splitCsvLine(lines[0]);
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

function distMeters(lng1, lat1, lng2, lat2) {
  return Math.hypot((lng2 - lng1) * METERS_PER_LNG, (lat2 - lat1) * METERS_PER_LAT);
}

function polylineLength(coords) {
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    total += distMeters(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
  }
  return Math.round(total);
}

// Douglas-Peucker simplification in meters to keep JSON fast while preserving track/road curves
function simplifyPolyline(coords, toleranceMeters) {
  if (coords.length <= 2) return coords;
  let maxDist = 0;
  let maxIdx = 0;
  const [x1, y1] = coords[0];
  const [x2, y2] = coords[coords.length - 1];
  const dx = (x2 - x1) * METERS_PER_LNG;
  const dy = (y2 - y1) * METERS_PER_LAT;
  const lenSq = dx * dx + dy * dy;

  for (let i = 1; i < coords.length - 1; i++) {
    const px = (coords[i][0] - x1) * METERS_PER_LNG;
    const py = (coords[i][1] - y1) * METERS_PER_LAT;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq)) : 0;
    const d = Math.hypot(px - t * dx, py - t * dy);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > toleranceMeters) {
    const left = simplifyPolyline(coords.slice(0, maxIdx + 1), toleranceMeters);
    const right = simplifyPolyline(coords.slice(maxIdx), toleranceMeters);
    return [...left.slice(0, -1), ...right];
  }
  return [coords[0], coords[coords.length - 1]];
}

function roundCoords(coords) {
  return coords.map(([lng, lat]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))]);
}

function projectOntoPolyline(pts, lng, lat, minDist) {
  let bestD = Infinity;
  let bestAlong = minDist;
  let cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const segDx = (x2 - x1) * METERS_PER_LNG;
    const segDy = (y2 - y1) * METERS_PER_LAT;
    const segLenSq = segDx * segDx + segDy * segDy;
    const segLen = Math.sqrt(segLenSq);
    const px = (lng - x1) * METERS_PER_LNG;
    const py = (lat - y1) * METERS_PER_LAT;
    const t = segLenSq > 0 ? Math.max(0, Math.min(1, (px * segDx + py * segDy) / segLenSq)) : 0;
    const along = cum + t * segLen;
    if (along >= minDist - 50) {
      const d = Math.hypot(px - t * segDx, py - t * segDy);
      if (d < bestD) {
        bestD = d;
        bestAlong = Math.max(minDist, along);
      }
    }
    cum += segLen;
  }
  return Math.round(bestAlong);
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
const stations = [];
const stationKeys = new Set();

function addStation(name, lng, lat, kind) {
  const key = `${kind}:${name}`;
  if (stationKeys.has(key)) return;
  stationKeys.add(key);
  stations.push({ name, lng: Number(lng.toFixed(5)), lat: Number(lat.toFixed(5)), kind });
}

function loadGtfsFeed({ dir, feedKey, simplifyTol, includeStations, mapLine, maxTrackShapesPerLine }) {
  const read = (file) => parseCsv(fs.readFileSync(path.join(dir, file), 'utf8'));
  const stopsRaw = read('stops.txt');
  const shapesRaw = read('shapes.txt');
  const tripsRaw = read('trips.txt');
  const stopTimesRaw = read('stop_times.txt');
  const calRaw = read('calendar.txt');
  const calDatesRaw = fs.existsSync(path.join(dir, 'calendar_dates.txt')) ? read('calendar_dates.txt') : [];

  // Calendars (days array indexed 0=Sun..6=Sat)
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

  // Stops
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

  // Shapes
  const shapeGroups = new Map();
  for (const r of shapesRaw) {
    if (!shapeGroups.has(r.shape_id)) shapeGroups.set(r.shape_id, []);
    shapeGroups.get(r.shape_id).push({
      seq: Number(r.shape_pt_sequence),
      lng: Number(r.shape_pt_lon),
      lat: Number(r.shape_pt_lat),
    });
  }
  for (const [rawId, pts] of shapeGroups.entries()) {
    pts.sort((a, b) => a.seq - b.seq);
    const simplified = roundCoords(simplifyPolyline(pts.map((p) => [p.lng, p.lat]), simplifyTol));
    shapes[`${feedKey}:${rawId}`] = { coords: simplified, length: polylineLength(simplified) };
  }

  // Stop times grouped by trip
  const stByTrip = new Map();
  for (const r of stopTimesRaw) {
    if (!stByTrip.has(r.trip_id)) stByTrip.set(r.trip_id, []);
    stByTrip.get(r.trip_id).push({
      seq: Number(r.stop_sequence),
      stopId: r.stop_id,
      arr: timeToSec(r.arrival_time),
      dep: timeToSec(r.departure_time),
    });
  }

  const seenTrackShapes = new Map();
  let count = 0;
  for (const t of tripsRaw) {
    const stList = stByTrip.get(t.trip_id);
    const shapeKey = `${feedKey}:${t.shape_id}`;
    const shape = shapes[shapeKey];
    if (!stList || stList.length < 2 || !shape) continue;
    stList.sort((a, b) => a.seq - b.seq);

    const line = mapLine(t.route_id);
    let minAlong = 0;
    const stops = stList.map((st) => {
      const info = stopById[st.stopId];
      const along = info ? projectOntoPolyline(shape.coords, info.lng, info.lat, minAlong) : minAlong;
      minAlong = along;
      return [st.arr, st.dep, along, internStopName(info ? info.name : st.stopId)];
    });

    trips.push({
      id: `${feedKey}:${t.trip_id}`,
      line,
      service: `${feedKey}:${t.service_id}`,
      headsign: t.trip_headsign || t.route_id,
      shapeId: shapeKey,
      start: stops[0][0],
      end: stops[stops.length - 1][1],
      stops,
    });
    count++;

    if (!seenTrackShapes.has(line)) seenTrackShapes.set(line, new Set());
    const set = seenTrackShapes.get(line);
    if (!set.has(shapeKey) && set.size < maxTrackShapesPerLine) {
      set.add(shapeKey);
      lineTracks[line].push(shape.coords);
    }
  }
  console.log(`Loaded GTFS [${feedKey}]: ${count} trips, ${shapeGroups.size} shapes`);
}

// 1. Toyama Chitetsu Tram (GTFS + LIVE RT)
loadGtfsFeed({
  dir: path.resolve('data/raw/chitetsu_tram'),
  feedKey: 'tram',
  simplifyTol: 6,
  includeStations: true,
  maxTrackShapesPerLine: 4,
  mapLine(routeId) {
    const m = routeId.match(/\(300(\d)-/);
    const n = m ? m[1] : '1';
    if (n === '3') return 'tram_3';
    if (n === '4' || n === '5' || n === '6') return 'tram_456';
    return 'tram_12';
  },
});

// 2. Manyosen Tram (GTFS + LIVE RT)
loadGtfsFeed({
  dir: path.resolve('data/raw/manyosen'),
  feedKey: 'manyosen',
  simplifyTol: 6,
  includeStations: true,
  maxTrackShapesPerLine: 2,
  mapLine: () => 'manyosen',
});

// 3. Toyama Chitetsu Bus (GTFS + LIVE RT)
loadGtfsFeed({
  dir: path.resolve('data/raw/chitetsubus'),
  feedKey: 'bus',
  simplifyTol: 25,
  includeStations: false,
  maxTrackShapesPerLine: 40,
  mapLine: () => 'chitetsu_bus',
});

// 4. Toyama Major Railways (OSM track geometry + representative published-headway schedules)
const osm = JSON.parse(fs.readFileSync(path.resolve('data/raw/toyama_rail_osm.json'), 'utf8'));
const osmNodes = new Map();
const osmWays = new Map();
const osmRelations = new Map();
const osmStationByName = new Map();

for (const el of osm.elements) {
  if (el.type === 'node') {
    osmNodes.set(el.id, [el.lon, el.lat]);
    if (el.tags?.railway === 'station' && el.tags?.name) {
      const name = el.tags.name;
      // Prefer stations inside Toyama Prefecture bounds
      if (el.lat >= 36.45 && el.lat <= 36.99 && el.lon >= 136.82 && el.lon <= 137.68) {
        if (!osmStationByName.has(name)) osmStationByName.set(name, [el.lon, el.lat]);
      }
    }
  } else if (el.type === 'way') {
    osmWays.set(el.id, el.nodes || []);
  } else if (el.type === 'relation') {
    osmRelations.set(el.id, el);
  }
}

// Assemble ordered polyline from an OSM route relation's way members within Toyama bbox
function extractRelationPolyline(relId, bbox, reverse = false) {
  const rel = osmRelations.get(relId);
  if (!rel) return null;
  const chains = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way' || (m.role && m.role !== '' && m.role !== 'forward' && m.role !== 'backward')) continue;
    const nodeIds = osmWays.get(m.ref);
    if (!nodeIds || nodeIds.length < 2) continue;
    const pts = nodeIds
      .map((id) => osmNodes.get(id))
      .filter((p) => p && p[0] >= bbox[0] && p[1] >= bbox[1] && p[0] <= bbox[2] && p[1] <= bbox[3]);
    if (pts.length < 2) continue;
    chains.push(pts);
  }
  if (chains.length === 0) return null;

  // Greedily stitch contiguous way chains
  const used = new Array(chains.length).fill(false);
  let best = [];
  for (let startIdx = 0; startIdx < chains.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = true;
    let cur = [...chains[startIdx]];
    let extended = true;
    while (extended) {
      extended = false;
      const head = cur[0];
      const tail = cur[cur.length - 1];
      let bestMatch = -1;
      let bestMode = '';
      let bestDist = 350; // max 350m gap at switches/stations
      for (let i = 0; i < chains.length; i++) {
        if (used[i]) continue;
        const c = chains[i];
        const cHead = c[0];
        const cTail = c[c.length - 1];
        const dTailHead = distMeters(tail[0], tail[1], cHead[0], cHead[1]);
        const dTailTail = distMeters(tail[0], tail[1], cTail[0], cTail[1]);
        const dHeadTail = distMeters(head[0], head[1], cTail[0], cTail[1]);
        const dHeadHead = distMeters(head[0], head[1], cHead[0], cHead[1]);
        if (dTailHead < bestDist) { bestDist = dTailHead; bestMatch = i; bestMode = 'append'; }
        if (dTailTail < bestDist) { bestDist = dTailTail; bestMatch = i; bestMode = 'appendRev'; }
        if (dHeadTail < bestDist) { bestDist = dHeadTail; bestMatch = i; bestMode = 'prepend'; }
        if (dHeadHead < bestDist) { bestDist = dHeadHead; bestMatch = i; bestMode = 'prependRev'; }
      }
      if (bestMatch >= 0) {
        used[bestMatch] = true;
        const seg = chains[bestMatch];
        if (bestMode === 'append') cur.push(...seg.slice(1));
        else if (bestMode === 'appendRev') cur.push(...[...seg].reverse().slice(1));
        else if (bestMode === 'prepend') cur = [...seg.slice(0, -1), ...cur];
        else cur = [...[...seg].reverse().slice(0, -1), ...cur];
        extended = true;
      }
    }
    if (cur.length > best.length) best = cur;
  }
  const simplified = roundCoords(simplifyPolyline(best, 18));
  return reverse ? [...simplified].reverse() : simplified;
}

// Clip a polyline between first and last named stations (orienting start -> end)
function orientAndClipToStations(coords, stationList) {
  const firstPt = osmStationByName.get(stationList[0]);
  const lastPt = osmStationByName.get(stationList[stationList.length - 1]);
  if (!firstPt || !lastPt || !coords || coords.length < 2) return null;

  const dStartFirst = distMeters(coords[0][0], coords[0][1], firstPt[0], firstPt[1]);
  const dEndFirst = distMeters(coords[coords.length - 1][0], coords[coords.length - 1][1], firstPt[0], firstPt[1]);
  const oriented = dEndFirst < dStartFirst ? [...coords].reverse() : [...coords];

  // Find closest vertex indices to first and last stations
  let iStart = 0;
  let iEnd = oriented.length - 1;
  let bestS = Infinity;
  let bestE = Infinity;
  for (let i = 0; i < oriented.length; i++) {
    const ds = distMeters(oriented[i][0], oriented[i][1], firstPt[0], firstPt[1]);
    const de = distMeters(oriented[i][0], oriented[i][1], lastPt[0], lastPt[1]);
    if (ds < bestS) { bestS = ds; iStart = i; }
    if (de < bestE) { bestE = de; iEnd = i; }
  }
  if (iStart > iEnd) return oriented.slice(iEnd, iStart + 1).reverse();
  return oriented.slice(iStart, iEnd + 1);
}

calendars['rail:daily'] = { days: [1, 1, 1, 1, 1, 1, 1], add: [], remove: [] };

// Helper: generate bidirectional schedule trips on a rail corridor
function addRailCorridor({
  idPrefix,
  line,
  relId,
  stationDefs, // [name, offsetMinutesFromStart]
  departuresFwd, // [startHour, endHour, headwayMin, offsetMin]
  departuresRev,
  headsignFwd,
  headsignRev,
  dwellSec = 30,
  bbox = [136.82, 36.42, 137.68, 36.99],
}) {
  const names = stationDefs.map((s) => s[0]);
  const fallbackCoords = names
    .map((n) => osmStationByName.get(n))
    .filter(Boolean)
    .map(([lng, lat]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))]);

  let fwdCoords = null;
  if (relId) {
    const rawPoly = extractRelationPolyline(relId, bbox);
    if (rawPoly && rawPoly.length >= 4) {
      fwdCoords = orientAndClipToStations(rawPoly, names);
    }
  }
  // shortcut: Ainokaze uses ordered OSM station chain when Overpass ways query is rate-limited; upgrade when exact OSM ways are fetched
  if (!fwdCoords || fwdCoords.length < 2) {
    fwdCoords = fallbackCoords;
  }
  if (fwdCoords.length < 2) {
    console.warn(`Skipping ${idPrefix}: insufficient coordinates`);
    return;
  }

  for (const [name] of stationDefs) {
    const pt = osmStationByName.get(name);
    if (pt) addStation(name, pt[0], pt[1], 'rail');
  }

  const revCoords = [...fwdCoords].reverse();
  const fwdShapeId = `rail:${idPrefix}_fwd`;
  const revShapeId = `rail:${idPrefix}_rev`;
  shapes[fwdShapeId] = { coords: fwdCoords, length: polylineLength(fwdCoords) };
  shapes[revShapeId] = { coords: revCoords, length: polylineLength(revCoords) };
  lineTracks[line].push(fwdCoords);

  // Project stations onto fwd and rev shapes
  let minF = 0;
  const fwdAlongs = stationDefs.map(([name, min]) => {
    const pt = osmStationByName.get(name);
    const along = pt ? projectOntoPolyline(fwdCoords, pt[0], pt[1], minF) : minF;
    minF = along;
    return { name, sec: Math.round(min * 60), along };
  });

  const totalSec = fwdAlongs[fwdAlongs.length - 1].sec;
  const totalLen = shapes[fwdShapeId].length;
  const revAlongs = [...fwdAlongs].reverse().map((s) => ({
    name: s.name,
    sec: totalSec - s.sec,
    along: Math.max(0, totalLen - s.along),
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
  console.log(`Built rail [${idPrefix}]: ${added} trips, ${fwdCoords.length} pts (${(totalLen / 1000).toFixed(1)} km)`);
}

// 北陸新幹線（県内区間: 黒部宇奈月温泉 ⇄ 富山 ⇄ 新高岡）
addRailCorridor({
  idPrefix: 'shinkansen',
  line: 'shinkansen',
  relId: 17348677,
  stationDefs: [
    ['黒部宇奈月温泉', 0],
    ['富山', 12],
    ['新高岡', 20],
  ],
  departuresFwd: [[6, 22, 30, 5]],
  departuresRev: [[6, 22, 30, 18]],
  headsignFwd: '金沢・敦賀方面（はくたか・つるぎ）',
  headsignRev: '東京方面（かがやき・はくたか）',
  dwellSec: 60,
});

// あいの風とやま鉄道（泊 ⇄ 魚津 ⇄ 富山 ⇄ 高岡 ⇄ 石動）
addRailCorridor({
  idPrefix: 'ainokaze',
  line: 'ainokaze',
  relId: null,
  stationDefs: [
    ['泊', 0],
    ['入善', 6],
    ['西入善', 10],
    ['生地', 14],
    ['黒部', 18],
    ['魚津', 24],
    ['東滑川', 29],
    ['滑川', 33],
    ['水橋', 38],
    ['東富山', 43],
    ['新富山口', 47],
    ['富山', 51],
    ['呉羽', 56],
    ['小杉', 62],
    ['越中大門', 66],
    ['高岡', 70],
    ['高岡やぶなみ', 74],
    ['西高岡', 77],
    ['福岡', 81],
    ['石動', 87],
  ],
  departuresFwd: [[6, 9, 20, 0], [9, 16, 30, 15], [16, 22, 20, 10]],
  departuresRev: [[6, 9, 20, 10], [9, 16, 30, 0], [16, 22, 20, 0]],
  headsignFwd: '高岡・金沢方面（普通）',
  headsignRev: '魚津・泊方面（普通）',
  dwellSec: 35,
});

// JR高山本線（富山 ⇄ 速星 ⇄ 越中八尾 ⇄ 猪谷）
addRailCorridor({
  idPrefix: 'jr_takayama',
  line: 'jr_takayama',
  relId: 1952692,
  stationDefs: [
    ['富山', 0],
    ['西富山', 5],
    ['婦中鵜坂', 10],
    ['速星', 14],
    ['千里', 20],
    ['越中八尾', 26],
    ['東八尾', 33],
    ['笹津', 39],
    ['楡原', 46],
    ['猪谷', 55],
  ],
  departuresFwd: [[6, 21, 55, 10]],
  departuresRev: [[6, 21, 55, 35]],
  headsignFwd: '越中八尾・猪谷方面',
  headsignRev: '富山行',
  dwellSec: 30,
});

// JR氷見線（高岡 ⇄ 雨晴 ⇄ 氷見）
addRailCorridor({
  idPrefix: 'jr_himi',
  line: 'jr_himi',
  relId: 19228581,
  stationDefs: [
    ['高岡', 0],
    ['越中中川', 4],
    ['能町', 8],
    ['伏木', 13],
    ['越中国分', 17],
    ['雨晴', 21],
    ['島尾', 25],
    ['氷見', 30],
  ],
  departuresFwd: [[6, 22, 45, 5]],
  departuresRev: [[6, 22, 45, 25]],
  headsignFwd: '氷見行',
  headsignRev: '高岡行',
  dwellSec: 25,
});

// JR城端線（高岡 ⇄ 新高岡 ⇄ 砺波 ⇄ 城端）
addRailCorridor({
  idPrefix: 'jr_johana',
  line: 'jr_johana',
  relId: 1871689,
  stationDefs: [
    ['高岡', 0],
    ['新高岡', 4],
    ['二塚', 8],
    ['林', 12],
    ['戸出', 16],
    ['油田', 21],
    ['砺波', 25],
    ['東野尻', 29],
    ['高儀', 32],
    ['福野', 36],
    ['東石黒', 40],
    ['福光', 44],
    ['越中山田', 48],
    ['城端', 53],
  ],
  departuresFwd: [[6, 22, 45, 12]],
  departuresRev: [[6, 22, 45, 32]],
  headsignFwd: '砺波・城端行',
  headsignRev: '高岡行',
  dwellSec: 25,
});

// 富山地方鉄道 本線（電鉄富山 ⇄ 寺田 ⇄ 上市 ⇄ 中滑川 ⇄ 電鉄魚津 ⇄ 宇奈月温泉）
addRailCorridor({
  idPrefix: 'chitetsu_main',
  line: 'chitetsu_rail',
  relId: 1871696,
  stationDefs: [
    ['電鉄富山', 0],
    ['稲荷町', 3],
    ['新庄田中', 6],
    ['東新庄', 9],
    ['越中荏原', 12],
    ['越中三郷', 16],
    ['越中舟橋', 19],
    ['寺田', 22],
    ['上市', 28],
    ['中滑川', 41],
    ['電鉄魚津', 55],
    ['新魚津', 58],
    ['電鉄黒部', 69],
    ['新黒部', 76],
    ['宇奈月温泉', 94],
  ],
  departuresFwd: [[6, 21, 45, 0]],
  departuresRev: [[6, 21, 45, 22]],
  headsignFwd: '上市・宇奈月温泉行',
  headsignRev: '電鉄富山行',
  dwellSec: 30,
});

// 富山地方鉄道 立山線（電鉄富山 ⇄ 寺田 ⇄ 岩峅寺 ⇄ 立山）
addRailCorridor({
  idPrefix: 'chitetsu_tateyama',
  line: 'chitetsu_rail',
  relId: 11911641,
  stationDefs: [
    ['電鉄富山', 0],
    ['稲荷町', 3],
    ['寺田', 18],
    ['五百石', 25],
    ['岩峅寺', 35],
    ['千垣', 49],
    ['有峰口', 52],
    ['本宮', 57],
    ['立山', 64],
  ],
  departuresFwd: [[6, 20, 60, 20]],
  departuresRev: [[6, 20, 60, 45]],
  headsignFwd: '立山行',
  headsignRev: '電鉄富山行',
  dwellSec: 30,
});

// 富山地方鉄道 不二越・上滝線（電鉄富山 ⇄ 南富山 ⇄ 上滝 ⇄ 岩峅寺）
addRailCorridor({
  idPrefix: 'chitetsu_fujikoshi',
  line: 'chitetsu_rail',
  relId: 11915062,
  stationDefs: [
    ['電鉄富山', 0],
    ['稲荷町', 3],
    ['不二越', 6],
    ['大泉', 8],
    ['南富山', 11],
    ['開発', 17],
    ['月岡', 21],
    ['上滝', 26],
    ['大川寺', 29],
    ['岩峅寺', 32],
  ],
  departuresFwd: [[6, 21, 45, 15]],
  departuresRev: [[6, 21, 45, 35]],
  headsignFwd: '南富山・岩峅寺行',
  headsignRev: '電鉄富山行',
  dwellSec: 25,
});

const payload = {
  meta: {
    builtAt: new Date().toISOString(),
  },
  lines: LINES,
  stopNames,
  calendars,
  lineTracks,
  stations,
  shapes,
  trips,
};

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(
  `Built ${OUT_FILE} (${kb} KB): ${trips.length} trips, ${stations.length} stations, ${Object.keys(shapes).length} shapes, ${stopNames.length} unique stop names`,
);
