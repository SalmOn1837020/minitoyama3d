import type { VehicleType } from '../transit/engine.ts';

export type FollowMode = 'none' | 'overhead' | 'chase';
export type WindowSeat = 'front' | 'left' | 'right';

export const WINDOW_SEAT_OFFSETS: Record<WindowSeat, number> = {
  front: 0,
  left: -75,
  right: 75,
};

export const DEFAULT_MAP_FOV = 36.87;
export const DEFAULT_TRIPOD_FOV = 46;
export const MIN_TRIPOD_FOV = 12;
export const MAX_TRIPOD_FOV = 58;
export const MIN_TRIPOD_PITCH = 25;
export const MAX_TRIPOD_PITCH = 85;

export function wrapAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

export function lerpAngleDeg(from: number, to: number, t: number): number {
  const diff = wrapAngleDeg(to - from);
  return ((from + diff * t) % 360 + 360) % 360;
}

/** Default tripod eye height (meters above ground) and pitch by vehicle type. */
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
  fov: number;
}

export type FollowCameraUpdate = OverheadCameraUpdate | FirstPersonCameraUpdate;

/**
 * Stateful camera controller for Overhead Follow (diorama) and Tripod-Mounted Window View.
 * In Window View, the tripod legs stay fixed to the moving vehicle via FreeCameraOptions while
 * user drag pans/tilts the tripod head in place and wheel/pinch adjusts optical lens FOV.
 */
export class FollowCamera {
  private camLng = 0;
  private camLat = 0;
  private camAlt = 0;
  private camPitch = 83;
  private camBearing = 0;
  private camFov = DEFAULT_TRIPOD_FOV;
  private initialized = false;
  private bearingOffsetDeg = 0;
  private targetEyeHeightMeters = 5.5;
  private targetPitch = 83;
  private targetFov = DEFAULT_TRIPOD_FOV;

  reset(): void {
    this.initialized = false;
    this.bearingOffsetDeg = 0;
    this.targetFov = DEFAULT_TRIPOD_FOV;
    this.camFov = DEFAULT_TRIPOD_FOV;
  }

  /** Set up tripod defaults when boarding a vehicle in Window View. */
  configureCab(vehicleType: VehicleType): void {
    const def = getCabEyeDefaults(vehicleType);
    this.targetEyeHeightMeters = def.eyeHeightMeters;
    this.targetPitch = def.pitch;
    this.bearingOffsetDeg = 0;
    this.targetFov = DEFAULT_TRIPOD_FOV;
  }

  /** Seed smoothed eye coordinates from the current live camera for a seamless dive into the cabin. */
  syncFromCamera(params: {
    lng: number;
    lat: number;
    altitudeMeters?: number;
    pitch?: number;
    bearing: number;
    fov?: number;
  }): void {
    this.camLng = params.lng;
    this.camLat = params.lat;
    if (params.altitudeMeters !== undefined && Number.isFinite(params.altitudeMeters)) {
      this.camAlt = params.altitudeMeters;
    }
    if (params.pitch !== undefined && Number.isFinite(params.pitch)) {
      this.camPitch = params.pitch;
    }
    if (params.fov !== undefined && Number.isFinite(params.fov)) {
      this.camFov = params.fov;
    }
    this.camBearing = ((params.bearing % 360) + 360) % 360;
    this.initialized = true;
  }

  /** Pan and tilt the tripod head in place (Street-View drag semantics, scaled by current FOV). */
  panTiltByPixels(dx: number, dy: number): void {
    const scale = this.targetFov / DEFAULT_TRIPOD_FOV;
    const degPerPx = 0.22 * scale;
    this.bearingOffsetDeg = wrapAngleDeg(this.bearingOffsetDeg - dx * degPerPx);
    this.targetPitch = Math.max(
      MIN_TRIPOD_PITCH,
      Math.min(MAX_TRIPOD_PITCH, this.targetPitch + dy * degPerPx * 0.75),
    );
  }

  /** Adjust optical lens zoom by multiplying target vertical FOV (factor < 1 zooms in, > 1 zooms out). */
  zoomFovByFactor(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.targetFov = Math.max(MIN_TRIPOD_FOV, Math.min(MAX_TRIPOD_FOV, this.targetFov * factor));
  }

  /** Toggle between default wide window lens and 2x telephoto on double-tap/click. */
  toggleTelephoto(): void {
    this.targetFov = this.targetFov < 30 ? DEFAULT_TRIPOD_FOV : 23;
  }

  /** Reset tripod head straight ahead to default cab pitch & wide lens. */
  resetTripodHead(vehicleType: VehicleType): void {
    const def = getCabEyeDefaults(vehicleType);
    this.bearingOffsetDeg = 0;
    this.targetPitch = def.pitch;
    this.targetFov = DEFAULT_TRIPOD_FOV;
  }

  setBearingOffset(deg: number): void {
    this.bearingOffsetDeg = wrapAngleDeg(deg);
  }

  getBearingOffsetDeg(): number {
    return this.bearingOffsetDeg;
  }

  getTargetFov(): number {
    return this.targetFov;
  }

  getZoomMultiplier(): number {
    return DEFAULT_TRIPOD_FOV / this.targetFov;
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
      vehicleAltitudeMeters >= 30
        ? baseGround + Math.max(this.targetEyeHeightMeters, vehicleAltitudeMeters + 12)
        : baseGround + Math.max(0, vehicleAltitudeMeters) + this.targetEyeHeightMeters;

    if (!this.initialized) {
      this.camLng = vehicleLng;
      this.camLat = vehicleLat;
      this.camAlt = targetAlt;
      this.camPitch = this.targetPitch;
      this.camBearing = targetBearing;
      this.camFov = this.targetFov;
      this.initialized = true;
    }

    const posAlpha = 1 - Math.exp(-8.5 * dtSec);
    this.camLng += (vehicleLng - this.camLng) * posAlpha;
    this.camLat += (vehicleLat - this.camLat) * posAlpha;

    if (mode === 'chase') {
      const altAlpha = 1 - Math.exp(-5.5 * dtSec);
      const headAlpha = 1 - Math.exp(-9.0 * dtSec);
      const fovAlpha = 1 - Math.exp(-10.0 * dtSec);
      this.camAlt += (targetAlt - this.camAlt) * altAlpha;
      this.camPitch += (this.targetPitch - this.camPitch) * headAlpha;
      this.camBearing = lerpAngleDeg(this.camBearing, targetBearing, headAlpha);
      this.camFov += (this.targetFov - this.camFov) * fovAlpha;
      return {
        kind: 'first-person',
        position: [this.camLng, this.camLat],
        altitudeMeters: Math.max(baseGround + 3.5, this.camAlt),
        pitch: Math.max(MIN_TRIPOD_PITCH, Math.min(MAX_TRIPOD_PITCH, this.camPitch)),
        bearing: this.camBearing,
        fov: Math.max(MIN_TRIPOD_FOV, Math.min(MAX_TRIPOD_FOV, this.camFov)),
      };
    }

    return {
      kind: 'overhead',
      center: [this.camLng, this.camLat],
    };
  }
}
