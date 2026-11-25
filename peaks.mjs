// Bakes Washington's named peaks for the ski map: node wallpaper/ski/peaks.mjs
// Every named OpenStreetMap peak with an elevation, ranked by isolation (km to the nearest higher peak), which picks
// out the dominant summits at each zoom (OSM rarely tags prominence). Writes wallpaper/ski/peaks.js.
// Peak data © OpenStreetMap contributors (ODbL).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), FT = 0.3048;
// Volcanoes too: OSM tags Baker, Glacier Peak, Adams and St Helens natural=volcano, not peak.
const q = '[out:json][timeout:120];node["natural"~"^(peak|volcano)$"]["name"]["ele"](45.5,-124.9,49.05,-116.9);out;';
let els;
for (let i = 0; !els; i++) { // Overpass is often busy: retry
  try {
    const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ski-map (personal)' }, signal: AbortSignal.timeout(180000) });
    const t = await r.text(); if (!t.startsWith('{')) throw new Error(t.slice(0, 60).replace(/\s+/g, ' '));
    els = JSON.parse(t).elements;
  } catch (e) { if (i >= 6) throw e; console.log(`Overpass: ${e.message}; retrying`); await new Promise((r) => setTimeout(r, 15000 * (i + 1))); }
}
// Elevations should be metres, but some are tagged in feet ("6401 ft", or bare numbers no peak here reaches in metres).
const metres = (s) => { s = String(s); const v = parseFloat(s.replace(/,(?=\d{3}\b)/g, '').replace(',', '.')); return /ft|feet|'/i.test(s) || v > 4400 ? v * FT : v; };
const P = els.map((e) => ({ n: e.tags.name, lat: e.lat, lon: e.lon, ele: metres(e.tags.ele), v: e.tags.natural === 'volcano' }))
  .filter((p) => Number.isFinite(p.ele) && p.ele > 300 && p.ele < 4395 && p.lat < 49.002 && p.lat > 45.54); // nothing here tops Rainier (4,392 m)
// Peaks skiers name that OSM doesn't (no USGS name), always kept: Blue Lake Peak (Beckey's name; also "Wamihaspi",
// and John Roper's "Cornice Peak"), the 7,800 ft summit by White Whale and the Early Winters Spires (SummitPost).
const EXTRA = [{ n: 'Blue Lake Peak', lat: 48.50665, lon: -120.65718, ele: 7800 * FT, keep: true }];
for (const x of EXTRA) if (!P.some((p) => p.n === x.n)) P.push(x);
const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.32, (a.lon - b.lon) * 111.32 * Math.cos(a.lat * Math.PI / 180));
for (const p of P) { let iso = 400; for (const o of P) if (o.ele > p.ele) { const d = km(p, o); if (d < iso) iso = d; } p.iso = p.keep ? Math.max(iso, 1.5) : iso; } // (a kept peak shows from zoom ~13, as the least isolated do: Blue Lake Peak is 0.6 km from the Spires, 8 ft higher)
// The same summit twice (e.g. "Mount Rainier" the volcano and "Columbia Crest" its top): keep the volcano's name,
// otherwise the more isolated.
const better = (o, p) => (o.v !== p.v ? o.v : o.iso !== p.iso ? o.iso > p.iso : o.n < p.n);
for (const p of P) for (const o of P) if (o !== p && !o.dup && !p.dup && km(p, o) < 1 && Math.abs(p.ele - o.ele) < 40 && better(o, p)) { p.dup = true; o.iso = Math.max(o.iso, p.iso); }
const peaks = P.filter((p) => (p.iso >= 1.5 || p.keep) && !p.dup).sort((a, b) => b.iso - a.iso).map((p) => [p.n, +p.lat.toFixed(5), +p.lon.toFixed(5), Math.round(p.ele / FT), +p.iso.toFixed(1)]);
writeFileSync(join(here, 'peaks.js'), `// Named peaks in Washington, by isolation (km). © OpenStreetMap contributors (ODbL). Made by peaks.mjs.\nwindow.PEAKS=${JSON.stringify(peaks)};\n`);
console.log(`${P.length} named peaks, ${peaks.length} kept (isolation ≥ 1.5 km); top: ${peaks.slice(0, 12).map((p) => p[0]).join(', ')}`);
