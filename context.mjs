// Bakes map context for the ski map: node wallpaper/ski/context.mjs
//  - state borders (WA, OR, ID and the Canadian border along WA/ID): US Census outlines via the us-atlas package,
//  - the major winter trailheads and road passes: OpenStreetMap; the drive to each from Seattle: OSRM.
// Writes wallpaper/ski/context.js (window.CONTEXT). Road and pass data © OpenStreetMap contributors (ODbL).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BOX = '45.3,-125.0,49.3,-116.4';
const r5 = (v) => Math.round(v * 1e4) / 1e4;

// Douglas–Peucker (tolerance in metres) on [lon, lat] points.
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const k = Math.cos(47 * Math.PI / 180) * 111320, m = 111320, xy = pts.map(([x, y]) => [x * k, y * m]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let best = -1, bi = -1;
    const [ax, ay] = xy[a], [bx, by] = xy[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((xy[i][0] - ax) * dy - (xy[i][1] - ay) * dx) / L; if (d > best) { best = d; bi = i; } }
    if (best > tol) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// 1. Borders: the arcs of WA (53), OR (41), ID (16) from the us-atlas TopoJSON, each arc once.
const topo = await (await fetch('https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json')).json();
const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
const arcs = topo.arcs.map((a) => { let x = 0, y = 0; return a.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; }); });
const want = new Set(['53', '41', '16']), used = new Set();
for (const g of topo.objects.states.geometries) {
  if (!want.has(g.id)) continue;
  const polys = g.type === 'Polygon' ? [g.arcs] : g.arcs;
  for (const poly of polys) for (const ring of poly) for (const i of ring) used.add(i < 0 ? ~i : i);
}
const borders = [...used].map((i) => arcs[i].filter(([x, y]) => x > -125.5 && x < -116 && y > 45 && y < 49.5)).filter((a) => a.length > 1)
  .map((a) => a.flatMap(([x, y]) => [r5(x), r5(y)]));
// The Canadian border (49°N) along WA and ID isn't a state-to-state arc in us-atlas: add it.
borders.push([-123.32, 49.0, -117.03, 49.0, -116.05, 49.0]);
console.log(`borders: ${borders.length} lines`);

// 2. Highways and passes from OpenStreetMap (Overpass; it's often busy, so retry).
async function overpass(q) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ski-map (personal)' }, signal: AbortSignal.timeout(240000) });
      const t = await r.text(); if (!t.startsWith('{')) throw new Error(t.slice(0, 60).replace(/\s+/g, ' '));
      return JSON.parse(t).elements;
    } catch (e) { if (i >= 6) throw e; console.log(`Overpass: ${e.message}; retrying`); await new Promise((r) => setTimeout(r, 15000 * (i + 1))); }
  }
}
// The major winter trailheads and road passes those roads reach: named OSM passes and trailheads/parking matching a short list.
const SPOTS = ['Snoqualmie Pass', 'Stevens Pass', 'Chinook Pass', 'Cayuse Pass', 'White Pass', 'Washington Pass', 'Rainy Pass',
  'Artist Point', 'Heather Meadows', 'Paradise', 'Alpental', 'Crystal Mountain', 'Hurricane Ridge', 'Johnston Ridge', 'Blewett Pass'];
const spotRe = `^(${SPOTS.join('|')})`;
const spotEls = await overpass(`[out:json][timeout:180];(node["mountain_pass"="yes"]["name"~"${spotRe}"](${BOX});node["highway"="trailhead"]["name"~"${spotRe}"](${BOX});`
  + `nwr["amenity"="parking"]["name"~"${spotRe}"](${BOX});nwr["tourism"="visitor_centre"]["name"~"${spotRe}"](${BOX}););out center tags;`);
const seen = new Map();
for (const e of spotEls) {
  const name = e.tags.name, base = SPOTS.find((s) => name.startsWith(s)), lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  if (!base || lat == null || seen.has(base)) continue; // one per place (the first: passes come first)
  seen.set(base, [base, r5(lat), r5(lon), e.tags.ele ? Math.round(parseFloat(e.tags.ele) / 0.3048) : null, e.tags.mountain_pass ? 1 : 0]);
}
const passes = [...seen.values()];
console.log(`trailheads/passes: ${passes.length} of ${SPOTS.length}: ${passes.map((p) => p[0]).join(', ')}`);

// The drive from Seattle to each of them (OSRM, as the Job Board uses: only coordinates are sent), simplified (~30 m).
const SEATTLE = [-122.3321, 47.6062], routes = [];
for (const [name, lat, lon] of passes) {
  try {
    const r = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${SEATTLE[0]},${SEATTLE[1]};${lon},${lat}?overview=full&geometries=geojson`)).json();
    const g = r.routes?.[0]?.geometry?.coordinates; if (!g) throw new Error(r.code);
    routes.push(simplify(g, 30).flatMap(([x, y]) => [r5(x), r5(y)]));
  } catch (e) { console.log(`route to ${name}: ${e.message}`); }
  await new Promise((r) => setTimeout(r, 1200)); // the demo server asks for at most ~1 request a second
}
console.log(`routes from Seattle: ${routes.length}`);

writeFileSync(join(here, 'context.js'), '// State borders (US Census via us-atlas), major trailheads and passes (© OpenStreetMap contributors, ODbL), drive routes from Seattle (OSRM). Made by context.mjs.\n'
  + `window.CONTEXT=${JSON.stringify({ borders, passes, routes })};\n`);
console.log('context.js written');
