import test from 'node:test';
import assert from 'node:assert/strict';
import { toggleLineVisibility } from './lineFilter.ts';

const LINES = ['shinkansen', 'ainokaze', 'tram_12', 'manyosen'];

test('clicking a line when all are visible isolates only that line', () => {
  const next = toggleLineVisibility(new Set(LINES), LINES, 'shinkansen');
  assert.deepEqual([...next], ['shinkansen']);
});

test('when filtered, clicking other lines adds them to multi-select and clicking a selected line removes it', () => {
  const step1 = toggleLineVisibility(new Set(['shinkansen']), LINES, 'ainokaze');
  assert.deepEqual([...step1], ['shinkansen', 'ainokaze']);

  const step2 = toggleLineVisibility(step1, LINES, 'tram_12');
  assert.deepEqual([...step2], ['shinkansen', 'ainokaze', 'tram_12']);

  const step3 = toggleLineVisibility(step2, LINES, 'ainokaze');
  assert.deepEqual([...step3], ['shinkansen', 'tram_12']);
});

test('clicking the sole remaining selected line restores all lines', () => {
  const next = toggleLineVisibility(new Set(['shinkansen']), LINES, 'shinkansen');
  assert.deepEqual([...next], LINES);
});

test('adding lines until all are selected returns to solo-first behavior on next click', () => {
  const allAgain = toggleLineVisibility(new Set(['shinkansen', 'ainokaze', 'tram_12']), LINES, 'manyosen');
  assert.deepEqual([...allAgain], LINES);

  const soloAgain = toggleLineVisibility(allAgain, LINES, 'manyosen');
  assert.deepEqual([...soloAgain], ['manyosen']);
});
