// One exe with everything: the built app (app/src-tauri/target/release/ski-map.exe) with the map's local data packed
// onto its end - the preloaded lidar tiles and the WindNinja wind grids from %USERPROFILE%\Ski map data. The app reads
// them from itself (main.rs, Pack) when that folder doesn't have them, so the file can be copied to another PC as is.
// Layout: [exe][file bytes…][index JSON {"lidar/14/x/y.png": [offset, length], …}][index length u64 LE]["SKIPACK1"].
//   node tools/pack-exe.mjs [out]      (default: release/Ski Map.exe)
// (The installer can't carry a file this size - NSIS stops at 2 GB - so this is the file to share; the installed app
// keeps using the data folder.)
import { readFileSync, readdirSync, statSync, openSync, writeSync, closeSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exe = join(root, 'app', 'src-tauri', 'target', 'release', 'ski-map.exe');
const out = resolve(process.argv[2] ?? join(root, 'release', 'Ski Map.exe'));
const data = join(homedir(), 'Ski map data');
if (!existsSync(exe)) { console.error(`no ${exe}: build the app first (cd app; npx tauri build --no-bundle)`); process.exit(1); }
const walk = (dir, rel = '') => { const o = []; if (!existsSync(dir)) return o; for (const e of readdirSync(dir, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) o.push(...walk(join(dir, e.name), r)); else o.push(r); } return o; };
const files = [...walk(join(data, 'lidar'), 'lidar'), ...walk(join(data, 'wind'), 'wind')].filter((f) => /\.(png|json|bin|f32)$/i.test(f) || f.startsWith('wind/'));
mkdirSync(dirname(out), { recursive: true });
const fd = openSync(out, 'w');
const base = readFileSync(exe); writeSync(fd, base);
let off = base.length; const index = {}; let n = 0;
for (const f of files) {
  const b = readFileSync(join(data, f)); writeSync(fd, b); index[f] = [off, b.length]; off += b.length;
  if (++n % 5000 === 0) console.log(`  ${n} of ${files.length} files, ${(off / 2 ** 30).toFixed(2)} GB`);
}
const idx = Buffer.from(JSON.stringify(index)), tail = Buffer.alloc(16);
tail.writeBigUInt64LE(BigInt(idx.length), 0); tail.write('SKIPACK1', 8, 'ascii');
writeSync(fd, idx); writeSync(fd, tail); closeSync(fd);
console.log(`${out}: ${(statSync(out).size / 2 ** 30).toFixed(2)} GB (the app ${(base.length / 2 ** 20).toFixed(1)} MB + ${files.length} files: ${files.filter((f) => f.startsWith('lidar/')).length} lidar tiles, ${files.filter((f) => f.startsWith('wind/')).length} wind grids)`);
