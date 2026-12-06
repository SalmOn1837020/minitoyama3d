import fs from 'node:fs';
import path from 'node:path';

const RAW_DIR = path.resolve('data/raw/chitetsu_tram');
const OUT_FILE = path.resolve('public/data/tram.json');

// Toyama Chitetsu tram line numbers and official-inspired distinct track/car colors
const LINE_META = {
  '1': { code: '1', name: '1系統 市内電車', desc: '南富山駅前 ⇄ 富山駅', color: '#d9383a' },
  '2': { code: '2', name: '2系統 市内電車', desc: '南富山駅前 ⇄ 富山大学前', color: '#1b66c9' },
  '3': { code: '3', name: '3系統 環状線', desc: '富山駅 ⇄ 環状線（セントラム）', color: '#1f8a5b' },
  '4': { code: '4', name: '4系統 富山港線', desc: '岩瀬浜 ⇄ 南富山駅前', color: '#d97706' },
  '5': { code: '5', name: '5系統 富山港線', desc: '岩瀬浜 ⇄ 富山大学前', color: '#7c3aed' },
  '6': { code: '6', name: '6系統 富山港線', desc: '岩瀬浜 ⇄ 環状線', color: '#0e7490' },
};

function lineCodeFromRouteId(routeId) {
  const m = routeId.match(/\(300(\d)-/);
  if (!m) return '1';
  const n = m[1];
  if (n === '8') return '2'; // 3008 is the Marunouchi branch of Line 2
  return LINE_META[n] ? n : '1';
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

function timeToSec(hms) {
  const [h, m, s] = hms.split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

// Flat-earth meters around Toyama (lat ~36.7) — accurate within <0.2% over Toyama City
const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

function distMeters(lng1, lat1, lng2, lat2) {
  const dx = (lng2 - lng1) * METERS_PER_LNG;
  const dy = (lat2 - lat1) * METERS_PER_LAT;
  return Math.hypot(dx, dy);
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
    if (along >= minDist - 40) {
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

function readRaw(file) {
  return parseCsv(fs.readFileSync(path.join(RAW_DIR, file), 'utf8'));
}

const stopsRaw = readRaw('stops.txt');
const shapesRaw = readRaw('shapes.txt');
const tripsRaw = readRaw('trips.txt');
const stopTimesRaw = readRaw('stop_times.txt');
const calendarDatesRaw = readRaw('calendar_dates.txt');
const feedInfoRaw = readRaw('feed_info.txt');

// Stops map + deduplicated stations by name for crisp map pins
const stopById = {};
const stationByName = new Map();
for (const s of stopsRaw) {
  const lat = Number(s.stop_lat);
  const lng = Number(s.stop_lon);
  stopById[s.stop_id] = { id: s.stop_id, name: s.stop_name, lng, lat };
  if (!stationByName.has(s.stop_name)) {
    stationByName.set(s.stop_name, { name: s.stop_name, lngs: [lng], lats: [lat] });
  } else {
    const st = stationByName.get(s.stop_name);
    st.lngs.push(lng);
    st.lats.push(lat);
  }
}

const stations = [...stationByName.values()].map((st) => ({
  name: st.name,
  lng: Number((st.lngs.reduce((a, b) => a + b, 0) / st.lngs.length).toFixed(6)),
  lat: Number((st.lats.reduce((a, b) => a + b, 0) / st.lats.length).toFixed(6)),
}));

// Shapes grouped and sorted
const shapeGroups = new Map();
for (const row of shapesRaw) {
  const id = row.shape_id;
  if (!shapeGroups.has(id)) shapeGroups.set(id, []);
  shapeGroups.get(id).push({
    seq: Number(row.shape_pt_sequence),
    lng: Number(Number(row.shape_pt_lon).toFixed(6)),
    lat: Number(Number(row.shape_pt_lat).toFixed(6)),
  });
}

const shapes = {};
for (const [id, pts] of shapeGroups.entries()) {
  pts.sort((a, b) => a.seq - b.seq);
  const coords = pts.map((p) => [p.lng, p.lat]);
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    total += distMeters(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
  }
  shapes[id] = { coords, length: Math.round(total) };
}

// Group stop_times by trip_id
const stopTimesByTrip = new Map();
for (const row of stopTimesRaw) {
  const tid = row.trip_id;
  if (!stopTimesByTrip.has(tid)) stopTimesByTrip.set(tid, []);
  stopTimesByTrip.get(tid).push({
    seq: Number(row.stop_sequence),
    stopId: row.stop_id,
    arr: timeToSec(row.arrival_time),
    dep: timeToSec(row.departure_time),
  });
}

// Build compact trips: stops encoded as [arrSec, depSec, alongMeters, stopName]
const trips = [];
for (const t of tripsRaw) {
  const stList = stopTimesByTrip.get(t.trip_id);
  const shape = shapes[t.shape_id];
  if (!stList || stList.length < 2 || !shape) continue;
  stList.sort((a, b) => a.seq - b.seq);

  let minAlong = 0;
  const stops = stList.map((st) => {
    const info = stopById[st.stopId];
    const along = info ? projectOntoPolyline(shape.coords, info.lng, info.lat, minAlong) : minAlong;
    minAlong = along;
    return [st.arr, st.dep, along, info ? info.name : st.stopId];
  });

  trips.push({
    id: t.trip_id,
    routeId: t.route_id,
    line: lineCodeFromRouteId(t.route_id),
    service: t.service_id,
    headsign: t.trip_headsign,
    shapeId: t.shape_id,
    start: stops[0][0],
    end: stops[stops.length - 1][1],
    stops,
  });
}

// Calendar exceptions (holidays -> 土日祝)
const holidayDates = calendarDatesRaw
  .filter((r) => r.service_id === '土日祝' && r.exception_type === '1')
  .map((r) => r.date);

// Unique track GeoJSON per line (pick one representative full shape per route_id pattern)
const lineShapeIds = {};
for (const t of trips) {
  if (!lineShapeIds[t.line]) lineShapeIds[t.line] = new Set();
  lineShapeIds[t.line].add(t.shapeId);
}

const payload = {
  meta: {
    publisher: feedInfoRaw[0]?.feed_publisher_name || '富山地方鉄道株式会社',
    version: feedInfoRaw[0]?.feed_version || '',
    startDate: feedInfoRaw[0]?.feed_start_date || '',
    endDate: feedInfoRaw[0]?.feed_end_date || '',
    builtAt: new Date().toISOString(),
  },
  lines: Object.values(LINE_META),
  lineShapes: Object.fromEntries(Object.entries(lineShapeIds).map(([k, v]) => [k, [...v]])),
  stations,
  shapes,
  holidayDates,
  trips,
};

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(`Built ${OUT_FILE} (${kb} KB): ${trips.length} trips, ${stations.length} stations, ${Object.keys(shapes).length} shapes`);
