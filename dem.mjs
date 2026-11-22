// Elevation for route cleaning (node): AWS Terrain Tiles (Terrarium PNGs, USGS 3DEP in the US), decoded here with
// zlib (no image library needed), plus a fall line down the middle of a run polygon.
import { inflateSync } from 'node:zlib';

const cache = new Map();
// A Terrarium PNG (8-bit RGB or RGBA, not interlaced) → Float32Array of 256×256 elevations (m).
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG'); }
    else if (type === 'IDAT') idat.push(data); else if (type === 'IEND') break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : (() => { throw new Error(`PNG colour type ${ct}`); })();
  const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = out.subarray(y * stride, (y + 1) * stride), prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0, b = prev ? prev[x] : 0, c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[x] = v & 255;
    }
  }
  const E = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { const o = i * bpp; E[i] = out[o] * 256 + out[o + 1] + out[o + 2] / 256 - 32768; }
  return E;
}
export async function tile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (!cache.has(k)) cache.set(k, (async () => {
    for (let i = 0; ; i++) {
      try { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${k}.png`); if (!r.ok) throw new Error(r.status); return decodePng(Buffer.from(await r.arrayBuffer())); }
      catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 800 * (i + 1))); }
    }
  })());
  return cache.get(k);
}
const Z = 14; // ~6.5 m cells at 47°N
const mx = (lon) => (lon + 180) / 360 * 2 ** Z * 256, my = (lat) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** Z * 256; };
const lonOf = (X) => X / (2 ** Z * 256) * 360 - 180, latOf = (Y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * Y / (2 ** Z * 256)))) * 180 / Math.PI;
export async function elevAt(lon, lat) {
  const X = mx(lon), Y = my(lat), t = await tile(Z, Math.floor(X / 256), Math.floor(Y / 256));
  return t[Math.floor(Y % 256) * 256 + Math.floor(X % 256)];
}
// A grid of elevations over [lon0, lat0, lon1, lat1] at zoom-14 pixels.
async function grid(b) {
  const X0 = Math.floor(mx(b[0])), X1 = Math.ceil(mx(b[2])), Y0 = Math.floor(my(b[3])), Y1 = Math.ceil(my(b[1]));
  const W = X1 - X0 + 1, H = Y1 - Y0 + 1, E = new Float32Array(W * H);
  const tiles = new Map();
  for (let ty = Math.floor(Y0 / 256); ty <= Math.floor(Y1 / 256); ty++) for (let tx = Math.floor(X0 / 256); tx <= Math.floor(X1 / 256); tx++) tiles.set(`${tx},${ty}`, await tile(Z, tx, ty));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = X0 + x, Y = Y0 + y; E[y * W + x] = tiles.get(`${Math.floor(X / 256)},${Math.floor(Y / 256)}`)[(Y % 256) * 256 + (X % 256)]; }
  return { E, W, H, X0, Y0 };
}
const inPoly = (x, y, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };

// A fall line down the middle of a run polygon (outer ring, [lon, lat] pairs): from its high point to its low point,
// downhill all the way, kept as far from the polygon's edges as it can. Returns [lon, lat] pairs, top first.
export async function fallLine(ring) {
  const lons = ring.map((p) => p[0]), lats = ring.map((p) => p[1]);
  const { E, W, H, X0, Y0 } = await grid([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]);
  const R = ring.map(([lon, lat]) => [mx(lon) - X0, my(lat) - Y0]);
  const inside = new Uint8Array(W * H); let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inPoly(x + 0.5, y + 0.5, R)) { inside[y * W + x] = 1; n++; }
  if (n < 6) return null;
  // Distance (cells) to the polygon's edge: two-pass chamfer.
  const D = new Float32Array(W * H).fill(0);
  for (let i = 0; i < W * H; i++) D[i] = inside[i] ? 1e6 : 0;
  const pass = (y, x, dy, dx) => { for (const [a, b, c] of [[-1, 0, 1], [0, -1, 1], [-1, -1, 1.414], [-1, 1, 1.414]]) { const yy = y + a * dy, xx = x + b * dx; const v = yy < 0 || xx < 0 || yy >= H || xx >= W ? 0 : D[yy * W + xx]; if (v + c < D[y * W + x]) D[y * W + x] = v + c; } };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside[y * W + x]) pass(y, x, 1, 1);
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) if (inside[y * W + x]) pass(y, x, -1, -1);
  // Top: the most interior of the highest 8% of the area; bottom: the same among the lowest 8%.
  const cells = []; for (let i = 0; i < W * H; i++) if (inside[i]) cells.push(i);
  cells.sort((a, b) => E[b] - E[a]);
  const k = Math.max(1, Math.round(cells.length * 0.08));
  const pick = (list) => list.reduce((best, i) => (D[i] > D[best] ? i : best), list[0]);
  const top = pick(cells.slice(0, k)), bottom = pick(cells.slice(-k));
  // Cheapest path top → bottom: favour the middle, refuse to climb.
  const cost = new Float64Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H);
  const heap = [[0, top]]; cost[top] = 0;
  const push = (c, i) => { heap.push([c, i]); let j = heap.length - 1; while (j > 0) { const p = (j - 1) >> 1; if (heap[p][0] <= heap[j][0]) break; [heap[p], heap[j]] = [heap[j], heap[p]]; j = p; } };
  const pop = () => { const t = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let j = 0; for (;;) { const l = 2 * j + 1, r = l + 1; let m = j; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === j) break; [heap[m], heap[j]] = [heap[j], heap[m]]; j = m; } } return t; };
  while (heap.length) {
    const [c, i] = pop(); if (done[i]) continue; done[i] = 1; if (i === bottom) break;
    const x = i % W, y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue; const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = yy * W + xx; if (!inside[j] || done[j]) continue;
      const step = dx && dy ? 1.414 : 1, rise = E[j] - E[i];
      const nc = c + step * (1 + 6 / (1 + D[j])) + (rise > 0.5 ? 40 * rise : 0);
      if (nc < cost[j]) { cost[j] = nc; from[j] = i; push(nc, j); }
    }
  }
  if (from[bottom] < 0 && bottom !== top) return null;
  const path = []; for (let i = bottom; i >= 0; i = i === top ? -1 : from[i]) path.push(i);
  path.reverse();
  // Smooth (moving average over ~5 cells), then to lon/lat.
  const pts = path.map((i) => [i % W + 0.5, ((i / W) | 0) + 0.5]);
  const sm = pts.map((_, j) => { let sx = 0, sy = 0, c = 0; for (let k2 = Math.max(0, j - 2); k2 <= Math.min(pts.length - 1, j + 2); k2++) { sx += pts[k2][0]; sy += pts[k2][1]; c++; } return [sx / c, sy / c]; });
  sm[0] = pts[0]; sm[sm.length - 1] = pts.at(-1);
  return sm.map(([x, y]) => [lonOf(x + X0), latOf(y + Y0)]);
}
