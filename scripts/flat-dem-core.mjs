import zlib from 'node:zlib';

export const PLAIN_CUTOFF_M = 180;
export const MAX_VALID_ELEV_M = 4000;
export const MIN_VALID_ELEV_M = -200;

export function decodeTerrariumRgb(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

export function encodeTerrariumRgb(elevMeters) {
  const shifted = Math.max(0, Math.min(65535.996, elevMeters + 32768));
  const r = Math.floor(shifted / 256);
  const rem = shifted - r * 256;
  const g = Math.floor(rem);
  const b = Math.min(255, Math.round((rem - g) * 256));
  return [r, g, b];
}

/**
 * Remove AWS Terrarium NoData (+32767m) & Lanczos ringing spikes (e.g. Ashiarai-gata),
 * then clamp Toyama Plain elevations <= PLAIN_CUTOFF_M cleanly to 0m while preserving
 * a continuous ramp up the Tateyama Alps above 180m.
 */
export function processElevationGrid(elev, width, height, plainCutoffM = PLAIN_CUTOFF_M) {
  const n = width * height;
  const corrupt = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    if (elev[i] > MAX_VALID_ELEV_M || elev[i] < MIN_VALID_ELEV_M || !Number.isFinite(elev[i])) {
      corrupt[i] = 1;
    }
  }

  // Dilate corrupt mask by 8px to eliminate Lanczos ringing halos around NoData pixels
  const masked = new Uint8Array(corrupt);
  const halo = 8;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!corrupt[y * width + x]) continue;
      const x0 = Math.max(0, x - halo);
      const x1 = Math.min(width - 1, x + halo);
      const y0 = Math.max(0, y - halo);
      const y1 = Math.min(height - 1, y + halo);
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          masked[yy * width + xx] = 1;
        }
      }
    }
  }

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (masked[i]) {
      out[i] = 0;
      continue;
    }
    const e = elev[i];
    out[i] = e <= plainCutoffM ? 0 : Math.round(e - plainCutoffM);
  }
  return out;
}

// Minimal standard-library PNG decoder/encoder for 8-bit RGB/RGBA non-interlaced tiles
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePng(buffer) {
  const data = Buffer.from(buffer);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  let offset = 8; // skip 8-byte PNG signature
  while (offset + 8 <= data.length) {
    const len = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    const chunk = data.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
    } else if (type === 'IDAT') {
      idatParts.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const pixels = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
      const b = y > 0 ? pixels[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[rowOut - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 255;
      else if (filter === 2) recon = (val + b) & 255;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 255;
      pixels[rowOut + x] = recon;
    }
  }
  return { width, height, channels: bpp, pixels };
}

function makeChunk(type, payload) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, payload])), 0);
  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

export function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowIn = y * stride;
    const rowOut = y * (stride + 1);
    raw[rowOut] = 1; // Sub filter compresses both flat 0m plains and smooth mountain slopes tightly
    for (let x = 0; x < stride; x++) {
      const prev = x >= 3 ? rgb[rowIn + x - 3] : 0;
      raw[rowOut + 1 + x] = (rgb[rowIn + x] - prev) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

export function flattenTerrariumPng(pngBuffer, plainCutoffM = PLAIN_CUTOFF_M) {
  const { width, height, channels, pixels } = decodePng(pngBuffer);
  const elev = new Float32Array(width * height);
  for (let i = 0; i < elev.length; i++) {
    const base = i * channels;
    elev[i] = decodeTerrariumRgb(pixels[base], pixels[base + 1], pixels[base + 2]);
  }
  const flat = processElevationGrid(elev, width, height, plainCutoffM);
  const rgb = new Uint8Array(width * height * 3);
  let maxElev = 0;
  for (let i = 0; i < flat.length; i++) {
    if (flat[i] > maxElev) maxElev = flat[i];
    const [r, g, b] = encodeTerrariumRgb(flat[i]);
    const base = i * 3;
    rgb[base] = r;
    rgb[base + 1] = g;
    rgb[base + 2] = b;
  }
  return { buffer: encodeRgbPng(width, height, rgb), maxElev };
}
