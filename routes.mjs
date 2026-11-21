// Bakes ski routes for the ski wallpaper: node wallpaper/ski/routes.mjs
//  - Climber Kyle's Washington high routes & traverses map (public CalTopo map RBFB; the light-blue lines are the
//    ski traverses, plus the Rainier ski circumnavigation),
//  - any .gpx / .kml files in Documents\Ski routes (e.g. routes exported from onX Backcountry).
//  - any .json / .geojson there too (CalTopo exports), cleaned: run polygons become a fall line down their middle;
//    lines are sorted into descents (oriented downhill), skin tracks/climbs, and longer tours; area prefixes
//    ("Baker-") come off; duplicates across files merge; unnamed lines take the nearest named spot's name or go;
//    named points become labels.
// Writes wallpaper/ski/routes.js: window.ROUTES = [{ name, src, kind: 'down'|'up'|'tour', info?, pts: [lon, lat, ...] }],
// window.ROUTE_LABELS = [[name, lat, lon], ...].
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, extname, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fallLine, elevAt } from './dem.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BOX = { w: -125.0, e: -116.4, s: 45.0, n: 49.3 }; // Washington (and a little around it)
const routes = [], labels = [];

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
function add(name, src, pts, info = '', kind = 'tour') {
  pts = pts.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
  if (pts.length < 2 || !pts.some(([lon, lat]) => lon > BOX.w && lon < BOX.e && lat > BOX.s && lat < BOX.n)) return;
  routes.push({ name: name.trim(), src, kind, ...(info ? { info } : {}), pts: simplify(pts).flatMap(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)]) });
}
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 111.32);
const lengthKm = (pts) => pts.slice(1).reduce((s, q, i) => s + km(pts[i], q), 0);
const PREFIX = /^\s*(baker|crystal|stevens|snoqualmie|snoq|alpental|rainier)\s*[-–:]\s*/i;
const UPHILL = /uphill|\bclimb|boot ?pack|skin|approach|hike|\broad\b|access|bivy|climbing/i;
const TOURISH = /miles?\b|\bft climb|\bhrs?\b|\bhours?\b|\bdays?\b/i;
const NOT_A_LABEL = /parking|toilet|study plot/i;
// One GeoJSON file's features, cleaned, into routes and labels.
async function addGeojson(j, src) {
  const F = (j.features ?? []).filter((f) => f.geometry);
  const named = [];
  for (const f of F) {
    const nm = String(f.properties?.title ?? f.properties?.name ?? '').replace(PREFIX, '').trim(), g = f.geometry;
    const at = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[g.coordinates.length >> 1] : g.type === 'Polygon' ? g.coordinates[0][0] : null;
    if (nm && at) named.push([nm, at]);
  }
  const nearestName = (at) => { let best = null, d = 1.5; for (const [nm, q] of named) { const e = km(at, q); if (e < d) { d = e; best = nm; } } return best; };
  for (const f of F) {
    const p = f.properties ?? {}, g = f.geometry, info = plain(p.description);
    let name = String(p.title ?? p.name ?? '').replace(PREFIX, '').trim();
    if (g.type === 'Point') { if (name && !NOT_A_LABEL.test(name)) labels.push([name, +g.coordinates[1].toFixed(5), +g.coordinates[0].toFixed(5)]); continue; }
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') { // a run area: its fall line down the middle
      const ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0];
      try { const line = await fallLine(ring); if (line && line.length > 3) add(name || 'Unnamed run', src, line, info, 'down'); } catch (e) { console.log(`  ${name}: no fall line (${e.message})`); }
      continue;
    }
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (let l of lines) {
      l = l.map((q) => [q[0], q[1]]);
      if (!name) {
        // A named point on (or within ~300 m of) the line is usually its name (a couloir's label at its top).
        let own = null, d = 0.3;
        for (const pf of F) if (pf.geometry.type === 'Point') { const nm = String(pf.properties?.title ?? '').replace(PREFIX, '').trim(); if (!nm) continue; for (const q of l) { const e = km(q, pf.geometry.coordinates); if (e < d) { d = e; own = nm; } } }
        const near = own ? null : nearestName(l[l.length >> 1]);
        if (!own && !near) continue;
        name = own ?? `Unnamed line near ${near}`;
      }
      // Uphill from its name, or notes that say so outright ("7513 ft climb" in a guidebook note is a tour's total).
      const kind = UPHILL.test(name) || /uphill|skin ?track|boot ?pack/i.test(info) ? 'up' : TOURISH.test(info) || lengthKm(l) > 4 ? 'tour' : 'down';
      if (kind === 'down') { try { if ((await elevAt(...l[0])) < (await elevAt(...l[l.length - 1]))) l.reverse(); } catch { /* keep as drawn */ } } // descents run downhill
      add(name, src, l, info, kind);
    }
  }
}
// The same route in two files (same name, middles within 1 km): keep the one with more to say.
function dedupe() {
  const key = (r) => r.name.toLowerCase().replace(/\bmt\.?\s/g, 'mount ').replace(/[^a-z0-9]+/g, ' ').trim();
  const mid = (r) => [r.pts[(r.pts.length >> 2) * 2], r.pts[(r.pts.length >> 2) * 2 + 1]];
  const out = [];
  for (const r of routes) {
    const twin = out.find((o) => key(o) === key(r) && km(mid(o), mid(r)) < 1);
    if (!twin) { out.push(r); continue; }
    if ((r.info?.length ?? 0) > (twin.info?.length ?? 0) || (!twin.info && r.pts.length > twin.pts.length)) out[out.indexOf(twin)] = r;
  }
  console.log(`duplicates merged: ${routes.length - out.length}`);
  routes.length = 0; routes.push(...out);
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
      await addGeojson(JSON.parse(x), basename(f, ext).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase());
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

dedupe();
const lbl = [...new Map(labels.map((l) => [l[0].toLowerCase(), l])).values()];
writeFileSync(join(here, 'routes.js'), `window.ROUTES=${JSON.stringify(routes)};\nwindow.ROUTE_LABELS=${JSON.stringify(lbl)};\n`);
const kinds = {}; for (const r of routes) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
console.log(`kinds: ${JSON.stringify(kinds)}, labels: ${lbl.length}`);
console.log(`routes.js: ${routes.length} routes, ${routes.reduce((s, r) => s + r.pts.length / 2, 0)} points`);
