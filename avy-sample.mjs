// Bakes the map's sample avalanche forecast: node wallpaper/ski/avy-sample.mjs [YYYY-MM-DD]
// A real past NWAC day (default 2 March 2026: problems that differ by aspect), one forecast per zone, from
// avalanche.org's public API: danger by elevation band and each avalanche problem's aspects and elevations. The map
// shows it when "Sample avalanche forecast" is on, labelled as a past forecast.
// Writes wallpaper/ski/avy-sample.js: window.AVY_SAMPLE = { date, zones: { [zoneId]: { name, author, danger: {current,
// tomorrow}, problems: [{ name, loc: ['north upper', ...], likelihood, size: [min, max] }], bottom } } }.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const date = process.argv[2] ?? '2026-03-02';
const API = 'https://api.avalanche.org/v2/public';
const day = (n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const list = await (await fetch(`${API}/products?avalanche_center_id=NWAC&date_start=${day(-1)}&date_end=${day(1)}`)).json();
const plain = (s) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ').trim();
const zones = {};
for (const p of list.filter((x) => x.product_type === 'forecast' && x.start_date.startsWith(date)).sort((a, b) => a.published_time.localeCompare(b.published_time))) {
  const f = await (await fetch(`${API}/product/${p.id}`)).json();
  for (const z of f.forecast_zone ?? []) {
    zones[z.id] = { // a later forecast for the same zone (an update) replaces the earlier
      name: z.name, author: f.author,
      danger: { current: f.danger.find((d) => d.valid_day === 'current') ?? null, tomorrow: f.danger.find((d) => d.valid_day === 'tomorrow') ?? null },
      problems: (f.forecast_avalanche_problems ?? []).sort((a, b) => a.rank - b.rank).map((q) => ({ name: q.name, loc: q.location, likelihood: q.likelihood, size: q.size?.map(Number) })),
      bottom: plain(f.bottom_line).slice(0, 400),
    };
  }
}
writeFileSync(join(here, 'avy-sample.js'), `window.AVY_SAMPLE=${JSON.stringify({ date, zones })};\n`);
console.log(`avy-sample.js: ${date}, ${Object.keys(zones).length} zones: ${Object.values(zones).map((z) => `${z.name} ${z.danger.current?.upper}/${z.danger.current?.middle}/${z.danger.current?.lower} ${z.problems.map((q) => q.name).join('+')}`).join('; ')}`);
