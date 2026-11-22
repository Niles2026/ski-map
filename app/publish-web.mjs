// Updates the installed Ski Map without reinstalling: node app/publish-web.mjs
// Copies the map's pages and scripts (as prepare.mjs gathers them) into %USERPROFILE%\Ski map data\web and writes its
// version.txt last. The app serves that folder while it's newer than the copy built in (main.rs, DiskAssets), and an
// open map notices the new version within ~20 s and reloads itself where it was. Changes to the app itself
// (app/src-tauri) still need the installer.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url)), dist = join(here, 'dist'), web = join(homedir(), 'Ski map data', 'web');
execFileSync(process.execPath, [join(here, 'prepare.mjs')], { stdio: 'inherit' });
const stage = `${web}.new`;
rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true });
for (const f of readdirSync(dist)) if (f !== 'version.txt') cpSync(join(dist, f), join(stage, f), { recursive: true });
// Swap the files in place (the folder stays, so a request mid-swap finds either the old file or the new one), then the
// version last: that's what the app and the open map go by.
mkdirSync(web, { recursive: true });
for (const f of readdirSync(stage)) cpSync(join(stage, f), join(web, f), { recursive: true });
rmSync(stage, { recursive: true, force: true });
writeFileSync(join(web, 'version.txt'), readFileSync(join(dist, 'version.txt')));
console.log(`published to ${web} (version ${readFileSync(join(web, 'version.txt'), 'utf8')}): an open map reloads within ~20 s`);
