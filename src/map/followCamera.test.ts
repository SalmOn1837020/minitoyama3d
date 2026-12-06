import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLookAheadCenter,
  FollowCamera,
  getChaseEntryCamera,
  WINDOW_SEAT_OFFSETS,
  wrapAngleDeg,
} from './followCamera.ts';

test('computeLookAheadCenter shifts camera ahead of vehicle when pitched and stays centered in top-down view', () => {
  const [lngTop, latTop] = computeLookAheadCenter(137.2133, 36.7016, 0, 16, 0);
  assert.equal(lngTop, 137.2133);
  assert.equal(latTop, 36.7016);

  const [lngAhead, latAhead] = computeLookAheadCenter(137.2133, 36.7016, 0, 16, 68);
  assert.ok(Math.abs(lngAhead - 137.2133) < 1e-6);
  assert.ok(latAhead > 36.7016 + 0.0004, `Expected northward look-ahead, got ${latAhead}`);
});

test('FollowCamera damps sharp turns smoothly and preserves user side-window bearing offset', () => {
  const cam = new FollowCamera();
  cam.syncFromMap(137.2133, 36.7016, 0, 0);

  // Vehicle makes a sharp 90-degree turn east: camera should turn gradually, not whip in one frame
  const step1 = cam.step({
    mode: 'chase',
    vehicleLng: 137.2133,
    vehicleLat: 36.7016,
    vehicleBearing: 90,
    currentZoom: 16,
    currentPitch: 68,
    dtSec: 0.05,
  });
  assert.ok(step1.bearing !== undefined && step1.bearing > 5 && step1.bearing < 30, `Expected damped turn, got ${step1.bearing}`);

  // User rotates camera 60 degrees right to look out the side window
  cam.syncFromMap(137.2133, 36.7016, 150, 90);
  assert.equal(Math.round(cam.getBearingOffsetDeg()), 60);

  // When vehicle later turns to heading 120, target bearing becomes 180 (preserving 60-deg side offset)
  let latest = 150;
  for (let i = 0; i < 60; i++) {
    const u = cam.step({
      mode: 'chase',
      vehicleLng: 137.2133,
      vehicleLat: 36.7016,
      vehicleBearing: 120,
      currentZoom: 16,
      currentPitch: 68,
      dtSec: 0.05,
    });
    latest = u.bearing ?? latest;
  }
  assert.ok(Math.abs(wrapAngleDeg(latest - 180)) < 1.5, `Expected bearing to converge to 180, got ${latest}`);
});

test('getChaseEntryCamera scales default zoom by vehicle speed class and uses eye-level pitch', () => {
  const tram = getChaseEntryCamera('tram');
  const shinkansen = getChaseEntryCamera('shinkansen');
  const flight = getChaseEntryCamera('flight');
  assert.ok(tram.zoom > shinkansen.zoom && shinkansen.zoom > flight.zoom);
  assert.ok(tram.pitch >= 80 && shinkansen.pitch >= 80);
});

test('FollowCamera resolves left, front, and right window seat presets cleanly', () => {
  const cam = new FollowCamera();
  assert.equal(cam.getActiveSeat(), 'front');
  cam.setBearingOffset(WINDOW_SEAT_OFFSETS.left);
  assert.equal(cam.getActiveSeat(), 'left');
  cam.setBearingOffset(WINDOW_SEAT_OFFSETS.right);
  assert.equal(cam.getActiveSeat(), 'right');
  cam.setBearingOffset(180);
  assert.equal(cam.getActiveSeat(), null);
});
