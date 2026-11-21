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
  function levels(F, i) {
    const t = [F.t850[i], F.t700[i], F.t500[i]]; if (t[0] == null) return null;
    return [[F.z850[i] ?? 1450, t[0]], [F.z700[i] ?? 3000, t[1] ?? t[0] - 10], [F.z500[i] ?? 5600, t[2] ?? t[0] - 28]];
  }
  function tempAt(L, z) {
    if (z <= L[0][0]) return L[0][1] + 0.0065 * (L[0][0] - z);
    for (let k = 1; k < 3; k++) if (z <= L[k][0]) return L[k - 1][1] + (L[k][1] - L[k - 1][1]) * (z - L[k - 1][0]) / (L[k][0] - L[k - 1][0]);
    return L[2][1];
  }
  // Kuchera snow-to-liquid ratio: from the warmest temperature between the slope and 500 hPa (a warm layer aloft
  // makes denser snow even when it's cold at the slope). 12:1 at −2 °C; −2 per degree warmer; colder, +0.6 per degree
  // up to 18:1 (Kuchera's +1 a degree to 22:1 ran 1–3 points fluffier than OpenSnow in cold storms, and very fluffy
  // at summit heights, where the wind breaks up the flakes anyway).
  function kuchera(L, z) {
    let tmax = tempAt(L, z); for (const [hz, t] of L) if (hz > z) tmax = Math.max(tmax, t);
    const d = -2 - tmax;
    return Math.round(clamp(d >= 0 ? 12 + 0.6 * d : 12 + 2 * d, 5, 18));
  }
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
  const snowFrac = (F, i, L, z) => { const fl = F.fl[i] ?? (L ? L[0][0] + L[0][1] / 0.0065 : null); return fl == null ? 0 : clamp((z - (fl - 550)) / 500, 0, 1); };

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
        snowHrs.push([s, tempAt(L, mid), kuchera(L, mid)]);
        const w = windAt(F, i, mid); if (w) { wu += w[0] * s; wv += w[1] * s; ws += Math.hypot(w[0], w[1]) * s; }
        if (F.pop[i] != null) { popW += F.pop[i] * s; popN += s; }
      }
    }
    let early = 0, late = 0, ew = 0, lw = 0, acc = 0, slrW = 0;
    for (const [s, t, k] of snowHrs) { slrW += k * s; if (acc + s / 2 < water / 2) { early += t * s; ew += s; } else { late += t * s; lw += s; } acc += s; }
    const rsu = ew > 0 && lw > 0 ? late / lw - early / ew : 0;      // negative: cooled as it snowed (right-side-up)
    const slr = water > 0 ? slrW / water : (() => { const L = levels(F, i0 + 12); return L ? kuchera(L, mid) : 10; })();
    let depth = 0; for (const [s, , k] of snowHrs) depth += s * k / 10; // cm, each hour at its own ratio
    let cloud = 0, cn = 0, dayP = 0, dayFl = -1e9;
    for (let i = i0 + 9; i < i0 + 15; i++) { const c = F.cloud[i]; if (c != null) { cloud += c; cn++; } dayP += F.P[i] ?? 0; dayFl = Math.max(dayFl, F.fl[i] ?? -1e9); }
    cloud = cn ? cloud / cn : 60;
    const windKmh = water > 0 ? ws / water : 0, daySnowLine = dayFl - 300;
    // Storm total: fresh snow back to the last full dry day (24 h without precipitation), at most 5 days. No settlement.
    let stormCm = 0;
    for (let i = i0 + 13, dry = 0; i >= Math.max(0, i0 + 13 - 120) && dry < 24; i--) {
      const P = F.P[i]; if (P == null) break;
      if (P <= 0.1) { dry++; continue; } dry = 0;
      const L = levels(F, i); if (!L) continue;
      stormCm += P * snowFrac(F, i, L, mid) * kuchera(L, mid) / 10;
    }
    stormCm = Math.max(stormCm, depth);
    // Density: 12:1 (8%) or drier is full marks, 9:1 (11%) about half, 6:1 (17%) cement.
    // Snow that counts: the last 24 h, plus half of what fell earlier in the storm (settled some, but it's there).
    const fresh = depth + 0.5 * Math.max(0, stormCm - depth);
    const score = (1 - Math.exp(-fresh / 22)) * clamp((slr - 5) / 7, 0.3, 1) * (rsu < -1.5 ? 1.08 : rsu > 1.5 ? 0.85 : 1)
      * (rain > 4 ? 0.25 : rain > 1.5 ? 0.65 : 1) * (windKmh > 50 ? 0.7 : windKmh > 35 ? 0.85 : 1)
      * (daySnowLine > mid && cloud < 50 ? 1 - 0.08 - 0.17 * sunS : 1); // above freezing and clear: warms the snow, more so with a high sun
    // Confidence: NBM's chance of precipitation while it snowed (when the snow is enough to matter).
    const pGood = score >= 0.45 && (depth >= 10 || stormCm >= 15) ? (popN ? popW / popN / 100 : 0.5) : 0;
    return {
      score, depthIn: depth / 2.54, stormIn: stormCm / 2.54, slr: Math.round(slr), dens: Math.round(100 / slr), rsu, rain, pGood,
      windFrom: (Math.atan2(wu, wv) / D2R + 360) % 360, // averaged as "from" vectors, so this is where it blew from
      windKmh, cloud, dayP, daySnowLine, anyWind: Math.hypot(wu, wv) > 0.05,
    };
  }

  // One band's 8 aspects (N, NE, … NW) graded 0–1 (~0.22 up is amber/fair, ~0.4 up green/good): the band's snow score,
  // then windward faces scoured and lee faces loaded when it blew, south faces crusted on a clear day (by the sun's
  // height), north kept cold, and rain halving it.
  function gradeBand(b) {
    const q = [];
    for (let s = 0; s < 8; s++) {
      const az = s * 45; let m = 1;
      if (b.anyWind && b.windKmh >= 20) { const d = angDiff(az, b.windFrom); m *= d < 50 ? 0.55 : d > 120 ? 1.15 : 1; }
      if (b.cloud < 50) { const d = angDiff(az, 180), k = b.sunS ?? 1; m *= d < 60 ? 1 - 0.35 * k : d > 120 ? 1 + 0.1 * k : 1; }
      if (b.rain > 3) m *= 0.5;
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

  // What the snow will be like (b from scoreDay plus sunS, at elevation z in m): key for an icon, and a label.
  function snowType(b, z) {
    if (b.rain > 3) return { key: 'rain', label: 'RAIN-SOAKED, CRUST AFTER' };
    if (b.depthIn >= 4) {
      if (b.windKmh >= 35) return { key: 'wind', label: 'WIND-AFFECTED NEW SNOW' };
      if (b.slr >= 12) return { key: 'powder', label: 'POWDER' };
      if (b.slr >= 9) return { key: 'medium', label: 'MEDIUM-DENSITY NEW SNOW' };
      return { key: 'heavy', label: 'HEAVY, WET NEW SNOW' };
    }
    const warm = b.daySnowLine > z; // above freezing at the run by day
    if (b.stormIn >= 4) return warm ? { key: 'crust', label: 'STORM SNOW WARMING: CRUST LATER' } : { key: 'settled', label: 'SETTLED POWDER' };
    if (warm && b.cloud < 50) return (b.sunS ?? 0) > 0.4 ? { key: 'corn', label: 'CORN (SOFTENS MIDDAY)' } : { key: 'crust', label: 'SUN CRUST' };
    return { key: 'firm', label: 'FIRM, OLD SNOW' };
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
  const RH_Z = [760, 1450, 3000, 4200];
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function rhAt(F, i, z) {
    const R = [F.rh925?.[i], F.rh850?.[i], F.rh700?.[i], F.rh600?.[i]];
    if (R.some((v) => v == null)) return null;
    if (z <= RH_Z[0]) return R[0];
    for (let k = 1; k < 4; k++) if (z <= RH_Z[k]) return R[k - 1] + (R[k] - R[k - 1]) * (z - RH_Z[k - 1]) / (RH_Z[k] - RH_Z[k - 1]);
    return R[3] - (z - RH_Z[3]) * 0.01; // drying above 600 hPa
  }
  function cloudAt(F, i, z) { // 0–1: how much you're in cloud at z
    const rh = rhAt(F, i, z); if (rh == null) return null;
    const amt = Math.max(F.cl?.[i] ?? 0, z > 2500 ? F.cm?.[i] ?? 0 : 0) / 100;
    return sstep(88, 98, rh) * clamp(0.25 + 0.9 * amt, 0, 1);
  }
  // One hour at height z: inCloud (0–1), shadow (0–1: direct sun reaches you), visKm (how far you can see).
  function lightHour(F, i, z, sunUp = 1) {
    const inC = cloudAt(F, i, z); if (inC == null) return null;
    let above = 0; for (let h = z + 150; h <= 5500; h += 250) above = Math.max(above, cloudAt(F, i, h) ?? 0);
    const P = F.P?.[i] ?? 0, hi = (F.ch?.[i] ?? 0) / 100;
    const shadow = sunUp * (1 - inC) * (1 - above) * (1 - 0.45 * hi) * (P > 0.3 ? 0.35 : 1); // thin cirrus still casts a faint shadow
    let vis = inC > 0.15 ? 0.06 + 3 * (1 - inC) ** 2 : 30;                      // in cloud: tens of metres to a few hundred
    if (P > 0.1) vis = Math.min(vis, clamp(1.2 / P, 0.2, 20));                    // snowfall: ~1 km at 1 mm/h
    if (F.vis?.[i] != null && z < (F.elevation ?? 0) + 400) vis = Math.min(vis, F.vis[i] / 1000); // the model's own, near its ground
    return { inCloud: inC, shadow, visKm: vis };
  }
  // The ski day (9 am–3 pm) at height z: means of the hours, the deck's base and top, and a plain verdict.
  function lightDay(F, i0, z) {
    let n = 0, inC = 0, sh = 0, lv = 0; const bases = [], tops = [];
    for (let i = i0 + 9; i <= i0 + 15; i++) {
      const L = lightHour(F, i, z); if (!L) continue;
      n++; inC += L.inCloud; sh += L.shadow; lv += Math.log(L.visKm);
      let base = null, top = null; for (let h = 300; h <= 5000; h += 100) { const c = cloudAt(F, i, h) ?? 0; if (c > 0.4) { base ??= h; top = h; } else if (base != null) break; }
      if (base != null) { bases.push(base); tops.push(top); }
    }
    if (!n) return null;
    const med = (a) => (a.length >= Math.ceil(n / 2) ? a.sort((x, y) => x - y)[a.length >> 1] : null);
    const r = { inCloud: inC / n, shadow: sh / n, visKm: Math.exp(lv / n), base: med(bases), top: med(tops) };
    r.below = r.top != null && z > r.top + 50; // above the deck: a sea of clouds below
    r.label = r.visKm < 0.3 ? 'WHITEOUT' : r.visKm < 1.5 ? 'POOR VISIBILITY' : r.shadow >= 0.55 ? (r.below ? 'ABOVE THE CLOUDS' : 'SHADOWS, GOOD DEFINITION')
      : r.shadow >= 0.25 ? 'SOME SUN, SOME FLAT LIGHT' : 'FLAT LIGHT';
    r.q = r.visKm < 0.3 ? 0 : r.visKm < 1.5 ? 1 : r.shadow >= 0.55 ? 3 : r.shadow >= 0.25 ? 2 : 1.5; // 0 worst … 3 best
    return r;
  }
  globalThis.SkiModel = { D2R, clamp, angDiff, sunOf, scoreDay, gradeBand, grade, kuchera, tempAt, levels, snowType, loadFactor, cloudAt, lightHour, lightDay };
})();
