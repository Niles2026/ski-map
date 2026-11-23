// Skin tracks from Strava's winter heatmap (tools/heat-receiver.mjs or a strava-heat-z13.json download; kept on this
// PC only). For each descent with a trailhead: the cheapest way from the trailhead to the run's top across the heat,
// on a ~26 m grid (z13 512 px tiles, four pixels a cell) - a hot pixel is cheap, a cold one ~20 times dearer, so the
// path follows the beaten track where there is one. A track with under 80% of its length on heat, or more than ~500 m
// in one go off it, is dropped (no track to follow: the line would be made up). Writes %USERPROFILE%\Ski map data\heat\skintracks.json:
// [{ i: route index, pts: [lon, lat, ...], heat: share of the length on heat, km }] - the map reads it from there.
//   node tools/skintracks.mjs [path to strava-heat-z13.json to unpack first]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), dir = join(homedir(), 'Ski map data', 'heat'), window = {};
new Function('window', readFileSync(join(root, 'routes.js'), 'utf8'))(window);
// A download from the Strava tile page: { "13/x/y": base64 png } - unpacked into the heat folder.
if (process.argv[2]) {
  const J = JSON.parse(readFileSync(process.argv[2], 'utf8')); let k = 0;
  for (const [key, b64] of Object.entries(J)) { const [z, x, y] = key.split('/'); mkdirSync(join(dir, z, x), { recursive: true }); writeFileSync(join(dir, z, x, `${y}.png`), Buffer.from(b64, 'base64')); k++; }
  console.log(`unpacked ${k} tiles`);
}
// PNG â†’ grayscale (the red channel), 8-bit RGBA or RGB or gray, any filter.
function png(buf) {
  let p = 8, W = 0, H = 0, ct = 0; const idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { W = d.readUInt32BE(0); H = d.readUInt32BE(4); ct = d[9]; } else if (type === 'IDAT') idat.push(d); else if (type === 'IEND') break; p += 12 + len; }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1, raw = inflateSync(Buffer.concat(idat)), stride = W * bpp, out = new Uint8Array(W * H), prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) { const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = row[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255; }
    for (let x = 0; x < W; x++) out[y * W + x] = cur[x * bpp]; prev.set(cur);
  }
  return { W, H, g: out };
}
const Z = 13, N = 2 ** Z, D2R = Math.PI / 180, TP = 512, CELL = 4; // (cells of 4Ã—4 pixels, ~26 m)
const fx = (lon) => (lon + 180) / 360 * N, fy = (lat) => { const s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
const lonOf = (x) => x / N * 360 - 180, latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) / D2R;
const tiles = new Map(); const tileAt = (x, y) => { const k = `${x},${y}`; if (!tiles.has(k)) { const f = join(dir, String(Z), String(x), `${y}.png`); tiles.set(k, existsSync(f) ? png(readFileSync(f)).g : null); } return tiles.get(k); };
// Min-heap on (cost, index).
class Heap { constructor() { this.k = []; this.v = []; } push(c, i) { const k = this.k, v = this.v; let n = k.length; k.push(c); v.push(i); while (n) { const p = (n - 1) >> 1; if (k[p] <= c) break; k[n] = k[p]; v[n] = v[p]; n = p; } k[n] = c; v[n] = i; }
  pop() { const k = this.k, v = this.v, top = v[0], c = k.pop(), i = v.pop(); if (k.length) { let n = 0; for (;;) { let m = 2 * n + 1; if (m >= k.length) break; if (m + 1 < k.length && k[m + 1] < k[m]) m++; if (k[m] >= c) break; k[n] = k[m]; v[n] = v[m]; n = m; } k[n] = c; v[n] = i; } return top; } get size() { return this.k.length; } }
const out = []; let tried = 0;
for (const [ri, r] of window.ROUTES.entries()) {
  if (r.kind !== 'down' || r.acc == null) continue; const a = window.ROUTE_ACCESS[r.acc]; if (!a) continue;
  const s = [fx(a[2]), fy(a[1])], g = [fx(r.pts[0]), fy(r.pts[1])], km0 = Math.hypot((r.pts[0] - a[2]) * 111.32 * Math.cos(a[1] * D2R), (r.pts[1] - a[1]) * 110.54);
  if (km0 > 15 || km0 < 0.3) continue; tried++;
  // The grid: the box round both ends, 1 km more each side (in pixels of z13 512 px tiles).
  const pad = 1000 / (40075016 * Math.cos(a[1] * D2R) / N / TP), X0 = Math.floor(Math.min(s[0], g[0]) * TP - pad), Y0 = Math.floor(Math.min(s[1], g[1]) * TP - pad);
  const X1 = Math.ceil(Math.max(s[0], g[0]) * TP + pad), Y1 = Math.ceil(Math.max(s[1], g[1]) * TP + pad), W = Math.ceil((X1 - X0) / CELL), H = Math.ceil((Y1 - Y0) / CELL);
  const heat = new Float32Array(W * H); let any = false;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const px = X0 + i * CELL + 1, py = Y0 + j * CELL + 1, t = tileAt(Math.floor(px / TP), Math.floor(py / TP)); if (!t) continue;
    const v = t[(py % TP) * TP + (px % TP)] / 255; heat[j * W + i] = v; if (v > 0.05) any = true;
  }
  if (!any) continue;
  const idx = (p) => Math.round((p[1] * TP - Y0) / CELL) * W + Math.round((p[0] * TP - X0) / CELL), S = idx(s), G = idx(g);
  if (S < 0 || G < 0 || S >= W * H || G >= W * H) continue;
  const cost = new Float32Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H), h = new Heap(); cost[S] = 0;
  const step = (v) => 1 / (0.05 + Math.min(1, v * 1.6)); // (hot: ~0.6 a cell; cold: 20)
  const gx = G % W, gy = (G / W) | 0, est = (i) => 0.6 * Math.hypot((i % W) - gx, ((i / W) | 0) - gy); h.push(est(S), S); // (A*: never more than the cheapest cell's cost to go)
  while (h.size) {
    const u = h.pop(); if (done[u]) continue; done[u] = 1; if (u === G) break; const ux = u % W, uy = (u / W) | 0, cu = cost[u];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue; const vx = ux + dx, vy = uy + dy; if (vx < 0 || vy < 0 || vx >= W || vy >= H) continue;
      const v = vy * W + vx, c = cu + (dx && dy ? 1.414 : 1) * (step(heat[u]) + step(heat[v])) / 2; if (c < cost[v]) { cost[v] = c; from[v] = u; h.push(c + est(v), v); }
    }
  }
  if (from[G] < 0) continue;
  const P = []; let onHeat = 0, n = 0, cold = 0, coldMax = 0;
  for (let u = G; u >= 0; u = from[u]) { P.push(u); n++; if (heat[u] > 0.1) { onHeat++; cold = 0; } else coldMax = Math.max(coldMax, ++cold); }
  // Only where people actually skin: 80% of it on heat, and nowhere more than ~500 m (20 cells) off it - else the
  // cheapest line cuts straight across ridges and cliffs where nobody goes (Slate Mountain, 23 Nov 2026).
  if (onHeat / n < 0.8 || coldMax > 20) continue;
  P.reverse(); const pts = []; // every other cell (~50 m), the ends kept
  for (let k = 0; k < P.length; k++) if (k % 2 === 0 || k === P.length - 1) { const u = P[k], px = (X0 + (u % W) * CELL + 1) / TP, py = (Y0 + ((u / W) | 0) * CELL + 1) / TP; pts.push(+lonOf(px).toFixed(5), +latOf(py).toFixed(5)); }
  let km = 0; for (let k = 2; k < pts.length; k += 2) km += Math.hypot((pts[k] - pts[k - 2]) * 111.32 * Math.cos(pts[k + 1] * D2R), (pts[k + 1] - pts[k - 1]) * 110.54);
  out.push({ i: ri, pts, heat: +(onHeat / n).toFixed(2), km: +km.toFixed(2) });
}
writeFileSync(join(dir, 'skintracks.json'), JSON.stringify(out));
console.log(`${out.length} skin tracks of ${tried} runs tried`);
