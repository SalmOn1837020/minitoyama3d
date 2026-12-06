import maplibregl from 'maplibre-gl';

export const FLAT_PLAIN_THRESHOLD_M = 180;
const RAMP_BAND_M = 100;
const MAX_VALID_ELEV_M = 3800; // Above Mt. Fuji (3,776m) -> AWS Terrarium NoData spike (e.g., 32,767m)
const MIN_VALID_ELEV_M = -400; // Deep negative Lanczos ringing artifact around coastal NoData pixels
const SPIKE_CLEAN_RADIUS = 5;

// Clamp Toyama & Takaoka plains (<= 180m) strictly to 0m so city streets/3D buildings stay flat while Tateyama Alps rise in 3D
export function clampPlainElevation(meters: number): number {
  if (!Number.isFinite(meters) || meters <= FLAT_PLAIN_THRESHOLD_M || meters > MAX_VALID_ELEV_M) return 0;
  const excess = meters - FLAT_PLAIN_THRESHOLD_M;
  if (excess < RAMP_BAND_M) {
    // Smooth quadratic onset from 180m to 280m so mountain foothills have no abrupt step
    return (excess * excess) / (2 * RAMP_BAND_M);
  }
  return excess - RAMP_BAND_M / 2;
}

// Zero out NoData spikes and surrounding Lanczos ringing lobes (e.g. Ashiarai-gata lagoon artifacts in AWS Terrarium)
export function sanitizeElevationGrid(elevs: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(elevs.length);
  const corrupt = new Uint8Array(elevs.length);

  for (let i = 0; i < elevs.length; i++) {
    const e = elevs[i];
    if (e > MAX_VALID_ELEV_M || e < MIN_VALID_ELEV_M) {
      corrupt[i] = 1;
    }
  }

  // Expand mask around corrupt pixels to suppress positive ringing lobes (+200m..+700m) near coastal NoData
  const masked = new Uint8Array(elevs.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!corrupt[y * width + x]) continue;
      const y0 = Math.max(0, y - SPIKE_CLEAN_RADIUS);
      const y1 = Math.min(height - 1, y + SPIKE_CLEAN_RADIUS);
      const x0 = Math.max(0, x - SPIKE_CLEAN_RADIUS);
      const x1 = Math.min(width - 1, x + SPIKE_CLEAN_RADIUS);
      for (let yy = y0; yy <= y1; yy++) {
        const rowOff = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          masked[rowOff + xx] = 1;
        }
      }
    }
  }

  for (let i = 0; i < elevs.length; i++) {
    out[i] = masked[i] ? 0 : clampPlainElevation(elevs[i]);
  }
  return out;
}

let registered = false;

export function registerFlatPlainDemProtocol(): void {
  if (registered) return;
  registered = true;

  maplibregl.addProtocol('flat-plain-dem', async (params, abortController) => {
    const path = params.url.replace('flat-plain-dem://', '');
    const upstream = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${path}.png`;
    const res = await fetch(upstream, { signal: abortController.signal });
    if (!res.ok) throw new Error(`DEM HTTP ${res.status}`);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);

    const w = bitmap.width;
    const h = bitmap.height;
    let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
    let offscreen: OffscreenCanvas | null = null;
    let htmlCanvas: HTMLCanvasElement | null = null;

    if (typeof OffscreenCanvas !== 'undefined') {
      offscreen = new OffscreenCanvas(w, h);
      ctx = offscreen.getContext('2d');
    } else {
      htmlCanvas = document.createElement('canvas');
      htmlCanvas.width = w;
      htmlCanvas.height = h;
      ctx = htmlCanvas.getContext('2d');
    }

    if (!ctx) {
      bitmap.close();
      return { data: await blob.arrayBuffer() };
    }

    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const rawElevs = new Float32Array(w * h);
    for (let p = 0; p < rawElevs.length; p++) {
      const i = p * 4;
      rawElevs[p] = d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
    }

    const cleaned = sanitizeElevationGrid(rawElevs, w, h);
    for (let p = 0; p < cleaned.length; p++) {
      const i = p * 4;
      const clamped = cleaned[p];
      if (clamped === 0) {
        // Terrarium encoding for exact 0.0m: 32768 = 128 * 256
        d[i] = 128;
        d[i + 1] = 0;
        d[i + 2] = 0;
      } else {
        const enc = clamped + 32768;
        const r = Math.floor(enc / 256);
        const rem = enc - r * 256;
        const g = Math.floor(rem);
        const b = Math.floor((rem - g) * 256);
        d[i] = Math.max(0, Math.min(255, r));
        d[i + 1] = Math.max(0, Math.min(255, g));
        d[i + 2] = Math.max(0, Math.min(255, b));
      }
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    let outBlob: Blob;
    if (offscreen) {
      outBlob = await offscreen.convertToBlob({ type: 'image/png' });
    } else {
      outBlob = await new Promise<Blob>((resolve, reject) => {
        htmlCanvas!.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
      });
    }
    return { data: await outBlob.arrayBuffer() };
  });
}
