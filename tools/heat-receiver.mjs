// Strava's winter heatmap tiles for the skin-track tracer (tools/skintracks.mjs), kept on this PC only:
// %USERPROFILE%\Ski map data\heat\13\x\y.png (not in git, not packed into the exe or the installer).
//
// The tiles need your Strava login, so they're read in Chrome on Strava's own tile host (same origin, your session)
// and posted here: GET /list gives the tiles still wanted (the corridors from each run's trailhead to the run and the
// run itself, tools/heat-tiles.mjs), POST /t/13/x/y saves one. Listens on 127.0.0.1 only.
//   node tools/heat-receiver.mjs
import { createServer } from 'node:http';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), dir = join(homedir(), 'Ski map data', 'heat');
const list = JSON.parse(readFileSync(join(here, '..', 'heat-tiles.json'), 'utf8'));
let got = 0;
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' };
createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method === 'GET' && req.url === '/list') {
    const want = list.tiles.filter(([x, y]) => !existsSync(join(dir, String(list.z), String(x), `${y}.png`)));
    res.writeHead(200, { ...cors, 'content-type': 'application/json' }); return res.end(JSON.stringify({ z: list.z, tiles: want }));
  }
  const m = req.method === 'POST' && req.url.match(/^\/t\/(\d+)\/(\d+)\/(\d+)$/);
  if (m) {
    const b = []; req.on('data', (c) => b.push(c)); req.on('end', () => {
      const buf = Buffer.concat(b); if (buf.length < 8 || buf.length > 2e6 || buf.readUInt32BE(0) !== 0x89504e47) { res.writeHead(400, cors); return res.end(); }
      const p = join(dir, m[1], m[2]); mkdirSync(p, { recursive: true }); writeFileSync(join(p, `${m[3]}.png`), buf); got++;
      if (got % 50 === 0) console.log(`${got} tiles`);
      res.writeHead(204, cors); res.end();
    });
    return;
  }
  res.writeHead(404, cors); res.end();
}).listen(8787, '127.0.0.1', () => console.log(`heat receiver on 127.0.0.1:8787, ${list.tiles.length} tiles listed`));
