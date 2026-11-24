// Skin tracks, from each descent's trailhead to its top: the way a skinner goes. Kept on this PC only
// (%USERPROFILE%\Ski map data\heat; not in git, the exe pack or the installer).
//
// Routed over the terrain on a ~26 m grid (z13: Strava's 512 px winter heatmap tiles, four pixels a cell, and the AWS
// terrain tiles at z13 for the ground's height): a skin track follows the contours and climbs at a steady grade - up to
// ~15°, beyond that it switchbacks, which isn't drawn but is paid for in length (the climb over tan 15°) - and keeps off
// ground steeper than ~35° (three times the cost) and 45°+ (cliffs: 25 times). Time in Munter units (1 km, or 100 m
// up), downhill on skins a little dearer than flat. Where Strava's heat shows a beaten track, it costs half: people
// skin there for a reason (and it's the one you'll find). A track with under 80% of its length on heat is marked an
// estimate (est), drawn fainter on the map.
// Writes heat/skintracks.json: [{ i: route index, pts: [lon, lat, ...], gnd: the ground at each point, heat: share on heat, km: drawn length, eff:
// length with its switchbacks (km), gain: m climbed, est }].
//   node tools/skintracks.mjs [path to strava-heat-z13.json to unpack first]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { coverAt } from '../routefacts.mjs';
// The ground under each point (ESA WorldCover, as the runs' own gnd): T trees, S brush, R rock, G meadow and the rest.
const GL = { 10: 'T', 20: 'S', 60: 'R' };

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), dir = join(homedir(), 'Ski map data', 'heat'), window = {};
new Function('window', readFileSync(join(root, 'routes.js'), 'utf8'))(window);
// Ski areas' base parking, as the map adds it (map.html SKI_BASES): a run closer to a base than to its access starts there.
for (const [name, lat, lon, z, min, mi] of [['Crystal Mountain (base area)', 46.9353, -121.4747, 1341, 126, 81.7]]) {
  if (window.ROUTE_ACCESS.some((a) => a[0] === name)) continue; const ai = window.ROUTE_ACCESS.push([name, lat, lon, z, min, mi, 'parking', null]) - 1;
  const kmB = (la1, lo1, la2, lo2) => Math.hypot(la1 - la2, (lo1 - lo2) * Math.cos(la1 * Math.PI / 180)) * 111.2;
  for (const r of window.ROUTES) { if (r.kind !== 'down' || r.acc == null) continue; const a = window.ROUTE_ACCESS[r.acc]; if (!a) continue; const dN = kmB(lat, lon, r.pts[1], r.pts[0]); if (dN <= 10 && dN < kmB(a[1], a[2], r.pts[1], r.pts[0])) r.acc = ai; }
}
// A download from the Strava tile page: { "13/x/y": base64 png }, unpacked into the heat folder.
if (process.argv[2]) {
  const J = JSON.parse(readFileSync(process.argv[2], 'utf8')); let k = 0;
  for (const [key, b64] of Object.entries(J)) { const [z, x, y] = key.split('/'); mkdirSync(join(dir, z, x), { recursive: true }); writeFileSync(join(dir, z, x, `${y}.png`), Buffer.from(b64, 'base64')); k++; }
  console.log(`unpacked ${k} tiles`);
}
// PNG -> its pixels' channels (8-bit gray, gray+alpha, RGB or RGBA; any filter).
function png(buf) {
  let p = 8, W = 0, H = 0, ct = 0; const idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { W = d.readUInt32BE(0); H = d.readUInt32BE(4); ct = d[9]; } else if (type === 'IDAT') idat.push(d); else if (type === 'IEND') break; p += 12 + len; }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1, raw = inflateSync(Buffer.concat(idat)), stride = W * bpp, px = new Uint8Array(W * H * bpp), prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) { const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = row[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255; }
    px.set(cur, y * stride); prev.set(cur);
  }
  return { W, H, bpp, px };
}
const Z = 13, N = 2 ** Z, D2R = Math.PI / 180, TP = 512, CELL = 4, MAXG = Math.tan(15 * D2R);
const fx = (lon) => (lon + 180) / 360 * N, fy = (lat) => { const s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
const lonOf = (x) => x / N * 360 - 180, latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) / D2R;
// Heat (0-1) and ground height (m) by tile, both z13.
const heatT = new Map(), demT = new Map();
const heatAt = (x, y) => { const k = `${x},${y}`; if (!heatT.has(k)) { const f = join(dir, String(Z), String(x), `${y}.png`); let g = null; if (existsSync(f)) { const P = png(readFileSync(f)); g = new Uint8Array(P.W * P.H); for (let i = 0; i < g.length; i++) g[i] = P.px[i * P.bpp]; } heatT.set(k, g); } return heatT.get(k); };
async function loadDem(x, y) {
  const k = `${x},${y}`; if (demT.has(k)) return; const f = join(dir, 'dem', String(Z), String(x), `${y}.png`);
  if (!existsSync(f)) { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`); if (!r.ok) { demT.set(k, null); return; } mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, Buffer.from(await r.arrayBuffer())); }
  const P = png(readFileSync(f)), E = new Float32Array(P.W * P.H); for (let i = 0; i < E.length; i++) { const o = i * P.bpp; E[i] = P.px[o] * 256 + P.px[o + 1] + P.px[o + 2] / 256 - 32768; } demT.set(k, E);
}
const demAt = (px, py) => { const t = demT.get(`${Math.floor(px)},${Math.floor(py)}`); if (!t) return NaN; return t[Math.min(255, Math.floor((py % 1) * 256)) * 256 + Math.min(255, Math.floor((px % 1) * 256))]; }; // (px, py in z13 tile units)
class Heap { constructor() { this.k = []; this.v = []; } push(c, i) { const k = this.k, v = this.v; let n = k.length; k.push(c); v.push(i); while (n) { const p = (n - 1) >> 1; if (k[p] <= c) break; k[n] = k[p]; v[n] = v[p]; n = p; } k[n] = c; v[n] = i; }
  pop() { const k = this.k, v = this.v, top = v[0], c = k.pop(), i = v.pop(); if (k.length) { let n = 0; for (;;) { let m = 2 * n + 1; if (m >= k.length) break; if (m + 1 < k.length && k[m + 1] < k[m]) m++; if (k[m] >= c) break; k[n] = k[m]; v[n] = v[m]; n = m; } k[n] = c; v[n] = i; } return top; } get size() { return this.k.length; } }
const out = []; let tried = 0;
for (const [ri, r] of window.ROUTES.entries()) {
  if (r.kind !== 'down' || r.acc == null) continue; const a = window.ROUTE_ACCESS[r.acc]; if (!a) continue;
  const s = [fx(a[2]), fy(a[1])], g = [fx(r.pts[0]), fy(r.pts[1])], km0 = Math.hypot((r.pts[0] - a[2]) * 111.32 * Math.cos(a[1] * D2R), (r.pts[1] - a[1]) * 110.54);
  if (km0 > 15 || km0 < 0.3) continue; tried++;
  // The grid: the box round both ends, 1 km more each side (in pixels of z13 512 px tiles).
  const cellM = 40075016 * Math.cos(a[1] * D2R) / N / TP * CELL, pad = 1000 / (cellM / CELL);
  const X0 = Math.floor(Math.min(s[0], g[0]) * TP - pad), Y0 = Math.floor(Math.min(s[1], g[1]) * TP - pad), X1 = Math.ceil(Math.max(s[0], g[0]) * TP + pad), Y1 = Math.ceil(Math.max(s[1], g[1]) * TP + pad);
  const W = Math.ceil((X1 - X0) / CELL), H = Math.ceil((Y1 - Y0) / CELL);
  for (let ty = Math.floor(Y0 / TP); ty <= Math.floor(Y1 / TP); ty++) for (let tx = Math.floor(X0 / TP); tx <= Math.floor(X1 / TP); tx++) await loadDem(tx, ty);
  const heat = new Float32Array(W * H), E = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const px = X0 + i * CELL + CELL / 2, py = Y0 + j * CELL + CELL / 2, t = heatAt(Math.floor(px / TP), Math.floor(py / TP));
    if (t) heat[j * W + i] = t[(Math.floor(py) % TP) * TP + (Math.floor(px) % TP)] / 255;
    E[j * W + i] = demAt(px / TP, py / TP);
  }
  // Ground slope (degrees) at each cell.
  const SL = new Float32Array(W * H);
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const o = j * W + i, gx = (E[o + 1] - E[o - 1]) / (2 * cellM), gy = (E[o + W] - E[o - W]) / (2 * cellM); SL[o] = Math.atan(Math.hypot(gx, gy)) / D2R; }
  const idx = (p) => Math.round((p[1] * TP - Y0) / CELL - 0.5) * W + Math.round((p[0] * TP - X0) / CELL - 0.5), S = idx(s), G = idx(g);
  if (S < 0 || G < 0 || S >= W * H || G >= W * H || !(E[S] > -500) || !(E[G] > -500)) continue;
  const cost = new Float32Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H), h = new Heap(); cost[S] = 0;
  const gx = G % W, gy = (G / W) | 0, est = (i) => 0.5 * Math.hypot((i % W) - gx, ((i / W) | 0) - gy) * cellM / 1000;
  const move = (u, v, d) => { // Munter units for a step of d metres from u to v
    const dz = E[v] - E[u]; if (!(dz > -2000)) return Infinity;
    let m = dz > 0 ? Math.max(d, dz / MAXG) / 1000 + dz / 100 : d / 1000 - dz / 300; // (climbing past ~15°: switchbacks)
    const sl = SL[v]; if (sl > 45) m *= 25; else if (sl > 35) m *= 3;
    return m * (1 - 0.5 * Math.min(1, heat[v] * 1.6));
  };
  h.push(est(S), S);
  while (h.size) {
    const u = h.pop(); if (done[u]) continue; done[u] = 1; if (u === G) break; const ux = u % W, uy = (u / W) | 0, cu = cost[u];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue; const vx = ux + dx, vy = uy + dy; if (vx < 1 || vy < 1 || vx >= W - 1 || vy >= H - 1) continue;
      const v = vy * W + vx, c = cu + move(u, v, (dx && dy ? 1.414 : 1) * cellM); if (c < cost[v]) { cost[v] = c; from[v] = u; h.push(c + est(v), v); }
    }
  }
  if (from[G] < 0) continue;
  const P = []; for (let u = G; u >= 0; u = from[u]) P.push(u); P.reverse();
  let onHeat = 0, eff = 0, gain = 0;
  for (let k = 0; k < P.length; k++) { if (heat[P[k]] > 0.1) onHeat++; if (k) { const u = P[k - 1], v = P[k], d = (Math.abs((u % W) - (v % W)) + Math.abs(((u / W) | 0) - ((v / W) | 0)) > 1 ? 1.414 : 1) * cellM, dz = E[v] - E[u]; eff += dz > 0 ? Math.max(d, dz / MAXG) : d; if (dz > 0) gain += dz; } }
  const pts = []; // every other cell (~50 m), the ends kept
  for (let k = 0; k < P.length; k++) if (k % 2 === 0 || k === P.length - 1) { const u = P[k], px = (X0 + (u % W) * CELL + CELL / 2) / TP, py = (Y0 + ((u / W) | 0) * CELL + CELL / 2) / TP; pts.push(+lonOf(px).toFixed(5), +latOf(py).toFixed(5)); }
  let km = 0; for (let k = 2; k < pts.length; k += 2) km += Math.hypot((pts[k] - pts[k - 2]) * 111.32 * Math.cos(pts[k + 1] * D2R), (pts[k + 1] - pts[k - 1]) * 110.54);
  const share = onHeat / P.length;
  let gnd = ''; for (let k = 0; k < pts.length; k += 2) { let c = 0; try { c = await coverAt(pts[k], pts[k + 1]); } catch { /* unknown */ } gnd += GL[c] ?? 'G'; }
  out.push({ i: ri, pts, gnd, heat: +share.toFixed(2), km: +km.toFixed(2), eff: +(eff / 1000).toFixed(2), gain: Math.round(gain), est: share < 0.8 });
}
writeFileSync(join(dir, 'skintracks.json'), JSON.stringify(out));
console.log(`${out.length} skin tracks of ${tried} runs tried (${out.filter((t) => !t.est).length} on Strava heat, ${out.filter((t) => t.est).length} estimated)`);
