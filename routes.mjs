// Bakes ski routes for the ski wallpaper: node wallpaper/ski/routes.mjs
//  - Climber Kyle's Washington high routes & traverses map (public CalTopo map RBFB; the light-blue lines are the
//    ski traverses, plus the Rainier ski circumnavigation),
//  - any .gpx / .kml files in Documents\Ski routes (e.g. routes exported from onX Backcountry).
// Writes wallpaper/ski/routes.js (window.ROUTES = [{ name, src, pts: [lon, lat, lon, lat, ...] }]).
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, extname, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BOX = { w: -125.0, e: -116.4, s: 45.0, n: 49.3 }; // Washington (and a little around it)
const routes = [];

// Douglas–Peucker in metres (~12 m tolerance): keeps the shape, drops GPS jitter.
function simplify(pts, tol = 12) {
  const k = Math.cos(47 * Math.PI / 180) * 111320, m = 111320;
  const xy = pts.map(([lon, lat]) => [lon * k, lat * m]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let best = -1, bi = -1;
    const [ax, ay] = xy[a], [bx, by] = xy[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((xy[i][0] - ax) * dy - (xy[i][1] - ay) * dx) / L; if (d > best) { best = d; bi = i; } }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function add(name, src, pts, info = '') {
  pts = pts.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
  if (pts.length < 2 || !pts.some(([lon, lat]) => lon > BOX.w && lon < BOX.e && lat > BOX.s && lat < BOX.n)) return;
  routes.push({ name: name.trim(), src, ...(info ? { info } : {}), pts: simplify(pts).flatMap(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)]) });
}
// Plain text from a CalTopo/GeoJSON description (it may hold <br> and other HTML).
const plain = (s) => String(s ?? '').replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/(\s*·\s*)+/g, ' · ').replace(/^\s*·\s*|\s*·\s*$/g, '').trim();

// 1. Climber Kyle's map.
const r = await fetch('https://caltopo.com/api/v1/map/RBFB/since/0', { headers: { 'user-agent': 'Mozilla/5.0' } });
if (!r.ok) throw new Error(`CalTopo ${r.status}`);
for (const f of (await r.json()).result.state.features) {
  const p = f.properties ?? {};
  if (f.geometry?.type !== 'LineString') continue;
  if (p.stroke === '#009AFF' || /ski/i.test(p.title ?? '')) add(p.title ?? 'Route', 'CLIMBER KYLE', f.geometry.coordinates);
}
console.log(`Climber Kyle: ${routes.length} ski routes in range`);

// 2. Your own exports.
const mine = join(homedir(), 'Documents', 'Ski routes');
if (existsSync(mine)) {
  for (const f of readdirSync(mine)) {
    const ext = extname(f).toLowerCase(); if (!['.gpx', '.kml', '.json', '.geojson'].includes(ext)) continue;
    const x = readFileSync(join(mine, f), 'utf8'), before = routes.length;
    const name = (s) => (s.match(/<name>\s*(?:<!\[CDATA\[)?([^<\]]+)/)?.[1] ?? basename(f, ext));
    if (ext === '.json' || ext === '.geojson') {
      // GeoJSON (a CalTopo export, say): each line with its title and description; the file's name is the source.
      const src = basename(f, ext).replace(/[_-]+/g, ' ').toUpperCase(), j = JSON.parse(x);
      for (const ft of j.features ?? []) {
        const g = ft.geometry, p = ft.properties ?? {};
        const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
        for (const l of lines) add(p.title ?? p.name ?? 'Route', src, l, plain(p.description));
      }
    } else if (ext === '.gpx') {
      for (const tr of x.match(/<(trk|rte)\b[\s\S]*?<\/\1>/g) ?? [])
        add(name(tr), 'ONX', [...tr.matchAll(/<(?:trkpt|rtept)\b[^>]*?lat="([-\d.]+)"[^>]*?lon="([-\d.]+)"|<(?:trkpt|rtept)\b[^>]*?lon="([-\d.]+)"[^>]*?lat="([-\d.]+)"/g)]
          .map((m) => (m[1] ? [+m[2], +m[1]] : [+m[3], +m[4]])));
    } else {
      for (const pm of x.match(/<Placemark\b[\s\S]*?<\/Placemark>/g) ?? [])
        for (const c of pm.match(/<LineString>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g) ?? [])
          add(name(pm), 'ONX', c.replace(/[\s\S]*<coordinates>|<\/coordinates>[\s\S]*/g, '').trim().split(/\s+/).map((t) => t.split(',').map(Number)));
    }
    console.log(`${f}: ${routes.length - before} routes`);
  }
} else console.log(`(no ${mine} folder: put onX GPX/KML exports there to add them)`);

writeFileSync(join(here, 'routes.js'), `window.ROUTES=${JSON.stringify(routes)};\n`);
console.log(`routes.js: ${routes.length} routes, ${routes.reduce((s, r) => s + r.pts.length / 2, 0)} points`);
