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
import { routeFacts } from './routefacts.mjs';
import { routeHorizons } from './horizon.mjs';
import { accessWinter } from './closures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BOX = { w: -125.0, e: -116.4, s: 45.0, n: 49.3 }; // Washington (and a little around it)
const routes = [], labels = [], accessPts = []; // accessPts: named parking/trailheads/lodges from the route files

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
const UPHILL = /uphill|\bclimb|boot ?pack|skin|approach|hike|\broad\b|\brd\b|access|bivy|climbing/i;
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
    if (g.type === 'Point') {
      if (name && /trail ?head|\bth\b|parking|sno-?park|lodge|nordic center|\blot\b/i.test(name)) accessPts.push([name, g.coordinates[1], g.coordinates[0]]);
      if (name && !NOT_A_LABEL.test(name)) labels.push([name, +g.coordinates[1].toFixed(5), +g.coordinates[0].toFixed(5)]);
      continue;
    }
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
      cands.push({ name, src, l, info }); // sorted into descents, approaches and traverses once every file is in
    }
  }
}
// Lines from the route files, sorted once all are read (an approach is judged by the descents around it):
//  - mountaineering routes (noted as climbing routes; buttresses, chimneys, arêtes, N/E/S/W ridges): climbs;
//  - flat lines (on average under ~5° along their length), and loops: traverses / tours;
//  - lines named or noted as uphill (approach, skin track, boot pack...) that lead to a descent (an end within
//    300 m of one): approaches;
//  - everything else is a run, however long (Fuhrer Finger from Paradise is a 9,000 ft run), oriented downhill.
const cands = [];
async function profile(l) { // elevations every ~150 m (at most 60), and the line's mean steepness (rise over run)
  const len = lengthKm(l), n = Math.max(2, Math.min(60, Math.ceil(len / 0.15) + 1)), z = [];
  const cum = [0]; for (let i = 1; i < l.length; i++) cum.push(cum[i - 1] + km(l[i - 1], l[i]));
  for (let s = 0, i = 1; s < n; s++) {
    const d = len * s / (n - 1); while (i < l.length - 1 && cum[i] < d) i++;
    const u = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    z.push(await elevAt(l[i - 1][0] + (l[i][0] - l[i - 1][0]) * u, l[i - 1][1] + (l[i][1] - l[i - 1][1]) * u));
  }
  let up = 0; for (let s = 1; s < n; s++) up += Math.abs(z[s] - z[s - 1]);
  // Its biggest climb, run downhill (from the higher end): the most it rises above its lowest point so far.
  const zd = z[0] >= z[n - 1] ? z : [...z].reverse(); let low = zd[0], lowAt = 0, climbBack = 0, cutAt = n - 1;
  zd.forEach((h, s) => { if (h < low) { low = h; lowAt = s; } if (h - low > climbBack) { climbBack = h - low; cutAt = lowAt; } });
  // (cutFrac: where, downhill, the biggest climb starts: its low point, as a share of the length)
  return { grade: up / Math.max(1, len * 1000), z0: z[0], z1: z[n - 1], climbBack, drop: Math.max(...z) - Math.min(...z), cutFrac: cutAt / (n - 1), cutDrop: zd[0] - zd[cutAt] };
}
async function classify() {
  const climb = (c) => /climbing/i.test(c.info) || /buttress|chimney|ar[eê]te|\b[nsew]{1,2} ridge\b/i.test(c.name);
  const uphill = (c) => UPHILL.test(c.name) || /uphill|skin ?track|boot ?pack|approach/i.test(c.info);
  for (const c of cands) { try { c.p = await profile(c.l); } catch { c.p = null; } }
  // A circuit (circumnavigation, loop, named traverse): a tour, not a run.
  const loop = (c) => (lengthKm(c.l) > 2 && km(c.l[0], c.l[c.l.length - 1]) < 0.5) || /circum ?nav|\bloop\b|traverse|haute route|loppet/i.test(c.name);
  // Down and then back up (climbing ≥ 150 m, ~500 ft, and at least a quarter of its drop, after its low point):
  // a traverse, not a run.
  // A named descent (couloir, face, glacier...) drawn with its climb out: cut at its low point, and the descent is
  // the run (named traverses, tours and "X to Y" trips stay traverses).
  const downUp = (c) => c.p && c.p.climbBack >= Math.max(150, 0.25 * c.p.drop);
  const feature = (c) => /couloir|\bface\b|glacier|chute|gully|bowl|finger|headwall|cirque/i.test(c.name) && !/traverse|tour|circum|haute|loppet|\bto\b/i.test(c.name);
  let trimmed = [];
  for (const c of cands) {
    if (!climb(c) && downUp(c) && feature(c) && c.p.cutDrop >= 150 && c.p.cutFrac > 0.15) {
      if (c.p.z0 < c.p.z1) c.l.reverse(); // downhill first
      const L = lengthKm(c.l), keep = [c.l[0]]; let d = 0;
      for (let i = 1; i < c.l.length; i++) { d += km(c.l[i - 1], c.l[i]); keep.push(c.l[i]); if (d >= L * c.p.cutFrac) break; }
      trimmed.push(`${c.name} (${Math.round(c.p.cutDrop / 0.3048)} ft down; ${Math.round(c.p.climbBack / 0.3048)} ft climb out dropped)`);
      c.l = keep; c.p = { ...c.p, z0: 1, z1: 0, climbBack: 0, grade: 1 }; // (now a plain descent)
    }
  }
  for (const c of cands) c.kind = climb(c) ? 'up' : (c.p && c.p.grade < 0.085) || loop(c) || downUp(c) ? 'tour' : uphill(c) ? '?' : 'down';
  const du = cands.filter((c) => downUp(c) && !climb(c));
  console.log(`trimmed to their descent: ${trimmed.length}\n${trimmed.map((x) => `  ${x}`).join('\n')}`);
  console.log(`down-then-up -> traverse: ${du.length}\n${du.map((c) => `  ${c.name} (climbs back ${Math.round(c.p.climbBack / 0.3048)} ft of a ${Math.round(c.p.drop / 0.3048)} ft drop)`).join('\n')}`);
  const runs = cands.filter((c) => c.kind === 'down').map((c) => c.l).concat(routes.filter((r) => r.kind === 'down').map((r) => { const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]); return P; }));
  const feeds = (l) => [l[0], l[l.length - 1]].some((e) => runs.some((R) => R !== l && R.some((q) => km(e, q) < 0.3)));
  let n = { down: 0, up: 0, tour: 0, approachesAsRuns: 0 };
  for (const c of cands) {
    // Not leading to a run: a longer run, except a road (access, not skiing).
    if (c.kind === '?') { c.kind = feeds(c.l) ? 'up' : /\broad\b|\brd\b/i.test(c.name) ? 'tour' : 'down'; if (c.kind === 'down') n.approachesAsRuns++; }
    if (c.kind === 'down' && c.p && c.p.z0 < c.p.z1) c.l.reverse(); // runs go downhill
    n[c.kind]++;
    add(c.name, c.src, c.l, c.info, c.kind);
  }
  console.log(`route files: ${JSON.stringify(n)}`);
}
// The same route in two files (same name, middles within 1 km): keep the one with more to say.
function dedupe() {
  const key = (r) => r.name.toLowerCase().replace(/\bmt\.?\s/g, 'mount ').replace(/[^a-z0-9]+/g, ' ').trim();
  const mid = (r) => [r.pts[(r.pts.length >> 2) * 2], r.pts[(r.pts.length >> 2) * 2 + 1]];
  // Or the same line under different names: every point of each within ~150 m of the other (sampled both ways).
  const pairs = (r) => { const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]); return P; };
  const segDist = (p, a, b) => { // km from p to segment a–b (flat, at 47°N)
    const kx = 111.32 * Math.cos(47 * Math.PI / 180), ky = 111.32, ax = a[0] * kx, ay = a[1] * ky, bx = b[0] * kx, by = b[1] * ky, px = p[0] * kx, py = p[1] * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-12, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  };
  const near = (A, B) => A.every((p) => { let d = 1e9; for (let i = 1; i < B.length; i++) d = Math.min(d, segDist(p, B[i - 1], B[i])); return d < 0.15; });
  const sameLine = (o, r) => o.kind === r.kind && km(mid(o), mid(r)) < 3 && (() => { const A = pairs(o), B = pairs(r); return near(A, B) && near(B, A); })();
  const out = [];
  for (const r of routes) {
    const twin = out.find((o) => (key(o) === key(r) && km(mid(o), mid(r)) < 1) || sameLine(o, r));
    if (!twin) { out.push(r); continue; }
    if ((r.info?.length ?? 0) > (twin.info?.length ?? 0) || (!twin.info && r.pts.length > twin.pts.length)) out[out.indexOf(twin)] = r;
  }
  console.log(`duplicates merged: ${routes.length - out.length}`);
  // An unnamed line ("Unnamed line near ...") that mostly follows a named one (80% of it within 200 m): the same line
  // drawn twice, so it goes. (Named lines side by side stay: neighbouring couloirs can be 150 m apart.)
  const along = (A, B) => A.filter((p) => { let d = 1e9; for (let i = 1; i < B.length; i++) d = Math.min(d, segDist(p, B[i - 1], B[i])); return d < 0.2; }).length / A.length;
  const named = out.filter((r) => !/^Unnamed/i.test(r.name));
  const keep = out.filter((r) => !/^Unnamed/i.test(r.name) || !named.some((o) => o.kind === r.kind && km(mid(o), mid(r)) < 3 && along(pairs(r), pairs(o)) >= 0.8));
  console.log(`unnamed twins of named lines dropped: ${out.length - keep.length}`);
  routes.length = 0; routes.push(...keep);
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
    const x = readFileSync(join(mine, f), 'utf8'), before = routes.length + cands.length;
    const name = (s) => (s.match(/<name>\s*(?:<!\[CDATA\[)?([^<\]]+)/)?.[1] ?? basename(f, ext));
    if (ext === '.json' || ext === '.geojson') {
      // GeoJSON (a CalTopo export, say): each line with its title and description; the file's name is the source.
      await addGeojson(JSON.parse(x), basename(f, ext).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase());
    } else if (ext === '.gpx') {
      for (const tr of x.match(/<(trk|rte)\b[\s\S]*?<\/\1>/g) ?? [])
        cands.push({ name: name(tr), src: 'ONX', info: '', l: [...tr.matchAll(/<(?:trkpt|rtept)\b[^>]*?lat="([-\d.]+)"[^>]*?lon="([-\d.]+)"|<(?:trkpt|rtept)\b[^>]*?lon="([-\d.]+)"[^>]*?lat="([-\d.]+)"/g)]
          .map((m) => (m[1] ? [+m[2], +m[1]] : [+m[3], +m[4]])) });
    } else {
      for (const pm of x.match(/<Placemark\b[\s\S]*?<\/Placemark>/g) ?? [])
        for (const c of pm.match(/<LineString>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g) ?? [])
          cands.push({ name: name(pm), src: 'ONX', info: '', l: c.replace(/[\s\S]*<coordinates>|<\/coordinates>[\s\S]*/g, '').trim().split(/\s+/).map((t) => t.split(',').map(Number)) });
    }
    console.log(`${f}: ${routes.length + cands.length - before} lines`);
  }
} else console.log(`(no ${mine} folder: put onX GPX/KML exports there to add them)`);

await classify();
dedupe();
// ---- Access and Munter facts for each descent (for Today's Best Run): where you'd park, the drive from Seattle, the
// climb to the top and the way out. Parking: the nearest known trailhead/parking/lodge/pass within ~12 km of the run's
// top (the route files' points and the map's trailheads), else the nearest road (which may not be plowed in winter).
const SEATTLE = [-122.3321, 47.6062];
const ACCESS = [], accessKey = new Map();
const accessOf = (name, lon, lat, kind) => { const k = `${lon.toFixed(4)},${lat.toFixed(4)}`; if (!accessKey.has(k)) { accessKey.set(k, ACCESS.length); ACCESS.push({ name, lon, lat, kind }); } return accessKey.get(k); };
let ctxClosures = [];
try {
  const ctxText = readFileSync(join(here, 'context.js'), 'utf8'), ctx = JSON.parse(ctxText.slice(ctxText.indexOf('window.CONTEXT=') + 15).trim().replace(/;\s*$/, ''));
  ctxClosures = ctx.closures ?? [];
  for (const [name, lat, lon] of ctx.passes) accessOf(name, lon, lat, 'trailhead');
} catch (e) { console.log(`(no context.js trailheads: ${e.message})`); }
for (const [name, lat, lon] of accessPts) accessOf(name, lon, lat, 'parking');
// Ski areas' base parking (the passes and route files miss some: Crystal's runs all went to Chinook Pass, closed all
// winter). The map adds these to routes baked before (map.html SKI_BASES).
for (const [name, lat, lon] of [['Crystal Mountain (base area)', 46.9353, -121.4747]]) accessOf(name, lon, lat, 'parking');
const osrmGet = async (path) => { for (let i = 0; ; i++) { try { const r = await (await fetch(`https://router.project-osrm.org/${path}`)).json(); await new Promise((res) => setTimeout(res, 1100)); return r; } catch (e) { if (i >= 3) throw e; await new Promise((res) => setTimeout(res, 3000)); } } };
let n = 0;
for (const r of routes) {
  if (r.kind !== 'down') continue;
  const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]);
  const top = P[0], bot = P[P.length - 1];
  try {
    const zt = await elevAt(...top), zb = await elevAt(...bot), len = lengthKm(P);
    // Parking: nearest known access within 12 km of the top, else the nearest road to the bottom.
    let best = -1, bd = 12;
    ACCESS.forEach((a, i) => { if (a.kind === 'road') return; const d = km(top, [a.lon, a.lat]); if (d < bd) { bd = d; best = i; } });
    if (best < 0) {
      const w = (await osrmGet(`nearest/v1/driving/${bot[0]},${bot[1]}`)).waypoints?.[0];
      if (w) best = accessOf(w.name ? `${w.name} (road; may not be plowed)` : 'Nearest road (may not be plowed)', w.location[0], w.location[1], 'road');
    }
    if (best < 0) continue;
    const a = ACCESS[best]; a.z ??= await elevAt(a.lon, a.lat);
    const app = km([a.lon, a.lat], top) * 1.25, exit = km(bot, [a.lon, a.lat]) * 1.2;
    const dx = km(top, bot) * 1000, slope = Math.atan2(Math.max(0, zt - zb), Math.max(1, len * 1000)) * 180 / Math.PI;
    const aspect = (Math.atan2((bot[0] - top[0]) * Math.cos(top[1] * Math.PI / 180), bot[1] - top[1]) * 180 / Math.PI + 360) % 360;
    // How far the run's top is below the nearest crest (highest ground within ~500 m): wind loads most just below ridges.
    let crest = zt;
    for (let k = 0; k < 16; k++) for (const rr of [0.1, 0.25, 0.5]) { const dx = Math.cos(k * Math.PI / 8) * rr / (111.32 * Math.cos(top[1] * Math.PI / 180)), dy = Math.sin(k * Math.PI / 8) * rr / 111.32; crest = Math.max(crest, await elevAt(top[0] + dx, top[1] + dy)); }
    Object.assign(r, { ridge: Math.round(crest - zt), acc: best, zt: Math.round(zt), zb: Math.round(zb), len: +len.toFixed(2), slope: Math.round(slope), aspect: Math.round(aspect),
      app: +app.toFixed(2), gain: Math.round(Math.max(0, zt - a.z)), exit: +exit.toFixed(2), exitGain: Math.round(Math.max(0, a.z - zb)) });
    void dx; n++;
  } catch (e) { console.log(`  ${r.name}: ${e.message}`); }
}
// Drive from Seattle to each parking place used.
const used = new Set(routes.filter((r) => r.acc != null).map((r) => r.acc));
for (const i of used) {
  const a = ACCESS[i];
  try { const d = await osrmGet(`route/v1/driving/${SEATTLE[0]},${SEATTLE[1]};${a.lon},${a.lat}?overview=false`); const rt = d.routes?.[0]; if (rt) { a.min = Math.round(rt.duration / 60); a.mi = +(rt.distance / 1609.344).toFixed(1); } } catch { /* no drive */ }
  a.z = Math.round(a.z ?? 0);
}
console.log(`access: ${n} descents with parking, ${used.size} parking places (${[...used].filter((i) => ACCESS[i].kind === 'road').length} nearest-road)`);
// Winter: a drive whose route runs over a seasonally closed road (context.js closures) gets the open way round, or the
// gates for a place only reached through the closure (closures.mjs; the map uses it while the road is closed).
try { await accessWinter(ACCESS, used, ctxClosures, SEATTLE); console.log(`winter drives: ${ACCESS.filter((a) => a.w).map((a) => a.name).join(', ') || 'none'}`); } catch (e) { console.log(`(no winter drives: ${e.message})`); }

// Glacier travel: a descent whose line, or the way up to it (parking → top) or out (bottom → parking), crosses a
// glacier (OpenStreetMap natural=glacier) is marked; the map adds an hour to its tour (roping up, probing, the slower
// pace).
try {
  const q = `[out:json][timeout:180];(way["natural"="glacier"](${BOX.s},${BOX.w},${BOX.n},${BOX.e});relation["natural"="glacier"](${BOX.s},${BOX.w},${BOX.n},${BOX.e}););out geom;`;
  let j = null;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter']) {
    try { const r = await fetch(host, { method: 'POST', body: `data=${encodeURIComponent(q)}`, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ski-map-route-bake/1.0 (glacier outlines for ski route planning)' }, signal: AbortSignal.timeout(200000) }); if (r.ok) { j = await r.json(); break; } console.log(`  Overpass ${r.status}`); } catch (e) { console.log(`  Overpass: ${e.message}`); }
    await new Promise((res) => setTimeout(res, 5000));
  }
  if (!j) throw new Error('Overpass unreachable');
  const rings = [];
  for (const el of j.elements ?? []) {
    if (el.type === 'way' && el.geometry) rings.push(el.geometry.map((p) => [p.lon, p.lat]));
    if (el.type === 'relation') for (const m of el.members ?? []) if (m.role !== 'inner' && m.geometry) rings.push(m.geometry.map((p) => [p.lon, p.lat]));
  }
  const G = rings.filter((g) => g.length > 3).map((g) => { const xs = g.map((p) => p[0]), ys = g.map((p) => p[1]); return { g, b: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }; });
  const inRing = ([lon, lat], ring) => { let c = false; for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) { const [xi, yi] = ring[i], [xk, yk] = ring[k]; if ((yi > lat) !== (yk > lat) && lon < (xk - xi) * (lat - yi) / (yk - yi) + xi) c = !c; } return c; };
  const onIce = (p) => G.some(({ g, b }) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && inRing(p, g));
  const along = (a, b) => { const d = km(a, b), n2 = Math.max(1, Math.ceil(d / 0.1)), out = []; for (let k = 0; k <= n2; k++) out.push([a[0] + (b[0] - a[0]) * k / n2, a[1] + (b[1] - a[1]) * k / n2]); return out; };
  let ng = 0;
  for (const r of routes) {
    if (r.kind !== 'down') continue;
    const P = []; for (let i = 0; i < r.pts.length; i += 2) P.push([r.pts[i], r.pts[i + 1]]);
    const a = r.acc != null ? ACCESS[r.acc] : null;
    const line = [...P.flatMap((p, i) => (i ? along(P[i - 1], p) : [p])), ...(a ? [...along([a.lon, a.lat], P[0]), ...along(P[P.length - 1], [a.lon, a.lat])] : [])];
    if (line.filter(onIce).length >= 5) { r.glacier = true; ng++; } // (500 m on ice or more, samples every 100 m: a top that only grazes a glacier's edge - Muir Snowfield at Camp Muir - isn't glacier travel)
  }
  console.log(`glaciers: ${G.length} outlines; ${ng} descents involve glacier travel`);
} catch (e) { console.log(`(no glacier check: ${e.message})`); }

// Storm-day facts: tree cover, the flattest and steepest stretches (routefacts.mjs).
await routeFacts(routes);
// Horizons: the skyline around each descent, for terrain shading (horizon.mjs).
await routeHorizons(routes);

const lbl = [...new Map(labels.map((l) => [l[0].toLowerCase(), l])).values()];
writeFileSync(join(here, 'routes.js'), `window.ROUTES=${JSON.stringify(routes)};\nwindow.ROUTE_LABELS=${JSON.stringify(lbl)};\nwindow.ROUTE_ACCESS=${JSON.stringify(ACCESS.map((a) => [a.name, +a.lat.toFixed(5), +a.lon.toFixed(5), a.z ?? null, a.min ?? null, a.mi ?? null, a.kind, a.w ?? null]))};\n`);
const kinds = {}; for (const r of routes) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
console.log(`kinds: ${JSON.stringify(kinds)}, labels: ${lbl.length}`);
console.log(`routes.js: ${routes.length} routes, ${routes.reduce((s, r) => s + r.pts.length / 2, 0)} points`);
