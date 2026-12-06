import test from 'node:test';
import assert from 'node:assert/strict';
import { cycleSheetState, resolveDragSnap } from './bottomSheet.ts';

test('cycleSheetState toggles between peek and half', () => {
  assert.equal(cycleSheetState('peek'), 'half');
  assert.equal(cycleSheetState('half'), 'peek');
  assert.equal(cycleSheetState('full'), 'peek');
});

test('resolveDragSnap snaps across peek, half, and full based on drag delta', () => {
  assert.equal(resolveDragSnap('peek', -20), 'peek');
  assert.equal(resolveDragSnap('peek', -60), 'half');
  assert.equal(resolveDragSnap('peek', -220), 'full');
  assert.equal(resolveDragSnap('half', -60), 'full');
  assert.equal(resolveDragSnap('half', 60), 'peek');
  assert.equal(resolveDragSnap('full', 60), 'half');
  assert.equal(resolveDragSnap('full', 220), 'peek');
});
