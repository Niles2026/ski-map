// Checks a packed exe (tools/pack-exe.mjs) the way the app reads it (main.rs load_pack / pack_read): the tail, the
// index, and a sample of files byte for byte against %USERPROFILE%\Ski map data.   node tools/check-pack.mjs [exe]
import { openSync, readSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), exe = resolve(process.argv[2] ?? join(root, 'release', 'Ski Map.exe'));
const fd = openSync(exe, 'r'), len = fstatSync(fd).size, tail = Buffer.alloc(16);
readSync(fd, tail, 0, 16, len - 16);
if (tail.toString('ascii', 8) !== 'SKIPACK1') throw new Error('no pack');
const n = Number(tail.readBigUInt64LE(0)), idx = Buffer.alloc(n); readSync(fd, idx, 0, n, len - 16 - n);
const index = JSON.parse(idx), keys = Object.keys(index);
let ok = 0, bad = 0;
for (let k = 0; k < keys.length; k += Math.max(1, Math.floor(keys.length / 400))) {
  const [off, l] = index[keys[k]], b = Buffer.alloc(l); readSync(fd, b, 0, l, off);
  if (b.equals(readFileSync(join(homedir(), 'Ski map data', keys[k])))) ok++; else { bad++; console.log('MISMATCH', keys[k]); }
}
closeSync(fd);
console.log(`${keys.length} files indexed; ${ok} sampled match, ${bad} differ; ${(len / 2 ** 30).toFixed(2)} GB`);
