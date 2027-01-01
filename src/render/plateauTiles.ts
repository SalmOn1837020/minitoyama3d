/**
 * Pure 3D Tiles 1.0 (B3DM + CESIUM_RTC) utilities for MLIT Project PLATEAU
 * Takaoka City (LOD2) and Imizu City (LOD1) building models.
 */

export interface PlateauCityConfig {
  id: 'takaoka' | 'imizu';
  name: string;
  tilesetUrl: string;
  /** [west, south, east, north] in degrees */
  bounds: [number, number, number, number];
}

export const PLATEAU_CITIES: readonly PlateauCityConfig[] = [
  {
    id: 'takaoka',
    name: '高岡市（LOD2）',
    tilesetUrl:
      'https://assets.cms.plateau.reearth.io/assets/64/e75e8c-c732-4912-91a2-04d874ebb607/16202_takaoka-shi_city_2024_citygml_1_op_bldg_3dtiles_lod2_no_texture/tileset.json',
    bounds: [136.84047, 36.657, 137.10129, 36.82908],
  },
  {
    id: 'imizu',
    name: '射水市（LOD1）',
    tilesetUrl:
      'https://assets.cms.plateau.reearth.io/assets/e4/2b04b6-81ef-4a51-adc4-ca369a6196c7/16211_imizu-shi_city_2024_citygml_1_op_bldg_3dtiles_lod1/tileset.json',
    bounds: [137.01526, 36.647, 137.18002, 36.7926],
  },
];

export interface TilesetNode {
  boundingVolume?: { region?: [number, number, number, number, number, number] };
  geometricError?: number;
  refine?: string;
  content?: { uri?: string };
  children?: TilesetNode[];
}

export interface SelectedPlateauTile {
  url: string;
  /** [westDeg, southDeg, eastDeg, northDeg] */
  bounds: [number, number, number, number];
  minHeightM: number;
  maxHeightM: number;
  geometricError: number;
  distSq: number;
}

export function collectLoadedVisibleBounds(
  visibleUrls: ReadonlySet<string>,
  loadedBoundsByUrl: ReadonlyMap<string, readonly [number, number, number, number]>,
  enabled: boolean,
): Array<readonly [number, number, number, number]> {
  if (!enabled || visibleUrls.size === 0) return [];
  const result: Array<readonly [number, number, number, number]> = [];
  for (const url of visibleUrls) {
    const b = loadedBoundsByUrl.get(url);
    if (b) result.push(b);
  }
  return result;
}

export function boundsIntersect(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * Target 3D Tiles geometricError threshold for a given Mapbox zoom level.
 * Coarse parent tiles render at city zoom (z12.5-14.5); detailed LOD2 leaves stream at street/Window View (z15.5+).
 */
export function targetGeometricErrorForZoom(zoom: number): number {
  if (zoom >= 16.2) return 1.5;
  if (zoom >= 15.2) return 8;
  if (zoom >= 14.2) return 24;
  if (zoom >= 13.2) return 65;
  return 160;
}

/**
 * Traverse a 3D Tiles REPLACE hierarchy and select visible tiles intersecting the camera viewport.
 */
export function selectVisiblePlateauTiles(params: {
  root: TilesetNode;
  baseUrl: string;
  viewportBounds: [number, number, number, number];
  cameraLng: number;
  cameraLat: number;
  zoom: number;
  maxTiles?: number;
}): SelectedPlateauTile[] {
  const { root, baseUrl, viewportBounds, cameraLng, cameraLat, zoom, maxTiles = 12 } = params;
  const targetErr = targetGeometricErrorForZoom(zoom);
  const selected: SelectedPlateauTile[] = [];

  function walk(node: TilesetNode): void {
    const reg = node.boundingVolume?.region;
    if (!reg || reg.length < 6) return;
    const degBounds: [number, number, number, number] = [
      (reg[0] * 180) / Math.PI,
      (reg[1] * 180) / Math.PI,
      (reg[2] * 180) / Math.PI,
      (reg[3] * 180) / Math.PI,
    ];
    if (!boundsIntersect(degBounds, viewportBounds)) return;

    const geomErr = node.geometricError ?? 0;
    const children = node.children ?? [];
    const shouldRefine = children.length > 0 && geomErr > targetErr;

    if (shouldRefine) {
      const before = selected.length;
      for (const child of children) walk(child);
      if (selected.length > before) return;
    }

    if (node.content?.uri) {
      const cLng = (degBounds[0] + degBounds[2]) / 2;
      const cLat = (degBounds[1] + degBounds[3]) / 2;
      const distSq = (cLng - cameraLng) ** 2 + (cLat - cameraLat) ** 2;
      selected.push({
        url: new URL(node.content.uri, baseUrl).href,
        bounds: degBounds,
        minHeightM: reg[4],
        maxHeightM: reg[5],
        geometricError: geomErr,
        distSq,
      });
    }
  }

  walk(root);
  selected.sort((a, b) => a.distSq - b.distSq);
  return selected.slice(0, maxTiles);
}

/** Convert WGS84 ECEF (meters) to geodetic longitude/latitude (degrees) and ellipsoidal height (meters). */
export function ecefToLlh(x: number, y: number, z: number): { lon: number; lat: number; height: number } {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(lat);
    const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
    lat = Math.atan2(z + e2 * N * sinLat, p);
  }
  const sinLat = Math.sin(lat);
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const height = p / Math.cos(lat) - N;
  return { lon: (lon * 180) / Math.PI, lat: (lat * 180) / Math.PI, height };
}

/**
 * Column-major 4x4 rotation matrix mapping 3D Tiles 1.0 glTF Y-up coordinates into local ENU (East, North, Up)
 * at `(lonDeg, latDeg)`: M = R_enu_from_ecef * R_x(+90 deg).
 * Under R_x(+90 deg): (x_gltf, y_gltf, z_gltf) -> (x_gltf, -z_gltf, y_gltf) in ECEF.
 */
export function buildEnuFromGltfMatrix(lonDeg: number, latDeg: number): number[] {
  const lon = (lonDeg * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const sl = Math.sin(lon);
  const cl = Math.cos(lon);
  const sp = Math.sin(lat);
  const cp = Math.cos(lat);

  // ECEF -> ENU rows:
  // E = [-sl,      cl,     0 ]
  // N = [-sp*cl, -sp*sl,  cp ]
  // U = [ cp*cl,  cp*sl,  sp ]
  // Multiply on the right by R_x(+90): col0 = ecefCol0, col1 = ecefCol2, col2 = -ecefCol1
  return [
    // Column 0 (glTF +X -> ECEF +X)
    -sl,
    -sp * cl,
    cp * cl,
    0,
    // Column 1 (glTF +Y -> ECEF +Z)
    0,
    cp,
    sp,
    0,
    // Column 2 (glTF +Z -> ECEF -Y)
    -cl,
    sp * sl,
    -cp * sl,
    0,
    // Column 3
    0,
    0,
    0,
    1,
  ];
}

export interface ParsedB3dm {
  glb: ArrayBuffer;
  rtcCenter: [number, number, number] | null;
}

/**
 * Unwrap a 3D Tiles 1.0 `.b3dm` container into a Three.js-loadable GLB ArrayBuffer.
 * Extracts `RTC_CENTER` from either the B3DM feature table or `glTF.extensions.CESIUM_RTC.center`
 * and strips `CESIUM_RTC` from `extensionsRequired` so Three.js GLTFLoader never rejects it.
 */
export function parseB3dm(buffer: ArrayBuffer): ParsedB3dm {
  const view = new DataView(buffer);
  if (buffer.byteLength < 28) throw new Error('Invalid B3DM: too short');
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'b3dm') throw new Error(`Invalid B3DM magic: ${magic}`);

  const ftJsonLen = view.getUint32(12, true);
  const ftBinLen = view.getUint32(16, true);
  const btJsonLen = view.getUint32(20, true);
  const btBinLen = view.getUint32(24, true);

  let rtcCenter: [number, number, number] | null = null;
  if (ftJsonLen > 0) {
    const ftText = new TextDecoder().decode(new Uint8Array(buffer, 28, ftJsonLen)).trim();
    if (ftText) {
      const ft = JSON.parse(ftText) as { RTC_CENTER?: [number, number, number] };
      if (Array.isArray(ft.RTC_CENTER) && ft.RTC_CENTER.length === 3) {
        rtcCenter = [Number(ft.RTC_CENTER[0]), Number(ft.RTC_CENTER[1]), Number(ft.RTC_CENTER[2])];
      }
    }
  }

  const glbOffset = 28 + ftJsonLen + ftBinLen + btJsonLen + btBinLen;
  if (glbOffset + 20 > buffer.byteLength) throw new Error('Invalid B3DM: missing embedded GLB');

  const glbBytes = new Uint8Array(buffer, glbOffset);
  const glbView = new DataView(buffer, glbOffset);
  const glbMagic = glbView.getUint32(0, true);
  if (glbMagic !== 0x46546c67) throw new Error('Invalid embedded GLB magic');

  const jsonChunkLen = glbView.getUint32(12, true);
  const jsonText = new TextDecoder().decode(glbBytes.subarray(20, 20 + jsonChunkLen));
  const gltf = JSON.parse(jsonText) as {
    extensions?: { CESIUM_RTC?: { center?: [number, number, number] } };
    extensionsUsed?: string[];
    extensionsRequired?: string[];
  };

  if (!rtcCenter && Array.isArray(gltf.extensions?.CESIUM_RTC?.center) && gltf.extensions.CESIUM_RTC.center.length === 3) {
    const c = gltf.extensions.CESIUM_RTC.center;
    rtcCenter = [Number(c[0]), Number(c[1]), Number(c[2])];
  }

  const needsStrip =
    Boolean(gltf.extensions?.CESIUM_RTC) ||
    Boolean(gltf.extensionsRequired?.includes('CESIUM_RTC')) ||
    Boolean(gltf.extensionsUsed?.includes('CESIUM_RTC'));

  if (!needsStrip) {
    return { glb: buffer.slice(glbOffset), rtcCenter };
  }

  if (gltf.extensions) delete gltf.extensions.CESIUM_RTC;
  if (gltf.extensionsRequired) {
    gltf.extensionsRequired = gltf.extensionsRequired.filter((e) => e !== 'CESIUM_RTC');
    if (gltf.extensionsRequired.length === 0) delete gltf.extensionsRequired;
  }
  if (gltf.extensionsUsed) {
    gltf.extensionsUsed = gltf.extensionsUsed.filter((e) => e !== 'CESIUM_RTC');
    if (gltf.extensionsUsed.length === 0) delete gltf.extensionsUsed;
  }

  const rawJson = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedLen = (rawJson.length + 3) & ~3;
  const tail = glbBytes.subarray(20 + jsonChunkLen);
  const totalLen = 12 + 8 + paddedLen + tail.length;
  const out = new Uint8Array(totalLen);
  const outView = new DataView(out.buffer);

  // GLB header: magic 'glTF', version 2, totalLength
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);
  // JSON chunk header: length, type 'JSON' (0x4E4F534A)
  outView.setUint32(12, paddedLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  out.fill(0x20, 20 + rawJson.length, 20 + paddedLen);
  out.set(tail, 20 + paddedLen);

  return { glb: out.buffer, rtcCenter };
}
