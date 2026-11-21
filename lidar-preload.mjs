// Preloads the ski map's close-in terrain: node wallpaper/ski/lidar-preload.mjs [--km 1.5] [--zooms 14,15,16]
// Every map tile within --km of a ski route (routes.js), at zooms 14–16 (~6 down to ~1.6 m pixels), from USGS 3DEP
// at full detail (1 m bare-earth lidar where it's been flown), saved as Terrarium PNGs in
// %USERPROFILE%\Ski map data\lidar\{z}\{x}\{y}.png, which the map (and the desktop app) read before asking USGS.
// Tiles with no data (outside the US, gaps) get an empty {y}.none so they aren't asked for again. Resumable: run it
// again and it carries on where it stopped. Coarse zooms first, so the whole area is covered early.
import { mkdirSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const KM = +arg('km', 1.5), ZOOMS = arg('zooms', '14,15,16').split(',').map(Number), CONC = +arg('jobs', 4);
const OUT = join(homedir(), 'Ski map data', 'lidar');
const LIDAR = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const WORLD = 40075016.686;

// The routes (routes.js sets window.ROUTES).
const ctx = { window: {} }; vm.runInNewContext(readFileSync(join(here, 'routes.js'), 'utf8'), ctx);
const ROUTES = ctx.window.ROUTES ?? [];
const tx = (lon, z) => (lon + 180) / 360 * 2 ** z, ty = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z; };
// Points every ~100 m along every route.
const pts = [];
for (const r of ROUTES) for (let i = 0; i < r.pts.length; i += 2) {
  const lon = r.pts[i], lat = r.pts[i + 1]; pts.push([lon, lat]);
  if (i + 3 < r.pts.length) {
    const lon2 = r.pts[i + 2], lat2 = r.pts[i + 3], d = Math.hypot((lon2 - lon) * 111.32 * Math.cos(lat * Math.PI / 180), (lat2 - lat) * 111.32);
    for (let k = 1; k < d / 0.1; k++) { const u = k * 0.1 / d; pts.push([lon + (lon2 - lon) * u, lat + (lat2 - lat) * u]); }
  }
}
const jobs = [];
for (const z of ZOOMS) {
  const seen = new Set();
  for (const [lon, lat] of pts) {
    const dl = KM / 111.32 / Math.cos(lat * Math.PI / 180), dt = KM / 111.32;
    for (let x = Math.floor(tx(lon - dl, z)); x <= Math.floor(tx(lon + dl, z)); x++) for (let y = Math.floor(ty(lat + dt, z)); y <= Math.floor(ty(lat - dt, z)); y++) {
      const k = `${x},${y}`; if (!seen.has(k)) { seen.add(k); jobs.push([z, x, y]); }
    }
  }
}

// Uncompressed float32 TIFF (tiled or stripped), as 3DEP sends it.
function tiffF32(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), le = v.getUint8(0) === 0x49, u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  const ifd = u32(4), T = {};
  for (let i = 0, n = u16(ifd); i < n; i++) { const o = ifd + 2 + i * 12, type = u16(o + 2), cnt = u32(o + 4); T[u16(o)] = { type, cnt, val: type === 3 && cnt === 1 ? u16(o + 8) : u32(o + 8) }; }
  const W = T[256].val, H = T[257].val; if (T[259]?.val !== 1 || T[258]?.val !== 32) throw new Error('unsupported TIFF');
  const arr = (t) => (t.cnt === 1 ? [t.val] : Array.from({ length: t.cnt }, (_, i) => (t.type === 3 ? u16(t.val + i * 2) : u32(t.val + i * 4))));
  const E = new Float32Array(W * H);
  if (T[322]) {
    const tw = T[322].val, th = T[323].val, across = Math.ceil(W / tw);
    arr(T[324]).forEach((off, t) => { const x0 = (t % across) * tw, y0 = Math.floor(t / across) * th;
      for (let r = 0; r < th && y0 + r < H; r++) for (let q = 0; q < tw && x0 + q < W; q++) E[(y0 + r) * W + x0 + q] = v.getFloat32(off + (r * tw + q) * 4, le); });
  } else {
    const rps = T[278]?.val ?? H; let row = 0;
    for (const off of arr(T[273])) for (let r = 0; r < rps && row < H; r++, row++) for (let q = 0; q < W; q++) E[row * W + q] = v.getFloat32(off + (r * W + q) * 4, le);
  }
  return { E, N: W };
}
// Fill the odd pixel with no data from its nearest neighbours along the row (then the column), so it can't turn into a
// spike in the 3D terrain.
function fillGaps(E, N) {
  const ok = (v) => v > -1000 && v < 9000;
  for (let pass = 0; pass < 2; pass++) for (let a = 0; a < N; a++) {
    const at = (b) => (pass ? b * N + a : a * N + b);
    let last = NaN; for (let b = 0; b < N; b++) { const i = at(b); if (ok(E[i])) last = E[i]; else if (last === last) E[i] = last; }
    last = NaN; for (let b = N - 1; b >= 0; b--) { const i = at(b); if (ok(E[i])) last = E[i]; else if (last === last) E[i] = last; }
  }
  for (let i = 0; i < E.length; i++) if (!ok(E[i])) E[i] = 0;
  return E;
}
// Heights as a Terrarium PNG (RGB: (h + 32768) = R·256 + G + B/256).
function terrariumPNG(E, N) {
  fillGaps(E, N);
  // Heights to ~6 cm (plenty for 1 m lidar, and it packs far smaller); rows with PNG's "Up" filter (smooth ground:
  // mostly small differences from the row above).
  const px = Buffer.alloc(N * 3 * N);
  for (let i = 0; i < N * N; i++) {
    const v = Math.round((E[i] + 32768) * 16) / 16, o = i * 3;
    px[o] = Math.floor(v / 256); px[o + 1] = Math.floor(v) % 256; px[o + 2] = Math.round((v - Math.floor(v)) * 256);
  }
  const S = N * 3, raw = Buffer.alloc((S + 1) * N);
  for (let y = 0; y < N; y++) {
    raw[y * (S + 1)] = y ? 2 : 0;
    for (let k = 0; k < S; k++) raw[y * (S + 1) + 1 + k] = y ? (px[y * S + k] - px[(y - 1) * S + k]) & 255 : px[k];
  }
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
const merc = (x, y, z) => { const n = 2 ** z, s = WORLD / n; return [x * s - WORLD / 2, WORLD / 2 - (y + 1) * s, (x + 1) * s - WORLD / 2, WORLD / 2 - y * s]; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// One request per zoom-14 tile: a 1024-px grid (the zoom-16 detail), cut into its 16 zoom-16 tiles and averaged down
// for its 4 zoom-15 tiles and itself. (Each USGS request costs a few seconds whatever its size, so one big one beats 21.)
const fileOf = (z, x, y) => { const dir = join(OUT, String(z), String(x)); return { dir, png: join(dir, `${y}.png`), none: join(dir, `${y}.none`) }; };
const have = (z, x, y) => { const f = fileOf(z, x, y); return existsSync(f.png) || existsSync(f.none); };
function save(z, x, y, E, N) {
  const f = fileOf(z, x, y); mkdirSync(f.dir, { recursive: true });
  let gaps = 0; for (let k = 0; k < E.length; k += 7) if (!(E[k] > -1000)) gaps++;
  if (gaps > E.length / 7 * 0.01) { writeFileSync(f.none, ''); return 'none'; }
  writeFileSync(f.png + '.tmp', terrariumPNG(E, N)); renameSync(f.png + '.tmp', f.png); // whole files only
  return 'ok';
}
function block(G, S, x0, y0, size, step) { // a 256 tile from the S×S grid: from (x0,y0), size×size px, averaged step×step
  const E = new Float32Array(65536);
  for (let r = 0; r < 256; r++) for (let q = 0; q < 256; q++) {
    let s = 0, n = 0;
    for (let a = 0; a < step; a++) for (let b = 0; b < step; b++) { const v = G[(y0 + r * step + a) * S + x0 + q * step + b]; if (v > -1000) { s += v; n++; } }
    E[r * 256 + q] = n ? s / n : -1e9;
  }
  return E;
}
async function one([x, y], want) { // a zoom-14 tile and the tiles under it that are wanted
  const todo = want.filter(([z, tx2, ty2]) => !have(z, tx2, ty2)); if (!todo.length) return want.map(() => 'skip');
  const url = `${LIDAR}?bbox=${merc(x, y, 14).join(',')}&bboxSR=3857&imageSR=3857&size=1024,1024&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&f=image`;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error(`USGS ${r.status}`);
      const { E, N } = tiffF32(Buffer.from(await r.arrayBuffer())); if (N !== 1024) throw new Error(`size ${N}`);
      return want.map(([z, tx2, ty2]) => {
        if (have(z, tx2, ty2)) return 'skip';
        const k = 2 ** (z - 14), sz = 1024 / k; // this tile's square in the grid
        return save(z, tx2, ty2, block(E, 1024, (tx2 - x * k) * sz, (ty2 - y * k) * sz, sz, sz / 256), 256);
      });
    } catch (e) { if (i >= 4) { console.log(`  14/${x}/${y}: ${e.message}`); return want.map(() => 'fail'); } await sleep(3000 * (i + 1)); }
  }
}

// Tiles saved by an earlier version could hold a spike (a pixel with no data encoded as a huge height): find them
// (heights outside −500…5,000 m) and delete them, so this run redoes them. (Our PNGs only use the None and Up filters.)
{
  const { inflateSync } = await import('node:zlib'), { readdirSync, unlinkSync } = await import('node:fs');
  let bad = 0, seen = 0;
  for (const z of existsSync(OUT) ? readdirSync(OUT) : []) for (const x of readdirSync(join(OUT, z))) for (const f of readdirSync(join(OUT, z, x))) {
    if (!f.endsWith('.png')) continue; seen++;
    const p = join(OUT, z, x, f), b = readFileSync(p); let o = 8; const idat = [];
    while (o < b.length) { const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8); if (type === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + len)); o += 12 + len; }
    const raw = inflateSync(Buffer.concat(idat)), S = 768, row = Buffer.alloc(S), prev = Buffer.alloc(S);
    let isBad = false;
    for (let y = 0; y < 256 && !isBad; y++) {
      const ft = raw[y * (S + 1)];
      for (let k = 0; k < S; k++) row[k] = (raw[y * (S + 1) + 1 + k] + (ft === 2 ? prev[k] : 0)) & 255;
      for (let q = 0; q < 256; q++) { const h = row[q * 3] * 256 + row[q * 3 + 1] + row[q * 3 + 2] / 256 - 32768; if (h < -500 || h > 5000) { isBad = true; break; } }
      row.copy(prev);
    }
    if (isBad) { unlinkSync(p); bad++; }
  }
  console.log(`checked ${seen} saved tiles: ${bad} with spikes removed (to be redone)`);
}
// Grouped under their zoom-14 tiles (zooms below 14 aren't preloaded).
const groups = new Map();
for (const [z, x, y] of jobs) { if (z < 14) continue; const k = 2 ** (z - 14), key = `${Math.floor(x / k)},${Math.floor(y / k)}`; if (!groups.has(key)) groups.set(key, []); groups.get(key).push([z, x, y]); }
const G = [...groups].map(([key, want]) => [key.split(',').map(Number), want]);
if (arg('max')) G.length = Math.min(G.length, +arg('max')); // (a test run: that many zoom-14 blocks)
const total = G.reduce((s, g) => s + g[1].length, 0);
console.log(`${ROUTES.length} routes, ${KM} km either side, zooms ${ZOOMS.join(',')}: ${total} tiles in ${G.length} requests → ${OUT}`);
const t0 = Date.now(), n = { ok: 0, skip: 0, none: 0, fail: 0 };
let next = 0, blocks = 0;
const report = () => { const done = n.ok + n.skip + n.none + n.fail, rate = blocks / Math.max(1, (Date.now() - t0) / 1000), left = G.length - next;
  console.log(`${new Date().toLocaleTimeString()}  ${done}/${total} tiles (${next}/${G.length} requests)  new ${n.ok}, had ${n.skip}, no data ${n.none}, failed ${n.fail}${rate > 0 && left ? `  ~${Math.round(left / rate / 60)} min left` : ''}`); };
const timer = setInterval(report, 60000);
await Promise.all(Array.from({ length: CONC }, async () => { while (next < G.length) { const [xy, want] = G[next++]; const res = await one(xy, want); if (res.some((s) => s !== 'skip')) blocks++; for (const s of res) n[s]++; } }));
clearInterval(timer); report(); console.log(n.fail ? 'Some tiles failed: run it again to retry them.' : 'Done.');
