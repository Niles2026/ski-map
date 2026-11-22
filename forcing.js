// Weather forcing for the ski model, shared by the wallpaper (index.html) and the ski map (map.html).
// Plain script: sets globalThis.SkiForcing.
//   Precipitation, cloud, precipitation probability: NBM (National Blend of Models, 2.5 km, bias-corrected; ~11 days),
//     then GFS beyond it.
//   Temperature profile (850/700/500 hPa with their heights), freezing level, 850/700 hPa wind: HRRR (3 km) for the
//     first ~48 h, then GFS (0.25°) to 14 days.
// All from Open-Meteo, hourly, in the requested time zone. Locations are fetched in batches; when Open-Meteo says
// "too many requests" it waits a minute and carries on.
(() => {
  const NBM = 'precipitation,cloud_cover,precipitation_probability,wind_speed_10m,wind_direction_10m,wind_gusts_10m'; // (+ the surface wind, 10 m above the ground)
  // (No geopotential heights: the model uses standard ones, 1,450 / 3,000 / 5,600 m. Open-Meteo charges per 10
  // variables and per 14 days, so keeping each request to ≤10 variables keeps the statewide map quick.)
  const PROFILE = 'temperature_850hPa,temperature_700hPa,temperature_500hPa,'
    + 'freezing_level_height,wind_speed_850hPa,wind_direction_850hPa,wind_speed_700hPa,wind_direction_700hPa';
  const GFS = PROFILE + ',precipitation,cloud_cover'; // 10
  // Cloud layers for the light: humidity through the low and middle levels (where the cloud deck sits), the model's
  // low / mid / high cloud and its visibility. HRRR for the first ~48 h, GFS after (Open-Meteo's seamless blend).
  // (900 and 800 hPa too, ~1,000 and ~1,950 m: the ski terrain's heights; with only 850 and 700 the deck base was
  // drawn by a straight line from 1,450 to 3,000 m. Tested on last winter at Stampede Pass: base miss 1,673 -> 1,482 ft.)
  const SKY = 'relative_humidity_925hPa,relative_humidity_900hPa,relative_humidity_850hPa,relative_humidity_800hPa,relative_humidity_700hPa,relative_humidity_600hPa,'
    + 'cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility'; // 10
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function get(url, onWait) {
    for (let i = 0; ; i++) {
      let r;
      try { r = await fetch(url); } catch (e) { if (i >= 5) throw e; await sleep(2000 * (i + 1)); continue; }
      if (r.ok) { const j = await r.json(); return Array.isArray(j) ? j : [j]; }
      if (r.status === 429) {
        const why = (await r.text().catch(() => '')).toLowerCase();
        // The per-minute limit passes in a minute; the hourly and daily ones don't: give up and say so.
        if (/hourly|daily/.test(why)) throw new Error(/daily/.test(why) ? 'Open-Meteo daily limit reached (free tier): try again tomorrow' : 'Open-Meteo hourly limit reached (free tier): try again within the hour');
        if (i < 15) { onWait?.(); await sleep(61000); continue; }
      }
      throw new Error(`Open-Meteo ${r.status}: ${(await r.text()).slice(0, 120)}`);
    }
  }
  // pts: [[lat, lon], ...]. Returns one merged hourly record per point: { time, elevation, P, nP, gP (NBM's, GFS's), cloud, pop, fl, t850, t700,
  // t500, z850, z700, z500, ws850, wd850, ws700, wd700, rh925, rh850, rh700, rh600 (%), cl, cm, ch (low/mid/high cloud
  // %), vis (m), ws10, wd10, wg10 (surface wind 10 m up: HRRR then NBM; direction from; NBM gusts: km/h) } (arrays; null where nothing
  // has data).
  // host: Open-Meteo's archive of past forecasts (historical-forecast-api.open-meteo.com) for a replay of past days.
  async function fetchForcing(pts, { start, end, tz = 'America/Los_Angeles', batch = 50, onProgress, onWait, host = 'api.open-meteo.com' } = {}) {
    const out = new Array(pts.length);
    const span = `&start_date=${start}&end_date=${end}&timezone=${encodeURIComponent(tz)}`;
    let done = 0;
    for (let b0 = 0; b0 < pts.length; b0 += batch) {
      const B = pts.slice(b0, b0 + batch), ll = `latitude=${B.map((p) => p[0])}&longitude=${B.map((p) => p[1])}`;
      const base = `https://${host}/v1/forecast?${ll}${span}`;
      const nbm = await get(`${base}&models=ncep_nbm_conus&hourly=${NBM}`, onWait);
      const hrrr = await get(`${base}&models=gfs_hrrr&hourly=${PROFILE},wind_speed_10m,wind_direction_10m`, onWait); // (10)
      const gfs = await get(`${base}&models=gfs_seamless&hourly=${GFS}`, onWait);
      const sky = await get(`${base}&models=gfs_seamless&hourly=${SKY}`, onWait).catch(() => null); // optional: the light
      B.forEach((_, k) => {
        const n = nbm[k].hourly, h = hrrr[k].hourly, g = gfs[k].hourly, len = g.time.length, s = sky?.[k]?.hourly ?? {};
        const pick = (...srcs) => Array.from({ length: len }, (_, i) => { for (const [s, key] of srcs) { const v = s[key]?.[i]; if (v != null) return v; } return null; });
        const prof = (key) => pick([h, key], [g, key]);
        out[b0 + k] = {
          time: g.time, elevation: gfs[k].elevation,
          P: pick([n, 'precipitation'], [g, 'precipitation']), cloud: pick([n, 'cloud_cover'], [g, 'cloud_cover']), pop: pick([n, 'precipitation_probability']),
          // Each model's own precipitation too (null where it has none): how far apart they are is the map's model
          // agreement, part of its forecast confidence.
          nP: pick([n, 'precipitation']), gP: pick([g, 'precipitation']),
          fl: prof('freezing_level_height'), t850: prof('temperature_850hPa'), t700: prof('temperature_700hPa'), t500: prof('temperature_500hPa'),
          z850: [], z700: [], z500: [],
          ws850: prof('wind_speed_850hPa'), wd850: prof('wind_direction_850hPa'), ws700: prof('wind_speed_700hPa'), wd700: prof('wind_direction_700hPa'),
          // Surface wind: HRRR's (~48 h), then NBM's. Against NWAC's mountain stations HRRR's 10 m wind is less too-light
          // in strong wind than NBM's (21 Nov 2026, a week of hours); the map blends it with the free wind at the
          // ground's height, which is better still on exposed ground.
          ws10: pick([h, 'wind_speed_10m'], [n, 'wind_speed_10m']), wd10: pick([h, 'wind_direction_10m'], [n, 'wind_direction_10m']), wg10: pick([n, 'wind_gusts_10m']), hrrr10: true,
          rh900: pick([s, 'relative_humidity_900hPa']), rh800: pick([s, 'relative_humidity_800hPa']),
          rh925: pick([s, 'relative_humidity_925hPa']), rh850: pick([s, 'relative_humidity_850hPa']), rh700: pick([s, 'relative_humidity_700hPa']), rh600: pick([s, 'relative_humidity_600hPa']),
          cl: pick([s, 'cloud_cover_low']), cm: pick([s, 'cloud_cover_mid']), ch: pick([s, 'cloud_cover_high']), vis: pick([s, 'visibility']),
        };
      });
      done += B.length; onProgress?.(done, pts.length);
    }
    return out;
  }
  globalThis.SkiForcing = { fetchForcing };
})();
