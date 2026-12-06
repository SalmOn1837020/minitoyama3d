import type { VehicleType } from '../transit/engine.ts';

export type FollowMode = 'none' | 'overhead' | 'chase';
export type WindowSeat = 'front' | 'left' | 'right';

export const WINDOW_SEAT_OFFSETS: Record<WindowSeat, number> = {
  front: 0,
  left: -75,
  right: 75,
};

export const MIN_CAB_EYE_METERS = 4.0;
export const MAX_CAB_EYE_METERS = 350.0;

export function wrapAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

export function lerpAngleDeg(from: number, to: number, t: number): number {
  const diff = wrapAngleDeg(to - from);
  return ((from + diff * t) % 360 + 360) % 360;
}

/** Default 1st-person cab eye height (meters above ground) and pitch by vehicle type. */
export function getCabEyeDefaults(vehicleType: VehicleType): { eyeHeightMeters: number; pitch: number } {
  if (vehicleType === 'flight') return { eyeHeightMeters: 28, pitch: 78 };
  if (vehicleType === 'shinkansen') return { eyeHeightMeters: 7.5, pitch: 83 };
  if (vehicleType === 'rail') return { eyeHeightMeters: 7.5, pitch: 83 };
  return { eyeHeightMeters: 5.5, pitch: 83 };
}

export interface OverheadCameraUpdate {
  kind: 'overhead';
  center: [number, number];
}

export interface FirstPersonCameraUpdate {
  kind: 'first-person';
  position: [number, number];
  altitudeMeters: number;
  pitch: number;
  bearing: number;
}

export type FollowCameraUpdate = OverheadCameraUpdate | FirstPersonCameraUpdate;

/**
 * Stateful camera controller for Overhead Follow (diorama) and true 1st-person Window View.
 * In Window View, places the camera EYE directly at the vehicle's coordinates using Mapbox
 * FreeCameraOptions so surrounding buildings behind the vehicle or on curves never occlude the view.
 */
export class FollowCamera {
  private camLng = 0;
  private camLat = 0;
  private camAlt = 0;
  private camPitch = 83;
  private camBearing = 0;
  private initialized = false;
  private bearingOffsetDeg = 0;
  private targetEyeHeightMeters = 5.5;
  private targetPitch = 83;

  reset(): void {
    this.initialized = false;
    this.bearingOffsetDeg = 0;
  }

  /** Configure default eye height & pitch when boarding a vehicle in 1st-person Window View. */
  configureCab(vehicleType: VehicleType): void {
    const def = getCabEyeDefaults(vehicleType);
    this.targetEyeHeightMeters = def.eyeHeightMeters;
    this.targetPitch = def.pitch;
    this.bearingOffsetDeg = 0;
  }

  /** Seed smoothed eye coordinates from the current live camera for a seamless dive into the cab or resume after gestures. */
  syncFromCamera(params: {
    lng: number;
    lat: number;
    altitudeMeters?: number;
    pitch?: number;
    bearing: number;
    vehicleBearing?: number;
    capturePitch?: boolean;
    captureEyeHeightFromGround?: number;
  }): void {
    this.camLng = params.lng;
    this.camLat = params.lat;
    if (params.altitudeMeters !== undefined && Number.isFinite(params.altitudeMeters)) {
      this.camAlt = params.altitudeMeters;
      if (params.captureEyeHeightFromGround !== undefined) {
        const rel = params.altitudeMeters - Math.max(0, params.captureEyeHeightFromGround);
        this.targetEyeHeightMeters = Math.max(MIN_CAB_EYE_METERS, Math.min(MAX_CAB_EYE_METERS, rel));
      }
    }
    if (params.pitch !== undefined && Number.isFinite(params.pitch)) {
      this.camPitch = params.pitch;
      if (params.capturePitch) {
        this.targetPitch = Math.max(0, Math.min(85, params.pitch));
      }
    }
    this.camBearing = ((params.bearing % 360) + 360) % 360;
    this.initialized = true;
    if (params.vehicleBearing !== undefined) {
      this.bearingOffsetDeg = wrapAngleDeg(params.bearing - params.vehicleBearing);
    }
  }

  setBearingOffset(deg: number): void {
    this.bearingOffsetDeg = wrapAngleDeg(deg);
  }

  getBearingOffsetDeg(): number {
    return this.bearingOffsetDeg;
  }

  getTargetEyeHeightMeters(): number {
    return this.targetEyeHeightMeters;
  }

  getActiveSeat(): WindowSeat | null {
    for (const seat of ['front', 'left', 'right'] as const) {
      if (Math.abs(wrapAngleDeg(this.bearingOffsetDeg - WINDOW_SEAT_OFFSETS[seat])) <= 18) {
        return seat;
      }
    }
    return null;
  }

  step(params: {
    mode: Exclude<FollowMode, 'none'>;
    vehicleLng: number;
    vehicleLat: number;
    vehicleBearing: number;
    vehicleAltitudeMeters: number;
    groundElevationMeters: number;
    dtSec: number;
  }): FollowCameraUpdate {
    const {
      mode,
      vehicleLng,
      vehicleLat,
      vehicleBearing,
      vehicleAltitudeMeters,
      groundElevationMeters,
      dtSec,
    } = params;

    const targetBearing = ((vehicleBearing + this.bearingOffsetDeg) % 360 + 360) % 360;
    const baseGround = Math.max(0, groundElevationMeters);
    const targetAlt =
      vehicleAltitudeMeters > 0
        ? baseGround + Math.max(this.targetEyeHeightMeters, vehicleAltitudeMeters + 12)
        : baseGround + this.targetEyeHeightMeters;

    if (!this.initialized) {
      this.camLng = vehicleLng;
      this.camLat = vehicleLat;
      this.camAlt = targetAlt;
      this.camPitch = this.targetPitch;
      this.camBearing = targetBearing;
      this.initialized = true;
    }

    const posAlpha = 1 - Math.exp(-8.0 * dtSec);
    this.camLng += (vehicleLng - this.camLng) * posAlpha;
    this.camLat += (vehicleLat - this.camLat) * posAlpha;

    if (mode === 'chase') {
      const altAlpha = 1 - Math.exp(-5.0 * dtSec);
      const rotAlpha = 1 - Math.exp(-4.2 * dtSec);
      this.camAlt += (targetAlt - this.camAlt) * altAlpha;
      this.camPitch += (this.targetPitch - this.camPitch) * altAlpha;
      this.camBearing = lerpAngleDeg(this.camBearing, targetBearing, rotAlpha);
      return {
        kind: 'first-person',
        position: [this.camLng, this.camLat],
        altitudeMeters: Math.max(baseGround + MIN_CAB_EYE_METERS, this.camAlt),
        pitch: Math.max(0, Math.min(85, this.camPitch)),
        bearing: this.camBearing,
      };
    }

    return {
      kind: 'overhead',
      center: [this.camLng, this.camLat],
    };
  }
}
