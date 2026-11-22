// Wind over terrain for the ski map (and the wind lab, tools/windlab.mjs): plain script, sets globalThis.WindPhys.
//
// 1. solve(): a mass-conserving layer. The surface wind flows in a layer whose top sits over the high ground; air
//    can't pile up, so where the layer thins over a ridge it speeds up, it funnels through passes and along valleys,
//    and it bends round peaks: u = u0 + ∇φ with ∇·(h∇φ) = −∇·(h u0), by over-relaxation. The layer's depth follows
//    the wind's speed (a Froude-number idea, U / N): light wind in stable air is a thin layer that goes round the
//    peaks and turns sharply along the valleys; strong wind is deep and goes over the ridges.
// 2. lee(): what a layer model can't do. Behind a crest, where the ground falls away steeply, strong enough wind
//    leaves the slope: below the crest the air near the ground turns back up the lee slope (a rotor) and tumbles;
//    light wind stays attached and follows the slope down. Returns the near-surface wind and a tumble mask (0–1).
// Units: metres, km/h; u east, v north (toward).
(() => {
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const DEFAULTS = {
    N: 0.01,          // stability (1/s): the layer is ~U/N deep (10 m/s -> 1 km)
    lidMin: 150,      // layer depth, at least (m)
    lidMax: 2000,     // and at most (m)
    zref: 0.5,        // the layer's floor: this share of the ground lies below it (0.5: the typical ground level); peaks
                      // standing above floor + depth stick out of it (light wind goes round them, not over)
    hMin: 0.08,       // where the ground stands above the layer, it keeps this share of the depth (nearly blocked)
    maxUp: 2.2,       // speed-ups capped at this many times the incoming wind
    sweeps: 500,      // over-relaxation sweeps
    sepV0: 10,        // km/h: below this the flow stays attached in the lee
    sepV1: 30,        // km/h: from this, full separation where the lee is steep
    sepSlope0: 0.3,   // the drop in the first ~200 m past the crest (rise over run) where separation starts (~17°)
    sepSlope1: 0.7,   // and is full (~35°)
    brk: 200,         // m past the crest over which that break is measured
    sepDrop0: 30,     // m below the crest before it counts
    sepDrop1: 150,    // m below the crest for full effect
    rotorLen: 5,      // the pocket reaches ~this many times the crest's height (capped below) downwind of it
    hCap: 300,        // m: the height that sets the pocket's length, at most (long slopes don't separate all the way)
    scan: 1500,       // m: how far upwind to look for the crest
    rev: 0.5,         // reversed near-surface flow as a share of the wind over the crest (rotors' return flow is
                      // typically a third to a half of the flow over the crest)
    slack: 0.1,       // what's left of the downwind flow in the pocket (the rest is the reversed rotor)
  };

  // Mass-conserving layer. Z ground (m), U0/V0 the incoming surface wind (km/h) on an n×n grid of dx×dy m cells.
  // pause: optional async callback every 50 sweeps; return false from it to stop (returns null).
  async function solve({ Z, n, dx, dy, U0, V0, p = {}, pause }) {
    const q = { ...DEFAULTS, ...p }, nn = n * n;
    let s = 0; for (let o = 0; o < nn; o++) s += Math.hypot(U0[o], V0[o]); const ms = s / nn / 3.6; // mean speed, m/s
    const lid = clamp(ms / q.N, q.lidMin, q.lidMax);
    const zs = Float32Array.from(Z).sort(), top = zs[Math.floor((nn - 1) * q.zref)] + lid, H = new Float32Array(nn);
    for (let o = 0; o < nn; o++) H[o] = Math.max(q.hMin * lid, top - Z[o]);
    const hf = (a, b) => (H[a] + H[b]) / 2;
    const B = new Float32Array(nn), P = new Float32Array(nn);
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
      const o = j * n + i;
      B[o] = (hf(o, o + 1) * (U0[o] + U0[o + 1]) / 2 - hf(o, o - 1) * (U0[o] + U0[o - 1]) / 2) / dx + (hf(o, o + n) * (V0[o] + V0[o + n]) / 2 - hf(o, o - n) * (V0[o] + V0[o - n]) / 2) / dy;
    }
    const ax = 1 / (dx * dx), ay = 1 / (dy * dy), w = 1.85;
    const AE = new Float32Array(nn), AW = new Float32Array(nn), AN = new Float32Array(nn), AS = new Float32Array(nn), AI = new Float32Array(nn);
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { const o = j * n + i; AE[o] = hf(o, o + 1) * ax; AW[o] = hf(o, o - 1) * ax; AN[o] = hf(o, o + n) * ay; AS[o] = hf(o, o - n) * ay; AI[o] = 1 / (AE[o] + AW[o] + AN[o] + AS[o]); }
    for (let it = 0; it < q.sweeps; it++) {
      for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
        const o = j * n + i, v = (AE[o] * P[o + 1] + AW[o] * P[o - 1] + AN[o] * P[o + n] + AS[o] * P[o - n] + B[o]) * AI[o];
        P[o] += w * (v - P[o]);
      }
      if (pause && it % 50 === 49 && (await pause()) === false) return null;
    }
    const U = new Float32Array(nn), V = new Float32Array(nn);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = j * n + i, ip = Math.min(n - 1, i + 1), im = Math.max(0, i - 1), jp = Math.min(n - 1, j + 1), jm = Math.max(0, j - 1);
      U[o] = U0[o] + (P[j * n + ip] - P[j * n + im]) / ((ip - im) * dx);
      V[o] = V0[o] + (P[jp * n + i] - P[jm * n + i]) / ((jp - jm) * dy);
      const s0 = Math.hypot(U0[o], V0[o]), s1 = Math.hypot(U[o], V[o]); if (s1 > q.maxUp * s0 && s1 > 0) { const k = q.maxUp * s0 / s1; U[o] *= k; V[o] *= k; }
    }
    return { U, V, lid };
  }

  // Lee separation and rotors. U/V: the wind from solve() (or WindNinja's) on the same grid. Returns the near-surface
  // wind and T, how much each cell tumbles (0–1).
  function lee({ Z, n, dx, dy, U, V, p = {} }) {
    const q = { ...DEFAULTS, ...p }, nn = n * n, OU = new Float32Array(nn), OV = new Float32Array(nn), T = new Float32Array(nn);
    const st = Math.min(dx, dy);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = j * n + i, u = U[o], v = V[o], sp = Math.hypot(u, v); OU[o] = u; OV[o] = v;
      if (sp < q.sepV0 || sp < 0.1) continue;
      // Upwind: the crest (highest ground) within the scan, and the wind there (the flow coming over it).
      const sx = -u / sp, sy = -v / sp; let zc = Z[o], dc = 0, uc = u, vc = v;
      for (let d = st; d <= q.scan; d += st) {
        const ii = Math.round(i + sx * d / dx), jj = Math.round(j + sy * d / dy); if (ii < 0 || jj < 0 || ii >= n || jj >= n) break;
        const oo = jj * n + ii; if (Z[oo] > zc) { zc = Z[oo]; dc = d; uc = U[oo]; vc = V[oo]; }
      }
      const drop = zc - Z[o]; if (drop < q.sepDrop0 || dc <= 0) continue;
      // The break: how sharply the ground falls in the first ~200 m past the crest (a steep lee separates there, at
      // the edge; a rounded one doesn't). The pocket's length goes with the crest's height (capped: a long slope
      // doesn't separate all the way down); the rotor is strongest just below the crest and fades downwind.
      const ci = i + sx * dc / dx, cj = j + sy * dc / dy, bd = Math.min(q.brk, dc), bi = Math.round(ci - sx * bd / dx), bj = Math.round(cj - sy * bd / dy);
      const zb = bi >= 0 && bj >= 0 && bi < n && bj < n ? Z[bj * n + bi] : Z[o], brkSlope = (zc - zb) / Math.max(st, bd);
      const reach = q.rotorLen * Math.min(drop, q.hCap); if (dc > reach) continue;
      const cs = Math.hypot(uc, vc), s = sstep(q.sepSlope0, q.sepSlope1, brkSlope) * sstep(q.sepDrop0, q.sepDrop1, drop) * sstep(q.sepV0, q.sepV1, cs) * (1 - sstep(0.3, 1, dc / reach));
      if (s <= 0) continue;
      // In the pocket: what's left of the downwind flow, and the rotor turning back up the slope toward the crest.
      const keep = 1 - s * (1 - q.slack), back = s * q.rev * cs;
      OU[o] = u * keep + sx * back; OV[o] = v * keep + sy * back; T[o] = s;
    }
    return { U: OU, V: OV, T };
  }
  globalThis.WindPhys = { DEFAULTS, solve, lee };
})();
