import type { TransitTrip, VehicleType } from './engine.ts';

interface TrackedState {
  lastGpsTimeMs: number;
  lastGpsAlong: number;
  observedAtMs: number;
  measuredSpeedMps: number | null;
  displayedAlong: number;
  lastFrameMs: number;
  lastSeenMs: number;
  stopped: boolean;
}

function speedLimitsMps(vehicleType: VehicleType): { defaultCruise: number; maxSpeed: number; maxCatchup: number } {
  if (vehicleType === 'tram') return { defaultCruise: 4.5, maxSpeed: 10.5, maxCatchup: 14.0 };
  if (vehicleType === 'bus') return { defaultCruise: 5.0, maxSpeed: 12.5, maxCatchup: 16.0 };
  return { defaultCruise: 10.0, maxSpeed: 26.0, maxCatchup: 32.0 };
}

/**
 * Monotonic track-progress tracker for live GTFS-RT vehicles.
 * Prevents periodic rollbacks by:
 * 1. Rejecting out-of-order / stale GPS timestamps per trip.
 * 2. Estimating velocity from actual consecutive GPS fixes (so red-light stops don't overshoot).
 * 3. Never moving a vehicle backward along its track (holds smoothly until GPS catches up).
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
  }): { along: number; stopped: boolean; stationary: boolean } {
    const { key, trip, vehicleType, snappedAlong, gpsTimeMs, nowMs, status, liveSpeedMps, seqIdx } = params;
    const limits = speedLimitsMps(vehicleType);
    const totalLen = trip.stops[trip.stops.length - 1]?.[2] ?? snappedAlong;
    const clampedGpsAlong = Math.max(0, Math.min(totalLen, snappedAlong));

    let st = this.states.get(key);
    if (!st) {
      const initSpeed =
        typeof liveSpeedMps === 'number' && liveSpeedMps >= 0 ? Math.min(limits.maxSpeed, liveSpeedMps) : null;
      st = {
        lastGpsTimeMs: gpsTimeMs,
        lastGpsAlong: clampedGpsAlong,
        observedAtMs: nowMs,
        measuredSpeedMps: initSpeed,
        displayedAlong: clampedGpsAlong,
        lastFrameMs: nowMs,
        lastSeenMs: nowMs,
        stopped: status === 1,
      };
      this.states.set(key, st);
      return { along: st.displayedAlong, stopped: st.stopped, stationary: initSpeed !== null && initSpeed < 0.8 };
    }

    const dtFrameSec = Math.max(0, Math.min(1.0, (nowMs - st.lastFrameMs) / 1000));
    st.lastFrameMs = nowMs;
    st.lastSeenMs = nowMs;

    // 1. Accept strictly newer GPS fixes only (prevents stale edge-cache rollbacks)
    if (gpsTimeMs > st.lastGpsTimeMs) {
      const dtGpsSec = (gpsTimeMs - st.lastGpsTimeMs) / 1000;
      const dAlong = clampedGpsAlong - st.lastGpsAlong;

      if (dtGpsSec >= 3 && dtGpsSec <= 180 && dAlong >= -25) {
        const obsSpeed = Math.max(0, dAlong) / dtGpsSec;
        st.measuredSpeedMps = Math.min(limits.maxSpeed, obsSpeed);
      } else if (typeof liveSpeedMps === 'number' && liveSpeedMps >= 0) {
        st.measuredSpeedMps = Math.min(limits.maxSpeed, liveSpeedMps);
      }

      st.lastGpsTimeMs = gpsTimeMs;
      st.lastGpsAlong = clampedGpsAlong;
      st.observedAtMs = nowMs;

      // Only hard-reset backward on a large discontinuity (> 600m, e.g. loop restart or bad initial snap)
      if (clampedGpsAlong < st.displayedAlong - 600) {
        st.displayedAlong = clampedGpsAlong;
      }
    }

    // 2. Compute conservative forward target from the latest accepted GPS fix
    const sinceObservedSec = Math.max(0, Math.min(30, (nowMs - st.observedAtMs) / 1000));
    let cruiseSpeed: number;
    if (status === 1) {
      cruiseSpeed = 0;
    } else if (typeof liveSpeedMps === 'number' && liveSpeedMps > 0.5) {
      cruiseSpeed = Math.min(limits.maxSpeed, liveSpeedMps * 0.85);
    } else if (st.measuredSpeedMps !== null) {
      // Hold still when measured speed indicates a red-light / traffic stop (< 0.8 m/s)
      cruiseSpeed = st.measuredSpeedMps < 0.8 ? 0 : st.measuredSpeedMps * 0.85;
    } else {
      cruiseSpeed = limits.defaultCruise * 0.75;
    }

    // Cap projection at the next stop ahead of the GPS anchor so vehicles pause naturally at stops
    let nextStopAlong = totalLen;
    if (seqIdx >= 0 && seqIdx < trip.stops.length && trip.stops[seqIdx][2] >= st.lastGpsAlong - 20) {
      nextStopAlong = trip.stops[seqIdx][2];
    } else {
      const ahead = trip.stops.find((s) => s[2] > st.lastGpsAlong + 20);
      if (ahead) nextStopAlong = ahead[2];
    }

    const projectedTarget = Math.min(
      nextStopAlong,
      st.lastGpsAlong + cruiseSpeed * sinceObservedSec,
    );

    const isLowSpeed = st.measuredSpeedMps !== null && st.measuredSpeedMps < 0.8;

    // 3. Monotonic advancement: NEVER move backward; hold smoothly if target is behind displayedAlong
    const gap = projectedTarget - st.displayedAlong;
    if (gap <= 0.001) {
      st.stopped = true;
      const stationary = isLowSpeed || nowMs - st.observedAtMs >= 1500;
      return { along: st.displayedAlong, stopped: true, stationary };
    }

    // Catch up smoothly along the track polyline over ~3-4s without snapping/teleporting
    const desiredSpeed = Math.max(cruiseSpeed, Math.min(limits.maxCatchup, gap / 3.5));
    const step = dtFrameSec > 0 ? Math.min(gap, desiredSpeed * dtFrameSec) : 0;
    st.displayedAlong = Math.min(totalLen, st.displayedAlong + step);
    st.stopped = false;
    return { along: st.displayedAlong, stopped: false, stationary: isLowSpeed };
  }
}
