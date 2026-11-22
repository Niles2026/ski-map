// Wind lab: the ski map's wind physics (windphys.js) on real terrain, drawn top down, for any wind.
//   node wallpaper/ski/tools/windlab.mjs --out <dir> [--params '{"rev":0.4}'] [--only 1,5,9]   (the 40 test scenes)
//   node wallpaper/ski/tools/windlab.mjs --out <dir> --at 46.849,-121.713 --km 6 --from 270 --kmh 40 --name tahoma
// Each scene: <dir>/NN-name.png (640 px: hillshade, wind speed tint, streamlines - red where the flow runs backwards -,
// magenta where it tumbles; top-left arrow: the wind's direction, its length the speed) and <dir>/sheet-K.png (4 a
// sheet, 2×2 in scene order). Prints per scene: max speed-up, share reversed, share tumbling.
// Terrain: AWS Terrarium tiles (no key), cached in %USERPROFILE%\Ski map data\terrarium.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const ctx = {}; ctx.globalThis = ctx; vm.runInNewContext(readFileSync(join(here, '..', 'windphys.js'), 'utf8'), ctx);
const { solve, lee, DEFAULTS } = ctx.WindPhys;
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out', join(homedir(), 'Ski map data', 'windlab')); mkdirSync(OUT, { recursive: true });
const P = JSON.parse(arg('params', '{}'));
const CACHE = join(homedir(), 'Ski map data', 'terrarium'); mkdirSync(CACHE, { recursive: true });

// ---- PNG: a small decoder (8-bit RGB/RGBA, not interlaced: Terrarium tiles) and encoder (RGBA).
function pngDecode(buf) {
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; }
    if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = ct === 6 ? 4 : 3, stride = w * bpp, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0, b = y ? out[row - stride + x] : 0, c = x >= bpp && y ? out[row - stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + x] = v & 255;
    }
  }
  return { w, h, bpp, data: out };
}
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function pngEncode(w, h, rgba) {
  const raw = Buffer.alloc(h * (w * 4 + 1)); for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'ascii'); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---- Terrain.
const tileCache = new Map();
async function tile(z, x, y) {
  const k = `${z}/${x}/${y}`; if (tileCache.has(k)) return tileCache.get(k);
  const f = join(CACHE, `${z}-${x}-${y}.png`);
  let buf; if (existsSync(f)) buf = readFileSync(f); else { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${k}.png`); if (!r.ok) throw new Error(`terrain ${k}: ${r.status}`); buf = Buffer.from(await r.arrayBuffer()); writeFileSync(f, buf); }
  const im = pngDecode(buf), E = new Float32Array(256 * 256);
  for (let i = 0; i < 65536; i++) E[i] = im.data[i * im.bpp] * 256 + im.data[i * im.bpp + 1] + im.data[i * im.bpp + 2] / 256 - 32768;
  tileCache.set(k, E); return E;
}
async function terrain(lat, lon, km, n) {
  const D2R = Math.PI / 180, kx = Math.cos(lat * D2R), half = km * 500, lat0 = lat - half / 110540, lat1 = lat + half / 110540, lon0 = lon - half / (111320 * kx), lon1 = lon + half / (111320 * kx);
  const dx = (lon1 - lon0) / n * 111320 * kx, dy = (lat1 - lat0) / n * 110540;
  const z = Math.max(8, Math.min(14, Math.round(Math.log2(40075016 * kx / (256 * dx / 2))))), N = 2 ** z;
  const mx = (L) => (L + 180) / 360 * N, my = (B) => { const s = Math.sin(B * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
  const Z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const la = lat0 + (j + 0.5) / n * (lat1 - lat0), lo = lon0 + (i + 0.5) / n * (lon1 - lon0), fx = mx(lo), fy = my(la);
    const E = await tile(z, Math.floor(fx), Math.floor(fy)); Z[j * n + i] = Math.max(0, E[Math.floor((fy % 1) * 256) * 256 + Math.floor((fx % 1) * 256)]);
  }
  return { Z, dx, dy };
}

// ---- One scene.
async function scene({ name, lat, lon, km = 6, from, kmh }, idx) {
  const n = 160, { Z, dx, dy } = await terrain(lat, lon, km, n);
  const to = (from + 180) * Math.PI / 180, u0 = Math.sin(to) * kmh, v0 = Math.cos(to) * kmh;
  const U0 = new Float32Array(n * n).fill(u0), V0 = new Float32Array(n * n).fill(v0);
  const L = await solve({ Z, n, dx, dy, U0, V0, p: P }), W = lee({ Z, n, dx, dy, U: L.U, V: L.V, p: P });
  // Draw. j runs south → north in the grid; image rows run north → south.
  const S = 640, img = Buffer.alloc(S * S * 4), at = (x, y) => { const i = Math.min(n - 1, Math.max(0, Math.floor(x / S * n))), j = Math.min(n - 1, Math.max(0, n - 1 - Math.floor(y / S * n))); return j * n + i; };
  let zmin = 1e9, zmax = -1e9; for (const z of Z) { zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = Math.min(n - 2, Math.max(1, Math.floor(x / S * n))), j = Math.min(n - 2, Math.max(1, n - 1 - Math.floor(y / S * n))), o = j * n + i;
    const gx = (Z[o + 1] - Z[o - 1]) / (2 * dx), gy = (Z[o + n] - Z[o - n]) / (2 * dy), nz = 1 / Math.hypot(gx, gy, 1);
    const shade = Math.max(0, (-gx * -0.5 + -gy * 0.5 + 0.7) * nz) * 0.85 + 0.1 + 0.15 * (Z[o] - zmin) / Math.max(1, zmax - zmin);
    const sp = Math.hypot(W.U[o], W.V[o]) / Math.max(1, kmh), t = Math.min(1, sp / 2);
    // speed tint: blue (slack) → grey (as input) → orange/red (sped up)
    const tint = t < 0.5 ? [60 + 120 * t * 2, 110 + 90 * t * 2, 230 - 40 * t * 2] : [180 + 75 * (t - 0.5) * 2, 200 - 120 * (t - 0.5) * 2, 190 - 170 * (t - 0.5) * 2];
    const k = (y * S + x) * 4, g = 255 * Math.min(1, shade) ** 1.6, tb = W.T[o];
    // 100 m contours (every 500 m darker), from the terrain under this pixel and its neighbours
    const zc = Z[o], c100 = Math.floor(zc / 100) !== Math.floor(Z[o + 1] / 100) || Math.floor(zc / 100) !== Math.floor(Z[o + n] / 100);
    const c500 = Math.floor(zc / 500) !== Math.floor(Z[o + 1] / 500) || Math.floor(zc / 500) !== Math.floor(Z[o + n] / 500);
    const dim = c500 ? 0.45 : c100 ? 0.75 : 1;
    let r = (g * 0.7 + tint[0] * 0.3) * dim, gg = (g * 0.7 + tint[1] * 0.3) * dim, b = (g * 0.7 + tint[2] * 0.3) * dim;
    if (tb > 0.05) { r = r * (1 - 0.55 * tb) + 230 * 0.55 * tb; gg = gg * (1 - 0.55 * tb) + 40 * 0.55 * tb; b = b * (1 - 0.55 * tb) + 230 * 0.55 * tb; }
    img[k] = r; img[k + 1] = gg; img[k + 2] = b; img[k + 3] = 255;
  }
  const plot = (x, y, c, a) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= S || y >= S) return; const k = (y * S + x) * 4; for (let q = 0; q < 3; q++) img[k + q] = img[k + q] * (1 - a) + c[q] * a; };
  const line = (x0, y0, x1, y1, c, a) => { const m = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let s = 0; s <= m; s++) plot(x0 + (x1 - x0) * s / m, y0 + (y1 - y0) * s / m, c, a); };
  const vel = (x, y) => { const o = at(x, y); return [W.U[o], -W.V[o], W.T[o]]; }; // screen: y down
  let rev = 0, tum = 0, maxUp = 0;
  for (let o = 0; o < n * n; o++) { const sp = Math.hypot(W.U[o], W.V[o]); if (W.U[o] * u0 + W.V[o] * v0 < 0) rev++; if (W.T[o] > 0.3) tum++; maxUp = Math.max(maxUp, sp / kmh); }
  // streamlines, seeded on a grid, traced a little both ways
  for (let sy = 16; sy < S; sy += 36) for (let sx = 16; sx < S; sx += 36) {
    for (const dir of [1, -1]) {
      let x = sx, y = sy;
      for (let s = 0; s < 30; s++) {
        const [u, v, tb] = vel(x, y), sp = Math.hypot(u, v); if (sp < 0.3) break;
        const h = 3.2 * dir, nx = x + u / sp * h, ny = y + v / sp * h, back = u * u0 - v * v0 < 0; // (v here is screen-down: -V)
        line(x, y, nx, ny, back ? [255, 60, 50] : tb > 0.3 ? [255, 160, 255] : [255, 255, 255], 0.55 + 0.35 * Math.min(1, sp / kmh));
        x = nx; y = ny;
      }
    }
    const [u, v] = vel(sx, sy), sp = Math.hypot(u, v); if (sp < 0.3) continue; // arrowhead at the seed
    const ux = u / sp, uy = v / sp, back = u * u0 - v * v0 < 0, c = back ? [255, 60, 50] : [255, 255, 255];
    line(sx, sy, sx - ux * 6 + uy * 3.5, sy - uy * 6 - ux * 3.5, c, 0.9); line(sx, sy, sx - ux * 6 - uy * 3.5, sy - uy * 6 + ux * 3.5, c, 0.9);
  }
  // the input wind: arrow top-left (length ~ speed), and a 1 km scale bar bottom-left
  for (let yy = 0; yy < 64; yy++) for (let xx = 0; xx < 64; xx++) { const k = (yy * S + xx) * 4; for (let q = 0; q < 3; q++) img[k + q] *= 0.35; }
  const L2 = 10 + Math.min(20, kmh / 4), ax = Math.sin(to), ay = -Math.cos(to);
  line(32 - ax * L2, 32 - ay * L2, 32 + ax * L2, 32 + ay * L2, [255, 220, 80], 1);
  line(32 + ax * L2, 32 + ay * L2, 32 + ax * L2 - ax * 8 + ay * 5, 32 + ay * L2 - ay * 8 - ax * 5, [255, 220, 80], 1); line(32 + ax * L2, 32 + ay * L2, 32 + ax * L2 - ax * 8 - ay * 5, 32 + ay * L2 - ay * 8 + ax * 5, [255, 220, 80], 1);
  const pxKm = S / km; for (let t = 0; t < 3; t++) line(12, S - 14 + t, 12 + pxKm, S - 14 + t, [255, 255, 255], 0.9);
  const file = join(OUT, `${String(idx + 1).padStart(2, '0')}-${name}.png`); writeFileSync(file, pngEncode(S, S, img));
  console.log(`${String(idx + 1).padStart(2)} ${name.padEnd(30)} from ${String(from).padStart(3)}° ${String(kmh).padStart(3)} km/h  layer ${Math.round(L.lid)} m  max ${maxUp.toFixed(2)}×  reversed ${(rev / (n * n) * 100).toFixed(1)}%  tumbling ${(tum / (n * n) * 100).toFixed(1)}%`);
  return img;
}

const SCENES = [
  { name: 'little-tahoma-w15', lat: 46.849, lon: -121.713, from: 270, kmh: 15 },
  { name: 'little-tahoma-w40', lat: 46.849, lon: -121.713, from: 270, kmh: 40 },
  { name: 'little-tahoma-w70', lat: 46.849, lon: -121.713, from: 270, kmh: 70 },
  { name: 'little-tahoma-sw50', lat: 46.849, lon: -121.713, from: 225, kmh: 50 },
  { name: 'camp-muir-w50', lat: 46.836, lon: -121.732, from: 270, kmh: 50 },
  { name: 'camp-muir-s40', lat: 46.836, lon: -121.732, from: 180, kmh: 40 },
  { name: 'mazama-ridge-sw40', lat: 46.790, lon: -121.725, from: 225, kmh: 40 },
  { name: 'mazama-ridge-n20', lat: 46.790, lon: -121.725, from: 0, kmh: 20 },
  { name: 'crystal-sw50', lat: 46.935, lon: -121.500, from: 225, kmh: 50 },
  { name: 'crystal-w20', lat: 46.935, lon: -121.500, from: 270, kmh: 20 },
  { name: 'crystal-e40', lat: 46.935, lon: -121.500, from: 90, kmh: 40 },
  { name: 'chinook-pass-w40', lat: 46.875, lon: -121.520, from: 270, kmh: 40 },
  { name: 'chinook-pass-e30', lat: 46.875, lon: -121.520, from: 90, kmh: 30 },
  { name: 'white-pass-w40', lat: 46.637, lon: -121.390, from: 270, kmh: 40 },
  { name: 'white-pass-sw15', lat: 46.637, lon: -121.390, from: 225, kmh: 15 },
  { name: 'snoqualmie-pass-e40', lat: 47.420, lon: -121.410, from: 90, kmh: 40, km: 8 },
  { name: 'snoqualmie-pass-w30', lat: 47.420, lon: -121.410, from: 270, kmh: 30, km: 8 },
  { name: 'chair-peak-sw50', lat: 47.455, lon: -121.445, from: 225, kmh: 50 },
  { name: 'chair-peak-nw25', lat: 47.455, lon: -121.445, from: 315, kmh: 25 },
  { name: 'stevens-pass-w40', lat: 47.745, lon: -121.090, from: 270, kmh: 40, km: 8 },
  { name: 'stevens-pass-e40', lat: 47.745, lon: -121.090, from: 90, kmh: 40, km: 8 },
  { name: 'washington-pass-w50', lat: 48.525, lon: -120.655, from: 270, kmh: 50 },
  { name: 'washington-pass-nw20', lat: 48.525, lon: -120.655, from: 315, kmh: 20 },
  { name: 'liberty-bell-w60', lat: 48.515, lon: -120.672, from: 270, kmh: 60, km: 4 },
  { name: 'heather-meadows-sw50', lat: 48.855, lon: -121.680, from: 225, kmh: 50 },
  { name: 'heather-meadows-ne40', lat: 48.855, lon: -121.680, from: 45, kmh: 40 },
  { name: 'shuksan-sw60', lat: 48.831, lon: -121.603, from: 225, kmh: 60 },
  { name: 'mt-stuart-w60', lat: 47.475, lon: -120.902, from: 270, kmh: 60 },
  { name: 'mt-stuart-nw15', lat: 47.475, lon: -120.902, from: 315, kmh: 15 },
  { name: 'enchantments-w40', lat: 47.480, lon: -120.830, from: 270, kmh: 40 },
  { name: 'mission-ridge-sw50', lat: 47.290, lon: -120.400, from: 225, kmh: 50 },
  { name: 'hurricane-ridge-w50', lat: 47.970, lon: -123.500, from: 270, kmh: 50 },
  { name: 'hurricane-ridge-s30', lat: 47.970, lon: -123.500, from: 180, kmh: 30 },
  { name: 'mt-adams-sw70', lat: 46.202, lon: -121.490, from: 225, kmh: 70, km: 20 },
  { name: 'st-helens-sw40', lat: 46.200, lon: -122.190, from: 225, kmh: 40, km: 12 },
  { name: 'st-helens-n20', lat: 46.200, lon: -122.190, from: 0, kmh: 20, km: 12 },
  { name: 'rainier-w90', lat: 46.853, lon: -121.760, from: 270, kmh: 90, km: 20 },
  { name: 'rainier-w20', lat: 46.853, lon: -121.760, from: 270, kmh: 20, km: 20 },
  { name: 'glacier-peak-w60', lat: 48.112, lon: -121.114, from: 270, kmh: 60, km: 14 },
  { name: 'mt-daniel-w40', lat: 47.566, lon: -121.178, from: 270, kmh: 40 },
];

const at = arg('at');
const list = at ? [{ name: arg('name', 'scene'), lat: +at.split(',')[0], lon: +at.split(',')[1], km: +arg('km', 6), from: +arg('from', 270), kmh: +arg('kmh', 40) }] : SCENES;
const only = arg('only') ? new Set(arg('only').split(',').map(Number)) : null;
console.log(`params: ${JSON.stringify({ ...DEFAULTS, ...P })}`);
const imgs = [];
for (let k = 0; k < list.length; k++) { if (only && !only.has(k + 1)) continue; imgs.push(await scene(list[k], k)); }
// contact sheets: 4 a sheet, 2×2, each 320 px (every other pixel)
for (let s = 0; s * 4 < imgs.length; s++) {
  const W2 = 640, sheet = Buffer.alloc(W2 * W2 * 4);
  imgs.slice(s * 4, s * 4 + 4).forEach((im, q) => { const ox = (q % 2) * 320, oy = (q >> 1) * 320; for (let y = 0; y < 320; y++) for (let x = 0; x < 320; x++) { const a = ((y * 2) * 640 + x * 2) * 4, b = ((oy + y) * W2 + ox + x) * 4; im.copy(sheet, b, a, a + 4); } });
  writeFileSync(join(OUT, `sheet-${s + 1}.png`), pngEncode(W2, W2, sheet));
}
