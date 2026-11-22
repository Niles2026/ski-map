// Cloud forecast benchmark: our cloud model (model.js) vs meteoblue's meteogram, both scored against the Stampede
// Pass ASOS (KSMP, 3,960 ft) as the days come in. Each day a snapshot of both forecasts is kept (meteoblue's read from
// its meteogram page; ours from the same Open-Meteo inputs forcing.js uses), and every past hour is scored by how far
// ahead it was forecast.
//   node cloudbench.mjs fetch   our forecast for today's snapshot (2 Open-Meteo calls, once a day) + the ASOS archive
//   node cloudbench.mjs score   the ASOS archive brought up to date, then the scores
// Data: %USERPROFILE%\Ski map data\meteoblue — mb-YYYY-MM-DD.json (meteoblue: cover % by level, hourly, rows coded
// char − 'a' = cover/5, with "fetched"), ours-YYYY-MM-DD.json, ksmp-metar.json.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const DIR = join(process.env.USERPROFILE, 'Ski map data', 'meteoblue'); mkdirSync(DIR, { recursive: true });
const ctx = {}; ctx.globalThis = ctx; vm.runInNewContext(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'model.js'), 'utf8'), ctx);
const { cloudAt, lightHour } = ctx.SkiModel;
const LAT = 47.277, LON = -121.337, ELEV = 1206, TZ = 'America/Los_Angeles';
const localKey = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}`; };
const today = localKey(Date.now()).slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

async function updateMetar() { // aviationweather.gov keeps ~15 days; the archive keeps everything
  const f = join(DIR, 'ksmp-metar.json'), A = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  const r = await fetch('https://aviationweather.gov/api/data/metar?ids=KSMP&format=json&hours=72', { headers: { 'User-Agent': 'ski-map-benchmark' } });
  if (r.ok) for (const m of await r.json()) A[m.obsTime] = { obsTime: m.obsTime, visib: m.visib, clouds: m.clouds, rawOb: m.rawOb };
  writeFileSync(f, JSON.stringify(A)); return A;
}
async function fetchOurs(date) {
  const f = join(DIR, `ours-${date}.json`); if (existsSync(f)) return console.log(`ours-${date}.json already there`);
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&start_date=${date}&end_date=${addDays(date, 5)}&timezone=${encodeURIComponent(TZ)}`;
  const sky = await (await fetch(`${base}&models=gfs_seamless&hourly=relative_humidity_925hPa,relative_humidity_900hPa,relative_humidity_850hPa,relative_humidity_800hPa,relative_humidity_700hPa,relative_humidity_600hPa,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility`)).json();
  const nbm = await (await fetch(`${base}&models=ncep_nbm_conus&hourly=precipitation`)).json();
  if (sky.error || nbm.error) throw new Error(sky.reason || nbm.reason);
  const h = sky.hourly;
  writeFileSync(f, JSON.stringify({ fetched: new Date().toISOString(), time: h.time, elevation: sky.elevation, rh925: h.relative_humidity_925hPa, rh900: h.relative_humidity_900hPa, rh850: h.relative_humidity_850hPa, rh800: h.relative_humidity_800hPa, rh700: h.relative_humidity_700hPa, rh600: h.relative_humidity_600hPa,
    cl: h.cloud_cover_low, cm: h.cloud_cover_mid, ch: h.cloud_cover_high, vis: h.visibility, P: nbm.hourly.precipitation }));
  console.log(`saved ours-${date}.json`);
}
function observed(A) {
  const O = new Map();
  for (const m of Object.values(A).sort((a, b) => a.obsTime - b.obsTime)) {
    const vis = typeof m.visib === 'string' ? parseFloat(m.visib.replace('+', '')) : m.visib;
    const ceil = (m.clouds ?? []).filter((c) => /BKN|OVC|OVX|VV/.test(c.cover)).map((c) => c.base).filter((b) => b != null);
    const vv = (m.clouds ?? []).some((c) => /VV|OVX/.test(c.cover)), ceilFt = ceil.length ? Math.min(...ceil) : null;
    O.set(localKey(m.obsTime * 1000), { ceilMsl: ceilFt == null ? null : ELEV + ceilFt * 0.3048, inCloud: vis <= 0.5 && (vv || (ceilFt != null && ceilFt <= 200)) });
  }
  return O;
}
// meteoblue: cover (0–1) at height z, interpolated between its levels; deck base = lowest height above the pass with ≥ 50%.
const mbAt = (S, i, z) => { const K = S.km.map((k) => k * 1000); for (let k = 0; k < K.length - 1; k++) if (z >= K[k] && z <= K[k + 1]) { const t = (z - K[k]) / (K[k + 1] - K[k]); return ((1 - t) * (S.rows[k].charCodeAt(i) - 97) + t * (S.rows[k + 1].charCodeAt(i) - 97)) * 0.05; } return null; };
function mbHour(S, i) { let base = null; for (let z = ELEV; z <= 7000; z += 100) if ((mbAt(S, i, z) ?? 0) >= 0.5) { base = z; break; } return { inC: (mbAt(S, i, ELEV + 50) ?? 0) >= 0.6, base }; }
function ourHour(F, j) { const L = lightHour(F, j, ELEV); if (!L) return null; let base = null; for (let h = 300; h <= 7000; h += 100) if ((cloudAt(F, j, h) ?? 0) > 0.4) { base = h; break; } return { inC: L.inCloud > 0.4, base }; }

async function score() {
  const O = observed(await updateMetar()), LOW = 2000; // a low deck: base under ~6,560 ft
  const S = {}; const add = (lead, who, k, v) => { const s = (S[lead] ??= {})[who] ??= { inR: 0, lowR: 0, n: 0, err: [] }; if (k === 'n') s.n++; else if (k === 'err') s.err.push(v); else s[k] += v; };
  const pairs = []; // hours where both forecast a base and a low ceiling was observed: whose base was closer
  for (const f of readdirSync(DIR).filter((x) => /^mb-\d{4}-\d\d-\d\d\.json$/.test(x)).sort()) {
    const date = f.slice(3, 13), M = JSON.parse(readFileSync(join(DIR, f), 'utf8')), oF = join(DIR, `ours-${date}.json`); if (!existsSync(oF)) continue;
    const F = JSON.parse(readFileSync(oF, 'utf8')), fetched = Math.max(Date.parse(M.fetched), Date.parse(F.fetched));
    const t0 = Date.parse(M.t0local + ':00Z');
    for (let i = 0; i < M.hours; i++) {
      const key = new Date(t0 + i * 3600e3).toISOString().slice(0, 13), o = O.get(key); if (!o) continue;
      // The hour's real time (local key → UTC, via the offset at that moment) must be after both forecasts were taken.
      const ms = t0 + i * 3600e3 - (Date.parse(localKey(t0 + i * 3600e3) + ':00:00Z') - (t0 + i * 3600e3)); if (ms <= fetched) continue;
      const j = F.time.findIndex((t) => t.slice(0, 13) === key); if (j < 0) continue;
      const lead = Math.floor((ms - fetched) / 864e5), m = mbHour(M, i), u = ourHour(F, j); if (!u) continue;
      const oLow = o.ceilMsl != null && o.ceilMsl < LOW;
      for (const [who, x] of [['meteoblue', m], ['ours', u]]) {
        add(lead, who, 'n'); add(lead, who, 'inR', +(x.inC === o.inCloud)); add(lead, who, 'lowR', +((x.base != null && x.base < LOW) === oLow));
        if (oLow) add(lead, who, 'err', x.base == null ? 3000 : Math.min(3000, Math.abs(x.base - o.ceilMsl)));
      }
      if (oLow) pairs.push(Math.sign(Math.abs((m.base ?? 9e9) - o.ceilMsl) - Math.abs((u.base ?? 9e9) - o.ceilMsl)));
    }
  }
  const pct = (a, n) => `${Math.round(a / Math.max(1, n) * 100)}%`.padStart(5), med = (a) => { if (!a.length) return '    -'; const s = [...a].sort((x, y) => x - y); return `${Math.round(s[s.length >> 1] / 0.3048)}`.padStart(5); };
  console.log('Scored hours by lead (days ahead). in = in cloud at the pass right; low = low deck yes/no right; base = median miss, ft, when a low ceiling was observed (no deck forecast counts as ~9,800 ft)');
  console.log('lead  hours |  meteoblue: in   low   base |  ours: in   low   base');
  for (const lead of Object.keys(S).sort((a, b) => a - b)) {
    const a = S[lead].meteoblue, b = S[lead].ours;
    console.log(`  ${lead}   ${String(a.n).padStart(5)} |           ${pct(a.inR, a.n)} ${pct(a.lowR, a.n)} ${med(a.err)} |     ${pct(b.inR, b.n)} ${pct(b.lowR, b.n)} ${med(b.err)}`);
  }
  // Sign test on the deck base: hours ours was closer vs meteoblue closer (two-sided, normal approximation).
  const w = pairs.filter((x) => x > 0).length, l = pairs.filter((x) => x < 0).length, n = w + l;
  if (n) { const z = (Math.abs(w - n / 2) - 0.5) / Math.sqrt(n / 4), p = Math.min(1, 2 * (1 - 0.5 * (1 + Math.tanh(z * 0.7978845608 * (1 + 0.044715 * z * z))))); console.log(`\nDeck base, low-ceiling hours: ours closer ${w}, meteoblue closer ${l} (sign test p ≈ ${p.toFixed(3)}${p < 0.05 ? ', significant' : ', not yet significant'}). Hours are correlated (a deck lasts hours), so treat p as optimistic.`); }
}
const cmd = process.argv[2];
if (cmd === 'fetch') { await fetchOurs(process.argv[3] ?? today); await updateMetar(); }
else if (cmd === 'score') await score();
else console.log('usage: node cloudbench.mjs fetch [YYYY-MM-DD] | score');
