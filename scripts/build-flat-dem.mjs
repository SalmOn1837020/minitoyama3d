/**
 * Downloads AWS Terrain Terrarium DEM tiles covering Toyama Prefecture & Tateyama Alps
 * (z=8..11), removes NoData/Lanczos spikes (Ashiarai-gata), clamps Toyama Plain <= 180m
 * strictly to 0m, and writes compact static PNGs to public/data/dem/{z}/{x}/{y}.png.
 */
import fs from 'node:fs';
import path from 'node:path';
import { flattenTerrariumPng, PLAIN_CUTOFF_M } from './flat-dem-core.mjs';

const OUT_DIR = path.resolve('public/data/dem');
const AWS_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const FLAT_DEM_BOUNDS = [136.65, 36.15, 137.95, 37.05];
const MIN_ZOOM = 8;
const MAX_ZOOM = 11;

function lonToTileX(lon, z) {
  return Math.floor(((lon + 180) / 360) * (1 << z));
}

function latToTileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * (1 << z));
}

async function fetchTile(z, x, y) {
  const url = `${AWS_BASE}/${z}/${x}/${y}.png`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  const [west, south, east, north] = FLAT_DEM_BOUNDS;
  const jobs = [];
  for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
    const xMin = lonToTileX(west, z);
    const xMax = lonToTileX(east, z);
    const yMin = latToTileY(north, z);
    const yMax = latToTileY(south, z);
    for (let x = xMin; x <= xMax; x++) {
      for (let y = yMin; y <= yMax; y++) {
        jobs.push({ z, x, y });
      }
    }
  }

  console.log(`Building ${jobs.length} flat-plain DEM tiles (z=${MIN_ZOOM}..${MAX_ZOOM}, plain <= ${PLAIN_CUTOFF_M}m -> 0m)...`);
  let totalBytes = 0;
  let globalMaxElev = 0;
  const concurrency = 8;
  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      const { z, x, y } = jobs[cursor++];
      const raw = await fetchTile(z, x, y);
      const { buffer, maxElev } = flattenTerrariumPng(raw, PLAIN_CUTOFF_M);
      if (maxElev > globalMaxElev) globalMaxElev = maxElev;
      const outPath = path.join(OUT_DIR, String(z), String(x), `${y}.png`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, buffer);
      totalBytes += buffer.length;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  console.log(
    `Built ${jobs.length} flat-plain DEM tiles in ${OUT_DIR} (${(totalBytes / 1024).toFixed(1)} KB total, max mountain height above plain: ${Math.round(globalMaxElev)}m).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
