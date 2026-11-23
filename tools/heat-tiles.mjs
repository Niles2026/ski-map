// The heatmap tiles the skin-track tracer needs (zoom 13, 512 px: ~6 m a pixel here): along each descent with a
// trailhead, the run itself (±400 m) and a 1.5 km-wide corridor from its trailhead to its top. Writes heat-tiles.json
// (repo root, git-ignored) for tools/heat-receiver.mjs.
//   node tools/heat-tiles.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), window = {};
new Function('window', readFileSync(join(root, 'routes.js'), 'utf8'))(window);
const Z = 13, n = 2 ** Z, D2R = Math.PI / 180;
const tx = (lon) => (lon + 180) / 360 * n, ty = (lat) => { const s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n; };
const set = new Set();
const cover = (lat, lon, rM) => { // tiles within rM of a point
  const dLat = rM / 110540, dLon = rM / (111320 * Math.cos(lat * D2R));
  for (let x = Math.floor(tx(lon - dLon)); x <= Math.floor(tx(lon + dLon)); x++) for (let y = Math.floor(ty(lat + dLat)); y <= Math.floor(ty(lat - dLat)); y++) set.add(`${x},${y}`);
};
let runs = 0;
for (const r of window.ROUTES) {
  if (r.kind !== 'down' || r.acc == null) continue; const a = window.ROUTE_ACCESS[r.acc]; if (!a) continue; runs++;
  for (let i = 0; i < r.pts.length; i += 2) cover(r.pts[i + 1], r.pts[i], 400);
  const [lon1, lat1] = [r.pts[0], r.pts[1]], lat0 = a[1], lon0 = a[2];
  const km = Math.hypot((lon1 - lon0) * 111.32 * Math.cos(lat0 * D2R), (lat1 - lat0) * 110.54), steps = Math.max(1, Math.ceil(km / 0.5));
  if (km > 25) continue; // (a long road approach: the road, not a skin track)
  for (let k = 0; k <= steps; k++) cover(lat0 + (lat1 - lat0) * k / steps, lon0 + (lon1 - lon0) * k / steps, 750);
}
const tiles = [...set].map((s) => s.split(',').map(Number));
writeFileSync(join(root, 'heat-tiles.json'), JSON.stringify({ z: Z, tiles }));
console.log(`${runs} runs, ${tiles.length} tiles at z${Z}`);
