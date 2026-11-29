// WindNinja's terrain response, by wind direction: node tools/windtable.mjs [--dirs 12] [--max N] [--areas-only]
// The terrain doesn't change and WindNinja's mass-conserving solve scales with the input speed, so each area is solved
// once per incoming direction at a fixed speed, not once a day. The map then reads any hour's wind (past or forecast)
// off the table: the forecast's direction picks the solves (interpolated between the two nearest), its speed
// (station-corrected) scales them. Used for the wind streaks and for drifting on the runs (model.js ageSnow, opt.wn).
// Areas: 16 km boxes chosen greedily until ~97% of the ski-run miles are inside one. Each is solved on a domain 3 km
// wider on every side (WindNinja only knows the terrain inside its domain: the upwind ridges outside a tight box would
// be missing), then cropped back to the box.
// Out: %USERPROFILE%\Ski map data\wind\table\{id}.bin (Int8: for each direction, u then v over ny × nx, in units of
// the input speed / 50: 50 = the input speed) and wind\table\index.json. Resumable: an area with its .bin is skipped.
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const NDIR = +arg('dirs', 12), MAX = +arg('max', 1e9), THREADS = +arg('threads', 8);
const WN = 'C:\\WindNinja\\WindNinja-3.12.0\\bin\\WindNinja_cli.exe';
const OUT = join(homedir(), 'Ski map data', 'wind', 'table'), WORK = join(homedir(), 'Ski map data', 'windtable');
const HALF_KM = 8, PAD_KM = 3, IN_KPH = 30, SCALE = 50;
const D = Math.PI / 180;

// ---- Areas: greedy cover of the ski-run miles.
const ctx = { window: {} }; vm.runInNewContext(readFileSync(join(here, '..', 'routes.js'), 'utf8'), ctx);
const segs = []; // [lat, lon, km]
for (const r of ctx.window.ROUTES ?? []) {
  if (r.kind !== 'down') continue; const p = r.pts;
  for (let i = 2; i < p.length; i += 2) {
    const lat = (p[i + 1] + p[i - 1]) / 2, lon = (p[i] + p[i - 2]) / 2, km = Math.hypot(p[i + 1] - p[i - 1], (p[i] - p[i - 2]) * Math.cos(lat * D)) * 111.2;
    if (km > 0) segs.push([lat, lon, km]);
  }
}
const total = segs.reduce((a, s) => a + s[2], 0);
const inBox = (c, s) => Math.abs(s[0] - c[0]) * 111.2 <= HALF_KM && Math.abs(s[1] - c[1]) * 111.2 * Math.cos(c[0] * D) <= HALF_KM;
const left = new Set(segs.keys()), AREAS = [];
// (candidate centres: every ~1 km of the runs, snapped to a 0.01° grid)
const cand = [...new Map(segs.map((s) => [`${s[0].toFixed(2)},${s[1].toFixed(2)}`, [+s[0].toFixed(2), +s[1].toFixed(2)]])).values()];
while (AREAS.length < MAX) {
  let best = null, gain = 0;
  for (const c of cand) { let g = 0; for (const k of left) if (inBox(c, segs[k])) g += segs[k][2]; if (g > gain) { gain = g; best = c; } }
  const leftKm = [...left].reduce((a, k) => a + segs[k][2], 0);
  if (!best || gain < 2 || leftKm / total < 0.03) break;
  for (const k of [...left]) if (inBox(best, segs[k])) left.delete(k);
  AREAS.push({ id: `t${String(AREAS.length).padStart(2, '0')}`, lat: best[0], lon: best[1], km: Math.round(gain) });
}
const covered = 1 - [...left].reduce((a, k) => a + segs[k][2], 0) / total;
console.log(`${AREAS.length} areas cover ${(covered * 100).toFixed(1)}% of ${Math.round(total * 0.621)} run miles`);
if (process.argv.includes('--areas-only')) { console.log(AREAS.map((a) => `${a.id} ${a.lat},${a.lon} ${a.km} km`).join('\n')); process.exit(0); }

// ---- UTM and ASCII grids (as windninja.mjs).
function toUTM(lat, lon, zone) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9996;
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
const index = { made: new Date().toISOString(), dirs: NDIR, scale: SCALE, inKph: IN_KPH, covered: +covered.toFixed(3), areas: [] };
const t0 = Date.now();
for (const A of AREAS) {
  const kx = Math.cos(A.lat * D), dlat = HALF_KM / 111.2, dlon = HALF_KM / (111.2 * kx), plat = (HALF_KM + PAD_KM) / 111.2, plon = (HALF_KM + PAD_KM) / (111.2 * kx);
  const box = { n: A.lat + dlat, s: A.lat - dlat, e: A.lon + dlon, w: A.lon - dlon };
  const ny = Math.round((box.n - box.s) * 111.2 * 10), nx = Math.round((box.e - box.w) * 111.2 * kx * 10);
  const entry = { id: A.id, bbox: [box.w, box.s, box.e, box.n].map((q) => +q.toFixed(5)), nx, ny };
  const bin = join(OUT, `${A.id}.bin`);
  if (existsSync(bin)) { index.areas.push(entry); continue; }
  const dir = join(WORK, A.id), dem = join(dir, 'dem.tif'); mkdirSync(dir, { recursive: true });
  const buf = new Int8Array(NDIR * 2 * nx * ny); let ok = true;
  for (let d = 0; d < NDIR && ok; d++) {
    const from = d * 360 / NDIR, runDir = join(dir, `d${d}`); rmSync(runDir, { recursive: true, force: true }); mkdirSync(runDir, { recursive: true });
    const args = ['--num_threads', THREADS, ...(existsSync(dem) ? ['--elevation_file', dem] : ['--fetch_elevation', dem, '--north', A.lat + plat, '--south', A.lat - plat, '--east', A.lon + plon, '--west', A.lon - plon, '--elevation_source', 'srtm']),
      '--initialization_method', 'domainAverageInitialization', '--input_speed', IN_KPH, '--input_speed_units', 'kph', '--input_direction', from,
      '--input_wind_height', '10', '--units_input_wind_height', 'm', '--output_wind_height', '10', '--units_output_wind_height', 'm', '--vegetation', 'trees',
      '--mesh_resolution', '100', '--units_mesh_resolution', 'm', '--write_ascii_output', 'true', '--ascii_out_resolution', '100', '--units_ascii_out_resolution', 'm',
      '--output_speed_units', 'kph', '--output_path', runDir].map(String);
    try { execFileSync(WN, args, { stdio: 'pipe', timeout: 900000 }); } catch (e) { console.log(`  ${A.id} dir ${from}: WindNinja failed (${String(e.stderr ?? e.message).slice(0, 160)})`); ok = false; break; }
    const files = readdirSync(runDir), vel = files.find((f) => f.endsWith('_vel.asc')), ang = files.find((f) => f.endsWith('_ang.asc'));
    if (!vel || !ang) { console.log(`  ${A.id} dir ${from}: no output`); ok = false; break; }
    const zone = +((readFileSync(join(runDir, vel.replace('.asc', '.prj')), 'utf8').match(/UTM zone (\d+)/i) ?? [])[1] ?? 10);
    const V = readAsc(join(runDir, vel)), G = readAsc(join(runDir, ang)), o0 = d * 2 * nx * ny;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const lat = box.s + (j + 0.5) / ny * (box.n - box.s), lon = box.w + (i + 0.5) / nx * (box.e - box.w), [x, y] = toUTM(lat, lon, zone);
      const c = Math.floor((x - V.x0) / V.cs), r = V.nr - 1 - Math.floor((y - V.y0) / V.cs);
      if (c < 0 || r < 0 || c >= V.nc || r >= V.nr) continue;
      const s = V.G[r * V.nc + c], fr = G.G[r * G.nc + c]; if (s === V.nodata || fr === G.nodata) continue;
      const to = (fr + 180) * D, k = s / IN_KPH * SCALE, o = j * nx + i;
      buf[o0 + o] = Math.max(-127, Math.min(127, Math.round(k * Math.sin(to)))); buf[o0 + nx * ny + o] = Math.max(-127, Math.min(127, Math.round(k * Math.cos(to))));
    }
    rmSync(runDir, { recursive: true, force: true });
  }
  if (!ok) continue;
  writeFileSync(bin, Buffer.from(buf.buffer)); index.areas.push(entry);
  writeFileSync(join(OUT, 'index.json'), JSON.stringify(index)); // (as it goes: the map can use what's done)
  console.log(`${new Date().toLocaleTimeString()}  ${A.id} (${A.lat}, ${A.lon}) done · ${index.areas.length}/${AREAS.length} · ${Math.round((Date.now() - t0) / 60000)} min`);
}
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
console.log(`Done: ${index.areas.length} of ${AREAS.length} areas.`);

// ---- Each ski run's response, by direction: its mean wind over its points inside an area (the area whose centre is
// nearest), as a share of the input (wind\table\runs.json, keyed "name|lon,lat" of its first point). Only runs with
// half their points or more inside.
const bins = new Map(index.areas.map((a) => [a.id, new Int8Array(readFileSync(join(OUT, `${a.id}.bin`)).buffer.slice(0))]));
const runsOut = {};
for (const r of ctx.window.ROUTES ?? []) {
  if (r.kind !== 'down') continue; const p = r.pts, sum = new Float64Array(NDIR); let inN = 0, n = 0;
  for (let k = 0; k < p.length; k += 2) {
    n++; const lon = p[k], lat = p[k + 1]; let best = null, bd = 1e9;
    for (const a of index.areas) { const [w, s, e, nn] = a.bbox; if (lon < w || lon > e || lat < s || lat > nn) continue; const d = Math.hypot(lat - (s + nn) / 2, (lon - (w + e) / 2) * Math.cos(lat * D)); if (d < bd) { bd = d; best = a; } }
    if (!best) continue;
    const [w, s, e, nn] = best.bbox, i = Math.min(best.nx - 1, Math.floor((lon - w) / (e - w) * best.nx)), j = Math.min(best.ny - 1, Math.floor((lat - s) / (nn - s) * best.ny)), o = j * best.nx + i, B = bins.get(best.id), m = best.nx * best.ny;
    let any = false; const v = new Float64Array(NDIR);
    for (let d = 0; d < NDIR; d++) { const u = B[d * 2 * m + o], vv = B[d * 2 * m + m + o]; if (u || vv) any = true; v[d] = Math.hypot(u, vv) / SCALE; }
    if (!any) continue; inN++; for (let d = 0; d < NDIR; d++) sum[d] += v[d];
  }
  if (inN && inN >= n / 2) runsOut[`${r.name}|${p[0].toFixed(4)},${p[1].toFixed(4)}`] = [...sum].map((x) => +(x / inN).toFixed(2));
}
writeFileSync(join(OUT, 'runs.json'), JSON.stringify({ dirs: NDIR, runs: runsOut }));
console.log(`runs.json: ${Object.keys(runsOut).length} runs`);
