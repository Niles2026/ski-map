// The ski-quality model, shared by the wallpaper (index.html) and the ski map (map.html).
// Plain script: sets globalThis.SkiModel. Its input is one location's merged hourly forcing from forcing.js
// (NBM precipitation; HRRR then GFS temperature profile, freezing level and winds).
(() => {
  const D2R = Math.PI / 180;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

  // How much the sun can do to the snow that day: its noon height at that date and latitude. Near the winter solstice
  // at 47°N it's only ~19–21° up and barely touches the snow (0); ~35° (late Feb) is half; ~50° (April) and up is full.
  function sunOf(iso, lat) {
    const d = new Date(iso + 'T12:00:00Z'), doy = Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5);
    const alt = 90 - lat + 23.44 * Math.sin(2 * Math.PI * (284 + doy) / 365);
    return { alt, s: clamp((alt - 21) / 28, 0, 1) };
  }

  // Temperature (°C) at height z (m) from the 850/700/500 hPa levels (their real heights when the model gives them);
  // below 850 hPa, 6.5 °C/km warmer going down.
  // (levels' result is one scratch array, refilled on every call: it's called ~1.5M times per gradesFor and five new
  // arrays each time was most of the garbage. Read it before the next levels() call and never keep it - ageSnow,
  // scoreDay, snowWalk, the meteogram and the snow fan in map.html all use it within the one hour.)
  const LV = [[0, 0], [0, 0], [0, 0]];
  function levels(F, i) {
    const t0 = F.t850[i]; if (t0 == null) return null;
    const t1 = F.t700[i], t2 = F.t500[i];
    LV[0][0] = F.z850[i] ?? 1450; LV[0][1] = t0; LV[1][0] = F.z700[i] ?? 3000; LV[1][1] = t1 ?? t0 - 10; LV[2][0] = F.z500[i] ?? 5600; LV[2][1] = t2 ?? t0 - 28;
    return LV;
  }
  function tempAt(L, z) {
    if (z <= L[0][0]) return L[0][1] + 0.0065 * (L[0][0] - z);
    for (let k = 1; k < 3; k++) if (z <= L[k][0]) return L[k - 1][1] + (L[k][1] - L[k - 1][1]) * (z - L[k - 1][0]) / (L[k][0] - L[k - 1][0]);
    return L[2][1];
  }
  // Snow-to-liquid ratio, Kuchera-style: from the warmest temperature between the slope and 500 hPa (a warm layer
  // aloft makes denser snow even when it's cold at the slope). 10.5:1 at −2 °C; −2 per degree warmer; colder, +0.4 per
  // degree up to 15:1. Fitted to last winter's NWAC stations (83 snowy days, 9 stations, measured new snow / gauge
  // water: mean 8.7:1): the old 12:1 at −2 °C, +0.6 a degree to 18:1 ran 2 points fluffy (cold storms most: 12.4
  // against 9.3 measured at −5 to −2 °C aloft); this one is within 1.5 in both halves of the winter. (Wind and
  // humidity as extra predictors didn't help on that data.)
  function kuchera(L, z) {
    let tmax = tempAt(L, z); for (const [hz, t] of L) if (hz > z) tmax = Math.max(tmax, t);
    const d = -2 - tmax;
    return Math.round(clamp(d >= 0 ? 10.5 + 0.4 * d : 10.5 + 2 * d, 4, 15));
  }
  // The ratio for hour i of a forecast: snow falling overnight (4 pm-8 am) comes out ~1 lighter. Last winter's 9 NWAC
  // stations split into overnight and daytime windows: overnight measured 10.7:1 against the formula's 9.2:1 (every
  // bootstrap resample too dense), daytime 9.6:1 against 8.7:1, and the daytime part already unbiased on held-out
  // dates. +1 overnight took the held-out overnight bias from -0.9 to 0.0 (day-to-day error about the same: it's noisy).
  const NIGHT_SLR = 1;
  function slrAt(F, i, L, z) { const h = +(F.time?.[i]?.slice(11, 13) ?? 12); return kuchera(L, z) + (h >= 16 || h < 8 ? NIGHT_SLR : 0); }
  // Wind at height z: 850 hPa below its height, 700 hPa above its height, blended between (as a vector).
  function windAt(F, i, z) {
    const z8 = F.z850[i] ?? 1450, z7 = F.z700[i] ?? 3000, w = clamp((z - z8) / (z7 - z8), 0, 1);
    const s8 = F.ws850[i], d8 = F.wd850[i], s7 = F.ws700[i] ?? s8, d7 = F.wd700[i] ?? d8;
    if (s8 == null || d8 == null) return null;
    const u = (1 - w) * s8 * Math.sin(d8 * D2R) + w * s7 * Math.sin(d7 * D2R), v = (1 - w) * s8 * Math.cos(d8 * D2R) + w * s7 * Math.cos(d7 * D2R);
    return [u, v];
  }
  // How much of the precipitation falls as snow at height z: all of it from 50 m below the freezing level up, none 550 m
  // below it, wet snow in between, half at the snow level (~300 m below freezing). A gradual change rather than the
  // old ±150 m switch: benchmarking against OpenSnow showed the switch called borderline storms all rain.
  // In dry air the snow level sits lower: falling snow cools the air it falls through by evaporating, toward its wet-bulb
  // temperature. The freezing level is lowered by 70% of the air's wet-bulb depression over the lapse rate, at most 400 m
  // (3 °C air at 60% humidity: ~270 m lower). In near-saturated air (the usual storm) nothing changes, so the rule
  // benchmarked against OpenSnow above stands.
  const snowFrac = (F, i, L, z) => {
    let fl = F.fl[i] ?? (L ? L[0][0] + L[0][1] / 0.0065 : null); if (fl == null) return 0;
    if (L) { const T = tempAt(L, z); if (T > 0) { const rh = rhAt(F, i, z); if (rh != null && rh < 97) fl -= Math.min(400, 0.7 * Math.max(0, T - wetBulb(T, rh)) / 0.0065); } }
    return clamp((z - (fl - 550)) / 500, 0, 1);
  };

  // ---------- The snow surface, aged. Hour by hour over the 5 days before iEnd, at height z (m), optionally on a slope
  // facing az (degrees: the way it faces) of `slope` degrees at lat/lon (for the sun on it):
  //  - new snow piles on at its own density (1000/SLR kg/m³); 3 cm or more buries a crust and starts a new layer;
  //  - the layer settles toward ~350 kg/m³, faster when warmer (a day at −5 °C takes fresh 80 kg/m³ snow to ~110);
  //  - wind of 30+ km/h moves the loose snow (packs it; scours windward, loads lee faces);
  //  - warmth (air above freezing, or the sun on that slope on a clear day) makes it moist; moist snow that refreezes is
  //    a melt-freeze crust; rain wets it (and crusts it when it freezes).
  // Returns the layer since the last crust (or 5 days): its depth (in), density, hours since it last snowed (≥0.5 cm),
  // whether a crust is on top, moist now, hours of wind on it and where from, and whether the sun/warmth softens the
  // slope during the day of iEnd (9 am–3 pm).
  function sunPos(t, lat, lon) { // 'YYYY-MM-DDTHH:00' Pacific clock time → { alt, az } (degrees)
    const mo = +t.slice(5, 7), off = mo >= 4 && mo <= 10 ? -7 : -8; // (DST roughly)
    const d = new Date(t.slice(0, 10) + 'T12:00:00Z'), doy = Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5);
    const dec = 23.44 * Math.sin(2 * Math.PI * (284 + doy) / 365) * D2R, ph = lat * D2R;
    const H = ((+t.slice(11, 13) + 0.5) + (lon - off * 15) / 15 - 12) * 15 * D2R;
    const sa = Math.sin(ph) * Math.sin(dec) + Math.cos(ph) * Math.cos(dec) * Math.cos(H), alt = Math.asin(clamp(sa, -1, 1));
    const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(ph) - Math.tan(dec) * Math.cos(ph)) / D2R + 180;
    return { alt: alt / D2R, az };
  }
  // lightHour's sun is always over the region's middle (47.5, -121.5), so it depends only on the hour: worked out once
  // per time string, not on each of gradesFor's ~100k lightHour calls. (Shared objects: lightHour only reads them.)
  const SUN_FIX = new Map(), SUN_NONE = { alt: 30, az: 180 };
  const sunFixed = (t) => { let s = SUN_FIX.get(t); if (!s) { s = sunPos(t, 47.5, -121.5); if (SUN_FIX.size > 5000) SUN_FIX.clear(); SUN_FIX.set(t, s); } return s; };
  // Wind: the snow it moves each hour grows with the cube of how far it blows past the speed that lifts the surface
  // snow (~25 km/h for fresh snow, more as it settles: ~50 km/h at 200 kg/m³), as much as there is loose snow to take.
  // Where it lands depends on the terrain (opt.ridgeDrop: metres below the nearest crest within ~500 m; below
  // treeline the trees catch most of it): `exposure` 0–1 scales how much a slope gets scoured or loaded.
  // Lee deposition by wind speed (U, km/h, the speed that moved the snow): in moderate wind the snow drops just over the
  // crest; the stronger it blows, the further the flow carries it before it separates from the slope and lets go, so
  // the deposit moves downslope (peak ~60 m below the crest at 40 km/h, ~120 m at 60, ~210 m at 90) and the slope
  // right under the crest gets less; past ~60 km/h some of it is blown clear or evaporates.
  function exposureOf(z, ridgeDrop, U = 40) {
    const ft = z / FT_M, trees = ft < 4500 ? 0.35 : ft < 5500 ? 0.35 + 0.65 * (ft - 4500) / 1000 : 1;
    const ex = Math.max(0, U - 30), peak = 30 + 3 * ex, width = 80 + 1.5 * ex, kept = clamp(1 - Math.max(0, U - 60) / 80, 0.35, 1);
    const ridge = ridgeDrop == null ? 0.6 : Math.max(0.1, Math.exp(-(((ridgeDrop - peak) / width) ** 2)));
    return ridge * trees * kept;
  }
  // Scouring on windward slopes: strongest near the crest, any speed.
  const scourOf = (z, ridgeDrop) => { const ft = z / FT_M; return (ft < 4500 ? 0.35 : ft < 5500 ? 0.35 + 0.65 * (ft - 4500) / 1000 : 1) * (ridgeDrop == null ? 0.6 : clamp(1 - ridgeDrop / 400, 0.3, 1)); };
  const FT_M = 0.3048;
  // Wet-bulb temperature (°C) from the air (°C) and relative humidity (%): Stull 2011. Without the humidity, the air.
  const wetBulb = (T, rh) => {
    if (rh == null) return T; const R = clamp(rh, 5, 100);
    return T * Math.atan(0.151977 * Math.sqrt(R + 8.313659)) + Math.atan(T + R) - Math.atan(R - 1.676331) + 0.00391838 * R ** 1.5 * Math.atan(0.023101 * R) - 4.686035;
  };
  function ageSnow(F, iEnd, z, opt = {}) {
    // wn: WindNinja's response on this run, by incoming direction (wn.r[k]: the run's mean wind / the area's input
    // wind, the wind from k × 360 / wn.r.length degrees), from tools/windtable.mjs - where there is one, the drifting on
    // the slope follows it (below) instead of the facing-and-ridge rule.
    const { az = null, slope = 30, lat = 47.5, lon = -121.5, dayStart = iEnd - 11, ridgeDrop = null, wn = null } = opt;
    let wnLoad = 0, wnScour = 0;
    const sl = slope * D2R, n = az == null ? null : [Math.sin(sl) * Math.sin(az * D2R), Math.sin(sl) * Math.cos(az * D2R), Math.cos(sl)];
    let water = 0, rho = 100, ageH = 999, crust = false, moist = 0, windH = 0, wu = 0, wv = 0, softens = false, moved = 0, movedSp = 0, warmSeen = false;
    // cycles: melt-freezes the crust on top has been through; meltDH / crustDH: how much melt went into it (°C-hours above
    // freezing, rain 4 a mm: rain soaks deeper), for how thick it froze; buryCm: snow on the crust since; rainOn: mm of
    // rain into the top since the last 10 cm of snow, snowAfter: cm of snow since that rain.
    let cycles = 0, meltDH = 0, crustDH = 0, buryCm = 0, rainOn = 0, snowAfter = 99, lastRain = -1;
    const short = iEnd - 120 < 0; // (the forecast doesn't reach 5 days back: older snow is there unseen)
    for (let i = Math.max(0, iEnd - 120); i <= Math.max(iEnd, dayStart + 15); i++) {
      if (F.P[i] === undefined) break;
      const L = levels(F, i); if (!L) continue;
      const P = F.P[i] ?? 0, T = tempAt(L, z), f = P > 0.05 ? snowFrac(F, i, L, z) : 0, s = P * f, r = P - s;
      // warmth on the surface, °C-like: the air, plus the sun on this slope through the cloud. Above freezing the air
      // counts at its wet-bulb temperature: in dry air the snow loses heat evaporating, so it stays frozen at a few
      // degrees above (Baker, night of 28-29 Nov 2026: +3 to +4 °C at Heather Meadows and Pan Dome but 37-44% humidity,
      // a wet bulb near −1 °C).
      let heat = T > 0 ? Math.min(T, wetBulb(T, rhAt(F, i, z))) : T;
      // (A clear night: the snow radiates its heat to the sky and freezes below the air's temperature, up to ~6 °C under
      // a clear sky - so it refreezes at +2 to +4 °C air.)
      const sp = n ? sunPos(F.time[i], lat, lon) : sunFixed(F.time[i]);
      if (sp.alt <= 0) heat -= 6 * (1 - (F.cloud[i] ?? 60) / 100);
      if (n) { if (sp.alt > 2) { const ca = Math.cos(sp.alt * D2R), cosI = n[0] * ca * Math.sin(sp.az * D2R) + n[1] * ca * Math.cos(sp.az * D2R) + n[2] * Math.sin(sp.alt * D2R); heat += 9 * Math.max(0, cosI) * (1 - (F.cloud[i] ?? 60) / 100); } }
      if (i > iEnd) { if (i >= dayStart + 9 && heat > 0.5 && water > 0) softens = true; continue; } // (later in the day: only whether it softens)
      if (s > 0.05) {
        const k = slrAt(F, i, L, z), cm = s * k / 10;
        if (crust && (buryCm += cm) >= 3) { crust = false; water = 0; windH = 0; wu = wv = 0; moved = 0; cycles = 0; crustDH = 0; meltDH = 0; } // a new layer on the buried crust
        rho = water + s > 0 ? (rho * water + (1000 / k) * s) / (water + s) : 1000 / k; water += s;
        if (cm >= 0.5) ageH = 0; else ageH++;
        if ((snowAfter += cm) >= 10) rainOn = 0; // (10 cm on it: the rained-on snow is below what you ski)
      } else ageH++;
      // Rain soaks into the snow: the same depth, heavier (5 mm into 10 cm of 14:1 snow takes it from ~70 to ~105 kg/m³).
      if (r > 0.05) { if (water > 0) { rho = Math.min(550, rho * (water + r) / water); water += r; } rainOn += r; snowAfter = 0; lastRain = i; }
      if (r > 0.3 || heat > 0.5) warmSeen = true; // (rain or a thaw anywhere in what we can see: whatever was there before may have crusted)
      if (water <= 0) continue;
      rho += (350 - rho) * 0.006 * Math.exp(0.12 * Math.min(T, 0));               // settling
      const w = windAt(F, i, z);
      if (w && !crust) {
        const sp = Math.hypot(w[0], w[1]), ut = clamp(25 + 0.25 * (rho - 100), 25, 60); // km/h that lifts this snow
        if (sp > ut) {
          const loose = water / Math.max(rho, 50) * 100, cm = Math.min(loose * 0.25, 1e-5 * (sp ** 3 - ut ** 3)); // cm of snow moved this hour
          moved += cm; movedSp += sp * cm; windH++; wu += w[0] * cm; wv += w[1] * cm; rho = Math.min(350, rho + 3 + cm * 4); // (drifted snow packs denser)
          // WindNinja on this run: how exposed it is to a wind from this direction (its mean wind over the area's, for
          // that direction). WindNinja's mass-conserving solve has no flow separation, so its speeds are the same with the
          // wind reversed (the table repeats every 180°): it says how exposed a slope is, not whether it's lee or
          // windward. So it scales the stripping on windward slopes (a run at 1.3x the area's wind as the rule assumes,
          // half to 1.5 times that); lee loading stays with the facing-and-ridge rule.
          if (wn) {
            const n = wn.r.length, x = ((Math.atan2(w[0], w[1]) / D2R + 360) % 360) / 360 * n, k0 = Math.floor(x) % n, f = x - Math.floor(x);
            const r = wn.r[k0] * (1 - f) + wn.r[(k0 + 1) % n] * f;
            wnScour += cm * clamp(r / 1.3, 0.5, 1.5); wnLoad += cm;
          }
        }
      }
      if (r > 0.3) moist = 6;                                                       // rain on it
      if (heat > 0.5) { moist = Math.min(6, moist + 1); rho = Math.min(450, rho + 3); if (i >= dayStart + 9 && i <= dayStart + 15) softens = true; }
      if (moist > 0) meltDH += Math.max(0, heat - 0.5) + (r > 0.05 ? 4 * r : 0);
      if (moist > 0 && heat < -1) { crust = true; moist = 0; cycles++; crustDH += meltDH; meltDH = 0; buryCm = 0; } // refroze: a crust
    }
    // Snow moved past this slope, and what the terrain does with it: lee slopes gain it (loaded), windward ones lose it.
    const windKmh = moved > 0 ? movedSp / moved : 0, exposure = exposureOf(z, ridgeDrop, windKmh), windFrom = moved > 0.05 ? (Math.atan2(wu, wv) / D2R + 360) % 360 : null;
    const facing = windFrom == null || az == null ? 90 : angDiff(az, windFrom); // <60 windward, >120 lee
    const lee = facing > 120 ? 1 : facing > 60 ? (facing - 60) / 60 * 0.6 : 0, windward = facing < 60 ? 1 : 0;
    // (With WindNinja: the stripping scaled by the run's exposure, moved-weighted over the hours that blew - wnLoad is
    // the moved total it was counted over.)
    const wnK = wn && wnLoad > 0 ? wnScour / wnLoad : 1;
    const loadIn = moved * exposure * lee / 2.54, scourIn = moved * scourOf(z, ridgeDrop) * windward * wnK / 2.54;
    const recentIn = Math.max(0, water / Math.max(rho, 50) * 100 / 2.54 - scourIn * 0.8);
    // unseenSoft: the snow under what we can see is older than the forecast reaches, and nothing we can see would have
    // crusted it (no rain, no thaw on this slope, no crust): it's likely still settled snow, not firm.
    const unseenSoft = short && !warmSeen && !crust;
    // Breakable: a thin crust (under ~12 °C-hours of melt went into it: an overcast +2 °C afternoon, not a sunny day or
    // real rain) over 2"+ of softer snow that won't hold you when it breaks.
    const breakable = crust && crustDH < 12 && recentIn >= 2;
    return { az, recentIn, rho, ageH, crust, moist: moist > 0, windH, windFrom, movedIn: moved / 2.54, driftKmh: windKmh, exposure, facing, loadIn, scourIn, softens, unseenSoft, warmSeen, cycles, crustDH, breakable, rainOn, snowAfterCm: rainOn > 0 ? snowAfter : 99, rainAgeH: lastRain >= 0 ? iEnd - lastRain : 999 };
  }

  // One location, one elevation band (lo–hi, m), one day (i0: that day's midnight in the hourly series).
  function scoreDay(F, i0, lo, hi, sunS) {
    const mid = (lo + hi) / 2;
    let water = 0, rain = 0, wu = 0, wv = 0, ws = 0, popW = 0, popN = 0;
    const snowHrs = [];
    for (let i = i0 - 10; i < i0 + 14; i++) {                  // 2 PM the day before to 2 PM
      const P = F.P[i]; if (P == null || P <= 0.05) continue;
      const L = levels(F, i), f = snowFrac(F, i, L, mid), s = P * f;
      water += s; rain += P - s;
      if (s > 0 && L) {
        snowHrs.push([s, tempAt(L, mid), slrAt(F, i, L, mid), i]);
        const w = windAt(F, i, mid); if (w) { wu += w[0] * s; wv += w[1] * s; ws += Math.hypot(w[0], w[1]) * s; }
        if (F.pop[i] != null) { popW += F.pop[i] * s; popN += s; }
      }
    }
    let early = 0, late = 0, ew = 0, lw = 0, acc = 0;
    for (const [s, t] of snowHrs) { if (acc + s / 2 < water / 2) { early += t * s; ew += s; } else { late += t * s; lw += s; } acc += s; }
    const rsu = ew > 0 && lw > 0 ? late / lw - early / ew : 0;      // negative: cooled as it snowed (right-side-up)
    // The ratio you ski: what's in the top RIDE_CM your skis sink through, hour by hour from 9 am to 2 pm, averaged.
    // At 9 that's the snow that fell by morning; snow falling during the day takes over that layer as it piles up
    // (a light shower barely; 2 cm an hour is half of it by noon). Where nothing fell by morning, the day's own.
    const RIDE_CM = 20;
    let nW = 0, nK = 0; for (const [s, , k, i] of snowHrs) if (i < i0 + 9) { nW += s; nK += k * s; }
    const kNight = nW > 0 ? nK / nW : null;
    let slrSum = 0, slrN = 0, dCm = 0, dW = 0, dK = 0;
    for (let t = i0 + 9; t <= i0 + 14; t++) {
      const kDay = dW > 0 ? dK / dW : null, f = Math.min(1, dCm / RIDE_CM);
      const k = kNight == null ? kDay : kDay == null ? kNight : f * kDay + (1 - f) * kNight;
      if (k != null) { slrSum += k; slrN++; }
      for (const [s, , kk, i] of snowHrs) if (i === t) { dCm += s * kk / 10; dW += s; dK += kk * s; }
    }
    const slr = slrN > 0 ? slrSum / slrN : (() => { const L = levels(F, i0 + 12); return L ? kuchera(L, mid) : 10; })();
    let depth = 0; for (const [s, , k] of snowHrs) depth += s * k / 10; // cm, each hour at its own ratio
    let cloud = 0, cn = 0, dayP = 0, dayFl = -1e9;
    for (let i = i0 + 9; i < i0 + 15; i++) { const c = F.cloud[i]; if (c != null) { cloud += c; cn++; } dayP += F.P[i] ?? 0; dayFl = Math.max(dayFl, F.fl[i] ?? -1e9); }
    cloud = cn ? cloud / cn : 60;
    const windKmh = water > 0 ? ws / water : 0, daySnowLine = dayFl - 300;
    // Rain still on top: what fell after the last 5 cm (2") of snow - rain since buried under that much snow is a crust
    // under the new snow, not wet snow you ski on (Baker 27 Nov 2026: rain then 4-7" of snow skied as "nice light pow",
    // the crust felt only in the steep chutes; the whole day's rain had cut the grade by a third).
    let rainTop = 0;
    for (let i = i0 + 13, cm = 0; i >= i0 - 10 && cm < 5; i--) {
      const P = F.P[i]; if (P == null || P <= 0.05) continue;
      const L = levels(F, i), f = snowFrac(F, i, L, mid); rainTop += P * (1 - f); if (L) cm += P * f * slrAt(F, i, L, mid) / 10;
    }
    // Storm total: fresh snow back to the last full dry day (24 h without precipitation), at most 5 days. No settlement.
    let stormCm = 0;
    for (let i = i0 + 13, dry = 0; i >= Math.max(0, i0 + 13 - 120) && dry < 24; i--) {
      const P = F.P[i]; if (P == null) break;
      if (P <= 0.1) { dry++; continue; } dry = 0;
      const L = levels(F, i); if (!L) continue;
      stormCm += P * snowFrac(F, i, L, mid) * slrAt(F, i, L, mid) / 10;
    }
    stormCm = Math.max(stormCm, depth);
    // Density: 12:1 (8%) or drier is full marks, 9:1 (11%) about half, 6:1 (17%) cement.
    // Snow that counts: the last 24 h, plus the older snow still loose on top (aged: ageSnow), counted by how loose it
    // still is (light and recent nearly in full, dense or crusted hardly) - so a cold dry day doesn't wipe it out.
    const ag = ageSnow(F, i0 + 11, mid);
    const older = Math.max(0, ag.recentIn * 2.54 - depth);
    // (Older snow we can't see, cold since: counted as ~12 cm of settled snow, ~200 kg/m³.)
    const fresh = depth + 0.7 * older * clamp((260 - ag.rho) / 150, 0.1, 1) * (ag.crust ? 0.25 : 1) + (ag.unseenSoft ? 0.7 * 12 * 0.4 : 0);
    // Graded on the snow you ski - the soft layer on top - not what's under it (the user, Baker 27 Nov 2026: "the only
    // thing we care about is the snow we interact with", 4-7" of light snow on a buried crust skiing in the 70s): half
    // marks by ~3" of it, ~80% by 7" (was ~9" for half); 11:1 or lighter full, 8:1 about half (was 12:1 and 9:1).
    // (On steep runs a thin layer over a crust skis as the crust: the run's own steepness counts it, runScoreRaw.)
    // A supportive base: new snow on older snow that has been rained into or thawed and settled dense (not a crust on
    // top) - the skis ride the top few cm on a cushion, soft and fast, so a thin layer skis like a few inches more and its
    // own density matters less (NWAC's forecaster at Artist Point, 27 Nov 2026: "5cm of 4F moist new snow over 60cm of
    // 1F melt forms ... ski pen 5cm ... the dense, wet snow provided a nice cushion"; the user found it soft and fast).
    // (soft snow on top: today's or what's still loose from the days before - the day after kept its 2" soft under high
    // cloud, Baker 28 Nov)
    const support = fresh >= 3 && !ag.crust && (ag.warmSeen || ag.rho >= 250);
    const score = (1 - Math.exp(-(fresh + (support ? 10 : 0)) / 12)) * Math.max(clamp((slr - 4) / 7, 0.35, 1), support ? 0.75 : 0) * (rsu < -1.5 ? 1.08 : rsu > 1.5 ? 0.85 : 1)
      // (rain still on top: eased in from 1.5 mm, a third off by 4, three quarters by 8 - was a step at 1.5 mm: Ptarmigan
      // Bowl 27 Nov, 1.6 mm mixed into the last snow, skied soft and fast)
      * (1 - 0.35 * sstep(1.5, 4, rainTop) - 0.4 * sstep(4, 8, rainTop)) * (windKmh > 50 ? 0.7 : windKmh > 35 ? 0.85 : 1)
      * (daySnowLine > mid && cloud < 50 ? 1 - 0.08 - 0.17 * sunS : 1); // above freezing and clear: warms the snow, more so with a high sun
    // Confidence: NBM's chance of precipitation while it snowed (when the snow is enough to matter).
    const pGood = score >= 0.45 && (depth >= 10 || stormCm >= 15) ? (popN ? popW / popN / 100 : 0.5) : 0;
    return {
      score, depthIn: depth / 2.54, stormIn: stormCm / 2.54, slr: Math.round(slr), dens: Math.round(100 / slr), rsu, rain, rainTop, support, pGood,
      windFrom: (Math.atan2(wu, wv) / D2R + 360) % 360, // averaged as "from" vectors, so this is where it blew from
      windKmh, cloud, dayP, daySnowLine, anyWind: Math.hypot(wu, wv) > 0.05,
      aged: ag, // the surface layer, aged (flat: no sun)
    };
  }

  // One band's 8 aspects (N, NE, … NW) graded 0–1 (~0.22 up is amber/fair, ~0.4 up green/good): the band's snow score,
  // then windward faces scoured and lee faces loaded when it blew, south faces crusted on a clear day (by the sun's
  // height), north kept cold, and rain halving it.
  function gradeBand(b) {
    const q = [];
    for (let s = 0; s < 8; s++) {
      const az = s * 45; let m = 1;
      // (Lee slopes hold the better snow, but on a loading day - new or storm snow being blown in - that snow is the
      // slab building: no bonus then.)
      // (windward: wind-stripped and packed in from ~25 km/h, 45% off by 50 - was 45% off from 20 km/h: Ptarmigan Bowl,
      // facing a 36 km/h SW wind on 27 Nov, skied soft and fast)
      if (b.anyWind && b.windKmh >= 20) { const d = angDiff(az, b.windFrom), loading = (b.depthIn ?? 0) >= 6 || (b.stormIn ?? 0) >= 12; m *= d < 50 ? 1 - 0.45 * sstep(25, 50, b.windKmh) : d > 120 && !loading ? 1.15 : 1; }
      if (b.cloud < 50) { const d = angDiff(az, 180), k = b.sunS ?? 1; m *= d < 60 ? 1 - 0.35 * k : d > 120 ? 1 + 0.1 * k : 1; }
      if ((b.rainTop ?? b.rain) > 3) m *= 0.5; // (rain still on top: buried rain is a crust under the new snow)
      q.push(clamp(b.score * m, 0, 1));
    }
    return q;
  }
  // A region's bands together; on a day where nothing reaches amber, the best of it is lifted to amber: the least bad.
  function grade(bands) {
    const q = bands.flatMap(gradeBand), top = Math.max(...q);
    if (top < 0.22 && top > 0) for (let i = 0; i < q.length; i++) q[i] = q[i] >= top * 0.75 ? 0.25 + 0.06 * (q[i] / top) : 0;
    return q;
  }

  // What the snow will be like (b from scoreDay plus sunS, at elevation z in m): key for an icon, and a label. With st
  // (ageSnow for that slope's aspect), the aged surface decides once there's little new snow: preserved or settled
  // powder, wind-affected, melt-freeze crust or corn, or firm old snow.
  // A crust on top: rain crust (rained into the top, not buried since), breakable (thin, over softer snow) or melt-freeze;
  // corn only once it has melted and refrozen twice or more and the sun softens it (a first cycle is still a crust going
  // soft, amber); softening under cloud is warm air wetting it, not corn.
  function crustType(st, b) {
    const what = st.rainOn >= 1 && st.snowAfterCm < 10 ? 'RAIN CRUST' : st.breakable ? 'BREAKABLE CRUST' : 'MELT-FREEZE';
    if (!st.softens) return { key: 'crust', label: what };
    if (!(b.cloud < 50 && (b.sunS ?? 0) > 0.4)) return { key: 'crust', label: `${what}, WET MIDDAY` };
    if (st.breakable) return { key: 'crust', label: `${what}, SOFTENS` };
    return st.cycles >= 2 ? { key: 'corn', label: 'CORN' } : { key: 'corn', label: 'EARLY CORN' };
  }
  // (Labels are short, in skiers' words. map.html's snowCol reads some of them: CORN at the start, POWDER, DAMP, SLAB,
  // and the age as ', N DAYS' at the end.)
  function snowType(b, z, st) {
    if (b.rain > 3 && b.rain > b.depthIn * 25.4 / Math.max(b.slr, 1)) return { key: 'rain', label: 'RAIN-SOAKED' }; // more of it fell as rain than as snow
    // Rain into the top of the snow with under 10 cm of snow on it since - whatever fell before it, powder included:
    // a crust once it refreezes, a few inches on a rain crust, or soaked (3 mm+) / dampened while it's still wet.
    if (st && st.rainOn >= 1 && st.snowAfterCm < 10) {
      // (a rain crust from an earlier storm - the rain over a day before - is the old crust under that storm's snow)
      if (st.snowAfterCm >= 2.5) return { key: 'crust', label: `${Math.round(st.snowAfterCm / 2.54)}" ON ${(st.rainAgeH ?? 0) > 24 ? 'OLD' : 'RAIN'} CRUST` };
      if (st.crust) return crustType(st, b);
      return st.rainOn >= 3 ? { key: 'rain', label: 'RAIN-SOAKED' } : { key: 'heavy', label: 'RAIN-DAMPENED' };
    }
    if (b.depthIn >= 4) {
      if (b.windKmh >= 35) return { key: 'wind', label: 'WIND-AFFECTED' };
      if (b.slr >= 12) return { key: 'powder', label: 'POWDER' };
      if (b.slr >= 9) return { key: 'medium', label: 'MEDIUM-DENSITY' };
      return { key: 'heavy', label: 'HEAVY, WET' };
    }
    if (st) {
      const days = st.ageH < 999 ? Math.max(1, Math.round(st.ageH / 24)) : null, old = days ? `, ${days} DAY${days > 1 ? 'S' : ''}` : '';
      if (st.crust) return crustType(st, b);
      // Wind, by how much snow it moved here (inches, after the terrain's share): loaded lee slopes (a slab likely when
      // it's a lot), scoured windward ones, cross-loaded sides.
      if (st.loadIn >= 6) return { key: 'wind', label: 'WIND SLAB' };
      if (st.loadIn >= 2) return { key: 'wind', label: 'WIND-LOADED' };
      if (st.scourIn >= 1.5) return { key: 'wind', label: 'SASTRUGI' };
      if (st.facing >= 60 && st.facing <= 120 && st.movedIn * st.exposure >= 2) return { key: 'wind', label: 'CROSS-LOADED' };
      if (st.recentIn >= 2) {
        if ((st.moist || st.softens) && st.rho >= 170) return { key: 'heavy', label: 'HEAVY, WET' };
        if (st.softens) return { key: 'settled', label: 'DAMP POWDER' };
        if (st.rho < 125) return { key: 'powder', label: `COLD POWDER${old}` };
        if (st.rho < 200) return { key: 'settled', label: `SETTLED POWDER${old}` };
        return { key: 'settled', label: `DENSE, SETTLED${old}` };
      }
      // (Softening with no refreeze behind it yet: the first melt, not corn.)
      if (st.softens && b.cloud < 50) return { key: 'corn', label: 'SUN-SOFTENED' };
      if (st.unseenSoft) return { key: 'settled', label: st.recentIn >= 0.5 ? 'DUST ON SETTLED' : 'SETTLED' };
      return { key: 'firm', label: 'FIRM' };
    }
    const warm = b.daySnowLine > z; // above freezing at the run by day
    if (b.stormIn >= 4) return warm ? { key: 'crust', label: 'STORM SNOW, CRUSTING' } : { key: 'settled', label: 'SETTLED POWDER' };
    if (warm && b.cloud < 50) return (b.sunS ?? 0) > 0.4 ? { key: 'corn', label: 'SUN-SOFTENED' } : { key: 'crust', label: 'SUN CRUST' };
    return { key: 'firm', label: 'FIRM' };
  }
  // Too much snow: deep new snow bogs you down on low angles, and loads steep slopes (avalanche); a high NWAC danger
  // (3 considerable, 4 high) counts against steep terrain. Multiplies a grade (slope in degrees, depths in inches).
  function loadFactor(slope, d24, storm, danger = 0) {
    let f = 1;
    if (slope < 25 && d24 > 16) f *= 1 - Math.min(0.6, (d24 - 16) / 20);
    if (slope > 33) { const load = Math.max((d24 - 10) / 14, (storm - 24) / 24); if (load > 0) f *= 1 - Math.min(0.7, load * 0.7); }
    if (danger >= 3 && slope > 30) f *= danger >= 4 ? 0.15 : 0.5; else if (danger === 2 && slope > 35) f *= 0.8;
    return f;
  }

  // ---------- Light: what a skier sees at height z. Two things matter: whether the sun reaches you (you can see your
  // shadow, so the snow has definition) and how far you can see (inside the cloud deck, or in heavy snowfall, the
  // distant features go).
  // The cloud deck from the humidity profile (standard heights of 925/850/700/600 hPa): cloud where it's near
  // saturated, its thickness scaled by the model's low/mid cloud amount.
  // Six levels (925/900/850/800/700/600 hPa) when the forecast has them, else four.
  const RH_Z = [760, 1450, 3000, 4200], RH_Z6 = [760, 990, 1450, 1950, 3000, 4200];
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const R6 = [0, 0, 0, 0, 0, 0], R4 = [0, 0, 0, 0]; // (rhAt's levels: scratch, refilled each call - it runs on every cloudAt)
  function rhAt(F, i, z) {
    const six = F.rh900?.[i] != null && F.rh800?.[i] != null, Z = six ? RH_Z6 : RH_Z, R = six ? R6 : R4;
    if (six) { R[0] = F.rh925?.[i]; R[1] = F.rh900[i]; R[2] = F.rh850?.[i]; R[3] = F.rh800[i]; R[4] = F.rh700?.[i]; R[5] = F.rh600?.[i]; }
    else { R[0] = F.rh925?.[i]; R[1] = F.rh850?.[i]; R[2] = F.rh700?.[i]; R[3] = F.rh600?.[i]; }
    for (let k = 0; k < R.length; k++) if (R[k] == null) return null;
    if (z <= Z[0]) return R[0];
    for (let k = 1; k < Z.length; k++) if (z <= Z[k]) return R[k - 1] + (R[k] - R[k - 1]) * (z - Z[k - 1]) / (Z[k] - Z[k - 1]);
    return R[R.length - 1] - (z - Z[Z.length - 1]) * 0.01; // drying above 600 hPa
  }
  // (CLOUD: the humidity where cloud starts / is full, and how the model's low / mid / high cloud amount scales it;
  // exported so the benchmark tools can try others.)
  // Aloft (from zu, over the next km) cloud forms at a lower humidity: r0u / r1u there. (Fitted toward meteoblue's
  // cloud-by-height meteograms, 5 Cascades / Olympics sites 22-27 Nov 2026, which carry more cloud at 3-4.5 km than the
  // GFS humidity gave: agreement 60.5% -> 63.7%, with Stampede Pass last winter and the webcam noons held level.)
  const CLOUD = { r0: 88, r1: 98, a: 0.25, b: 0.9, zm: 2500, zh: 1e9, hw: 0, zu: 3000, r0u: 74, r1u: 86 };
  function cloudAt(F, i, z) { // 0–1: how much you're in cloud at z
    const rh = rhAt(F, i, z); if (rh == null) return null; const q = CLOUD, u = sstep(q.zu, q.zu + 1000, z);
    const amt = Math.max(F.cl?.[i] ?? 0, z > q.zm ? F.cm?.[i] ?? 0 : 0, z > q.zh ? (F.ch?.[i] ?? 0) * q.hw : 0) / 100;
    const own = sstep(q.r0 + (q.r0u - q.r0) * u, q.r1 + (q.r1u - q.r1) * u, rh) * clamp(q.a + q.b * amt, 0, 1);
    // meteoblue's cloud cover at this height, where its meteogram was opened nearby (F.mb: { c: the capture, w: its
    // weight, 1 close by, fading with distance}); ours where it has no hour.
    const m = F.mb && mbCover(F.mb.c, F.time?.[i], z);
    return m == null ? own : F.mb.w * m + (1 - F.mb.w) * own;
  }
  // A meteogram capture: { t0: 'YYYY-MM-DDTHH:MM' (local), km: [level heights, bottom up], rows: [one letter per hour,
  // 'a' + cover / 5 %] }. Cover (0–1) at height z (m) at local time t, or null outside its hours.
  // The capture's hour for time t, worked out once per (capture, time) rather than a Date.parse on every cloudAt: kept
  // in a WeakMap, not on the capture, since captures are JSON-saved to localStorage and captures.json (a Map would come
  // back as {}), and dropped with the capture. cloudAt asks for the same (capture, time) 15-50 times in a row (lightHour's
  // levels above, lightDay's deck scan), so the last answer is kept in front of it. (A capture's t0 never changes.)
  const MB_H = new WeakMap(); let MB_LC = null, MB_LT = null, MB_LH = 0;
  const mbRow = (c, r, h) => (c.rows[r].charCodeAt(h) - 97) * 0.05;
  function mbCover(c, t, z) {
    if (!c || !t) return null;
    c.ms ??= Date.parse(c.t0 + ':00Z');
    let h;
    if (c === MB_LC && t === MB_LT) h = MB_LH;
    else {
      let H = MB_H.get(c); if (!H) MB_H.set(c, (H = new Map()));
      h = H.get(t); if (h === undefined) { h = Math.round((Date.parse(t + ':00Z') - c.ms) / 3600e3); H.set(t, h); }
      MB_LC = c; MB_LT = t; MB_LH = h;
    }
    if (!(h >= 0 && h < c.rows[0].length)) return null;
    const K = c.km, n = K.length, km = z / 1000;
    if (km <= K[0]) return mbRow(c, 0, h); if (km >= K[n - 1]) return mbRow(c, n - 1, h);
    let r = 0; while (r < n - 2 && km > K[r + 1]) r++;
    const f = (km - K[r]) / (K[r + 1] - K[r]); return (1 - f) * mbRow(c, r, h) + f * mbRow(c, r + 1, h);
  }
  // One hour at height z: inCloud (0–1), shadow (0–1: direct sun reaches you), visKm (how far you can see).
  // o (optional): the slope, { az: the way it faces, slope: degrees }. Aspect then counts three ways (weighted by
  // judgment, not fitted: the webcams and stations it was tested on don't say which way they face):
  //  - windward faces sit in cloud more (the air lifted up them cools and condenses): the deck there acts ~250 m lower
  //    in a 40 km/h wind, lee faces ~250 m higher (the air sinking off the crest dries out), less in lighter wind;
  //  - a face the low winter sun doesn't reach (shaded by its own angle, or by the skyline: o.hz) has no shadows: flat
  //    light even when clear;
  //  - in strong wind with new snow (2+ mm water in the last 24 h) blowing snow cuts how far you see on windward faces
  //    (~5 km at 50 km/h, ~1.5 km at 70, ~0.5 km at 80+), less across the wind, not in the lee.
  function lightHour(F, i, z, sunUp = 1, o = null) {
    let zc = z, wf = 0, wsp = 0;
    if (o?.az != null) {
      const w = windAt(F, i, z);
      if (w) { wsp = Math.hypot(w[0], w[1]); const from = (Math.atan2(w[0], w[1]) / D2R + 360) % 360; wf = Math.cos(angDiff(o.az, from) * D2R) * clamp(wsp / 40, 0, 1) * clamp((o.slope ?? 25) / 30, 0.3, 1); zc = z + 250 * wf; }
    }
    const inC = cloudAt(F, i, zc); if (inC == null) return null;
    // (cloud above you: a deck up at 3.5-5 km - cirrostratus, thin ice cloud - takes only part of the sun, down to 30%
    // of a low deck's cut by 5 km: Baker 27 Nov 2026 had "wispy high clouds" and good light on most runs where a deck
    // modelled at ~16,000 ft called them flat all day)
    let above = 0; for (let h = zc + 150; h <= 5500; h += 250) above = Math.max(above, (cloudAt(F, i, h) ?? 0) * (1 - 0.7 * sstep(3500, 5000, h)));
    const P = F.P?.[i] ?? 0, hi = (F.ch?.[i] ?? 0) / 100;
    // The model's low cloud over you dims the sun along its slanted path: the lower the sun (winter), the longer the
    // way through the layer (1 / sin of its height). Tested on 284 webcam noons (Aug–Nov 2026, sun 22–54° up): sun vs
    // flat light right 82% -> 85%, holding up as the sun got lower. (Mid / high cloud the same way made it worse.)
    const spos = F.time?.[i] ? sunFixed(F.time[i]) : SUN_NONE, sa = spos.alt, path = Math.min(4, 1 / Math.sin(Math.max(sa, 5) * D2R));
    const lowDim = (F.cl?.[i] ?? 0) / 100 * (1 - inC) * (1 - Math.exp(-0.2 * path));
    let onSlope = 1; // the sun on this face: none when it faces away from a low sun
    if (o?.az != null && o.slope != null) { const sl = o.slope * D2R, ca = Math.cos(sa * D2R); const cosI = Math.sin(sl) * Math.sin(o.az * D2R) * ca * Math.sin(spos.az * D2R) + Math.sin(sl) * Math.cos(o.az * D2R) * ca * Math.cos(spos.az * D2R) + Math.cos(sl) * Math.sin(sa * D2R); onSlope = sstep(0.02, 0.15, cosI); }
    // Terrain shading: o.hz, the skyline's height (degrees) in 24 directions from north (horizon.mjs): the sun behind a
    // ridge leaves the slope in shade.
    if (o?.hz?.length === 24) { const a = ((spos.az % 360) + 360) % 360 / 15, k0 = Math.floor(a) % 24, fr = a - Math.floor(a), hh = o.hz[k0] * (1 - fr) + o.hz[(k0 + 1) % 24] * fr; onSlope *= sstep(hh - 0.5, hh + 1.5, sa); }
    const direct = sunUp * onSlope * (1 - inC) * (1 - above) * (1 - lowDim) * (1 - 0.3 * hi) * (P > 0.3 ? 0.35 : 1); // thin cirrus still casts a shadow (was 0.45: Baker 27 Nov)
    // A shaded face still reads well when it sees open sky toward the sun's side: the bright sky there and the sunlit
    // slopes and cloud light it from one side, so the snow keeps its texture. Boxed in on that side (a wall to the south
    // and a ridge to the west), only the dull even sky overhead lights it: flat. (Baker 27 Nov 2026: Corner Pocket -
    // skyline 22-26° south and 15-18° west and northwest - flat; Heli Run, Barometer, Safety Line, walled only to the
    // south, fine. They were all "flat" here before.) open: how open that skyline is (a direction under ~5° fully, over
    // ~20° not at all); unknown skyline: half.
    let open = 0.5;
    // (the sky from the sun's bearing round through the west to the north: the afternoon's bright sky and the sunlit
    // slopes across the valley - Corner Pocket's ridge at 15-18° there, against 0-10° above the runs that read well)
    if (o?.hz?.length === 24) { let s = 0, n = 0; for (let k = 0; k < 24; k++) { const d = ((k * 15 - spos.az) % 360 + 360) % 360; if (d > 150) continue; s += 1 - sstep(5, 20, o.hz[k]); n++; } open = n ? s / n : 0.5; }
    const sky = sunUp * sstep(-2, 6, sa) * (1 - onSlope) * (1 - inC) * (1 - above) * (1 - lowDim) * (P > 0.3 ? 0.35 : 1) * Math.min(1, 1.6 * open) * SKY_DEF;
    const shadow = Math.max(direct, sky);
    // In cloud: ~1 km, more toward its edge (Stampede Pass last winter mostly reported ½–3 mi inside the deck; the
    // whiteouts come from heavy snowfall and the model's own visibility, below).
    let vis = inC > 0.15 ? 1 + 2 * (1 - inC) ** 2 : 30;
    if (P > 0.1) vis = Math.min(vis, clamp(1.2 / P, 0.2, 20));                    // snowfall: ~1 km at 1 mm/h
    // The model's own (HRRR/GFS, at its ground): within 400 m of its ground, or in cloud below it (valley fog). Out of
    // cloud while it snows it's left out: the models' visibility drops to ~60 m in any snow, so the snowfall rate
    // above says how far you see under the deck.
    const dg = z - (F.elevation ?? 0);
    if (F.vis?.[i] != null && (Math.abs(dg) < 400 || (dg < 0 && inC > 0.15)) && (inC > 0.15 || P <= 0.1)) vis = Math.min(vis, F.vis[i] / 1000);
    if (wsp >= 40 && wf > -0.2) { let p24 = 0; for (let k = Math.max(0, i - 24); k <= i; k++) p24 += F.P?.[k] ?? 0; if (p24 >= 2) { const bs = clamp(5 * Math.exp(-(wsp - 50) / 17), 0.5, 15), exp = clamp(wf + 0.3, 0, 1); vis = Math.min(vis, bs + (30 - bs) * (1 - exp)); } } // blowing snow
    return { inCloud: inC, shadow, visKm: vis, shade: sky > direct };
  }
  const SKY_DEF = 0.75; // (how good the best-lit shade reads, against the sun's own shadows: 1)
  // The ski day (9 am–3 pm) at height z: means of the hours, the deck's base and top, and a plain verdict.
  // o.noDeck: only the means are wanted (runScore), so the deck scan - up to 48 cloudAt calls an hour, most of the cost -
  // is skipped. Such a result has base/top null, below false and a label that may be wrong: never show or keep it.
  function lightDay(F, i0, z, o = null) {
    let n = 0, inC = 0, sh = 0, lv = 0, shade = 0; const bases = [], tops = [];
    for (let i = i0 + 9; i <= i0 + 15; i++) {
      const L = lightHour(F, i, z, 1, o); if (!L) continue;
      n++; inC += L.inCloud; sh += L.shadow; lv += Math.log(L.visKm); if (L.shade) shade++;
      if (o?.noDeck) continue;
      let base = null, top = null; for (let h = 300; h <= 5000; h += 100) { const c = cloudAt(F, i, h) ?? 0; if (c > 0.4) { base ??= h; top = h; } else if (base != null) break; }
      if (base != null) { bases.push(base); tops.push(top); }
    }
    if (!n) return null;
    const med = (a) => (a.length >= Math.ceil(n / 2) ? a.sort((x, y) => x - y)[a.length >> 1] : null);
    const r = { inCloud: inC / n, shadow: sh / n, visKm: Math.exp(lv / n), base: med(bases), top: med(tops) };
    r.below = r.top != null && z > r.top + 50; // above the deck: a sea of clouds below
    r.shade = shade > n / 2; // (lit mostly by the open sky, in shade)
    r.label = r.visKm < 0.3 ? 'WHITEOUT' : r.visKm < 0.8 ? 'POOR VISIBILITY' // (was 1.5 km: a kilometre or more skis fine - Baker 27 Nov) : r.shadow >= 0.55 ? (r.below ? 'ABOVE THE CLOUDS' : r.shade ? 'SHADE, GOOD DEFINITION' : 'SHADOWS, GOOD DEFINITION')
      : r.shadow >= 0.25 ? (r.shade ? 'SHADE, SOME DEFINITION' : 'SOME SUN, SOME FLAT LIGHT') : 'FLAT LIGHT';
    r.q = r.visKm < 0.3 ? 0 : r.visKm < 0.8 ? 1 : r.shadow >= 0.55 ? 3 : r.shadow >= 0.25 ? 2 : 1.5; // 0 worst … 3 best
    return r;
  }
  // (levels returns a shared scratch array: read it before the next levels() call, never keep it.)
  globalThis.SkiModel = { CLOUD, mbCover, slrAt, snowFrac, rhAt, wetBulb, D2R, clamp, angDiff, sunOf, scoreDay, gradeBand, grade, kuchera, tempAt, levels, snowType, loadFactor, cloudAt, lightHour, lightDay, ageSnow, sunPos, windAt, exposureOf };
})();
