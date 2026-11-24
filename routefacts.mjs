// Storm-day facts for each descent (node): how much of it is in the trees, and its flattest and steepest stretches.
//  - trees: the share of the line in tree cover (ESA WorldCover 2021, 10 m; the "tree cover" class within ~20 m of
//    the line), sampled every 25 m. Trees are a storm day's contrast (you can see the slope among them in a whiteout),
//    shelter from the wind, and anchoring.
//  - flat: the gentlest ~180 m stretch along the line (degrees): where you bog down in deep new snow.
//  - steep: the steepest ~150 m stretch (degrees): what the avalanche danger has to allow.
//  - sa: the angle of each 90 m stretch, top to bottom.
// WorldCover comes as public cloud-optimised GeoTIFFs (3°×3°, 1024-pixel tiles, deflate): only the tiles the routes
// cross are downloaded (byte ranges), and kept in %USERPROFILE%\Ski map data\worldcover.
// Used by routes.mjs when it bakes; run alone (node wallpaper/ski/routefacts.mjs) it adds the facts to routes.js.
import { inflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { elevAt } from './dem.mjs';

const DIR = join(homedir(), 'Ski map data', 'worldcover'); mkdirSync(DIR, { recursive: true });
const URL0 = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_';
const range = async (url, a, b) => {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url, { headers: { Range: `bytes=${a}-${b}` } }); if (r.status !== 206 && r.status !== 200) throw new Error(`WorldCover ${r.status}`); return Buffer.from(await r.arrayBuffer()); }
    catch (e) { if (i >= 3) throw e; await new Promise((res) => setTimeout(res, 1500 * (i + 1))); }
  }
};
// One 3°×3° file: its tile index (offsets and sizes), from its header.
const files = new Map();
function fileOf(lon, lat) {
  const la = Math.floor(lat / 3) * 3, lo = Math.floor(lon / 3) * 3;
  const name = `${la >= 0 ? 'N' : 'S'}${String(Math.abs(la)).padStart(2, '0')}${lo >= 0 ? 'E' : 'W'}${String(Math.abs(lo)).padStart(3, '0')}`;
  if (!files.has(name)) files.set(name, (async () => {
    const url = `${URL0}${name}_Map.tif`, hf = join(DIR, `${name}.head`);
    let h = existsSync(hf) ? readFileSync(hf) : null;
    if (!h) { h = await range(url, 0, 65535); writeFileSync(hf, h); }
    const u16 = (o) => h.readUInt16LE(o), u32 = (o) => h.readUInt32LE(o), off = u32(4), n = u16(off), T = {};
    for (let i = 0; i < n; i++) { const e = off + 2 + i * 12, type = u16(e + 2), cnt = u32(e + 4); T[u16(e)] = { cnt, val: type === 3 && cnt === 1 ? u16(e + 8) : u32(e + 8) }; }
    if (T[259].val !== 8 || T[258].val !== 8 || (T[317]?.val ?? 1) !== 1) throw new Error(`${name}: not an 8-bit deflate GeoTIFF`);
    const tw = T[322].val, th = T[323].val, nt = T[324].cnt, W = T[256].val, H = T[257].val;
    const offs = [], cnts = []; for (let i = 0; i < nt; i++) { offs.push(u32(T[324].val + 4 * i)); cnts.push(u32(T[325].val + 4 * i)); }
    // Origin: the tie point (pixel 0,0 → lon, lat) and the pixel size.
    const sx = h.readDoubleLE(T[33550].val), sy = h.readDoubleLE(T[33550].val + 8), x0 = h.readDoubleLE(T[33922].val + 24), y0 = h.readDoubleLE(T[33922].val + 32);
    return { name, url, tw, th, across: Math.ceil(W / tw), W, H, offs, cnts, sx, sy, x0, y0, tiles: new Map() };
  })());
  return files.get(name);
}
async function tileOf(f, k) {
  if (!f.tiles.has(k)) f.tiles.set(k, (async () => {
    const tf = join(DIR, `${f.name}_${k}.z`);
    let z = existsSync(tf) ? readFileSync(tf) : null;
    if (!z) { z = await range(f.url, f.offs[k], f.offs[k] + f.cnts[k] - 1); writeFileSync(tf, z); }
    return inflateSync(z);
  })());
  return f.tiles.get(k);
}
// The land cover class at a place (10: tree cover). (Also used by tools/skintracks.mjs, for the ground under a track.)
export async function coverAt(lon, lat) {
  const f = await fileOf(lon, lat), px = Math.floor((lon - f.x0) / f.sx), py = Math.floor((f.y0 - lat) / f.sy);
  if (px < 0 || py < 0 || px >= f.W || py >= f.H) return 0;
  const k = Math.floor(py / f.th) * f.across + Math.floor(px / f.tw), t = await tileOf(f, k);
  return t[(py % f.th) * f.tw + (px % f.tw)];
}
// OpenStreetMap's glacier outlines (natural=glacier) over Washington, with their names: a glacier crevasses; an outline
// named a snowfield (Muir Snowfield) doesn't. Fetched once and kept in Ski map data\glaciers.json.
let GLAC = null;
async function glaciers() {
  if (GLAC) return GLAC;
  const f = join(homedir(), 'Ski map data', 'glaciers.json');
  let j = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  if (!j) {
    const q = '[out:json][timeout:180];(way["natural"="glacier"](45.0,-125.0,49.3,-116.4);relation["natural"="glacier"](45.0,-125.0,49.3,-116.4););out geom;';
    for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
      try { const r = await fetch(host, { method: 'POST', body: `data=${encodeURIComponent(q)}`, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ski-map-route-bake/1.0 (glacier outlines for ski route planning)' }, signal: AbortSignal.timeout(200000) }); if (r.ok) { j = await r.json(); break; } } catch { /* next */ }
    }
    if (!j) throw new Error('Overpass unreachable');
    writeFileSync(f, JSON.stringify(j));
  }
  const out = [];
  for (const el of j.elements ?? []) {
    const name = el.tags?.name ?? '', snowfield = /snow ?field/i.test(name) || el.tags?.glacier_type === 'snowfield' || el.tags?.['glacier:type'] === 'snowfield';
    const rings = el.type === 'way' && el.geometry ? [el.geometry.map((p) => [p.lon, p.lat])] : el.type === 'relation' ? stitch((el.members ?? []).filter((m) => m.role !== 'inner' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat]))) : [];
    for (const g of rings) { if (g.length < 4) continue; const xs = g.map((p) => p[0]), ys = g.map((p) => p[1]); out.push({ g, b: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], name, snowfield }); }
  }
  return (GLAC = out);
}
// A multipolygon's outer ways joined end to end into closed rings (OSM splits big glaciers into several ways).
function stitch(ways) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7, left = ways.map((w) => w.slice()), out = [];
  while (left.length) {
    let ring = left.shift();
    for (let grew = true; grew && !same(ring[0], ring[ring.length - 1]);) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const w = left[i], e = ring[ring.length - 1];
        if (same(e, w[0])) ring = ring.concat(w.slice(1)); else if (same(e, w[w.length - 1])) ring = ring.concat(w.slice(0, -1).reverse());
        else if (same(ring[0], w[w.length - 1])) ring = w.slice(0, -1).concat(ring); else if (same(ring[0], w[0])) ring = w.slice(1).reverse().concat(ring);
        else continue;
        left.splice(i, 1); grew = true; break;
      }
    }
    out.push(ring);
  }
  return out;
}
const inRing = ([lon, lat], ring) => { let c = false; for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) { const [xi, yi] = ring[i], [xk, yk] = ring[k]; if ((yi > lat) !== (yk > lat) && lon < (xk - xi) * (lat - yi) / (yk - yi) + xi) c = !c; } return c; };
const glacierAt = (G, p) => G.find(({ g, b }) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && inRing(p, g));
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 111.32);
// Points every `step` m along a line ([lon, lat] pairs).
function along(P, step) {
  const out = [P[0]];
  let carry = 0;
  for (let i = 1; i < P.length; i++) {
    const d = km(P[i - 1], P[i]) * 1000; let s = step - carry;
    while (s <= d) { const u = s / d; out.push([P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u]); s += step; }
    carry = d - (s - step);
  }
  return out;
}
export async function routeFacts(routes, log = console.log) {
  let n = 0;
  for (const r of routes) {
    if (r.kind !== 'down') continue;
    const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]);
    try {
      // Trees: at each sample, tree cover on the line or ~20 m either side of it (a 3×3 of points 20 m apart).
      const S = along(P, 25), dLat = 20 / 111320, dLon = 20 / (111320 * Math.cos(P[0][1] * Math.PI / 180));
      // gnd: the ground under the snow every 50 m, top to bottom, one letter each (the 3×3's most common class):
      // T trees, S shrubs/brush, G grass/meadow/moss/wetland, R bare rock/talus, B built, W water, and for ice:
      // C a glacier (inside an OpenStreetMap glacier outline, crevassed; rock-covered ice too), N a snowfield (permanent
      // snow and ice outside the glacier outlines, or in one named a snowfield).
      const G = await glaciers().catch(() => []);
      let tr = 0, gnd = '';
      const LET = { 10: 'T', 20: 'S', 30: 'G', 40: 'G', 50: 'B', 60: 'R', 70: 'I', 80: 'W', 90: 'G', 95: 'G', 100: 'G' };
      for (let k = 0; k < S.length; k++) {
        const [lon, lat] = S[k]; let c = 0; const n = {};
        for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) { const v = await coverAt(lon + a * dLon, lat + b * dLat); if (v === 10) c++; n[v] = (n[v] ?? 0) + 1; }
        tr += c / 9;
        if (k % 2 === 0) {
          const top = Object.entries(n).sort((x, y) => y[1] - x[1])[0][0], gl = glacierAt(G, S[k]);
          gnd += gl && !gl.snowfield ? 'C' : top === '70' || gl ? 'N' : LET[top] ?? 'G';
        }
      }
      // Stretches: elevations every 30 m; the gentlest 180 m and steepest 150 m windows (drop over distance).
      const E = along(P, 30), Z = []; for (const [lon, lat] of E) Z.push(await elevAt(lon, lat));
      const win = (m) => Math.max(1, Math.round(m / 30)), ang = (dz, d) => Math.atan2(Math.abs(dz), d) * 180 / Math.PI;
      let flat = null, steep = 0;
      const wf = win(180), ws = win(150);
      if (Z.length > wf) for (let i = 0; i + wf < Z.length; i++) { const a = ang(Z[i] - Z[i + wf], wf * 30); flat = flat == null ? a : Math.min(flat, a); }
      else flat = ang(Z[0] - Z[Z.length - 1], (Z.length - 1) * 30 || 1);
      if (Z.length > ws) for (let i = 0; i + ws < Z.length; i++) steep = Math.max(steep, ang(Z[i] - Z[i + ws], ws * 30));
      else steep = flat;
      // sa: the angle of each 90 m stretch, top to bottom (so the map can tell how much of the run is too flat for the
      // day's new snow, not just whether any of it is).
      const sa = []; for (let i = 0; i + 3 < Z.length; i += 3) sa.push(Math.round(ang(Z[i] - Z[i + 3], 90)));
      if (!sa.length) sa.push(Math.round(flat));
      Object.assign(r, { trees: +(tr / S.length).toFixed(2), flat: Math.round(flat), steep: Math.round(steep), sa, gnd });
      if (++n % 50 === 0) log(`  storm facts: ${n} descents`);
    } catch (e) { log(`  ${r.name}: no storm facts (${e.message})`); }
  }
  log(`storm facts: ${n} descents (trees, flattest and steepest stretch)`);
}
// Run alone: add the facts to the baked routes.js.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const f = join(dirname(fileURLToPath(import.meta.url)), 'routes.js'), s = readFileSync(f, 'utf8');
  const a = s.indexOf('window.ROUTES=') + 14, b = s.indexOf(';\nwindow.ROUTE_LABELS');
  const R = JSON.parse(s.slice(a, b));
  await routeFacts(R);
  writeFileSync(f, s.slice(0, a) + JSON.stringify(R) + s.slice(b));
  const d = R.filter((r) => r.trees != null), avg = (k) => (d.reduce((q, r) => q + r[k], 0) / d.length).toFixed(2);
  console.log(`routes.js updated: mean trees ${avg('trees')}, flattest ${avg('flat')}°, steepest ${avg('steep')}°; ${d.filter((r) => r.trees >= 0.5).length} of ${d.length} mostly in trees`);
}
