// Each descent's horizon (node): how high the skyline stands in 24 directions (every 15°, from north) seen from the
// run's middle (40% of the way down its line, about the height the scores use), out to 12 km. The map's light model
// uses it for terrain shading: when the low winter sun is behind a ridge, the run is in shade (flat light) even on a
// clear day - the slope's own angle alone missed deep north bowls and couloirs.
// Elevation: AWS Terrain Tiles (Terrarium, USGS 3DEP): zoom 12 (~25 m cells here) within 2 km, zoom 10 (~100 m)
// beyond; kept in %USERPROFILE%\Ski map data\terrarium. The earth's curve and refraction are taken off far terrain.
// Used by routes.mjs when it bakes; run alone (node wallpaper/ski/horizon.mjs) it adds hz to routes.js.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { decodePng } from './dem.mjs';

const DIR = join(homedir(), 'Ski map data', 'terrarium'); mkdirSync(DIR, { recursive: true });
const mem = new Map();
async function tile(z, x, y) {
  const k = `${z}-${x}-${y}`;
  if (!mem.has(k)) mem.set(k, (async () => {
    const f = join(DIR, `${k}.png`);
    let b = existsSync(f) ? readFileSync(f) : null;
    if (!b) {
      for (let i = 0; ; i++) {
        try { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`); if (!r.ok) throw new Error(`tile ${r.status}`); b = Buffer.from(await r.arrayBuffer()); break; }
        catch (e) { if (i >= 3) throw e; await new Promise((res) => setTimeout(res, 800 * (i + 1))); }
      }
      writeFileSync(f, b);
    }
    return decodePng(b);
  })());
  return mem.get(k);
}
async function elev(z, lon, lat) { // bilinear
  const n = 2 ** z * 256, X = (lon + 180) / 360 * n - 0.5, s = Math.sin(lat * Math.PI / 180), Y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 0.5;
  const x0 = Math.floor(X), y0 = Math.floor(Y), fx = X - x0, fy = Y - y0;
  const at = async (x, y) => (await tile(z, Math.floor(x / 256), Math.floor(y / 256)))[(y & 255) * 256 + (x & 255)];
  const a = await at(x0, y0), b = await at(x0 + 1, y0), c = await at(x0, y0 + 1), d = await at(x0 + 1, y0 + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
const DIST = []; for (let d = 60; d <= 12000; d += d < 600 ? 30 : d < 2000 ? 80 : d < 5000 ? 200 : 400) DIST.push(d);
const R = 6371000;
// Horizon angles (degrees, 24 directions from north) at a place, eye 2 m over the ground.
export async function horizonAt(lon, lat) {
  const e0 = (await elev(12, lon, lat)) + 2, kx = 111320 * Math.cos(lat * Math.PI / 180), out = [];
  for (let a = 0; a < 24; a++) {
    const az = a * 15 * Math.PI / 180, dx = Math.sin(az), dy = Math.cos(az); let best = 0;
    for (const d of DIST) {
      const e = await elev(d <= 2000 ? 12 : 10, lon + dx * d / kx, lat + dy * d / 111320);
      const ang = Math.atan2(e - e0 - 0.87 * d * d / (2 * R), d) * 180 / Math.PI; if (ang > best) best = ang;
    }
    out.push(Math.round(Math.min(60, best)));
  }
  return out;
}
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 111.32);
export async function routeHorizons(routes, log = console.log) {
  let n = 0;
  for (const r of routes) {
    if (r.kind !== 'down') continue;
    const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]);
    // 40% of the way down the line.
    let L = 0; for (let i = 1; i < P.length; i++) L += km(P[i - 1], P[i]);
    let want = L * 0.4, pt = P[0];
    for (let i = 1; i < P.length; i++) { const d = km(P[i - 1], P[i]); if (want <= d) { const u = d ? want / d : 0; pt = [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u]; break; } want -= d; pt = P[i]; }
    try { r.hz = await horizonAt(pt[0], pt[1]); if (++n % 50 === 0) log(`  horizons: ${n} descents`); }
    catch (e) { log(`  ${r.name}: no horizon (${e.message})`); }
  }
  log(`horizons: ${n} descents`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const f = join(dirname(fileURLToPath(import.meta.url)), 'routes.js'), s = readFileSync(f, 'utf8');
  const a = s.indexOf('window.ROUTES=') + 14, b = s.indexOf(';\nwindow.ROUTE_LABELS');
  const Rt = JSON.parse(s.slice(a, b));
  await routeHorizons(Rt);
  writeFileSync(f, s.slice(0, a) + JSON.stringify(Rt) + s.slice(b));
  const d = Rt.filter((r) => r.hz), south = d.map((r) => Math.max(r.hz[10], r.hz[11], r.hz[12], r.hz[13], r.hz[14]));
  console.log(`routes.js updated: ${d.length} horizons; skyline to the south (150-210°) median ${south.sort((x, y) => x - y)[south.length >> 1]}°, ${south.filter((x) => x >= 20).length} runs with it 20°+ (no winter sun at all)`);
}
