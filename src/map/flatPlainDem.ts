import maplibregl from 'maplibre-gl';

export const FLAT_PLAIN_THRESHOLD_M = 180;
const RAMP_BAND_M = 100;

// Clamp Toyama & Takaoka plains (<= 180m) strictly to 0m so city streets/3D buildings stay flat while Tateyama Alps rise in 3D
export function clampPlainElevation(meters: number): number {
  if (meters <= FLAT_PLAIN_THRESHOLD_M) return 0;
  const excess = meters - FLAT_PLAIN_THRESHOLD_M;
  if (excess < RAMP_BAND_M) {
    // Smooth quadratic onset from 180m to 280m so mountain foothills have no abrupt step
    return (excess * excess) / (2 * RAMP_BAND_M);
  }
  return excess - RAMP_BAND_M / 2;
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
    for (let i = 0; i < d.length; i += 4) {
      const elev = d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
      const clamped = clampPlainElevation(elev);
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
