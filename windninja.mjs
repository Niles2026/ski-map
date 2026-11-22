// Terrain-resolved surface wind for the ski map: node wallpaper/ski/windninja.mjs [--days 12] [--max N]
// WindNinja (US Forest Service; installed at C:\WindNinja) - a mass-conserving wind solver over the real terrain - run
// for areas around the ski areas and the busiest route spots (~16 km across), for each forecast day: the day's surface
// wind (NBM, 10 m, 9 am–3 pm mean, from Open-Meteo) at the area's centre as the domain-average wind, trees as the
// vegetation, a 100 m mesh, the wind 10 m above the ground. Each result is resampled from WindNinja's UTM grid to a
// lon/lat grid and saved as %USERPROFILE%\Ski map data\wind\{date}\{area}.json ({ bbox, nx, ny, u, v } in km/h toward
// east and north, ×10), with wind\index.json listing what's there. The desktop app serves that folder to the map at
// lidar.localhost/wind/… (the preview server at /wind/…); where there's a grid, the map uses it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DAYS = +arg('days', 12), MAX = +arg('max', 1e9);
// --season: only in ski season (November through May); the scheduled morning run passes it, so it idles in summer.
if (process.argv.includes('--season')) { const m = new Date().getMonth() + 1; if (m >= 6 && m <= 10) { console.log('Out of ski season (Nov–May): nothing to do.'); process.exit(0); } }
const WN = 'C:\\WindNinja\\WindNinja-3.12.0\\bin\\WindNinja_cli.exe';
const OUT = join(homedir(), 'Ski map data', 'wind'), WORK = join(homedir(), 'Ski map data', 'windninja');
const HALF_KM = 8;

// ---- Areas: the ski areas, then the busiest descent clusters (as the map's ski spots), at least 10 km apart.
const ctx = { window: {} }; vm.runInNewContext(readFileSync(join(here, 'routes.js'), 'utf8'), ctx);
const S = [[48.857, -121.665], [47.745, -121.089], [47.443, -121.427], [46.935, -121.475], [46.786, -121.735], [46.637, -121.391], [47.293, -120.400], [48.528, -120.734], [46.204, -122.191], [46.853, -121.760], [48.777, -121.814]];
const cells = new Map();
for (const r of ctx.window.ROUTES ?? []) {
  if (r.kind !== 'down') continue;
  const m = r.pts.length >> 2 << 1, lon = r.pts[m], lat = r.pts[m + 1], k = `${Math.round(lat * 10)},${Math.round(lon * 7)}`;
  const c = cells.get(k) ?? { n: 0, lat: 0, lon: 0 }; c.n++; c.lat += lat; c.lon += lon; cells.set(k, c);
}
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * Math.cos(a[0] * Math.PI / 180));
for (const c of [...cells.values()].sort((a, b) => b.n - a.n)) { const p = [c.lat / c.n, c.lon / c.n]; if (c.n >= 2 && S.every((q) => km(q, p) > 10)) S.push(p); }
const AREAS = S.slice(0, MAX).map(([lat, lon], i) => ({ id: `a${String(i).padStart(2, '0')}`, lat: +lat.toFixed(4), lon: +lon.toFixed(4) }));

// ---- The days' surface wind at each area's centre (HRRR 10 m and free-air blend, below): 9 am–3 pm mean vector.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const end = addDays(today, DAYS - 1);
const winds = {}; // id -> date -> { kph, from }
const testWind = arg('test-wind', null)?.split(',').map(Number); // (--test-wind 30,240: a fixed wind instead of the forecast, for testing)
if (testWind) for (const a of AREAS) { winds[a.id] = {}; for (let d = 0; d < DAYS; d++) winds[a.id][addDays(today, d)] = { kph: testWind[0], from: testWind[1] }; }
for (let b = 0; b < AREAS.length && !testWind; b += 50) {
  const B = AREAS.slice(b, b + 50);
  // HRRR (Open-Meteo's GFS-seamless: HRRR for ~2 days, then GFS): the 10 m wind and the free wind at the area's
  // height (between 850 and 700 hPa by their heights): speeds averaged, the free wind's direction - the best mix against NWAC's mountain
  // stations (a week of hours, 21 Nov 2026); 10 m winds alone run far too light on exposed ground.
  const V8 = 'wind_speed_10m,wind_direction_10m,wind_speed_850hPa,wind_direction_850hPa,wind_speed_700hPa,wind_direction_700hPa,geopotential_height_850hPa,geopotential_height_700hPa';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${B.map((a) => a.lat)}&longitude=${B.map((a) => a.lon)}&models=gfs_seamless&hourly=${V8}&start_date=${today}&end_date=${end}&timezone=America%2FLos_Angeles`;
  const r = await fetch(url); if (!r.ok) throw new Error(`Open-Meteo ${r.status}: ${(await r.text()).slice(0, 120)}`);
  const j = await r.json(), arr = Array.isArray(j) ? j : [j];
  const vec = (s, d) => [s * Math.sin(d * Math.PI / 180), s * Math.cos(d * Math.PI / 180)]; // (from-vector)
  // The free wind is taken at the area's ridgeline height (the 85th percentile of a 7×7 sample of its ground), not
  // its centre's: the centres sit near the valleys, and the ridges are where the free wind reaches the ground.
  // (Kept in ridge.json: ground doesn't change, so it's looked up once per area, not every morning.)
  const RF = join(WORK, 'ridge.json'), ridge = existsSync(RF) ? JSON.parse(readFileSync(RF, 'utf8')) : {};
  for (const a of B) {
    const rk = `${a.lat},${a.lon}`; if (ridge[rk] != null) { ridge[a.id] = ridge[rk]; continue; }
    const kx = Math.cos(a.lat * Math.PI / 180), P = [];
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) P.push([a.lat + y * HALF_KM / 3 / 111.2, a.lon + x * HALF_KM / 3 / (111.2 * kx)]);
    try {
      const e = (await (await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${P.map((p) => p[0].toFixed(4))}&longitude=${P.map((p) => p[1].toFixed(4))}`)).json()).elevation.filter((z) => z != null).sort((p, q) => p - q);
      ridge[a.id] = ridge[rk] = e[Math.floor(e.length * 0.85)];
    } catch { /* the centre's height, below */ }
  }
  try { mkdirSync(WORK, { recursive: true }); writeFileSync(RF, JSON.stringify(Object.fromEntries(Object.entries(ridge).filter(([k]) => k.includes(','))))); } catch { /* next time */ }
  B.forEach((a, k) => {
    const h = arr[k].hourly, zg = ridge[a.id] ?? arr[k].elevation; winds[a.id] = {};
    const blend = (i) => {
      if (h.wind_speed_10m[i] == null) return null;
      const s10 = vec(h.wind_speed_10m[i], h.wind_direction_10m[i]), z8 = h.geopotential_height_850hPa[i], z7 = h.geopotential_height_700hPa[i];
      if (h.wind_speed_850hPa[i] == null || h.wind_speed_700hPa[i] == null || z8 == null || z7 == null) return s10;
      const w = Math.min(1, Math.max(0, (zg - z8) / (z7 - z8))), a8 = vec(h.wind_speed_850hPa[i], h.wind_direction_850hPa[i]), a7 = vec(h.wind_speed_700hPa[i], h.wind_direction_700hPa[i]);
      const fr = [a8[0] + (a7[0] - a8[0]) * w, a8[1] + (a7[1] - a8[1]) * w];
      // Speeds averaged, the free wind's direction (averaging the vectors cancels out when the 10 m wind is turned
      // against the flow above, as at Crystal on 21 Nov: 2 mph against 23 measured).
      const f = Math.hypot(...fr); if (f < 0.1) return s10;
      const sp = (Math.hypot(...s10) + f) / 2; return [fr[0] / f * sp, fr[1] / f * sp];
    };
    for (let d = 0; d < DAYS; d++) {
      const iso = addDays(today, d); let u = 0, v = 0, n = 0;
      h.time.forEach((t, i) => { const hr = +t.slice(11, 13); const b = t.startsWith(iso) && hr >= 9 && hr <= 15 ? blend(i) : null; if (b) { u += b[0]; v += b[1]; n++; } });
      if (n) winds[a.id][iso] = { kph: Math.max(1, Math.hypot(u, v) / n), from: (Math.atan2(u, v) * 180 / Math.PI + 360) % 360 };
    }
  });
}

// ---- UTM (WGS84) forward: lat/lon -> easting/northing in a zone.
function toUTM(lat, lon, zone) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9996, D = Math.PI / 180;
  const l0 = ((zone - 1) * 6 - 180 + 3) * D, p = lat * D, l = lon * D;
  const N = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2), T = Math.tan(p) ** 2, C = ep2 * Math.cos(p) ** 2, A = Math.cos(p) * (l - l0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - (35 * e2 ** 3 / 3072) * Math.sin(6 * p));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  const y = k0 * (M + N * Math.tan(p) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return [x, y];
}
function readAsc(path) {
  const t = readFileSync(path, 'utf8').split(/\r?\n/), H = {}; let i = 0;
  for (; i < 6; i++) { const [k, v] = t[i].trim().split(/\s+/); H[k.toLowerCase()] = +v; }
  const nc = H.ncols, nr = H.nrows, G = new Float32Array(nc * nr); let o = 0;
  for (; i < t.length && o < G.length; i++) for (const s of t[i].trim().split(/\s+/)) if (s) G[o++] = +s;
  return { nc, nr, x0: H.xllcorner, y0: H.yllcorner, cs: H.cellsize, nodata: H.nodata_value, G };
}

// ---- Run.
mkdirSync(OUT, { recursive: true }); mkdirSync(WORK, { recursive: true });
const index = { made: new Date().toISOString(), areas: AREAS.length, days: {} };
let runs = 0;
const t0 = Date.now();
for (const A of AREAS) {
  const dlat = HALF_KM / 111.2, dlon = HALF_KM / (111.2 * Math.cos(A.lat * Math.PI / 180));
  const box = { n: A.lat + dlat, s: A.lat - dlat, e: A.lon + dlon, w: A.lon - dlon };
  const dir = join(WORK, A.id), dem = join(dir, 'dem.tif'); mkdirSync(dir, { recursive: true });
  for (let d = 0; d < DAYS; d++) {
    const iso = addDays(today, d), w = winds[A.id]?.[iso]; if (!w) continue;
    const runDir = join(dir, iso); rmSync(runDir, { recursive: true, force: true }); mkdirSync(runDir, { recursive: true });
    const args = ['--num_threads', '8', ...(existsSync(dem) ? ['--elevation_file', dem] : ['--fetch_elevation', dem, '--north', box.n, '--south', box.s, '--east', box.e, '--west', box.w, '--elevation_source', 'srtm']),
      '--initialization_method', 'domainAverageInitialization', '--input_speed', w.kph.toFixed(1), '--input_speed_units', 'kph', '--input_direction', Math.round(w.from),
      '--input_wind_height', '10', '--units_input_wind_height', 'm', '--output_wind_height', '10', '--units_output_wind_height', 'm', '--vegetation', 'trees',
      '--mesh_resolution', '100', '--units_mesh_resolution', 'm', '--write_ascii_output', 'true', '--ascii_out_resolution', '100', '--units_ascii_out_resolution', 'm',
      '--output_speed_units', 'kph', '--output_path', runDir].map(String);
    try { execFileSync(WN, args, { stdio: 'pipe', timeout: 300000 }); } catch (e) { console.log(`  ${A.id} ${iso}: WindNinja failed (${String(e.stderr ?? e.message).slice(0, 160)})`); continue; }
    const files = readdirSync(runDir), vel = files.find((f) => f.endsWith('_vel.asc')), ang = files.find((f) => f.endsWith('_ang.asc'));
    if (!vel || !ang) { console.log(`  ${A.id} ${iso}: no output`); continue; }
    const zone = +((readFileSync(join(runDir, vel.replace('.asc', '.prj')), 'utf8').match(/UTM zone (\d+)/i) ?? [])[1] ?? 10);
    const V = readAsc(join(runDir, vel)), G = readAsc(join(runDir, ang));
    // Resampled to lon/lat at ~100 m.
    const ny = Math.round((box.n - box.s) * 111.2 * 10), nx = Math.round((box.e - box.w) * 111.2 * Math.cos(A.lat * Math.PI / 180) * 10), u = new Array(nx * ny).fill(0), v = new Array(nx * ny).fill(0);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const lat = box.s + (j + 0.5) / ny * (box.n - box.s), lon = box.w + (i + 0.5) / nx * (box.e - box.w), [x, y] = toUTM(lat, lon, zone);
      const c = Math.floor((x - V.x0) / V.cs), r = V.nr - 1 - Math.floor((y - V.y0) / V.cs);
      if (c < 0 || r < 0 || c >= V.nc || r >= V.nr) continue;
      const s = V.G[r * V.nc + c], fr = G.G[r * G.nc + c]; if (s === V.nodata || fr === G.nodata) continue;
      const to = (fr + 180) * Math.PI / 180; u[j * nx + i] = Math.round(s * Math.sin(to) * 10); v[j * nx + i] = Math.round(s * Math.cos(to) * 10);
    }
    mkdirSync(join(OUT, iso), { recursive: true });
    writeFileSync(join(OUT, iso, `${A.id}.json`), JSON.stringify({ bbox: [box.w, box.s, box.e, box.n].map((q) => +q.toFixed(5)), nx, ny, u, v, input: { kph: +w.kph.toFixed(1), from: Math.round(w.from) } }));
    (index.days[iso] ??= []).push({ id: A.id, bbox: [box.w, box.s, box.e, box.n].map((q) => +q.toFixed(5)) });
    runs++;
  }
  console.log(`${new Date().toLocaleTimeString()}  ${A.id} (${A.lat}, ${A.lon}) done · ${runs} runs · ${Math.round((Date.now() - t0) / 1000)} s`);
  writeFileSync(join(OUT, 'index.json'), JSON.stringify(index)); // (as it goes: the map can use what's done)
}
// Old days' grids go.
for (const f of readdirSync(OUT)) if (/^\d{4}-\d\d-\d\d$/.test(f) && f < today) rmSync(join(OUT, f), { recursive: true, force: true });
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
console.log(`Done: ${AREAS.length} areas, ${runs} runs.`);
