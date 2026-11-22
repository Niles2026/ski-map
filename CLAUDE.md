# Ski Map

Washington backcountry ski forecast in a 3D map, as a Windows app (Tauri 2). Moved out of the Job Board App repo on
22 Nov 2026 (history kept); unrelated to the job board.

## Layout
- Repo root: the map and its model: map.html, model.js (snow, light, cloud), forcing.js (Open-Meteo), windphys.js,
  settings.js (settings panel, first-launch setup, tour), routes.mjs + routefacts.mjs (bake routes.js), context.mjs
  (bakes context.js), closures.mjs (winter road closures and the drives around them; `node closures.mjs` redoes just
  the winter drives in context.js and routes.js), tools/
  (windlab, cloudbench), serve.mjs (preview server, port 4478). index.html: the archived ski forecast wallpaper.
- app/: the Tauri app (app/src-tauri/src/main.rs: map window, tray, meteoblue meteogram window and capture, morning
  meteoblue run, lidar/wind data server at http://lidar.localhost). app/prepare.mjs copies the root's files into app/dist.
- Local data outside the repo: %USERPROFILE%\Ski map data (lidar tiles, WindNinja grids, WorldCover, meteoblue).

## Rules
- Minimise Open-Meteo calls (free tier; the user doesn't want to get banned). In the preview, set localStorage
  'ski-forcing-tried' to now first so the map doesn't refetch.
- routes.js is onX-derived: keep it local (git-ignored).
- No weather-model tuning in the settings UI; model settings are tuned against observations (stations, webcams).

## Updating the installed app
- Changes to the map's files (map.html, model.js, routes.js, any file prepare.mjs copies): `node app/publish-web.mjs`.
  It copies them to %USERPROFILE%\Ski map data\web with a new version.txt; the app serves that folder while it's newer
  than the built-in copy, and an open map reloads itself within ~20 s, where it was. No reinstall, no restart.
- Changes to the app itself (app/src-tauri: main.rs, Cargo, tauri.conf, icons): build and install (below). A new
  build is newer than the published folder, so it takes over until the next publish.

## Build and install
- npm install (once), then: cd app; npx tauri build
- Installer: app/src-tauri/target/release/bundle/nsis/Ski Map_1.0.0_x64-setup.exe (installs to %LOCALAPPDATA%\Ski Map).