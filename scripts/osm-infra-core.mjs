/**
 * Pure helpers to parse OpenStreetMap infrastructure tags (maxspeed, bridge/viaduct/tunnel,
 * dedicated vs street-running tramway) and filter/encode corridor segments near Toyama transit routes.
 */

export const OSM_FLAG_DEDICATED = 1;
export const OSM_FLAG_EMBEDDED = 2;
export const OSM_FLAG_BRIDGE = 4;
export const OSM_FLAG_TUNNEL = 8;
export const OSM_FLAG_RAIL = 16;

const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

export function parseMaxSpeedMps(raw) {
  if (!raw || typeof raw !== 'string') return 0;
  const s = raw.trim().toLowerCase();
  if (s === 'jp:urban' || s === 'jp:national') return Number((60 / 3.6).toFixed(1));
  if (s === 'jp:expressway') return Number((100 / 3.6).toFixed(1));
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(km\/h|kph|mph)?$/);
  if (!m) return 0;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0 || val > 320) return 0;
  const kmh = m[2] === 'mph' ? val * 1.60934 : val;
  return Number((kmh / 3.6).toFixed(1));
}

export function classifyOsmWay(tags = {}, onStreetRoad = false) {
  const railway = tags.railway || '';
  const highway = tags.highway || '';
  const bridge = tags.bridge || '';
  const tunnel = tags.tunnel || '';
  const layer = Number(tags.layer);
  const hasLayer = Number.isFinite(layer);

  let flags = 0;
  const isTram = railway === 'tram' || railway === 'light_rail';
  const isRail = railway === 'rail';
  if (isTram) {
    const embedded = tags.embedded_rails === 'yes' || Boolean(highway) || (railway === 'tram' && onStreetRoad);
    flags |= embedded ? OSM_FLAG_EMBEDDED : OSM_FLAG_DEDICATED;
  } else if (isRail) {
    flags |= OSM_FLAG_RAIL;
  }

  let elevOffsetM = 0;
  const isBridge = (Boolean(bridge) && bridge !== 'no') || (hasLayer && layer >= 1);
  const isTunnel = (Boolean(tunnel) && tunnel !== 'no') || (hasLayer && layer <= -1);
  if (isTunnel) {
    flags |= OSM_FLAG_TUNNEL;
    elevOffsetM = 0;
  } else if (isBridge) {
    flags |= OSM_FLAG_BRIDGE;
    elevOffsetM = bridge === 'viaduct' || (hasLayer && layer >= 2) ? 8.5 : 6;
  }

  const maxSpeedMps = parseMaxSpeedMps(tags.maxspeed);
  return { maxSpeedMps, elevOffsetM, flags };
}

export function segDistMeters(px, py, x1, y1, x2, y2) {
  const dx = (x2 - x1) * METERS_PER_LNG;
  const dy = (y2 - y1) * METERS_PER_LAT;
  const lenSq = dx * dx + dy * dy;
  const rx = (px - x1) * METERS_PER_LNG;
  const ry = (py - y1) * METERS_PER_LAT;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (rx * dx + ry * dy) / lenSq)) : 0;
  return Math.hypot(rx - t * dx, ry - t * dy);
}

export function buildSegmentGrid(polylines) {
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

/** Simplify a polyline keeping endpoints and vertices deviating > toleranceM from the chord. */
export function simplifyCoords(coords, toleranceM = 6) {
  if (coords.length <= 2) return coords;
  let maxD = 0;
  let maxIdx = 0;
  const [x1, y1] = coords[0];
  const [x2, y2] = coords[coords.length - 1];
  for (let i = 1; i < coords.length - 1; i++) {
    const d = segDistMeters(coords[i][0], coords[i][1], x1, y1, x2, y2);
    if (d > maxD) {
      maxD = d;
      maxIdx = i;
    }
  }
  if (maxD <= toleranceM) return [coords[0], coords[coords.length - 1]];
  const left = simplifyCoords(coords.slice(0, maxIdx + 1), toleranceM);
  const right = simplifyCoords(coords.slice(maxIdx), toleranceM);
  return [...left.slice(0, -1), ...right];
}

export function clusterPoints(points, radiusM, idPrefix = 'crs') {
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
    .map((c) => {
      const out = {
        lng: Number(c.lng.toFixed(5)),
        lat: Number(c.lat.toFixed(5)),
        kind: c.kind,
      };
      if (c.name) out.name = c.name;
      return out;
    })
    .sort((a, b) => a.lat - b.lat || a.lng - b.lng)
    .map((s, idx) => ({ id: `${idPrefix}_${idx + 1}`, ...s }));
}
