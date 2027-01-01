import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnuFromGltfMatrix,
  collectLoadedVisibleBounds,
  ecefToLlh,
  parseB3dm,
  selectVisiblePlateauTiles,
  type TilesetNode,
} from './plateauTiles.ts';

test('ecefToLlh and buildEnuFromGltfMatrix map Takaoka ECEF+Y-up glTF vertices cleanly into local ENU', () => {
  // Real CESIUM_RTC center from Takaoka Station LOD2 tile data860.b3dm
  const rtc: [number, number, number] = [-3743341.4243424926, 3489063.091690583, 3794514.5232071048];
  const llh = ecefToLlh(rtc[0], rtc[1], rtc[2]);
  assert.ok(Math.abs(llh.lon - 137.01359) < 0.001, `Unexpected Takaoka lon: ${llh.lon}`);
  assert.ok(Math.abs(llh.lat - 36.74182) < 0.001, `Unexpected Takaoka lat: ${llh.lat}`);
  assert.ok(Math.abs(llh.height - 71.46) < 0.2, `Unexpected ellipsoidal height: ${llh.height}`);

  // Verify orthogonality (R^T * R = I) and unit length of local Up mapping
  const m = buildEnuFromGltfMatrix(llh.lon, llh.lat);
  const col = (c: number) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(Math.abs(dot(col(0), col(0)) - 1) < 1e-6);
  assert.ok(Math.abs(dot(col(1), col(1)) - 1) < 1e-6);
  assert.ok(Math.abs(dot(col(2), col(2)) - 1) < 1e-6);
  assert.ok(Math.abs(dot(col(0), col(1))) < 1e-6);
  assert.ok(Math.abs(dot(col(1), col(2))) < 1e-6);
  assert.ok(Math.abs(dot(col(0), col(2))) < 1e-6);
});

test('parseB3dm extracts CESIUM_RTC center and strips CESIUM_RTC from GLB extensionsRequired', () => {
  const gltfObj = {
    asset: { version: '2.0' },
    extensionsUsed: ['CESIUM_RTC', 'KHR_draco_mesh_compression'],
    extensionsRequired: ['CESIUM_RTC', 'KHR_draco_mesh_compression'],
    extensions: { CESIUM_RTC: { center: [-3743341, 3489063, 3794514] } },
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfObj));
  const paddedJsonLen = (jsonBytes.length + 3) & ~3;
  const binPayload = new Uint8Array([1, 2, 3, 4]);
  const glbLen = 12 + 8 + paddedJsonLen + 8 + binPayload.length;
  const b3dmLen = 28 + glbLen;

  const buf = new ArrayBuffer(b3dmLen);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  // B3DM header
  u8.set([0x62, 0x33, 0x64, 0x6d], 0); // 'b3dm'
  dv.setUint32(4, 1, true);
  dv.setUint32(8, b3dmLen, true);
  // Embedded GLB header at offset 28
  dv.setUint32(28, 0x46546c67, true); // 'glTF'
  dv.setUint32(32, 2, true);
  dv.setUint32(36, glbLen, true);
  dv.setUint32(40, paddedJsonLen, true);
  dv.setUint32(44, 0x4e4f534a, true); // 'JSON'
  u8.set(jsonBytes, 48);
  u8.fill(0x20, 48 + jsonBytes.length, 48 + paddedJsonLen);
  const binOff = 48 + paddedJsonLen;
  dv.setUint32(binOff, binPayload.length, true);
  dv.setUint32(binOff + 4, 0x004e4942, true); // 'BIN\0'
  u8.set(binPayload, binOff + 8);

  const parsed = parseB3dm(buf);
  assert.deepEqual(parsed.rtcCenter, [-3743341, 3489063, 3794514]);

  const outDv = new DataView(parsed.glb);
  assert.equal(outDv.getUint32(0, true), 0x46546c67);
  const outJsonLen = outDv.getUint32(12, true);
  const outGltf = JSON.parse(new TextDecoder().decode(new Uint8Array(parsed.glb, 20, outJsonLen)));
  assert.equal(outGltf.extensions?.CESIUM_RTC, undefined);
  assert.deepEqual(outGltf.extensionsRequired, ['KHR_draco_mesh_compression']);
});

test('selectVisiblePlateauTiles refines REPLACE hierarchy by zoom and clips to viewport', () => {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const root: TilesetNode = {
    boundingVolume: { region: [rad(136.9), rad(36.7), rad(137.1), rad(36.8), 40, 100] },
    geometricError: 120,
    content: { uri: 'root.b3dm' },
    children: [
      {
        boundingVolume: { region: [rad(136.9), rad(36.7), rad(137.0), rad(36.8), 40, 90] },
        geometricError: 15,
        content: { uri: 'west.b3dm' },
      },
      {
        boundingVolume: { region: [rad(137.0), rad(36.7), rad(137.1), rad(36.8), 45, 110] },
        geometricError: 15,
        content: { uri: 'east.b3dm' },
      },
    ],
  };

  // Wide zoom (z=12.8): target error 160 >= 120 -> picks coarse root only
  const wide = selectVisiblePlateauTiles({
    root,
    baseUrl: 'https://example.com/tileset.json',
    viewportBounds: [137.01, 36.73, 137.03, 36.75],
    cameraLng: 137.02,
    cameraLat: 36.74,
    zoom: 12.8,
  });
  assert.equal(wide.length, 1);
  assert.equal(wide[0].url, 'https://example.com/root.b3dm');

  // Close zoom (z=16): target error 8 < 120 -> refines into intersecting east child only
  const close = selectVisiblePlateauTiles({
    root,
    baseUrl: 'https://example.com/tileset.json',
    viewportBounds: [137.01, 36.73, 137.03, 36.75],
    cameraLng: 137.02,
    cameraLat: 36.74,
    zoom: 16.0,
  });
  assert.equal(close.length, 1);
  assert.equal(close[0].url, 'https://example.com/east.b3dm');
  assert.equal(close[0].minHeightM, 45);
});

test('collectLoadedVisibleBounds clips only loaded visible PLATEAU tiles and clears when disabled', () => {
  const loaded = new Map<string, readonly [number, number, number, number]>([
    ['a.b3dm', [137.0, 36.74, 137.01, 36.75]],
    ['b.b3dm', [137.02, 36.74, 137.03, 36.75]],
  ]);
  const visible = new Set(['a.b3dm', 'not-loaded-yet.b3dm']);

  assert.deepEqual(collectLoadedVisibleBounds(visible, loaded, true), [[137.0, 36.74, 137.01, 36.75]]);
  assert.deepEqual(collectLoadedVisibleBounds(visible, loaded, false), []);
  assert.deepEqual(collectLoadedVisibleBounds(new Set(), loaded, true), []);
});
