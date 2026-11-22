// NOAA's snow depth for a past day, for replays (map.html?replay=): node tools/snodas.mjs YYYY-MM-DD [...]
// SNODAS (NOHRSC's snow model, the same analysis as the map's live snow-depth layer), from NSIDC's archive
// (G02158, masked US, 1 km, ~20 MB a day), cropped to Washington and saved as
// replay/snodas/YYYY-MM-DD.bin (git-ignored, next to map.html so the preview server serves it): Int16 little-endian,
// snow depth in mm (-1: none), rows north to south, with YYYY-MM-DD.json { lat0 (north edge), lon0 (west edge),
// d (degrees), nrow, ncol }. A replay's snow cover reads the replay day's.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'replay', 'snodas'); mkdirSync(OUT, { recursive: true });
const BOX = { n: 49.2, s: 45.4, w: -124.9, e: -116.8 }; // (the map's grid with a margin)
const MON = ['01_Jan', '02_Feb', '03_Mar', '04_Apr', '05_May', '06_Jun', '07_Jul', '08_Aug', '09_Sep', '10_Oct', '11_Nov', '12_Dec'];

for (const iso of process.argv.slice(2)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) { console.error(`not a date: ${iso}`); continue; }
  if (existsSync(join(OUT, `${iso}.bin`))) { console.log(`${iso}: already there`); continue; }
  const [y, m, d] = iso.split('-'), dir = join(tmpdir(), `snodas-${iso}`); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir);
  const tar = join(dir, 'day.tar'), url = `https://noaadata.apps.nsidc.org/NOAA/G02158/masked/${y}/${MON[+m - 1]}/SNODAS_${y}${m}${d}.tar`;
  const r = await fetch(url); if (!r.ok) { console.error(`${iso}: ${r.status} ${url}`); continue; }
  writeFileSync(tar, Buffer.from(await r.arrayBuffer()));
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  const base = readdirSync(dir).find((f) => /^us_ssmv11036tS__.*\.dat\.gz$/.test(f)); if (!base) { console.error(`${iso}: no snow depth in the archive`); continue; }
  const hdr = gunzipSync(readFileSync(join(dir, base.replace('.dat.gz', '.txt.gz')))).toString();
  const num = (k) => +hdr.match(new RegExp(`${k}:\\s*(-?[\\d.]+)`))[1];
  const ncol = num('Number of columns'), nrow = num('Number of rows'), x0 = num('Minimum x-axis coordinate'), y1 = num('Maximum y-axis coordinate'), res = num('X-axis resolution');
  const raw = gunzipSync(readFileSync(join(dir, base)));
  const c0 = Math.floor((BOX.w - x0) / res), c1 = Math.ceil((BOX.e - x0) / res), r0 = Math.floor((y1 - BOX.n) / res), r1 = Math.ceil((y1 - BOX.s) / res);
  const w = c1 - c0, h = r1 - r0, out = new Int16Array(w * h);
  for (let rr = 0; rr < h; rr++) for (let cc = 0; cc < w; cc++) { const v = raw.readInt16BE(((r0 + rr) * ncol + c0 + cc) * 2); out[rr * w + cc] = v < 0 ? -1 : v; }
  writeFileSync(join(OUT, `${iso}.bin`), Buffer.from(out.buffer));
  writeFileSync(join(OUT, `${iso}.json`), JSON.stringify({ lat0: y1 - r0 * res, lon0: x0 + c0 * res, d: res, nrow: h, ncol: w }));
  rmSync(dir, { recursive: true, force: true });
  console.log(`${iso}: ${w}x${h} saved (${nrow}x${ncol} US grid)`);
}
