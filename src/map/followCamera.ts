import type { VehicleType } from '../transit/engine.ts';

export type FollowMode = 'none' | 'overhead' | 'chase';
export type WindowSeat = 'front' | 'left' | 'right';

export const WINDOW_SEAT_OFFSETS: Record<WindowSeat, number> = {
  front: 0,
  left: -75,
  right: 75,
};

const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos((36.7 * Math.PI) / 180);

export function wrapAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

export function lerpAngleDeg(from: number, to: number, t: number): number {
  const diff = wrapAngleDeg(to - from);
  return ((from + diff * t) % 360 + 360) % 360;
}

/** Recommended initial zoom & pitch when entering eye-level Window View by vehicle type. */
export function getChaseEntryCamera(vehicleType: VehicleType): { zoom: number; pitch: number } {
  if (vehicleType === 'flight') return { zoom: 15.0, pitch: 76 };
  if (vehicleType === 'shinkansen') return { zoom: 16.8, pitch: 80 };
  if (vehicleType === 'rail') return { zoom: 17.2, pitch: 80 };
  return { zoom: 18.0, pitch: 81 };
}

/**
 * Compute forward/window look-ahead point so the camera sits at eye level looking
 * out the front windshield or side window rather than down at the vehicle roof.
 */
export function computeLookAheadCenter(
  lng: number,
  lat: number,
  bearingDeg: number,
  zoom: number,
  pitchDeg: number,
): [number, number] {
  if (pitchDeg < 35) return [lng, lat];
  const pitchWeight = Math.min(1, (pitchDeg - 35) / 35);
  const meters = Math.max(36, Math.min(280, 110 * Math.pow(2, 16.5 - zoom))) * pitchWeight;
  const rad = (bearingDeg * Math.PI) / 180;
  const dLng = (Math.sin(rad) * meters) / METERS_PER_LNG;
  const dLat = (Math.cos(rad) * meters) / METERS_PER_LAT;
  return [lng + dLng, lat + dLat];
}

export interface FollowCameraUpdate {
  center: [number, number];
  bearing?: number;
}

/**
 * Stateful camera controller for Overhead Follow and Chase View.
 * Never touches zoom or pitch per-frame so native wheel/pinch/button zoom and tilt
 * behave identically to free-camera mode, and supports relative side-window rotation.
 */
export class FollowCamera {
  private camLng = 0;
  private camLat = 0;
  private camBearing = 0;
  private initialized = false;
  private bearingOffsetDeg = 0;

  reset(): void {
    this.initialized = false;
    this.bearingOffsetDeg = 0;
  }

  /** Resync smoothed camera state from the live map after a user zoom/rotate/entry flyTo ends. */
  syncFromMap(centerLng: number, centerLat: number, mapBearing: number, vehicleBearing?: number): void {
    this.camLng = centerLng;
    this.camLat = centerLat;
    this.camBearing = ((mapBearing % 360) + 360) % 360;
    this.initialized = true;
    if (vehicleBearing !== undefined) {
      this.bearingOffsetDeg = wrapAngleDeg(mapBearing - vehicleBearing);
    }
  }

  setBearingOffset(deg: number): void {
    this.bearingOffsetDeg = wrapAngleDeg(deg);
  }

  resetBearingOffset(): void {
    this.bearingOffsetDeg = 0;
  }

  getBearingOffsetDeg(): number {
    return this.bearingOffsetDeg;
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
    currentZoom: number;
    currentPitch: number;
    dtSec: number;
  }): FollowCameraUpdate {
    const { mode, vehicleLng, vehicleLat, vehicleBearing, currentZoom, currentPitch, dtSec } = params;
    const targetBearing = ((vehicleBearing + this.bearingOffsetDeg) % 360 + 360) % 360;

    if (!this.initialized) {
      this.camBearing = targetBearing;
      const [initLng, initLat] =
        mode === 'chase'
          ? computeLookAheadCenter(vehicleLng, vehicleLat, targetBearing, currentZoom, currentPitch)
          : [vehicleLng, vehicleLat];
      this.camLng = initLng;
      this.camLat = initLat;
      this.initialized = true;
    }

    const posAlpha = 1 - Math.exp(-7.5 * dtSec);
    if (mode === 'chase') {
      // Gentle angular damping avoids sudden camera whip on tight 90-degree tram turns
      const rotAlpha = 1 - Math.exp(-2.8 * dtSec);
      this.camBearing = lerpAngleDeg(this.camBearing, targetBearing, rotAlpha);
      const [targetLng, targetLat] = computeLookAheadCenter(
        vehicleLng,
        vehicleLat,
        this.camBearing,
        currentZoom,
        currentPitch,
      );
      this.camLng += (targetLng - this.camLng) * posAlpha;
      this.camLat += (targetLat - this.camLat) * posAlpha;
      return {
        center: [this.camLng, this.camLat],
        bearing: this.camBearing,
      };
    }

    this.camLng += (vehicleLng - this.camLng) * posAlpha;
    this.camLat += (vehicleLat - this.camLat) * posAlpha;
    return {
      center: [this.camLng, this.camLat],
    };
  }
}
