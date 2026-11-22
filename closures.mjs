// Winter road closures: the usual seasonal closures (WSDOT; the exact dates vary with the snow), and the drive around
// them. context.mjs bakes each closure's gates, closed road and the drive to each gate and pass; routes.mjs the drive to
// each parking place. A drive whose fastest route runs along a closed road gets a winter drive: the fastest route that
// avoids every closed road (OSRM's alternatives, and the routes through the closure's 'around' points), or, when
// nothing open reaches it, the miles from each gate (the place is beyond the closure, reached on skis).
// On its own, node closures.mjs redoes the winter drives in context.js and routes.js without a full re-bake
// (an OSRM table to find the drives that cross a closure, then a few routes for those).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// gates and around points: [state route, milepost, name] (WSDOT's linear referencing); closed: [route, from, to].
// around: open roads past the closure, tried as a via point for any drive whose fastest route crosses it.
export const CLOSURES = [
  { id: 'chinook', name: 'SR 410 Chinook Pass & SR 123 Cayuse Pass', season: ['11-25', '05-25'], spots: ['Chinook Pass', 'Cayuse Pass'],
    gates: [['410', 57, 'SR 410 gate near Crystal Mountain Blvd'], ['410', 88, 'SR 410 gate at Morse Creek'], ['123', 2.5, 'SR 123 gate near Ohanapecosh']],
    closed: [['410', 57, 88], ['123', 2.5, 16.3]],
    around: [['012', 110, 'US 12 (Morton)'], ['082', 15, 'I-90, I-82 (Yakima)']] },
  { id: 'ncascades', name: 'SR 20 North Cascades Highway', season: ['11-25', '05-01'], spots: ['Rainy Pass', 'Washington Pass'],
    gates: [['020', 134, 'SR 20 gate near Ross Dam trailhead'], ['020', 171, 'SR 20 gate at Silver Star (Mazama)']], closed: [['020', 134, 171]],
    around: [['002', 50, 'US 2 (Stevens Pass)']] },
  { id: 'artist', name: 'SR 542 to Artist Point', season: ['11-01', '07-15'], spots: ['Artist Point'],
    gates: [['542', 55, 'SR 542 at Heather Meadows (the road ends here in winter)']], closed: [['542', 55, 57.2]], around: [] },
];

const r5 = (v) => Math.round(v * 1e4) / 1e4;
const KX = 111.32 * Math.cos(47 * Math.PI / 180), KY = 111.32; // km per degree, flat at 47°N
const km = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const pairs = (flat) => { const P = []; for (let i = 0; i < flat.length; i += 2) P.push([flat[i], flat[i + 1]]); return P; };
const segKm = (p, a, b) => {
  const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, px = p[0] * KX - ax, py = p[1] * KY - ay;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1e-12)));
  return Math.hypot(px - t * dx, py - t * dy);
};
const polyKm = (p, P) => { let d = 1e9; for (let i = 1; i < P.length; i++) d = Math.min(d, segKm(p, P[i - 1], P[i])); return d; };
// Douglas–Peucker (tolerance in metres) on [lon, lat] points.
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const xy = pts.map(([x, y]) => [x * KX * 1000, y * KY * 1000]), keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let best = -1, bi = -1;
    const [ax, ay] = xy[a], [bx, by] = xy[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((xy[i][0] - ax) * dy - (xy[i][1] - ay) * dx) / L; if (d > best) { best = d; bi = i; } }
    if (best > tol) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// WSDOT's linear referencing service: [route, milepost] -> [lon, lat] (null where the milepost is off the route).
export async function elc(locs) {
  const u = 'https://data.wsdot.wa.gov/arcgis/rest/services/Shared/ElcRestSOE/MapServer/exts/ElcRestSoe/Find%20Route%20Locations?locations='
    + encodeURIComponent(JSON.stringify(locs.map(([Route, Srmp]) => ({ Route, Srmp })))) + `&referenceDate=${new Date().toLocaleDateString('en-US')}&outSR=4326&f=json`;
  return (await (await fetch(u)).json()).map((r) => (r.RouteGeometry ? [r5(r.RouteGeometry.x), r5(r.RouteGeometry.y)] : null));
}

// OSRM's public demo server asks for at most ~1 request a second; the same request twice in a run is answered once.
const osrmMemo = new Map();
let osrmLast = 0;
export async function osrmGet(path) {
  if (osrmMemo.has(path)) return osrmMemo.get(path);
  for (let i = 0; ; i++) {
    await new Promise((res) => setTimeout(res, Math.max(0, osrmLast + 1100 - Date.now())));
    osrmLast = Date.now();
    try { const j = await (await fetch(`https://router.project-osrm.org/${path}`)).json(); osrmMemo.set(path, j); return j; } catch (e) { if (i >= 3) throw e; await new Promise((res) => setTimeout(res, 3000)); }
  }
}

// How far (km) a path runs along a closure's closed road (within ~120 m of it). A drive that only touches it (one to a
// gate, or across it at a junction) scores ~0.
function alongKm(path, c) {
  const polys = c.closed.map(pairs), xs = polys.flat().map((p) => p[0]), ys = polys.flat().map((p) => p[1]);
  const box = [Math.min(...xs) - 0.01, Math.min(...ys) - 0.01, Math.max(...xs) + 0.01, Math.max(...ys) + 0.01];
  let o = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], L = km(a, b); if (!L) continue;
    if (Math.max(a[0], b[0]) < box[0] || Math.min(a[0], b[0]) > box[2] || Math.max(a[1], b[1]) < box[1] || Math.min(a[1], b[1]) > box[3]) continue;
    const n = Math.ceil(L / 0.1);
    for (let k = 0; k < n; k++) { const t = (k + 0.5) / n, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; if (polys.some((P) => polyKm(p, P) < 0.12)) o += L / n; }
  }
  return o;
}
const crossed = (path, closures) => closures.filter((c) => alongKm(path, c) >= 0.5).map((c) => c.id);

// The winter drive from origin [lon, lat] to each place [lon, lat], given the baked closures (context.js: gates with
// lon/lat, closed as flat [lon, lat, ...] lines). For each place: null (its fastest drive crosses no closure), or
//   { c: [closure ids crossed], min, mi, via, pts }   the fastest drive on open roads (pts: flat, ~30 m), or
//   { c: [ids], beyond: id, fromGate: [mi from each of that closure's gates] }   reached only through the closure.
export async function winterDrives(origin, places, closures, log = console.log) {
  const out = places.map(() => null);
  if (!places.length || !closures.length) return out;
  // 1. Which drives pass through a closure: points along each closed road (every ~3 km, not within 1 km of its ends,
  //    where the gates are), and an OSRM table: a drive whose time equals origin -> point -> place goes that way.
  const samples = [];
  for (const c of closures) for (const seg of c.closed) {
    const P = pairs(seg), cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + km(P[i - 1], P[i]));
    const L = cum[cum.length - 1], n = Math.max(1, Math.floor((L - 2) / 3));
    for (let s = 0; s < n; s++) {
      const d = L > 2 ? 1 + (L - 2) * (s + 0.5) / n : L / 2; let i = 1; while (i < P.length - 1 && cum[i] < d) i++;
      const u = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
      samples.push([P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u]);
    }
  }
  const through = new Set(), CH = 80;
  for (let k0 = 0; k0 < places.length; k0 += CH) {
    const chunk = places.slice(k0, k0 + CH), coords = [origin, ...samples, ...chunk];
    const src = coords.slice(0, samples.length + 1).map((_, i) => i).join(';');
    const t = await osrmGet(`table/v1/driving/${coords.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(';')}?sources=${src}&annotations=duration`);
    if (t.code !== 'Ok') throw new Error(`OSRM table ${t.code}`);
    const D = t.durations;
    chunk.forEach((_, j) => {
      const d = samples.length + 1 + j, direct = D[0][d]; if (direct == null) return;
      if (samples.some((_, x) => D[0][x + 1] != null && D[x + 1][d] != null && D[0][x + 1] + D[x + 1][d] <= direct + 90)) through.add(k0 + j);
    });
  }
  // 2. Those drives, routed: confirmed by their line, then the fastest way round on open roads, or beyond.
  const ll = (p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  const route = async (pts) => { const j = await osrmGet(`route/v1/driving/${pts.map(ll).join(';')}?overview=full&geometries=geojson&alternatives=${pts.length === 2 ? 3 : 'false'}&steps=true`); return j.code === 'Ok' ? j.routes : []; };
  const named = (rt) => rt.legs.map((l) => l.summary).filter(Boolean).join(', ');
  let aroundAt = null;
  for (const k of through) {
    const to = places[k], [main, ...alts] = await route([origin, to]); if (!main) continue;
    const ids = crossed(main.geometry.coordinates, closures); if (!ids.length) continue; // (a false lead from the table)
    const cs = closures.filter((c) => ids.includes(c.id));
    const onRoad = cs.find((c) => c.closed.some((s) => polyKm(to, pairs(s)) < 0.15) && c.gates.every((g) => km(to, [g.lon, g.lat]) > 0.5));
    let best = null;
    if (!onRoad) {
      const cands = alts.map((rt) => ({ rt, via: named(rt) || 'another road' }));
      aroundAt ??= new Map();
      for (const c of cs) for (const [rte, mp, name] of CLOSURES.find((x) => x.id === c.id)?.around ?? []) {
        const key = `${rte}@${mp}`; if (!aroundAt.has(key)) aroundAt.set(key, (await elc([[rte, mp]]))[0]);
        const at = aroundAt.get(key); if (!at) continue;
        const [rt] = await route([origin, at, to]); if (rt) cands.push({ rt, via: name });
      }
      for (const x of cands) if (!crossed(x.rt.geometry.coordinates, closures).length && (!best || x.rt.duration < best.rt.duration)) best = x;
    }
    if (best) {
      out[k] = { c: ids, min: Math.round(best.rt.duration / 60), mi: +(best.rt.distance / 1609.344).toFixed(1), via: best.via, pts: simplify(best.rt.geometry.coordinates, 30).flatMap(([x, y]) => [r5(x), r5(y)]) };
      log(`  winter drive to ${to[1].toFixed(4)},${to[0].toFixed(4)}: ${Math.round(main.duration / 60)} min over ${ids.join('/')} -> ${out[k].min} min, ${out[k].mi} mi via ${best.via}`);
      continue;
    }
    // Beyond the closure: the miles from each gate (OSRM routes over the closed road, which is what's skied).
    const c = onRoad ?? cs[0], coords = [...c.gates.map((g) => [g.lon, g.lat]), to];
    const t = await osrmGet(`table/v1/driving/${coords.map(ll).join(';')}?sources=${c.gates.map((_, i) => i).join(';')}&destinations=${c.gates.length}&annotations=distance`);
    if (t.code !== 'Ok') continue;
    out[k] = { c: ids, beyond: c.id, fromGate: t.distances.map((r) => +((r[0] ?? 1e9) / 1609.344).toFixed(1)) };
    log(`  ${to[1].toFixed(4)},${to[0].toFixed(4)} is beyond ${c.id}: ${out[k].fromGate.join('/')} mi from its gates`);
  }
  return out;
}

// The winter drives in context.js: the gates (a gate's drive must not cross a closed road itself), and each pass or
// trailhead whose drive crosses a closure (a pass beyond one joins its spots, reached from the gates).
export async function contextWinter(ctx, origin) {
  const closures = ctx.closures ?? [], spotNames = new Set(closures.flatMap((c) => c.spots.map((s) => s.name)));
  const passes = ctx.passes.filter(([name]) => !spotNames.has(name)), gates = closures.flatMap((c) => c.gates);
  const w = await winterDrives(origin, [...passes.map(([, lat, lon]) => [lon, lat]), ...gates.map((g) => [g.lon, g.lat])], closures);
  ctx.winter = {};
  passes.forEach(([name], i) => {
    const x = w[i]; if (!x) return;
    if (x.beyond) closures.find((c) => c.id === x.beyond).spots.push({ name, fromGate: x.fromGate });
    else ctx.winter[name] = x;
  });
  gates.forEach((g, i) => { const x = w[passes.length + i]; if (x && !x.beyond) Object.assign(g, { min: x.min, mi: x.mi, pts: x.pts, via: x.via }); });
}

// The winter drive to each parking place the runs use (routes.js ROUTE_ACCESS, field 7): null, { c, min, mi, via }
// (the open way round; parked there as usual) or { c, beyond, fromGate } (parked at the best gate).
export async function accessWinter(access, used, closures, origin) {
  const spotNames = new Set(closures.flatMap((c) => c.spots.map((s) => s.name)));
  const idx = [...used].filter((i) => !(access[i].kind === 'trailhead' && spotNames.has(access[i].name))); // (those go by name)
  const w = await winterDrives(origin, idx.map((i) => [access[i].lon, access[i].lat]), closures);
  for (const a of access) a.w = null;
  idx.forEach((i, k) => { const x = w[k]; if (x) { const { pts, ...rest } = x; void pts; access[i].w = rest; } });
}

// node closures.mjs: redo the winter drives in context.js and routes.js (where present) in place.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = dirname(fileURLToPath(import.meta.url)), SEATTLE = [-122.3321, 47.6062];
  const cPath = join(here, 'context.js'), cText = readFileSync(cPath, 'utf8'), head = cText.slice(0, cText.indexOf('window.CONTEXT='));
  const ctx = JSON.parse(cText.slice(cText.indexOf('window.CONTEXT=') + 15).trim().replace(/;\s*$/, ''));
  // (A closure's gates were baked from the context.mjs table: the drives to them are redone from scratch here.)
  await contextWinter(ctx, SEATTLE);
  writeFileSync(cPath, `${head}window.CONTEXT=${JSON.stringify(ctx)};\n`);
  console.log(`context.js: winter drives for ${Object.keys(ctx.winter).join(', ') || 'no passes'}; gates ${ctx.closures.flatMap((c) => c.gates).map((g) => `${g.name} ${g.min} min`).join(' / ')}`);
  const rPath = join(here, 'routes.js');
  if (existsSync(rPath)) {
    const rText = readFileSync(rPath, 'utf8'), grab = (k) => JSON.parse(rText.match(new RegExp(`window\\.${k}=(.*);\\n`))[1]);
    const ROUTES = grab('ROUTES'), LABELS = grab('ROUTE_LABELS'), RA = grab('ROUTE_ACCESS');
    const access = RA.map((a) => ({ name: a[0], lat: a[1], lon: a[2], kind: a[6] }));
    await accessWinter(access, new Set(ROUTES.filter((r) => r.acc != null).map((r) => r.acc)), ctx.closures, SEATTLE);
    const RA2 = RA.map((a, i) => [...a.slice(0, 7), access[i].w]);
    writeFileSync(rPath, `window.ROUTES=${JSON.stringify(ROUTES)};\nwindow.ROUTE_LABELS=${JSON.stringify(LABELS)};\nwindow.ROUTE_ACCESS=${JSON.stringify(RA2)};\n`);
    console.log(`routes.js: winter drives for ${access.filter((a) => a.w).map((a) => `${a.name} (${a.w.beyond ? `beyond ${a.w.beyond}` : `${a.w.min} min via ${a.w.via}`})`).join('; ') || 'none'}`);
  } else console.log('(no routes.js here)');
}
