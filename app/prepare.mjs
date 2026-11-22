// Copies the Ski Map's pages and scripts (the repo root) into dist/ for the app to embed.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), src = join(here, '..'), dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const f of ['map.html', 'model.js', 'forcing.js', 'windphys.js', 'settings.js', 'peaks.js', 'context.js', 'avy-sample.js', 'towns.js']) cpSync(join(src, f), join(dist, f));
// The runs (node wallpaper/ski/routes.mjs bakes them; kept out of git).
if (existsSync(join(src, 'routes.js'))) cpSync(join(src, 'routes.js'), join(dist, 'routes.js'));
else console.warn('no routes.js: run node routes.mjs to add the ski routes');
// The version (build time, ms): the app serves %USERPROFILE%\Ski map data\web instead while that holds a newer one
// (publish-web.mjs), and the open map reloads itself when it changes.
writeFileSync(join(dist, 'version.txt'), String(Date.now()));
console.log('ski-map dist ready');
