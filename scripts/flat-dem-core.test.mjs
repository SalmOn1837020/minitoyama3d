import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePng,
  decodeTerrariumRgb,
  encodeRgbPng,
  encodeTerrariumRgb,
  flattenTerrariumPng,
  processElevationGrid,
} from './flat-dem-core.mjs';

test('processElevationGrid clamps Toyama Plain <= 180m to 0m, removes NoData spikes/ringing, and keeps Tateyama peaks', () => {
  const w = 24;
  const h = 24;
  const grid = new Float32Array(w * h);
  grid.fill(40); // Toyama plain (~40m)
  grid[2 * w + 2] = 32767; // AWS Terrarium Ashiarai-gata NoData spike
  grid[2 * w + 5] = 680; // Lanczos ringing lobe 3px away from spike
  grid[20 * w + 20] = 2880; // Mt. Tateyama peak

  const out = processElevationGrid(grid, w, h, 180);
  assert.equal(out[0], 0, 'Plain pixel must clamp to 0m');
  assert.equal(out[2 * w + 2], 0, 'NoData spike must sanitize to 0m');
  assert.equal(out[2 * w + 5], 0, 'Lanczos ringing lobe near NoData spike must sanitize to 0m');
  assert.equal(out[20 * w + 20], 2700, 'Mountain peak must ramp smoothly from 180m cutoff');
});

test('flattenTerrariumPng round-trips Terrarium PNG encoding cleanly', () => {
  const w = 4;
  const h = 4;
  const rgb = new Uint8Array(w * h * 3);
  const samples = [0, 50, 180, 1200];
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = encodeTerrariumRgb(samples[i % samples.length]);
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
  }
  const inputPng = encodeRgbPng(w, h, rgb);
  const { buffer, maxElev } = flattenTerrariumPng(inputPng, 180);
  assert.ok(Math.abs(maxElev - 1020) < 0.05);

  const decoded = decodePng(buffer);
  const e0 = decodeTerrariumRgb(decoded.pixels[0], decoded.pixels[1], decoded.pixels[2]);
  const e3 = decodeTerrariumRgb(decoded.pixels[9], decoded.pixels[10], decoded.pixels[11]);
  assert.equal(e0, 0);
  assert.ok(Math.abs(e3 - 1020) < 0.05);
});
