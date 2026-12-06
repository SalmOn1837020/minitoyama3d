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

function simplifyPolyline(coords, toleranceMeters) {
  if (toleranceMeters <= 0 || coords.length <= 2) return coords;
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
    const rawCoords = pts.map((p) => [p.lng, p.lat]);
    const finalCoords = roundCoords(simplifyPolyline(rawCoords, simplifyTol));
    shapes[`${feedKey}:${rawId}`] = { coords: finalCoords, length: polylineLength(finalCoords) };
  }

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
  console.log(`Loaded GTFS [${feedKey}]: ${count} trips, ${shapeGroups.size} shapes (tol=${simplifyTol}m)`);
}

// 1. Toyama Chitetsu Tram (0m tolerance: preserve every exact GTFS curve vertex)
loadGtfsFeed({
  dir: path.resolve('data/raw/chitetsu_tram'),
  feedKey: 'tram',
  simplifyTol: 0,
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

// 2. Manyosen Tram (0m tolerance: preserve every exact GTFS curve vertex)
loadGtfsFeed({
  dir: path.resolve('data/raw/manyosen'),
  feedKey: 'manyosen',
  simplifyTol: 0,
  includeStations: true,
  maxTrackShapesPerLine: 2,
  mapLine: () => 'manyosen',
});

// 3. Toyama Chitetsu Bus (tight 4m tolerance so bus turns follow intersections cleanly)
loadGtfsFeed({
  dir: path.resolve('data/raw/chitetsubus'),
  feedKey: 'bus',
  simplifyTol: 4,
  includeStations: false,
  maxTrackShapesPerLine: 45,
  mapLine: () => 'chitetsu_bus',
});

// 4. Toyama Major Railways (merge both OSM dumps, route station-to-station via Dijkstra on real OSM rail nodes!)
const osmNodes = new Map();
const osmWays = new Map(); // id -> { nodes: number[], tags: object }
const osmRelations = new Map();
const osmStationByName = new Map();

function ingestOsm(filePath) {
  if (!fs.existsSync(filePath)) return;
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const el of data.elements) {
    if (el.type === 'node') {
      osmNodes.set(el.id, [el.lon, el.lat]);
      if (el.tags?.railway === 'station' && el.tags?.name) {
        if (el.lat >= 36.42 && el.lat <= 37.02 && el.lon >= 136.75 && el.lon <= 137.70) {
          if (!osmStationByName.has(el.tags.name)) osmStationByName.set(el.tags.name, [el.lon, el.lat]);
        }
      }
    } else if (el.type === 'way') {
      osmWays.set(el.id, { nodes: el.nodes || [], tags: el.tags || {} });
    } else if (el.type === 'relation') {
      osmRelations.set(el.id, el);
    }
  }
}

ingestOsm(path.resolve('data/raw/toyama_rail_osm.json'));
ingestOsm(path.resolve('data/raw/ainokaze_osm.json'));

// Build an exact OSM rail graph from a set of way IDs and find the shortest track path through ordered stations
function routeAlongOsmWays(wayIds, stationNames, simplifyTol = 1.5) {
  const adj = new Map(); // nodeId -> Array<{ to: number, cost: number }>
  const usedNodes = new Set();

  function addEdge(a, b, cost) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push({ to: b, cost });
    adj.get(b).push({ to: a, cost });
  }

  for (const wid of wayIds) {
    const w = osmWays.get(wid);
    if (!w || w.nodes.length < 2) continue;
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const a = w.nodes[i];
      const b = w.nodes[i + 1];
      const pa = osmNodes.get(a);
      const pb = osmNodes.get(b);
      if (!pa || !pb) continue;
      usedNodes.add(a);
      usedNodes.add(b);
      addEdge(a, b, distMeters(pa[0], pa[1], pb[0], pb[1]));
    }
  }

  const nodeList = [...usedNodes];
  if (nodeList.length < 2) return null;

  // Bridge small gaps (<= 120m) at switches/double-track station boundaries so disconnected way pieces join cleanly
  const degree1 = nodeList.filter((id) => (adj.get(id)?.length ?? 0) === 1);
  for (const u of degree1) {
    const pu = osmNodes.get(u);
    let bestNode = null;
    let bestDist = 120;
    for (const v of nodeList) {
      if (u === v) continue;
      const neighbors = adj.get(u);
      if (neighbors.some((e) => e.to === v)) continue;
      const pv = osmNodes.get(v);
      const d = distMeters(pu[0], pu[1], pv[0], pv[1]);
      if (d < bestDist) {
        bestDist = d;
        bestNode = v;
      }
    }
    if (bestNode !== null) {
      // Slight penalty so true track edges are always preferred over bridge hops
      addEdge(u, bestNode, bestDist * 1.6 + 15);
    }
  }

  function nearestNode(lng, lat) {
    let best = null;
    let bestD = Infinity;
    for (const id of nodeList) {
      const p = osmNodes.get(id);
      const d = distMeters(p[0], p[1], lng, lat);
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  }

  function shortestPath(startId, endId) {
    if (startId === endId) return [startId];
    const dist = new Map([[startId, 0]]);
    const prev = new Map();
    const visited = new Set();
    // Min-heap priority queue
    const heap = [[0, startId]];

    while (heap.length > 0) {
      const [d, u] = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let idx = 0;
        while (true) {
          const l = idx * 2 + 1;
          const r = idx * 2 + 2;
          let s = idx;
          if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
          if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
          if (s === idx) break;
          [heap[idx], heap[s]] = [heap[s], heap[idx]];
          idx = s;
        }
      }
      if (visited.has(u)) continue;
      visited.add(u);
      if (u === endId) break;

      for (const edge of adj.get(u) || []) {
        const nd = d + edge.cost;
        if (nd < (dist.get(edge.to) ?? Infinity)) {
          dist.set(edge.to, nd);
          prev.set(edge.to, u);
          heap.push([nd, edge.to]);
          let idx = heap.length - 1;
          while (idx > 0) {
            const p = (idx - 1) >> 1;
            if (heap[p][0] <= heap[idx][0]) break;
            [heap[p], heap[idx]] = [heap[idx], heap[p]];
            idx = p;
          }
        }
      }
    }

    if (!prev.has(endId)) return null;
    const out = [];
    let cur = endId;
    while (cur !== undefined) {
      out.push(cur);
      if (cur === startId) break;
      cur = prev.get(cur);
    }
    return out.reverse();
  }

  const anchors = stationNames
    .map((name) => osmStationByName.get(name))
    .filter(Boolean)
    .map(([lng, lat]) => nearestNode(lng, lat))
    .filter((id) => id !== null);

  if (anchors.length < 2) return null;

  // Single end-to-end shortest path stays on one track on double-track lines (avoids U-turns between parallel tracks at switches)
  const direct = shortestPath(anchors[0], anchors[anchors.length - 1]);
  if (direct && direct.length >= 2) {
    const coords = direct.map((id) => osmNodes.get(id));
    return roundCoords(simplifyPolyline(coords, simplifyTol));
  }

  // Fallback: chain consecutive station pairs if the corridor has intermediate gaps
  const fullNodes = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const seg = shortestPath(anchors[i], anchors[i + 1]);
    if (!seg) return null;
    if (fullNodes.length === 0) fullNodes.push(...seg);
    else fullNodes.push(...seg.slice(1));
  }

  const coords = fullNodes.map((id) => osmNodes.get(id));
  return roundCoords(simplifyPolyline(coords, simplifyTol));
}

function waysFromRelation(relId) {
  const rel = osmRelations.get(relId);
  if (!rel) return [];
  return (rel.members || [])
    .filter((m) => m.type === 'way' && (!m.role || m.role === 'forward' || m.role === 'backward'))
    .map((m) => m.ref);
}

function waysByName(nameMatch) {
  const out = [];
  for (const [id, w] of osmWays.entries()) {
    if (w.tags?.name && nameMatch(w.tags.name)) out.push(id);
  }
  return out;
}

calendars['rail:daily'] = { days: [1, 1, 1, 1, 1, 1, 1], add: [], remove: [] };

function addRailCorridor({
  idPrefix,
  line,
  wayIds,
  stationDefs,
  departuresFwd,
  departuresRev,
  headsignFwd,
  headsignRev,
  dwellSec = 30,
}) {
  const names = stationDefs.map((s) => s[0]);
  const fwdCoords = routeAlongOsmWays(wayIds, names, 1.5);
  if (!fwdCoords || fwdCoords.length < 2) {
    throw new Error(`Failed to route OSM track geometry for ${idPrefix}`);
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
  wayIds: [...new Set([...waysFromRelation(17348677), ...waysByName((n) => n.includes('北陸新幹線'))])],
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

// あいの風とやま鉄道（泊 ⇄ 魚津 ⇄ 富山 ⇄ 高岡 ⇄ 石動 — exact OSM tracks!)
addRailCorridor({
  idPrefix: 'ainokaze',
  line: 'ainokaze',
  wayIds: waysByName((n) => n.includes('あいの風')),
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
  wayIds: [...new Set([...waysFromRelation(1952692), ...waysByName((n) => n.includes('高山本線'))])],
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
  wayIds: waysFromRelation(19228581),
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
  wayIds: [...new Set([...waysFromRelation(1871689), ...waysByName((n) => n.includes('城端線'))])],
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
  wayIds: [...new Set([...waysFromRelation(1871696), ...waysByName((n) => n.includes('富山地方鉄道本線'))])],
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
  wayIds: waysFromRelation(11911641),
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
  wayIds: waysFromRelation(11915062),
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
