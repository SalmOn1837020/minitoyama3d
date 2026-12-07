import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TRIPOD_FOV,
  FollowCamera,
  getCabEyeDefaults,
  MAX_TRIPOD_FOV,
  MAX_TRIPOD_PITCH,
  MIN_TRIPOD_FOV,
  MIN_TRIPOD_PITCH,
  WINDOW_SEAT_OFFSETS,
  wrapAngleDeg,
} from './followCamera.ts';

test('FollowCamera anchors tripod directly at vehicle coordinates above terrain', () => {
  const cam = new FollowCamera();
  cam.configureCab('tram');

  const u = cam.step({
    mode: 'chase',
    vehicleLng: 137.2133,
    vehicleLat: 36.7016,
    vehicleBearing: 90,
    vehicleAltitudeMeters: 0,
    groundElevationMeters: 12,
    dtSec: 0.016,
  });
  assert.equal(u.kind, 'first-person');
  assert.deepEqual(u.position, [137.2133, 36.7016]);
  assert.equal(u.altitudeMeters, 12 + getCabEyeDefaults('tram').eyeHeightMeters);
  assert.equal(u.pitch, 83);
  assert.equal(u.bearing, 90);
  assert.equal(u.fov, DEFAULT_TRIPOD_FOV);
});

test('Tripod panTiltByPixels rotates head in place, clamps pitch, and tracks vehicle turns', () => {
  const cam = new FollowCamera();
  cam.configureCab('tram');
  cam.syncFromCamera({ lng: 137.2133, lat: 36.7016, altitudeMeters: 15.5, pitch: 83, bearing: 0, fov: DEFAULT_TRIPOD_FOV });

  // Dragging left (dx < 0) looks right (+bearing); dragging up (dy < 0) tilts down toward tracks
  cam.panTiltByPixels(-200, -100);
  assert.ok(cam.getBearingOffsetDeg() > 30 && cam.getBearingOffsetDeg() < 60);

  // Extreme tilt down clamps at MIN_TRIPOD_PITCH; extreme tilt up clamps at MAX_TRIPOD_PITCH
  cam.panTiltByPixels(0, -2000);
  let u = cam.step({
    mode: 'chase',
    vehicleLng: 137.2133,
    vehicleLat: 36.7016,
    vehicleBearing: 0,
    vehicleAltitudeMeters: 0,
    groundElevationMeters: 10,
    dtSec: 2,
  });
  assert.equal(u.kind, 'first-person');
  assert.ok(u.pitch >= MIN_TRIPOD_PITCH && u.pitch < MIN_TRIPOD_PITCH + 1);

  cam.panTiltByPixels(0, 2000);
  u = cam.step({
    mode: 'chase',
    vehicleLng: 137.2133,
    vehicleLat: 36.7016,
    vehicleBearing: 0,
    vehicleAltitudeMeters: 0,
    groundElevationMeters: 10,
    dtSec: 2,
  });
  assert.equal(u.kind, 'first-person');
  assert.ok(u.pitch <= MAX_TRIPOD_PITCH && u.pitch > MAX_TRIPOD_PITCH - 1);

  // Seat preset tracks vehicle heading smoothly
  cam.setBearingOffset(WINDOW_SEAT_OFFSETS.right);
  assert.equal(cam.getActiveSeat(), 'right');
  for (let i = 0; i < 40; i++) {
    u = cam.step({
      mode: 'chase',
      vehicleLng: 137.2133,
      vehicleLat: 36.7016,
      vehicleBearing: 120,
      vehicleAltitudeMeters: 0,
      groundElevationMeters: 10,
      dtSec: 0.05,
    });
  }
  assert.equal(u.kind, 'first-person');
  assert.ok(Math.abs(wrapAngleDeg(u.bearing - 195)) < 1.5);
});

test('Tripod optical zoom clamps FOV between telephoto and wide-angle and flights climb with altitude', () => {
  const cam = new FollowCamera();
  cam.configureCab('flight');

  cam.zoomFovByFactor(0.1);
  assert.equal(cam.getTargetFov(), MIN_TRIPOD_FOV);
  assert.ok(cam.getZoomMultiplier() > 3.5);

  cam.zoomFovByFactor(10);
  assert.equal(cam.getTargetFov(), MAX_TRIPOD_FOV);

  cam.toggleTelephoto();
  assert.equal(cam.getTargetFov(), 23);
  cam.toggleTelephoto();
  assert.equal(cam.getTargetFov(), DEFAULT_TRIPOD_FOV);

  const fu = cam.step({
    mode: 'chase',
    vehicleLng: 137.18,
    vehicleLat: 36.65,
    vehicleBearing: 10,
    vehicleAltitudeMeters: 900,
    groundElevationMeters: 25,
    dtSec: 0.016,
  });
  assert.equal(fu.kind, 'first-person');
  assert.equal(fu.altitudeMeters, 25 + 900 + 12);
});
