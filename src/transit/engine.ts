import type { RtFeedKey, RtSnapshot, RtTripUpdate, RtVehicle } from './decodeGtfsRt.ts';
import type { LiveTracker } from './liveTracker.ts';
import { GTFS_RT_FEED_LINE } from './rtFeeds.ts';

export type VehicleType = 'flight' | 'shinkansen' | 'rail' | 'tram' | 'bus';

export interface TransitLine {
  code: string;
  name: string;
  desc: string;
  color: string;
  vehicleType: VehicleType;
  feed: RtFeedKey | 'rail' | 'community';
  hasRt: boolean;
}

export interface TransitStation {
  name: string;
  lng: number;
  lat: number;
  kind: 'rail' | 'tram' | 'bus';
  lines?: string[];
}

export interface TrafficSignal {
  id: string;
  lng: number;
  lat: number;
  kind: 'tram' | 'bus';
  name?: string;
}

export interface TransitShape {
  coords: [number, number][];
  length: number;
}

export interface CalendarRule {
  days: number[]; // [Sun, Mon, Tue, Wed, Thu, Fri, Sat]
  add: string[];
  remove: string[];
}

export type StopEntry = [arrSec: number, depSec: number, alongMeters: number, stopNameIdx: number];

export interface TransitTrip {
  id: string;
  line: string;
  service: string;
  headsign: string;
  shapeId: string;
  start: number;
  end: number;
  stops: StopEntry[];
}

export const OSM_FLAG_DEDICATED = 1;
export const OSM_FLAG_EMBEDDED = 2;
export const OSM_FLAG_BRIDGE = 4;
export const OSM_FLAG_TUNNEL = 8;
export const OSM_FLAG_RAIL = 16;

/** [lng1, lat1, lng2, lat2, maxSpeedMps, elevOffsetM, flags] */
export type OsmZoneSegment = [number, number, number, number, number, number, number];

export interface ToyamaDataset {
  meta: { builtAt: string };
  lines: TransitLine[];
  stopNames: string[];
  calendars: Record<string, CalendarRule>;
  lineTracks: Record<string, [number, number][][]>;
  stations: TransitStation[];
  signals?: TrafficSignal[];
  crossings?: TrafficSignal[];
  osmZones?: OsmZoneSegment[];
  shapes: Record<string, TransitShape>;
  trips: TransitTrip[];
}

export interface UpcomingStop {
  name: string;
  arrSec: number;
  lng: number;
  lat: number;
}

export interface StationDeparture {
  tripId: string;
  line: string;
  lineName: string;
  color: string;
  headsign: string;
  depSec: number;
  minRemaining: number;
  delaySec: number;
}

export interface ActiveVehicle {
  id: string;
  tripId: string;
  line: string;
  vehicleType: VehicleType;
  color: string;
  headsign: string;
  lng: number;
  lat: number;
  bearing: number;
  altitudeMeters: number;
  pitchDeg: number;
  source: 'live' | 'gtfs-schedule' | 'rail-schedule';
  delaySec: number;
  currentStop: string;
  nextStop: string;
  upcomingStops: UpcomingStop[];
  vehicleLabel: string;
  stopped: boolean;
  waitingSignalId?: string;
  waitingSignalName?: string;
  waitingKind?: 'signal' | 'crossing';
  gpsAgeSec?: number;
  gpsStale?: boolean;
}

const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);
const SIGNAL_CELL_DEG = 0.002;
const SIGNAL_WAIT_RADIUS_M = 45;
const STOP_EXCLUSION_M = 35;

const signalGridCache = new WeakMap<TrafficSignal[], Map<string, TrafficSignal[]>>();

function getSignalGrid(signals: TrafficSignal[]): Map<string, TrafficSignal[]> {
  let grid = signalGridCache.get(signals);
  if (!grid) {
    grid = new Map();
    for (const sig of signals) {
      const key = `${Math.floor(sig.lng / SIGNAL_CELL_DEG)},${Math.floor(sig.lat / SIGNAL_CELL_DEG)}`;
      let arr = grid.get(key);
      if (!arr) {
        arr = [];
        grid.set(key, arr);
      }
      arr.push(sig);
    }
    signalGridCache.set(signals, grid);
  }
  return grid;
}

/** Find the closest traffic signal within `maxMeters` of `(lng, lat)` in O(1) average time. */
export function findNearestSignal(
  signals: TrafficSignal[] | undefined,
  lng: number,
  lat: number,
  maxMeters = SIGNAL_WAIT_RADIUS_M,
): { signal: TrafficSignal; distanceMeters: number } | null {
  if (!signals || signals.length === 0) return null;
  const grid = getSignalGrid(signals);
  const cx = Math.floor(lng / SIGNAL_CELL_DEG);
  const cy = Math.floor(lat / SIGNAL_CELL_DEG);
  let best: TrafficSignal | null = null;
  let bestDist = maxMeters;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const arr = grid.get(`${cx + dx},${cy + dy}`);
      if (!arr) continue;
      for (const sig of arr) {
        const d = Math.hypot((sig.lng - lng) * METERS_PER_LNG, (sig.lat - lat) * METERS_PER_LAT);
        if (d <= bestDist) {
          bestDist = d;
          best = sig;
        }
      }
    }
  }
  return best ? { signal: best, distanceMeters: bestDist } : null;
}

const osmZoneGridCache = new WeakMap<OsmZoneSegment[], Map<string, OsmZoneSegment[]>>();

function getOsmZoneGrid(zones: OsmZoneSegment[]): Map<string, OsmZoneSegment[]> {
  let grid = osmZoneGridCache.get(zones);
  if (!grid) {
    grid = new Map();
    for (const seg of zones) {
      const minCx = Math.floor(Math.min(seg[0], seg[2]) / SIGNAL_CELL_DEG);
      const maxCx = Math.floor(Math.max(seg[0], seg[2]) / SIGNAL_CELL_DEG);
      const minCy = Math.floor(Math.min(seg[1], seg[3]) / SIGNAL_CELL_DEG);
      const maxCy = Math.floor(Math.max(seg[1], seg[3]) / SIGNAL_CELL_DEG);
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
    osmZoneGridCache.set(zones, grid);
  }
  return grid;
}

function pointToSegMeters(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = (x2 - x1) * METERS_PER_LNG;
  const dy = (y2 - y1) * METERS_PER_LAT;
  const lenSq = dx * dx + dy * dy;
  const rx = (px - x1) * METERS_PER_LNG;
  const ry = (py - y1) * METERS_PER_LAT;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (rx * dx + ry * dy) / lenSq)) : 0;
  return Math.hypot(rx - t * dx, ry - t * dy);
}

/** Find matching OSM infrastructure attributes (maxspeed, bridge/viaduct height, dedicated vs street track) in O(1) average time. */
export function findOsmZone(
  zones: OsmZoneSegment[] | undefined,
  lng: number,
  lat: number,
  vehicleType: VehicleType,
  maxMeters = 24,
): { maxSpeedMps: number; elevOffsetM: number; flags: number } | null {
  if (!zones || zones.length === 0 || vehicleType === 'flight') return null;
  const grid = getOsmZoneGrid(zones);
  const cx = Math.floor(lng / SIGNAL_CELL_DEG);
  const cy = Math.floor(lat / SIGNAL_CELL_DEG);

  let best: OsmZoneSegment | null = null;
  let bestDist = maxMeters;
  let bestRoadSpeed = 0;
  let bestRoadDist = 18;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const arr = grid.get(`${cx + dx},${cy + dy}`);
      if (!arr) continue;
      for (const seg of arr) {
        const flags = seg[6];
        const isRail = (flags & OSM_FLAG_RAIL) !== 0;
        const isTram = (flags & (OSM_FLAG_DEDICATED | OSM_FLAG_EMBEDDED)) !== 0;
        const isRoad = !isRail && !isTram;

        if (vehicleType === 'tram' && isRoad && seg[4] > 0) {
          const d = pointToSegMeters(lng, lat, seg[0], seg[1], seg[2], seg[3]);
          if (d <= bestRoadDist) {
            bestRoadDist = d;
            bestRoadSpeed = seg[4];
          }
          continue;
        }

        const compatible =
          vehicleType === 'rail' || vehicleType === 'shinkansen'
            ? isRail
            : vehicleType === 'tram'
              ? isTram
              : isRoad;
        if (!compatible) continue;

        const d = pointToSegMeters(lng, lat, seg[0], seg[1], seg[2], seg[3]);
        if (d <= bestDist) {
          bestDist = d;
          best = seg;
        }
      }
    }
  }
  if (!best) return null;
  const maxSpeedMps =
    best[4] > 0
      ? best[4]
      : vehicleType === 'tram' && (best[6] & OSM_FLAG_EMBEDDED) !== 0
        ? bestRoadSpeed
        : 0;
  return { maxSpeedMps, elevOffsetM: best[5], flags: best[6] };
}

export function buildShapeIndex(shapes: Record<string, TransitShape>): Map<string, number[]> {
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
  let hi = Math.max(0, cum.length - 2);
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
  minAlong = 0,
  maxAlong = Infinity,
  preferredBearing?: number,
): { lng: number; lat: number; bearing: number; along: number; distanceMeters: number } {
  const hasBearing = typeof preferredBearing === 'number' && Number.isFinite(preferredBearing) && preferredBearing > 0;
  let bestScore = Infinity;
  let bestDist = Infinity;
  let bestAlong = minAlong;
  for (let i = 0; i < coords.length - 1; i++) {
    if (cum[i + 1] < minAlong || cum[i] > maxAlong) continue;
    const [x1, y1] = coords[i];
    const [x2, y2] = coords[i + 1];
    const segDx = (x2 - x1) * METERS_PER_LNG;
    const segDy = (y2 - y1) * METERS_PER_LAT;
    const lenSq = segDx * segDx + segDy * segDy;
    const px = (lng - x1) * METERS_PER_LNG;
    const py = (lat - y1) * METERS_PER_LAT;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * segDx + py * segDy) / lenSq)) : 0;
    const d = Math.hypot(px - t * segDx, py - t * segDy);
    let score = d;
    if (hasBearing && lenSq > 0.25) {
      const segBearing = ((Math.atan2(segDx, segDy) * 180) / Math.PI + 360) % 360;
      const cosDiff = Math.cos(((segBearing - preferredBearing) * Math.PI) / 180);
      // Penalize opposite-direction lanes on loops / parallel tracks without overriding large distance gaps
      score += (1 - cosDiff) * 28;
    }
    if (score < bestScore) {
      bestScore = score;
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

export function isServiceActive(rule: CalendarRule | undefined, ymd: string, dayOfWeek: number): boolean {
  if (!rule) return false;
  if (rule.remove.includes(ymd)) return false;
  if (rule.add.includes(ymd)) return true;
  return rule.days[dayOfWeek] === 1;
}

export function getDayLabelJst(epochMs: number, calendars: Record<string, CalendarRule>): string {
  const { ymd, dayOfWeek } = getJstParts(epochMs);
  if (isServiceActive(calendars['tram:平日'], ymd, dayOfWeek)) return '平日';
  return dayOfWeek === 6 ? '土曜' : '土日祝';
}

function computeFlightAttitude(
  trip: TransitTrip,
  alongMeters: number,
  totalLen: number,
): { altitudeMeters: number; pitchDeg: number } {
  const isDep = trip.shapeId === 'rail:flight_dep';
  const distFromRunway = isDep ? alongMeters : Math.max(0, totalLen - alongMeters);
  // Runway roll (~1.6km) at 0m, then smooth climb/descent to 1,600m cruising altitude over Toyama Bay
  if (distFromRunway <= 1600) return { altitudeMeters: 0, pitchDeg: 0 };
  const climbDist = distFromRunway - 1600;
  const frac = Math.min(1, climbDist / 16000);
  const smooth = frac * (2 - frac);
  const altitudeMeters = Math.round(smooth * 1600);
  const pitchDeg = frac < 0.92 ? (isDep ? 8 : -6) : 0;
  return { altitudeMeters, pitchDeg };
}

function interpolateTrip(
  trip: TransitTrip,
  effectiveSec: number,
  coords: [number, number][],
  cum: number[],
  stopNames: string[],
  delaySec: number,
): {
  lng: number;
  lat: number;
  bearing: number;
  alongMeters: number;
  currentStop: string;
  nextStop: string;
  upcomingStops: UpcomingStop[];
  stopped: boolean;
} | null {
  const stops = trip.stops;
  if (effectiveSec < stops[0][0] || effectiveSec > stops[stops.length - 1][1]) return null;

  const collectUpcoming = (fromIdx: number): UpcomingStop[] =>
    stops.slice(fromIdx, fromIdx + 4).map((s) => {
      const pt = pointAlongShape(coords, cum, s[2]);
      return {
        name: stopNames[s[3]] ?? '',
        arrSec: s[0] + delaySec,
        lng: pt.lng,
        lat: pt.lat,
      };
    });

  for (let i = 0; i < stops.length; i++) {
    const [arr, dep, along, nameIdx] = stops[i];
    if (effectiveSec >= arr && effectiveSec <= dep) {
      const pt = pointAlongShape(coords, cum, along);
      const nextIdx = stops[Math.min(i + 1, stops.length - 1)][3];
      return {
        ...pt,
        alongMeters: along,
        currentStop: stopNames[nameIdx] ?? '',
        nextStop: stopNames[nextIdx] ?? '',
        upcomingStops: collectUpcoming(i + 1),
        stopped: true,
      };
    }
    if (i < stops.length - 1) {
      const [nextArr, , nextAlong, nextNameIdx] = stops[i + 1];
      if (effectiveSec > dep && effectiveSec < nextArr) {
        const ratio = nextArr > dep ? (effectiveSec - dep) / (nextArr - dep) : 0;
        const eased = ratio < 0.5 ? 2 * ratio * ratio : 1 - Math.pow(-2 * ratio + 2, 2) / 2;
        const pos = along + (nextAlong - along) * (0.7 * ratio + 0.3 * eased);
        const pt = pointAlongShape(coords, cum, pos);
        return {
          ...pt,
          alongMeters: pos,
          currentStop: stopNames[nameIdx] ?? '',
          nextStop: stopNames[nextNameIdx] ?? '',
          upcomingStops: collectUpcoming(i + 1),
          stopped: false,
        };
      }
    }
  }
  return null;
}

function wrapDayDiff(diffSec: number): number {
  if (diffSec < -43200) return diffSec + 86400;
  if (diffSec > 43200) return diffSec - 86400;
  return diffSec;
}

/** Resolve live delay (sec) and per-stop predicted JST times from a GTFS-RT TripUpdate. */
export function resolveTripRealtime(
  trip: TransitTrip,
  tu: RtTripUpdate | undefined,
): { delaySec: number; stopTimeByIdx: Map<number, number> } {
  const stopTimeByIdx = new Map<number, number>();
  if (!tu) return { delaySec: 0, stopTimeByIdx };

  let derivedDelay: number | undefined;
  for (const stu of tu.stopDelays) {
    const idx = stu.stopSequence - 1;
    if (idx < 0 || idx >= trip.stops.length) continue;
    if (stu.time !== undefined) {
      const predSec = getJstParts(stu.time * 1000).secOfDay;
      stopTimeByIdx.set(idx, predSec);
      if (derivedDelay === undefined) {
        const diff = Math.round(wrapDayDiff(predSec - trip.stops[idx][0]));
        derivedDelay = Math.max(-600, Math.min(7200, diff));
      }
    }
    if (derivedDelay === undefined && stu.delay !== undefined) {
      derivedDelay = stu.delay;
    }
  }

  const delaySec = tu.delay !== 0 ? tu.delay : (derivedDelay ?? 0);
  return { delaySec, stopTimeByIdx };
}

function speedBoundsMps(vehicleType: VehicleType): [number, number] {
  if (vehicleType === 'tram') return [2.5, 11.0];
  if (vehicleType === 'bus') return [2.5, 13.5];
  return [4.0, 28.0];
}

/**
 * Project a live GPS anchor smoothly forward along the trip's track polyline from
 * `anchorEpochMs` to `nowEpochMs` (capped at 90s) so vehicles glide at 60fps along
 * rails/roads instead of freezing and teleporting between GTFS-RT polls.
 */
function projectLiveAlong(
  trip: TransitTrip,
  vehicleType: VehicleType,
  anchorAlong: number,
  anchorEpochMs: number,
  nowEpochMs: number,
  status: number | undefined,
  liveSpeedMps: number | undefined,
  seqIdx: number,
  stopTimeByIdx: Map<number, number>,
): { along: number; stopped: boolean } {
  const elapsedSec = Math.max(0, Math.min(90, (nowEpochMs - anchorEpochMs) / 1000));
  if (elapsedSec <= 0) return { along: anchorAlong, stopped: status === 1 };

  // When GPS reports STOPPED_AT, hold briefly at the stop before resuming forward projection
  let remTime = status === 1 ? Math.max(0, elapsedSec - 20) : elapsedSec;
  if (remTime <= 0) return { along: anchorAlong, stopped: true };

  let idx = seqIdx >= 0 ? seqIdx : trip.stops.findIndex((s) => s[2] > anchorAlong + 15);
  if (idx < 0) return { along: anchorAlong, stopped: true };
  while (idx < trip.stops.length - 1 && trip.stops[idx][2] < anchorAlong - 15) idx++;

  const [minSpd, maxSpd] = speedBoundsMps(vehicleType);
  const anchorSec = getJstParts(anchorEpochMs).secOfDay;
  let curAlong = anchorAlong;
  let firstSeg = true;

  while (remTime > 0 && idx < trip.stops.length) {
    const s = trip.stops[idx];
    const dist = Math.max(0, s[2] - curAlong);

    let speedMps: number;
    if (firstSeg && typeof liveSpeedMps === 'number' && liveSpeedMps > 0.5) {
      speedMps = liveSpeedMps;
    } else if (firstSeg && stopTimeByIdx.has(idx) && dist > 10) {
      const timeToStop = wrapDayDiff(stopTimeByIdx.get(idx)! - anchorSec);
      speedMps = timeToStop > 5 ? dist / timeToStop : (minSpd + maxSpd) / 2;
    } else {
      const prev = trip.stops[Math.max(0, idx - 1)];
      const segDist = Math.max(0, s[2] - prev[2]);
      const segDur = Math.max(15, s[0] - prev[1]);
      speedMps = segDist > 0 ? segDist / segDur : (minSpd + maxSpd) / 2;
    }
    speedMps = Math.max(minSpd, Math.min(maxSpd, speedMps));
    firstSeg = false;

    const travelTime = dist / speedMps;
    if (remTime < travelTime) {
      return { along: curAlong + speedMps * remTime, stopped: false };
    }

    curAlong = s[2];
    remTime -= travelTime;
    const dwell = Math.max(15, s[1] - s[0]);
    if (remTime <= dwell || idx === trip.stops.length - 1) {
      return { along: curAlong, stopped: true };
    }
    remTime -= dwell;
    idx++;
  }

  return { along: curAlong, stopped: true };
}

function fallbackLineForOrphan(v: RtVehicle): string {
  if (v.feed && v.feed !== 'tram') {
    const mapped = GTFS_RT_FEED_LINE[v.feed];
    if (mapped) return mapped;
  }
  const m = v.routeId.match(/\(300(\d)-/);
  const n = m ? m[1] : '1';
  if (n === '3') return 'tram_3';
  if (n === '4' || n === '5' || n === '6') return 'tram_456';
  return 'tram_12';
}

export interface ComputeParams {
  dataset: ToyamaDataset;
  shapeIndex: Map<string, number[]>;
  tripById: Map<string, TransitTrip>;
  lineByCode: Map<string, TransitLine>;
  epochMs: number;
  rt: RtSnapshot | null;
  liveMode: boolean;
  visibleLines: Set<string>;
  liveTracker?: LiveTracker;
}

export function computeActiveVehicles(params: ComputeParams): ActiveVehicle[] {
  const { dataset, shapeIndex, tripById, lineByCode, epochMs, rt, liveMode, visibleLines, liveTracker } = params;
  const { ymd, dayOfWeek, secOfDay } = getJstParts(epochMs);

  const activeServices = new Set<string>();
  for (const [key, rule] of Object.entries(dataset.calendars)) {
    if (isServiceActive(rule, ymd, dayOfWeek)) activeServices.add(key);
  }

  const tuByTrip = new Map<string, RtTripUpdate>();
  const liveByTrip = new Map<string, RtVehicle>();
  const orphanLive: RtVehicle[] = [];

  if (liveMode && rt) {
    for (const tu of rt.tripUpdates) {
      if (tu.tripId) tuByTrip.set(tu.tripId, tu);
    }
    for (const v of rt.vehicles) {
      if (v.tripId && tripById.has(v.tripId)) {
        liveByTrip.set(v.tripId, v);
      } else {
        orphanLive.push(v);
      }
    }
  }

  const results: ActiveVehicle[] = [];
  const handledTrips = new Set<string>();

  // 1. Live GTFS-RT vehicles matched to a known trip (Toyama Tram, Manyosen, Chitetsu Bus)
  for (const [tripId, v] of liveByTrip.entries()) {
    const trip = tripById.get(tripId);
    if (!trip || !visibleLines.has(trip.line)) continue;
    const lineMeta = lineByCode.get(trip.line);
    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!lineMeta || !shape || !cum) continue;

    handledTrips.add(tripId);
    const { delaySec, stopTimeByIdx } = resolveTripRealtime(trip, tuByTrip.get(tripId));

    // Constrain track snapping near v.stopSequence and heading so loop / out-and-back routes never snap to the reverse track
    const seqIdx =
      typeof v.stopSequence === 'number' && v.stopSequence >= 1
        ? Math.min(trip.stops.length - 1, v.stopSequence - 1)
        : -1;
    let snapped =
      seqIdx >= 0
        ? snapToShape(
            shape.coords,
            cum,
            v.lng,
            v.lat,
            Math.max(0, trip.stops[Math.max(0, seqIdx - 1)][2] - 350),
            trip.stops[Math.min(trip.stops.length - 1, seqIdx + 1)][2] + 350,
            v.bearing,
          )
        : snapToShape(shape.coords, cum, v.lng, v.lat, 0, Infinity, v.bearing);
    if (snapped.distanceMeters >= 200) {
      const fullSnap = snapToShape(shape.coords, cum, v.lng, v.lat, 0, Infinity, v.bearing);
      if (fullSnap.distanceMeters < snapped.distanceMeters) snapped = fullSnap;
    }

    const useSnapped = snapped.distanceMeters < 180;
    const anchorEpochMs = v.timestamp > 0 ? v.timestamp * 1000 : (rt?.fetchedAt ?? epochMs);
    const gpsSecOfDay = getJstParts(anchorEpochMs).secOfDay;
    const snapZone = findOsmZone(
      dataset.osmZones,
      useSnapped ? snapped.lng : v.lng,
      useSnapped ? snapped.lat : v.lat,
      lineMeta.vehicleType,
    );

    // Locate the first traffic signal or level crossing ahead of the GPS anchor for road vehicles
    let nextSignalAlong: number | undefined;
    if (
      useSnapped &&
      (lineMeta.vehicleType === 'tram' || lineMeta.vehicleType === 'bus') &&
      (dataset.signals?.length || dataset.crossings?.length)
    ) {
      for (const offset of [20, 45, 75, 105]) {
        const probe = pointAlongShape(shape.coords, cum, snapped.along + offset);
        if (
          findNearestSignal(dataset.signals, probe.lng, probe.lat, 24) ||
          findNearestSignal(dataset.crossings, probe.lng, probe.lat, 24)
        ) {
          nextSignalAlong = Math.max(snapped.along, snapped.along + offset - 10);
          break;
        }
      }
    }

    const fallbackAgeSec = Math.max(0, Math.round((epochMs - anchorEpochMs) / 1000));
    const projected = useSnapped
      ? liveTracker
        ? liveTracker.update({
            key: tripId,
            trip,
            vehicleType: lineMeta.vehicleType,
            snappedAlong: snapped.along,
            gpsTimeMs: anchorEpochMs,
            nowMs: epochMs,
            status: v.status,
            liveSpeedMps: v.speed,
            seqIdx,
            stopTimeByIdx,
            gpsSecOfDay,
            nextSignalAlong,
            zoneMaxSpeedMps: snapZone?.maxSpeedMps,
            dedicatedTrack: snapZone ? (snapZone.flags & OSM_FLAG_DEDICATED) !== 0 : undefined,
          })
        : {
            ...projectLiveAlong(
              trip,
              lineMeta.vehicleType,
              snapped.along,
              anchorEpochMs,
              epochMs,
              v.status,
              v.speed,
              seqIdx,
              stopTimeByIdx,
            ),
            stationary: typeof v.speed === 'number' && v.speed < 0.8,
            gpsAgeSec: fallbackAgeSec,
            stale: fallbackAgeSec >= 45,
          }
      : {
          along: snapped.along,
          stopped: v.status === 1,
          stationary: typeof v.speed === 'number' && v.speed < 0.8,
          gpsAgeSec: fallbackAgeSec,
          stale: fallbackAgeSec >= 45,
        };
    const projectedPt = useSnapped ? pointAlongShape(shape.coords, cum, projected.along) : null;
    const outLng = projectedPt ? projectedPt.lng : v.lng;
    const outLat = projectedPt ? projectedPt.lat : v.lat;
    const outZone = findOsmZone(dataset.osmZones, outLng, outLat, lineMeta.vehicleType);

    // Recognize traffic-signal or level-crossing wait: road vehicle stationary away from transit stops
    let waitingSignalId: string | undefined;
    let waitingSignalName: string | undefined;
    let waitingKind: 'signal' | 'crossing' | undefined;
    if (
      (lineMeta.vehicleType === 'tram' || lineMeta.vehicleType === 'bus') &&
      v.status !== 1 &&
      projected.stationary &&
      (dataset.signals?.length || dataset.crossings?.length)
    ) {
      let minStopDist = Infinity;
      for (const s of trip.stops) {
        const d = Math.abs(projected.along - s[2]);
        if (d < minStopDist) minStopDist = d;
      }
      if (minStopDist > STOP_EXCLUSION_M) {
        const crossingHit = findNearestSignal(dataset.crossings, outLng, outLat, SIGNAL_WAIT_RADIUS_M);
        const signalHit = findNearestSignal(dataset.signals, outLng, outLat, SIGNAL_WAIT_RADIUS_M);
        if (crossingHit && (!signalHit || crossingHit.distanceMeters < signalHit.distanceMeters)) {
          waitingSignalId = crossingHit.signal.id;
          waitingSignalName = crossingHit.signal.name || '踏切';
          waitingKind = 'crossing';
        } else if (signalHit) {
          waitingSignalId = signalHit.signal.id;
          waitingSignalName = signalHit.signal.name || '交差点信号';
          waitingKind = 'signal';
        }
      }
    }

    let currentStop = dataset.stopNames[trip.stops[0][3]] ?? '';
    let nextStop = dataset.stopNames[trip.stops[trip.stops.length - 1][3]] ?? '';
    let nextIdx = 1;
    for (let i = 0; i < trip.stops.length; i++) {
      if (trip.stops[i][2] <= projected.along + 25) {
        currentStop = dataset.stopNames[trip.stops[i][3]] ?? '';
        nextIdx = Math.min(i + 1, trip.stops.length - 1);
        nextStop = dataset.stopNames[trip.stops[nextIdx][3]] ?? '';
      }
    }
    const upcomingStops: UpcomingStop[] = trip.stops.slice(nextIdx, nextIdx + 4).map((s, offset) => {
      const pt = pointAlongShape(shape.coords, cum, s[2]);
      return {
        name: dataset.stopNames[s[3]] ?? '',
        arrSec: stopTimeByIdx.get(nextIdx + offset) ?? s[0] + delaySec,
        lng: pt.lng,
        lat: pt.lat,
      };
    });

    results.push({
      id: v.id || tripId,
      tripId,
      line: trip.line,
      vehicleType: lineMeta.vehicleType,
      color: lineMeta.color,
      headsign: trip.headsign,
      lng: outLng,
      lat: outLat,
      bearing: projectedPt
        ? projectedPt.bearing
        : typeof v.bearing === 'number' && v.bearing > 0
          ? v.bearing
          : snapped.bearing,
      altitudeMeters: outZone?.elevOffsetM ?? 0,
      pitchDeg: 0,
      source: 'live',
      delaySec,
      currentStop,
      nextStop,
      upcomingStops,
      vehicleLabel: v.label || v.vehicleId,
      stopped: projected.stopped || Boolean(waitingSignalId),
      gpsAgeSec: projected.gpsAgeSec,
      gpsStale: projected.stale,
      ...(waitingSignalId ? { waitingSignalId, waitingSignalName, waitingKind } : {}),
    });
  }

  // 2. Live vehicles whose tripId wasn't found in static GTFS
  for (const v of orphanLive) {
    const lineCode = fallbackLineForOrphan(v);
    if (!visibleLines.has(lineCode)) continue;
    const lineMeta = lineByCode.get(lineCode);
    if (!lineMeta) continue;
    results.push({
      id: v.id,
      tripId: v.tripId || v.id,
      line: lineCode,
      vehicleType: lineMeta.vehicleType,
      color: lineMeta.color,
      headsign: v.routeId || lineMeta.name,
      lng: v.lng,
      lat: v.lat,
      bearing: v.bearing ?? 0,
      altitudeMeters: 0,
      pitchDeg: 0,
      source: 'live',
      delaySec: 0,
      currentStop: '運行中',
      nextStop: '—',
      upcomingStops: [],
      vehicleLabel: v.label || v.vehicleId,
      stopped: v.status === 1,
      gpsAgeSec: Math.max(0, Math.round((epochMs - (v.timestamp > 0 ? v.timestamp * 1000 : (rt?.fetchedAt ?? epochMs))) / 1000)),
      gpsStale: Math.max(0, Math.round((epochMs - (v.timestamp > 0 ? v.timestamp * 1000 : (rt?.fetchedAt ?? epochMs))) / 1000)) >= 45,
    });
  }

  // 3. Timetable interpolation for scheduled GTFS feeds and Toyama railway lines
  for (const trip of dataset.trips) {
    if (!activeServices.has(trip.service)) continue;
    if (!visibleLines.has(trip.line)) continue;
    if (handledTrips.has(trip.id)) continue;

    const lineMeta = lineByCode.get(trip.line);
    if (!lineMeta) continue;

    const delaySec = liveMode ? resolveTripRealtime(trip, tuByTrip.get(trip.id)).delaySec : 0;
    const effectiveSec = secOfDay - delaySec;
    if (effectiveSec < trip.start || effectiveSec > trip.end) continue;

    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!shape || !cum) continue;

    const pos = interpolateTrip(trip, effectiveSec, shape.coords, cum, dataset.stopNames, delaySec);
    if (!pos) continue;

    const schedZone =
      lineMeta.vehicleType === 'flight'
        ? null
        : findOsmZone(dataset.osmZones, pos.lng, pos.lat, lineMeta.vehicleType);
    const attitude =
      lineMeta.vehicleType === 'flight'
        ? computeFlightAttitude(trip, pos.alongMeters, shape.length)
        : { altitudeMeters: schedZone?.elevOffsetM ?? 0, pitchDeg: 0 };

    results.push({
      id: trip.id,
      tripId: trip.id,
      line: trip.line,
      vehicleType: lineMeta.vehicleType,
      color: lineMeta.color,
      headsign: trip.headsign,
      lng: pos.lng,
      lat: pos.lat,
      bearing: pos.bearing,
      altitudeMeters: attitude.altitudeMeters,
      pitchDeg: attitude.pitchDeg,
      source: lineMeta.feed === 'rail' ? 'rail-schedule' : 'gtfs-schedule',
      delaySec,
      currentStop: pos.currentStop,
      nextStop: pos.nextStop,
      upcomingStops: pos.upcomingStops,
      vehicleLabel: '',
      stopped: pos.stopped,
    });
  }

  return results;
}

export interface DepartureParams {
  dataset: ToyamaDataset;
  lineByCode: Map<string, TransitLine>;
  stationName: string;
  epochMs: number;
  rt: RtSnapshot | null;
  liveMode: boolean;
  visibleLines: Set<string>;
  limit?: number;
}

export function computeStationDepartures(params: DepartureParams): StationDeparture[] {
  const { dataset, lineByCode, stationName, epochMs, rt, liveMode, visibleLines, limit = 8 } = params;
  const { ymd, dayOfWeek, secOfDay } = getJstParts(epochMs);

  const activeServices = new Set<string>();
  for (const [key, rule] of Object.entries(dataset.calendars)) {
    if (isServiceActive(rule, ymd, dayOfWeek)) activeServices.add(key);
  }

  const tuByTrip = new Map<string, RtTripUpdate>();
  if (liveMode && rt) {
    for (const tu of rt.tripUpdates) {
      if (tu.tripId) tuByTrip.set(tu.tripId, tu);
    }
  }

  const targetIdx = dataset.stopNames.indexOf(stationName);
  if (targetIdx < 0) return [];

  const windowEnd = secOfDay + 5400; // next 90 minutes
  const out: StationDeparture[] = [];

  for (const trip of dataset.trips) {
    if (!activeServices.has(trip.service)) continue;
    if (!visibleLines.has(trip.line)) continue;
    const lineMeta = lineByCode.get(trip.line);
    if (!lineMeta) continue;

    const { delaySec, stopTimeByIdx } = liveMode
      ? resolveTripRealtime(trip, tuByTrip.get(trip.id))
      : { delaySec: 0, stopTimeByIdx: new Map<number, number>() };
    // Quick time-bounds reject before scanning stops
    if (trip.end + delaySec < secOfDay - 30 || trip.start + delaySec > windowEnd) continue;

    // Exclude final terminus stop (index stops.length - 1) since no departure leaves from it
    for (let i = 0; i < trip.stops.length - 1; i++) {
      const stop = trip.stops[i];
      if (stop[3] !== targetIdx) continue;
      const depSec = stopTimeByIdx.get(i) ?? stop[1] + delaySec;
      if (depSec >= secOfDay - 30 && depSec <= windowEnd) {
        out.push({
          tripId: trip.id,
          line: trip.line,
          lineName: lineMeta.name,
          color: lineMeta.color,
          headsign: trip.headsign,
          depSec,
          minRemaining: Math.max(0, Math.round((depSec - secOfDay) / 60)),
          delaySec,
        });
        break;
      }
    }
  }

  out.sort((a, b) => a.depSec - b.depSec);
  return out.slice(0, limit);
}
