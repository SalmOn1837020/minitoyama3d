import type { RtSnapshot, RtVehicle } from './decodeGtfsRt.ts';

export interface TramLine {
  code: string;
  name: string;
  desc: string;
  color: string;
}

export interface TramStation {
  name: string;
  lng: number;
  lat: number;
}

export interface TramShape {
  coords: [number, number][];
  length: number;
}

export type StopEntry = [arrSec: number, depSec: number, alongMeters: number, stopName: string];

export interface TramTrip {
  id: string;
  routeId: string;
  line: string;
  service: string;
  headsign: string;
  shapeId: string;
  start: number;
  end: number;
  stops: StopEntry[];
}

export interface TramDataset {
  meta: {
    publisher: string;
    version: string;
    startDate: string;
    endDate: string;
    builtAt: string;
  };
  lines: TramLine[];
  lineShapes: Record<string, string[]>;
  stations: TramStation[];
  shapes: Record<string, TramShape>;
  holidayDates: string[];
  trips: TramTrip[];
}

export interface ActiveTram {
  id: string;
  tripId: string;
  line: string;
  color: string;
  headsign: string;
  lng: number;
  lat: number;
  bearing: number;
  source: 'live' | 'schedule';
  delaySec: number;
  currentStop: string;
  nextStop: string;
  vehicleLabel: string;
  stopped: boolean;
}

const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

// Precompute cumulative distances along each shape once
export function buildShapeIndex(shapes: Record<string, TramShape>): Map<string, number[]> {
  const index = new Map<string, number[]>();
  for (const [id, shape] of Object.entries(shapes)) {
    const cum: number[] = [0];
    for (let i = 1; i < shape.coords.length; i++) {
      const [x1, y1] = shape.coords[i - 1];
      const [x2, y2] = shape.coords[i];
      const d = Math.hypot((x2 - x1) * METERS_PER_LNG, (y2 - y1) * METERS_PER_LAT);
      cum.push(cum[i - 1] + d);
    }
    index.set(id, cum);
  }
  return index;
}

export function pointAlongShape(
  coords: [number, number][],
  cum: number[],
  alongMeters: number,
): { lng: number; lat: number; bearing: number } {
  const total = cum[cum.length - 1] || 0;
  const target = Math.max(0, Math.min(total, alongMeters));
  let lo = 0;
  let hi = cum.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid + 1] < target) lo = mid + 1;
    else hi = mid;
  }
  const segStart = cum[lo];
  const segEnd = cum[lo + 1] ?? segStart;
  const frac = segEnd > segStart ? (target - segStart) / (segEnd - segStart) : 0;
  const [x1, y1] = coords[lo];
  const [x2, y2] = coords[lo + 1] ?? coords[lo];
  const lng = x1 + (x2 - x1) * frac;
  const lat = y1 + (y2 - y1) * frac;
  const dx = (x2 - x1) * METERS_PER_LNG;
  const dy = (y2 - y1) * METERS_PER_LAT;
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return { lng, lat, bearing };
}

export function snapToShape(
  coords: [number, number][],
  cum: number[],
  lng: number,
  lat: number,
): { lng: number; lat: number; bearing: number; along: number; distanceMeters: number } {
  let bestDist = Infinity;
  let bestAlong = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [x1, y1] = coords[i];
    const [x2, y2] = coords[i + 1];
    const segDx = (x2 - x1) * METERS_PER_LNG;
    const segDy = (y2 - y1) * METERS_PER_LAT;
    const lenSq = segDx * segDx + segDy * segDy;
    const px = (lng - x1) * METERS_PER_LNG;
    const py = (lat - y1) * METERS_PER_LAT;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * segDx + py * segDy) / lenSq)) : 0;
    const d = Math.hypot(px - t * segDx, py - t * segDy);
    if (d < bestDist) {
      bestDist = d;
      bestAlong = cum[i] + t * Math.sqrt(lenSq);
    }
  }
  const pt = pointAlongShape(coords, cum, bestAlong);
  return { ...pt, along: bestAlong, distanceMeters: bestDist };
}

export function getJstParts(epochMs: number): {
  ymd: string;
  dayOfWeek: number;
  secOfDay: number;
} {
  // Japan has no DST, so JST is always UTC+9
  const jst = new Date(epochMs + 9 * 3600_000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(jst.getUTCDate()).padStart(2, '0');
  return {
    ymd: `${y}${m}${d}`,
    dayOfWeek: jst.getUTCDay(),
    secOfDay: jst.getUTCHours() * 3600 + jst.getUTCMinutes() * 60 + jst.getUTCSeconds() + jst.getUTCMilliseconds() / 1000,
  };
}

export function resolveServiceId(epochMs: number, holidays: Set<string>): '平日' | '土日祝' {
  const { ymd, dayOfWeek } = getJstParts(epochMs);
  if (dayOfWeek === 0 || dayOfWeek === 6 || holidays.has(ymd)) return '土日祝';
  return '平日';
}

function interpolateTrip(
  trip: TramTrip,
  effectiveSec: number,
  coords: [number, number][],
  cum: number[],
): { lng: number; lat: number; bearing: number; currentStop: string; nextStop: string; stopped: boolean } | null {
  const stops = trip.stops;
  if (effectiveSec < stops[0][0] || effectiveSec > stops[stops.length - 1][1]) return null;

  for (let i = 0; i < stops.length; i++) {
    const [arr, dep, along, name] = stops[i];
    if (effectiveSec >= arr && effectiveSec <= dep) {
      const pt = pointAlongShape(coords, cum, along);
      const next = stops[Math.min(i + 1, stops.length - 1)][3];
      return { ...pt, currentStop: name, nextStop: next, stopped: true };
    }
    if (i < stops.length - 1) {
      const [nextArr, , nextAlong, nextName] = stops[i + 1];
      if (effectiveSec > dep && effectiveSec < nextArr) {
        const ratio = nextArr > dep ? (effectiveSec - dep) / (nextArr - dep) : 0;
        // Ease slightly near stops for natural tram acceleration/deceleration
        const eased = ratio < 0.5 ? 2 * ratio * ratio : 1 - Math.pow(-2 * ratio + 2, 2) / 2;
        const pos = along + (nextAlong - along) * (0.7 * ratio + 0.3 * eased);
        const pt = pointAlongShape(coords, cum, pos);
        return { ...pt, currentStop: name, nextStop: nextName, stopped: false };
      }
    }
  }
  return null;
}

export interface ComputeParams {
  dataset: TramDataset;
  shapeIndex: Map<string, number[]>;
  holidays: Set<string>;
  tripById: Map<string, TramTrip>;
  lineColorByCode: Map<string, string>;
  epochMs: number;
  rt: RtSnapshot | null;
  liveMode: boolean;
  visibleLines: Set<string>;
}

export function computeActiveTrams(params: ComputeParams): ActiveTram[] {
  const { dataset, shapeIndex, holidays, tripById, lineColorByCode, epochMs, rt, liveMode, visibleLines } = params;
  const serviceId = resolveServiceId(epochMs, holidays);
  const { secOfDay } = getJstParts(epochMs);

  const delayByTrip = new Map<string, number>();
  const liveByTrip = new Map<string, RtVehicle>();
  const orphanLive: RtVehicle[] = [];

  if (liveMode && rt) {
    for (const tu of rt.tripUpdates) {
      delayByTrip.set(tu.tripId, tu.delay);
    }
    for (const v of rt.vehicles) {
      if (v.tripId && tripById.has(v.tripId)) {
        liveByTrip.set(v.tripId, v);
      } else {
        orphanLive.push(v);
      }
    }
  }

  const results: ActiveTram[] = [];
  const handledTrips = new Set<string>();

  // 1. Live GTFS-RT vehicles matched to a known trip: snap to track shape for exact heading
  for (const [tripId, v] of liveByTrip.entries()) {
    const trip = tripById.get(tripId);
    if (!trip || !visibleLines.has(trip.line)) continue;
    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!shape || !cum) continue;

    handledTrips.add(tripId);
    const snapped = snapToShape(shape.coords, cum, v.lng, v.lat);
    const delaySec = delayByTrip.get(tripId) ?? 0;

    // Infer surrounding stop names from snapped along-track distance
    let currentStop = trip.stops[0][3];
    let nextStop = trip.stops[trip.stops.length - 1][3];
    for (let i = 0; i < trip.stops.length; i++) {
      if (trip.stops[i][2] <= snapped.along + 15) {
        currentStop = trip.stops[i][3];
        nextStop = trip.stops[Math.min(i + 1, trip.stops.length - 1)][3];
      }
    }

    const useSnapped = snapped.distanceMeters < 150;
    results.push({
      id: v.vehicleId || tripId,
      tripId,
      line: trip.line,
      color: lineColorByCode.get(trip.line) ?? '#1b66c9',
      headsign: trip.headsign,
      lng: useSnapped ? snapped.lng : v.lng,
      lat: useSnapped ? snapped.lat : v.lat,
      bearing: typeof v.bearing === 'number' && v.bearing > 0 ? v.bearing : snapped.bearing,
      source: 'live',
      delaySec,
      currentStop,
      nextStop,
      vehicleLabel: v.label || v.vehicleId,
      stopped: v.status === 1,
    });
  }

  // 2. Any live vehicle whose tripId isn't in static trips (e.g., extra service)
  for (const v of orphanLive) {
    const m = v.routeId.match(/\(300(\d)-/);
    const line = m ? (m[1] === '8' ? '2' : m[1]) : '1';
    if (!visibleLines.has(line)) continue;
    results.push({
      id: v.vehicleId || v.id,
      tripId: v.tripId || v.id,
      line,
      color: lineColorByCode.get(line) ?? '#1b66c9',
      headsign: v.routeId || `${line}系統`,
      lng: v.lng,
      lat: v.lat,
      bearing: v.bearing ?? 0,
      source: 'live',
      delaySec: 0,
      currentStop: '運行中',
      nextStop: '—',
      vehicleLabel: v.label || v.vehicleId,
      stopped: v.status === 1,
    });
  }

  // 3. Scheduled trips (when in timetable mode, or filling trips not currently reported in GPS feed)
  for (const trip of dataset.trips) {
    if (trip.service !== serviceId) continue;
    if (!visibleLines.has(trip.line)) continue;
    if (handledTrips.has(trip.id)) continue;

    const delaySec = liveMode ? (delayByTrip.get(trip.id) ?? 0) : 0;
    const effectiveSec = secOfDay - delaySec;
    if (effectiveSec < trip.start || effectiveSec > trip.end) continue;

    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!shape || !cum) continue;

    const pos = interpolateTrip(trip, effectiveSec, shape.coords, cum);
    if (!pos) continue;

    results.push({
      id: trip.id,
      tripId: trip.id,
      line: trip.line,
      color: lineColorByCode.get(trip.line) ?? '#1b66c9',
      headsign: trip.headsign,
      lng: pos.lng,
      lat: pos.lat,
      bearing: pos.bearing,
      source: 'schedule',
      delaySec,
      currentStop: pos.currentStop,
      nextStop: pos.nextStop,
      vehicleLabel: '',
      stopped: pos.stopped,
    });
  }

  return results;
}
