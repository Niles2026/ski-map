// Bakes town names for the ski map: node wallpaper/ski/towns.mjs
// Cities, towns and villages in Washington (and just around it) from OpenStreetMap (one Overpass request).
// Writes wallpaper/ski/towns.js: window.TOWNS = [[name, lat, lon, rank, population], ...], rank 0 city, 1 town, 2 village, 3 hamlet,
// biggest first (the map shows cities zoomed out, towns from ~zoom 8, villages and hamlets close in).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const q = '[out:json][timeout:120];(node["place"~"^(city|town|village|hamlet)$"]["name"](45.5,-124.9,49.1,-116.8););out tags center;';
let j = null;
for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
  try {
    const r = await fetch(host, { method: 'POST', body: `data=${encodeURIComponent(q)}`, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ski-map-town-bake/1.0 (town names for a ski map)' }, signal: AbortSignal.timeout(150000) });
    if (r.ok) { j = await r.json(); break; } console.log(`Overpass ${r.status}`);
  } catch (e) { console.log(`Overpass: ${e.message}`); }
}
if (!j) throw new Error('Overpass unreachable');
const RANK = { city: 0, town: 1, village: 2, hamlet: 3 };
const T = j.elements.map((e) => [e.tags.name, +e.lat.toFixed(4), +e.lon.toFixed(4), RANK[e.tags.place], +(e.tags.population || 0)])
  .filter((t) => t[3] != null)
  .sort((a, b) => a[3] - b[3] || b[4] - a[4]);
writeFileSync(join(here, 'towns.js'), `window.TOWNS=${JSON.stringify(T)};\n`);
console.log(`towns.js: ${T.length} places (${T.filter((t) => t[3] === 0).length} cities, ${T.filter((t) => t[3] === 1).length} towns, ${T.filter((t) => t[3] === 2).length} villages)`);

