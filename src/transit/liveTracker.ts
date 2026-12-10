import type { TransitTrip, VehicleType } from './engine.ts';

interface TrackedState {
  lastGpsTimeMs: number;
  lastGpsAlong: number;
  observedAtMs: number;
  lastSeqIdx: number;
  lastStatus: number | undefined;
  measuredSpeedMps: number | null;
  displayedAlong: number;
  lastFrameMs: number;
  lastSeenMs: number;
  stopped: boolean;
}

function speedLimitsMps(
  vehicleType: VehicleType,
  zoneMaxSpeedMps?: number,
  dedicatedTrack?: boolean,
): { defaultCruise: number; maxSpeed: number; maxCatchup: number } {
  const hasZoneSpeed = typeof zoneMaxSpeedMps === 'number' && zoneMaxSpeedMps > 0;
  if (vehicleType === 'tram') {
    if (dedicatedTrack) {
      const maxSpeed = hasZoneSpeed ? Math.max(10.5, Math.min(18.0, zoneMaxSpeedMps)) : 16.5;
      return { defaultCruise: 8.5, maxSpeed, maxCatchup: Math.max(18.0, maxSpeed + 3.5) };
    }
    const maxSpeed = hasZoneSpeed ? Math.max(7.5, Math.min(12.5, zoneMaxSpeedMps)) : 10.5;
    return { defaultCruise: 4.5, maxSpeed, maxCatchup: 14.0 };
  }
  if (vehicleType === 'bus') {
    const maxSpeed = hasZoneSpeed ? Math.max(6.5, Math.min(18.0, zoneMaxSpeedMps)) : 12.5;
    const defaultCruise = hasZoneSpeed ? Math.max(3.5, Math.min(10.0, zoneMaxSpeedMps * 0.55)) : 5.0;
    return { defaultCruise, maxSpeed, maxCatchup: Math.max(16.0, maxSpeed + 3.5) };
  }
  const maxSpeed = hasZoneSpeed ? Math.max(16.0, Math.min(72.0, zoneMaxSpeedMps)) : 26.0;
  return { defaultCruise: 10.0, maxSpeed, maxCatchup: Math.max(32.0, maxSpeed + 6.0) };
}

function wrapDayDiff(diffSec: number): number {
  let d = diffSec;
  if (d < -43200) d += 86400;
  if (d > 43200) d -= 86400;
  return d;
}

/**
 * Compute next GTFS-RT poll delay synced to the upstream publish cadence (typically 20s).
 * Targets ~1.5s after the expected upstream publish to minimize extra observation lag.
 */
export function computeNextPollDelayMs(params: {
  lastFeedTimeMs: number;
  estimatedPeriodMs: number;
  serverNowMs: number;
  hadFreshUpdate: boolean;
}): number {
  const { lastFeedTimeMs, estimatedPeriodMs, serverNowMs, hadFreshUpdate } = params;
  if (lastFeedTimeMs <= 0) return 5_000;
  const period = Math.max(10_000, Math.min(30_000, estimatedPeriodMs || 20_000));
  const targetMs = lastFeedTimeMs + period + 1_500;
  const remaining = targetMs - serverNowMs;
  if (remaining <= 0) return hadFreshUpdate ? 4_000 : 3_000;
  return Math.max(2_500, Math.min(12_000, Math.round(remaining)));
}

/**
 * Monotonic track-progress tracker for live GTFS-RT vehicles.
 * Prevents periodic rollbacks while maximizing real-time accuracy by:
 * 1. Rejecting out-of-order / stale GPS timestamps per trip.
 * 2. Anchoring extrapolation to the actual GPS timestamp with a smooth confidence taper.
 * 3. Fusing measured GPS speed with TripUpdates / timetable segment speed, stopSequence departures,
 *    current_status (STOPPED_AT / INCOMING_AT), and upcoming traffic signals.
 * 4. Never moving a vehicle backward along its track (holds smoothly until GPS catches up).
 */
export class LiveTracker {
  private readonly states = new Map<string, TrackedState>();

  clear(): void {
    this.states.clear();
  }

  prune(nowMs: number, maxIdleMs = 120_000): void {
    for (const [key, s] of this.states.entries()) {
      if (nowMs - s.lastSeenMs > maxIdleMs) this.states.delete(key);
    }
  }

  update(params: {
    key: string;
    trip: TransitTrip;
    vehicleType: VehicleType;
    snappedAlong: number;
    gpsTimeMs: number;
    nowMs: number;
    status: number | undefined;
    liveSpeedMps: number | undefined;
    seqIdx: number;
    stopTimeByIdx?: ReadonlyMap<number, number>;
    gpsSecOfDay?: number;
    nextSignalAlong?: number;
    zoneMaxSpeedMps?: number;
    dedicatedTrack?: boolean;
  }): { along: number; stopped: boolean; stationary: boolean; gpsAgeSec: number; stale: boolean } {
    const {
      key,
      trip,
      vehicleType,
      snappedAlong,
      gpsTimeMs,
      nowMs,
      status,
      liveSpeedMps,
      seqIdx,
      stopTimeByIdx,
      gpsSecOfDay,
      nextSignalAlong,
      zoneMaxSpeedMps,
      dedicatedTrack,
    } = params;
    const limits = speedLimitsMps(vehicleType, zoneMaxSpeedMps, dedicatedTrack);
    const totalLen = trip.stops[trip.stops.length - 1]?.[2] ?? snappedAlong;
    const clampedGpsAlong = Math.max(0, Math.min(totalLen, snappedAlong));

    let st = this.states.get(key);
    if (!st) {
      const initSpeed =
        typeof liveSpeedMps === 'number' && liveSpeedMps >= 0 ? Math.min(limits.maxSpeed, liveSpeedMps) : null;
      const gpsAgeSec = Math.max(0, Math.round((nowMs - gpsTimeMs) / 1000));
      st = {
        lastGpsTimeMs: gpsTimeMs,
        lastGpsAlong: clampedGpsAlong,
        observedAtMs: nowMs,
        lastSeqIdx: seqIdx,
        lastStatus: status,
        measuredSpeedMps: initSpeed,
        displayedAlong: clampedGpsAlong,
        lastFrameMs: nowMs,
        lastSeenMs: nowMs,
        stopped: status === 1,
      };
      this.states.set(key, st);
      return {
        along: st.displayedAlong,
        stopped: st.stopped,
        stationary: initSpeed !== null && initSpeed < 0.8,
        gpsAgeSec,
        stale: gpsAgeSec >= 45,
      };
    }

    const dtFrameSec = Math.max(0, Math.min(1.0, (nowMs - st.lastFrameMs) / 1000));
    st.lastFrameMs = nowMs;
    st.lastSeenMs = nowMs;

    // 1. Accept strictly newer GPS fixes only (prevents stale edge-cache rollbacks)
    if (gpsTimeMs > st.lastGpsTimeMs) {
      const dtGpsSec = (gpsTimeMs - st.lastGpsTimeMs) / 1000;
      const dAlong = clampedGpsAlong - st.lastGpsAlong;
      const departedStop =
        (seqIdx >= 0 && st.lastSeqIdx >= 0 && seqIdx > st.lastSeqIdx) || (st.lastStatus === 1 && status === 2);

      if (departedStop && dAlong > 5) {
        // Previous 2-point interval included dwell time; reset so departure accelerates cleanly
        st.measuredSpeedMps =
          typeof liveSpeedMps === 'number' && liveSpeedMps > 0.5 ? Math.min(limits.maxSpeed, liveSpeedMps) : null;
      } else if (dtGpsSec >= 3 && dtGpsSec <= 180 && dAlong >= -25) {
        const obsSpeed = Math.max(0, dAlong) / dtGpsSec;
        st.measuredSpeedMps = Math.min(limits.maxSpeed, obsSpeed);
      } else if (typeof liveSpeedMps === 'number' && liveSpeedMps >= 0) {
        st.measuredSpeedMps = Math.min(limits.maxSpeed, liveSpeedMps);
      }

      st.lastGpsTimeMs = gpsTimeMs;
      st.lastGpsAlong = clampedGpsAlong;
      st.observedAtMs = nowMs;
      st.lastSeqIdx = seqIdx;
      st.lastStatus = status;

      // Only hard-reset backward on a large discontinuity (> 600m, e.g. loop restart or bad initial snap)
      if (clampedGpsAlong < st.displayedAlong - 600) {
        st.displayedAlong = clampedGpsAlong;
      }
    }

    // 2. Locate next stop ahead of the GPS anchor
    let nextStopIdx = trip.stops.length - 1;
    let nextStopAlong = totalLen;
    if (seqIdx >= 0 && seqIdx < trip.stops.length && trip.stops[seqIdx][2] >= st.lastGpsAlong - 20) {
      nextStopIdx = seqIdx;
      nextStopAlong = trip.stops[seqIdx][2];
    } else {
      const idxAhead = trip.stops.findIndex((s) => s[2] > st.lastGpsAlong + 20);
      if (idxAhead >= 0) {
        nextStopIdx = idxAhead;
        nextStopAlong = trip.stops[idxAhead][2];
      }
    }

    // 3. Estimate expected segment speed from TripUpdates prediction or static GTFS timetable
    let expectedSpeed = limits.defaultCruise;
    const distToStop = Math.max(0, nextStopAlong - st.lastGpsAlong);
    const tuArrSec = stopTimeByIdx?.get(nextStopIdx);
    if (tuArrSec !== undefined && gpsSecOfDay !== undefined && distToStop > 15) {
      const timeToStop = wrapDayDiff(tuArrSec - gpsSecOfDay);
      if (timeToStop > 5 && timeToStop < 900) {
        expectedSpeed = Math.max(1.8, Math.min(limits.maxSpeed, distToStop / timeToStop));
      }
    } else if (nextStopIdx > 0) {
      const prev = trip.stops[nextStopIdx - 1];
      const next = trip.stops[nextStopIdx];
      const segDist = Math.max(0, next[2] - prev[2]);
      const segDur = Math.max(15, next[0] - prev[1]);
      if (segDist > 0) {
        expectedSpeed = Math.max(1.8, Math.min(limits.maxSpeed, segDist / segDur));
      }
    }

    // 4. Fuse speed from live GPS speed, measured consecutive-fix velocity, and TripUpdates/schedule
    const rawAgeSec = Math.max(0, (nowMs - st.lastGpsTimeMs) / 1000);
    // Full projection up to 20s; taper beyond 20s so stale fixes decelerate instead of overshooting
    const effectiveAgeSec = rawAgeSec <= 20 ? rawAgeSec : 20 + Math.min(15, rawAgeSec - 20) * 0.4;
    const gpsAgeSec = Math.round(rawAgeSec);

    let cruiseSpeed: number;
    if (status === 1) {
      cruiseSpeed = 0;
    } else if (typeof liveSpeedMps === 'number' && liveSpeedMps > 0.5) {
      cruiseSpeed = Math.min(limits.maxSpeed, liveSpeedMps * 0.8 + expectedSpeed * 0.2);
    } else if (st.measuredSpeedMps !== null) {
      // Hold still when measured speed indicates a red-light / traffic stop (< 0.8 m/s)
      cruiseSpeed =
        st.measuredSpeedMps < 0.8 ? 0 : Math.min(limits.maxSpeed, st.measuredSpeedMps * 0.65 + expectedSpeed * 0.35);
    } else {
      cruiseSpeed = expectedSpeed * 0.85;
    }

    // Decelerate cleanly when GTFS-RT reports INCOMING_AT (status === 0)
    if (status === 0 && cruiseSpeed > 0) {
      cruiseSpeed = Math.min(cruiseSpeed, 4.0);
    }

    // Cap forward projection at next stop, and at an upcoming traffic signal when moving slowly
    const slowApproach =
      (typeof liveSpeedMps === 'number' && liveSpeedMps < 3.5) ||
      (st.measuredSpeedMps !== null && st.measuredSpeedMps < 3.5);
    let forwardCap = nextStopAlong;
    if (
      nextSignalAlong !== undefined &&
      nextSignalAlong >= st.lastGpsAlong - 5 &&
      (vehicleType === 'tram' || vehicleType === 'bus') &&
      slowApproach
    ) {
      forwardCap = Math.min(forwardCap, nextSignalAlong);
    }

    const projectedTarget = Math.min(forwardCap, st.lastGpsAlong + cruiseSpeed * effectiveAgeSec);
    const isLowSpeed = st.measuredSpeedMps !== null && st.measuredSpeedMps < 0.8;
    const stale = gpsAgeSec >= 45;

    // 5. Monotonic advancement: NEVER move backward; hold smoothly if target is behind displayedAlong
    const gap = projectedTarget - st.displayedAlong;
    if (gap <= 0.001) {
      st.stopped = true;
      const stationary = status === 1 || isLowSpeed || nowMs - st.observedAtMs >= 1500;
      return { along: st.displayedAlong, stopped: true, stationary, gpsAgeSec, stale };
    }

    // Catch up smoothly along the track polyline over ~3.5s without snapping/teleporting
    const desiredSpeed = Math.max(cruiseSpeed, Math.min(limits.maxCatchup, gap / 3.5));
    const step = dtFrameSec > 0 ? Math.min(gap, desiredSpeed * dtFrameSec) : 0;
    st.displayedAlong = Math.min(totalLen, st.displayedAlong + step);
    st.stopped = false;
    return { along: st.displayedAlong, stopped: false, stationary: isLowSpeed, gpsAgeSec, stale };
  }
}
