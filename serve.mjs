// Serves the ski wallpaper folder for previewing: node wallpaper/ski/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const port = +(process.argv[2] || 4478);
const captures = process.env.CAPTURE_DIR; // preview captures (index.html?still&cap=name) are saved here when set
createServer(async (req, res) => {
  if (req.method === 'POST' && captures) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const name = (new URL(req.url, 'http://x').searchParams.get('name') || 'capture').replace(/[^\w-]/g, '');
    const { writeFile } = await import('node:fs/promises'); await writeFile(join(captures, `${name}.png`), Buffer.concat(chunks));
    res.writeHead(200); return res.end('ok');
  }
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
  if (path.includes('..')) { res.writeHead(400); return res.end(); }
  // /lidar/…: the preloaded lidar tiles (as the desktop app serves them at lidar.localhost).
  const file = /^(lidar|wind)[/\\]/.test(path) ? join(homedir(), 'Ski map data', path) : join(here, path); // (and /wind/…: the WindNinja grids)
  try { const body = await readFile(file); res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
