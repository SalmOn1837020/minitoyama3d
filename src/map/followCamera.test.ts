import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FollowCamera,
  getCabEyeDefaults,
  MIN_CAB_EYE_METERS,
  WINDOW_SEAT_OFFSETS,
  wrapAngleDeg,
} from './followCamera.ts';

test('FollowCamera places eye directly at vehicle coordinates above terrain in 1st-person mode', () => {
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
});

test('FollowCamera climbs with flights and preserves user eye-height, pitch, and window seat offset', () => {
  const cam = new FollowCamera();
  cam.configureCab('tram');
  cam.syncFromCamera({ lng: 137.2133, lat: 36.7016, altitudeMeters: 15, pitch: 83, bearing: 0, vehicleBearing: 0 });

  // User zooms out to 45m above ground (10m ground -> 55m absolute) and turns to right window (+75 deg)
  cam.syncFromCamera({
    lng: 137.2133,
    lat: 36.7016,
    altitudeMeters: 55,
    pitch: 74,
    bearing: 75,
    vehicleBearing: 0,
    capturePitch: true,
    captureEyeHeightFromGround: 10,
  });
  assert.equal(cam.getTargetEyeHeightMeters(), 45);
  assert.equal(cam.getActiveSeat(), 'right');

  // Vehicle turns to heading 120 -> camera smoothly turns to 195 while keeping 45m height above ground
  let latestAlt = 55;
  let latestBearing = 75;
  for (let i = 0; i < 60; i++) {
    const u = cam.step({
      mode: 'chase',
      vehicleLng: 137.2133,
      vehicleLat: 36.7016,
      vehicleBearing: 120,
      vehicleAltitudeMeters: 0,
      groundElevationMeters: 10,
      dtSec: 0.05,
    });
    assert.equal(u.kind, 'first-person');
    latestAlt = u.altitudeMeters;
    latestBearing = u.bearing;
  }
  assert.ok(Math.abs(latestAlt - 55) < 0.5, `Expected altitude ~55m, got ${latestAlt}`);
  assert.ok(Math.abs(wrapAngleDeg(latestBearing - 195)) < 1.5, `Expected bearing ~195, got ${latestBearing}`);

  // Seat preset switching and minimum eye-height floor
  cam.setBearingOffset(WINDOW_SEAT_OFFSETS.left);
  assert.equal(cam.getActiveSeat(), 'left');
  cam.syncFromCamera({
    lng: 137.2133,
    lat: 36.7016,
    altitudeMeters: 1,
    bearing: 0,
    captureEyeHeightFromGround: 10,
  });
  assert.equal(cam.getTargetEyeHeightMeters(), MIN_CAB_EYE_METERS);

  // Flight climbs into the sky
  const flightCam = new FollowCamera();
  flightCam.configureCab('flight');
  const fu = flightCam.step({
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
