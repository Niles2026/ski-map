// Ski Map settings: trip planning, how runs are picked, the map's look and feel, and data use. (Not the weather
// model: its settings are tuned against observations, in model.js.) Plain script, loaded before the map's own:
// sets window.SKISET = { v, set(k, x), on(fn), open() }. v is one live object (the map reads it as SK.x), saved in
// localStorage 'ski-map-settings'. The panel: the gear button beside the search box, Ctrl+, or the tray's
// "Ski map settings…".
(() => {
  const KEY = 'ski-map-settings';
  // Each setting: [key, default, label, control, options, section]. Controls: sel (a list of [value, text]),
  // num (min, max, step, unit), on (a switch).
  const S = [
    ['leaveFrom', 4, 'Leave home no earlier than', 'sel', [[3, '3 AM'], [4, '4 AM'], [5, '5 AM'], [6, '6 AM'], [7, '7 AM']], 'Trip planning'],
    ['homeBy', 20, 'Home by', 'sel', [[18, '6 PM'], [19, '7 PM'], [20, '8 PM'], [21, '9 PM'], [22, '10 PM'], [23, '11 PM']], 'Trip planning'],
    ['upPace', 4, 'Skinning pace (Munter units/hr)', 'num', [2.5, 6, 0.5, ''], 'Trip planning'],
    ['downPace', 10, 'Skiing pace (Munter units/hr)', 'num', [5, 16, 1, ''], 'Trip planning'],
    ['transMin', 30, 'Transitions, whole tour', 'num', [0, 90, 5, 'min'], 'Trip planning'],
    ['gearMin', 15, 'Gearing up, and changing after', 'num', [0, 45, 5, 'min each'], 'Trip planning'],
    ['stopsMin', 45, 'Gas and food on the way home', 'num', [0, 120, 15, 'min'], 'Trip planning'],
    ['glacierH', 1, 'Extra time for glacier travel', 'num', [0, 3, 0.5, 'hr'], 'Trip planning'],
    ['darkMin', 15, 'Finish skiing at most this long after sunset', 'num', [0, 60, 5, 'min'], 'Trip planning'],

    ['maxDrive', 0, 'Longest drive, each way', 'sel', [[0, 'Any'], [60, '1 hr'], [90, '1.5 hr'], [120, '2 hr'], [150, '2.5 hr'], [180, '3 hr'], [240, '4 hr']], 'Run picks'],
    ['maxTour', 0, 'Longest tour', 'sel', [[0, 'Any that fits the day'], [3, '3 hr'], [4, '4 hr'], [5, '5 hr'], [6, '6 hr'], [8, '8 hr'], [10, '10 hr']], 'Run picks'],
    ['preferTour', 4, 'Tours longer than this score a little lower', 'num', [2, 10, 0.5, 'hr'], 'Run picks'],
    ['maxSteep', 0, 'Steepest slope I\'ll ski', 'sel', [[0, 'Any'], [30, '30°'], [35, '35°'], [40, '40°'], [45, '45°'], [50, '50°']], 'Run picks'],
    ['glacier', true, 'Include runs with glacier travel', 'on', null, 'Run picks'],
    ['unnamed', true, 'Include unnamed lines', 'on', null, 'Run picks'],
    ['alts', 2, 'Other choices shown under the best run', 'sel', [[0, 'None'], [1, '1'], [2, '2'], [3, '3'], [4, '4']], 'Run picks'],
    ['altKm', 2, 'Other choices at least this far apart', 'num', [0.5, 10, 0.5, 'km'], 'Run picks'],
    ['stayScore', 30, 'Say "stay home" when the best run scores under', 'sel', [[0, 'Never'], [10, '10'], [20, '20'], [30, '30'], [40, '40'], [50, '50'], [60, '60']], 'Run picks'], // (stayScore: the 0-100 scale since 22 Nov 2026; the old stayQ was on the model's own)

    ['openDay', 'last', 'Day shown when the map opens', 'sel', [['last', 'The last day I picked'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['sat', 'Next Saturday'], ['wed', 'Next Wednesday']], 'Map'],
    ['exagFar', 1.4, 'Height exaggeration, zoomed out', 'num', [1, 2.5, 0.1, '×'], 'Map'],
    ['exagNear', 1, 'Height exaggeration, close in', 'num', [1, 2, 0.1, '×'], 'Map'],
    ['peaksMax', 25, 'Most peak names on screen', 'num', [0, 60, 5, ''], 'Map'],
    ['keyPan', 450, 'Arrow-key flying speed', 'num', [150, 1200, 50, 'px/s'], 'Map'],
    ['camClear', 150, 'Keep the camera above the ground by', 'num', [50, 600, 25, 'm'], 'Map'],
    ['confSecs', 9, 'Forecast confidence panel stays for', 'num', [3, 30, 1, 's'], 'Map'],
    ['imagery', 'naip', 'Aerial imagery (IM, Scenic)', 'sel', [['naip', 'USDA NAIP - 60 cm, summer 2023'], ['esri', 'Esri World Imagery - mixed sources and dates']], 'Map'],

    ['streakDensity', 1, 'Wind streaks', 'sel', [[0.4, 'Few'], [0.7, 'Fewer'], [1, 'Normal'], [1.5, 'More'], [2.2, 'Many']], 'Wind streaks'],
    ['streakSpeed', 0.3, 'Streak speed', 'num', [0.1, 1.5, 0.1, '×'], 'Wind streaks'],
    ['trail', 18, 'Trail length', 'num', [6, 40, 2, 'points'], 'Wind streaks'],
    ['snowDots', true, 'Show settling snow (lilac dots)', 'on', null, 'Wind streaks'],

    ['perf', 'balanced', 'Workload', 'sel', [['light', 'Light (laptop, battery)'], ['balanced', 'Balanced'], ['full', 'Full (desktop, good graphics)'], ['custom', 'Custom']], 'Resources'],
    ['pixelCap', 1.5, 'Map sharpness on high-DPI screens', 'sel', [[1, 'Standard (fastest)'], [1.5, 'Sharper'], [3, 'Full screen resolution']], 'Resources'],
    ['prefetch', true, 'Prepare the day before and after in the background', 'on', null, 'Resources'],

    ['refreshH', 12, 'Fetch a new forecast (it arrives ~3 min after the map opens; the saved one shows meanwhile)', 'sel', [[0, 'Every time the map opens (at most every 4 hr)'], [6, 'When older than 6 hr'], [12, 'When older than 12 hr'], [24, 'When older than 24 hr'], [48, 'When older than 48 hr']], 'Data'],
    ['mbUse', true, 'Use meteoblue cloud from opened meteograms', 'on', null, 'Data'],
    ['mbHours', 36, 'Keep meteoblue cloud for', 'sel', [[6, '6 hr'], [12, '12 hr'], [24, '24 hr'], [36, '36 hr'], [48, '48 hr']], 'Data'],
  ];
  const D = Object.fromEntries(S.map((s) => [s[0], s[1]]));
  const v = { ...D };
  try { const saved = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const k of Object.keys(D)) if (saved[k] != null && typeof saved[k] === typeof D[k]) v[k] = saved[k]; } catch { /* defaults */ }
  const subs = [];
  const save = () => { try { const o = {}; for (const k of Object.keys(D)) if (v[k] !== D[k]) o[k] = v[k]; localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* fine */ } };
  function set1(k, x) { if (!(k in D) || v[k] === x) return; v[k] = x; save(); for (const f of subs) try { f(k, x); } catch (e) { console.error(e); } }
  // Workload presets: the settings that cost the most (streaks, trail, sharpness, background day preparation).
  // Changing one of those by hand makes the workload "Custom".
  const PERF = {
    light: { streakDensity: 0.4, trail: 12, pixelCap: 1, prefetch: false },
    balanced: { streakDensity: 1, trail: 18, pixelCap: 1.5, prefetch: true },
    full: { streakDensity: 1.5, trail: 24, pixelCap: 3, prefetch: true },
  };
  function set(k, x) {
    if (k === 'perf' && PERF[x]) { for (const [pk, pv] of Object.entries(PERF[x])) set1(pk, pv); set1('perf', x); return; }
    set1(k, x);
    if (Object.keys(PERF.light).includes(k) && v.perf !== 'custom' && PERF[v.perf]?.[k] !== x) set1('perf', 'custom');
  }

  // ---- The panel
  const css = `
  #skiset { position: fixed; z-index: 30; top: 70px; right: 24px; width: 420px; max-width: calc(100vw - 32px); max-height: calc(100vh - 100px); display: none; flex-direction: column;
    background: #0b1018f4; border: 1px solid #222d3d; border-radius: 10px; color: #e8eef8; font: 13px Inter, system-ui, sans-serif; box-shadow: 0 10px 40px #000b; }
  #skiset.on { display: flex; }
  #skiset .hd { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid #222d3d; font: 600 11px Inter, sans-serif; letter-spacing: 2.5px; color: #8e9db2; cursor: default; }
  #skiset .hd button { background: none; border: 0; color: #8e9db2; font-size: 18px; cursor: pointer; padding: 0 2px; line-height: 1; }
  #skiset .hd button:hover, #skiset .hd button:focus-visible { color: #fff; outline: none; }
  #skiset .tabs { display: flex; gap: 2px; padding: 8px 10px 0; flex-wrap: wrap; }
  #skiset .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: #8e9db2; font: 600 10.5px Inter, sans-serif; letter-spacing: 1.2px; text-transform: uppercase; padding: 6px 8px; cursor: pointer; }
  #skiset .tabs button.on { color: #e8eef8; border-bottom-color: #4deb85; }
  #skiset .body { overflow: auto; padding: 6px 16px 10px; }
  #skiset .row { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid #18202b; }
  #skiset .row label { color: #c9d4e3; line-height: 1.35; }
  #skiset .row.changed label::after { content: ' •'; color: #4deb85; }
  #skiset select { background: #141c27; color: #e8eef8; border: 1px solid #2a3647; border-radius: 6px; padding: 5px 8px; font: 12.5px Inter, sans-serif; max-width: 190px; }
  #skiset .num { display: flex; align-items: center; gap: 8px; }
  #skiset input[type=range] { width: 120px; accent-color: #4deb85; }
  #skiset .num output { min-width: 64px; text-align: right; font-variant-numeric: tabular-nums; color: #e8eef8; font-size: 12.5px; }
  #skiset .sw { position: relative; width: 38px; height: 22px; }
  #skiset .sw input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; }
  #skiset .sw span { position: absolute; inset: 0; border-radius: 11px; background: #2a3647; transition: background .15s; pointer-events: none; }
  #skiset .sw span::after { content: ''; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #e8eef8; transition: transform .15s; }
  #skiset .sw input:checked + span { background: #2f9e5f; }
  #skiset .sw input:checked + span::after { transform: translateX(16px); }
  #skiset .sw input:focus-visible + span { outline: 2px solid #4deb85; outline-offset: 2px; }
  #skiset .ft { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 16px; border-top: 1px solid #222d3d; color: #6f7d90; font-size: 11px; }
  #skiset .ft button { background: #141c27; color: #c9d4e3; border: 1px solid #2a3647; border-radius: 6px; padding: 5px 10px; font: 600 11px Inter, sans-serif; letter-spacing: .6px; cursor: pointer; }
  #skiset .ft button:hover { color: #fff; border-color: #3a4a60; }
  #skiset .act { background: #141c27; color: #e8eef8; border: 1px solid #2a3647; border-radius: 6px; padding: 5px 12px; font: 600 11.5px Inter, sans-serif; cursor: pointer; }
  #skiset .act:hover, #skiset .act:focus-visible { border-color: #4deb85; outline: none; }
  #skiset .kb { font: 600 11px ui-monospace, Consolas, monospace; color: #8e9db2; white-space: nowrap; }
  /* first-launch setup */
  #skisetup { position: fixed; inset: 0; z-index: 40; display: grid; place-items: center; background: #05080cc8; padding: 16px; }
  #skisetup .card { width: 560px; max-width: 100%; max-height: calc(100vh - 32px); overflow: auto; background: #0b1018; border: 1px solid #222d3d; border-radius: 12px; padding: 22px 24px; color: #e8eef8; font: 13.5px Inter, system-ui, sans-serif; box-shadow: 0 20px 60px #000c; display: grid; gap: 14px; }
  #skisetup .step { font: 600 10.5px Inter, sans-serif; letter-spacing: 2px; color: #8e9db2; }
  #skisetup h2 { margin: 0; font: 700 20px Inter, sans-serif; letter-spacing: .2px; }
  #skisetup .opts { display: grid; gap: 8px; }
  #skisetup .opt { display: grid; grid-template-columns: 18px 1fr; gap: 4px 12px; align-items: start; text-align: left; background: #111823; border: 1px solid #222d3d; border-radius: 8px; padding: 11px 14px; color: #e8eef8; cursor: pointer; font: inherit; }
  #skisetup .opt:hover, #skisetup .opt:focus-visible { border-color: #3a4a60; outline: none; }
  #skisetup .opt.on { border-color: #4deb85; background: #0f1d17; }
  #skisetup .opt i { grid-row: span 2; width: 14px; height: 14px; margin-top: 2px; border-radius: 50%; border: 2px solid #3a4a60; }
  #skisetup .opt.on i { border-color: #4deb85; background: radial-gradient(#4deb85 0 40%, transparent 45%); }
  #skisetup .opt b { font-weight: 600; }
  #skisetup .opt small { color: #8e9db2; font-size: 12px; line-height: 1.4; }
  #skisetup .nav { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
  #skisetup .nav button { background: #141c27; color: #c9d4e3; border: 1px solid #2a3647; border-radius: 7px; padding: 7px 14px; font: 600 12px Inter, sans-serif; cursor: pointer; }
  #skisetup .nav button.go { background: #1f6f45; border-color: #2f9e5f; color: #fff; }
  #skisetup .dots { display: flex; gap: 6px; } #skisetup .dots span { width: 6px; height: 6px; border-radius: 50%; background: #2a3647; } #skisetup .dots span.on { background: #4deb85; }
  /* tour */
  #skitour-ring { position: fixed; z-index: 41; border: 2px solid #4deb85; border-radius: 10px; box-shadow: 0 0 0 9999px #05080ca8; pointer-events: none; transition: all .25s ease; }
  #skitour { position: fixed; z-index: 42; width: 320px; max-width: calc(100vw - 32px); background: #0b1018; border: 1px solid #2f9e5f; border-radius: 10px; padding: 14px 16px; color: #e8eef8; font: 13px/1.45 Inter, system-ui, sans-serif; box-shadow: 0 10px 40px #000c; display: grid; gap: 10px; }
  #skitour b { font-size: 14px; } #skitour p { margin: 0; color: #c9d4e3; }
  #skitour .nav { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: #6f7d90; font-size: 11px; }
  #skitour .nav div { display: flex; gap: 6px; }
  #skitour button { background: #141c27; color: #c9d4e3; border: 1px solid #2a3647; border-radius: 6px; padding: 5px 11px; font: 600 11.5px Inter, sans-serif; cursor: pointer; }
  #skitour button.go { background: #1f6f45; border-color: #2f9e5f; color: #fff; }
  @media (prefers-reduced-motion: reduce) { #skitour-ring { transition: none; } }
  @media (prefers-reduced-motion: reduce) { #skiset .sw span, #skiset .sw span::after { transition: none; } }`;
  let el = null, tab = 'Trip planning';
  try { tab = localStorage.getItem('ski-map-settings-tab') || tab; } catch { /* fine */ }
  const SECTIONS = [...new Set(S.map((s) => s[5])), 'About'];
  const fmt = (x, unit) => `${Number.isInteger(x) ? x : x.toFixed(1)}${unit ? (unit === '×' ? '×' : ` ${unit}`) : ''}`;
  function render() {
    const body = el.querySelector('.body'); body.innerHTML = '';
    el.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    el.querySelector('.rs').style.visibility = tab === 'About' ? 'hidden' : '';
    if (tab === 'About') {
      const keys = [['Alt+1 … Alt+=', 'Day 1 to 12'], ['Q S C A D L W', 'Layers (all in the layer list)'], ['K', 'Every run on every day'], ['U', 'Colour the runs'], ['G', 'meteoblue cloud for the ski zones'],
        ['Arrows', 'Fly'], ['Shift+arrows', 'Turn and tilt'], ['Space / Shift+Space', 'Climb / descend'], ['Esc', 'Close the selected run'], ['Ctrl+,', 'Settings']];
      body.innerHTML = `<div class="row"><label>First-launch setup</label><button type="button" class="act" data-a="setup">Run again</button></div>
        <div class="row"><label>Tour of the map</label><button type="button" class="act" data-a="tour">Start</button></div>
        <div class="row"><label>Benchmark (~1 min, this view)</label><button type="button" class="act" data-a="bench">Run</button></div>
        <div class="row"><label>All settings</label><button type="button" class="act" data-a="reset">Reset to defaults</button></div>
        ${keys.map(([k, t]) => `<div class="row"><label>${t}</label><span class="kb">${k}</span></div>`).join('')}`;
      body.querySelector('[data-a=setup]').onclick = () => { show(false); setup(); };
      body.querySelector('[data-a=tour]').onclick = () => { show(false); tour(); };
      body.querySelector('[data-a=bench]').onclick = () => { show(false); window.skiBench?.(); };
      body.querySelector('[data-a=reset]').onclick = () => { for (const s of S) set1(s[0], s[1]); render(); };
      return;
    }
    for (const [k, def, label, kind, opt, sec] of S) {
      if (sec !== tab) continue;
      const row = document.createElement('div'); row.className = 'row'; row.classList.toggle('changed', v[k] !== def);
      const id = `skiset-${k}`, lab = document.createElement('label'); lab.htmlFor = id; lab.textContent = label; row.append(lab);
      if (kind === 'sel') {
        const s = document.createElement('select'); s.id = id;
        for (const [val, txt] of opt) { const o = document.createElement('option'); o.value = String(val); o.textContent = txt; o.selected = val === v[k]; s.append(o); }
        s.onchange = () => { const o = opt.find(([val]) => String(val) === s.value); set(k, o[0]); row.classList.toggle('changed', v[k] !== def); };
        row.append(s);
      } else if (kind === 'num') {
        const [mn, mx, st, unit] = opt, w = document.createElement('div'); w.className = 'num';
        const r = document.createElement('input'); r.type = 'range'; r.id = id; r.min = mn; r.max = mx; r.step = st; r.value = v[k];
        const out = document.createElement('output'); out.textContent = fmt(v[k], unit);
        r.oninput = () => { out.textContent = fmt(+r.value, unit); };
        r.onchange = () => { set(k, +r.value); row.classList.toggle('changed', v[k] !== def); };
        w.append(r, out); row.append(w);
      } else {
        const w = document.createElement('span'); w.className = 'sw';
        const c = document.createElement('input'); c.type = 'checkbox'; c.id = id; c.checked = !!v[k]; c.setAttribute('role', 'switch');
        c.onchange = () => { set(k, c.checked); row.classList.toggle('changed', v[k] !== def); };
        w.append(c, document.createElement('span')); row.append(w);
      }
      body.append(row);
    }
    // Data: your meteoblue account, signed in once in the meteogram window (the app keeps its own browser's cookies, so
    // it stays signed in; the morning run and every meteogram you open use it). You type the password on meteoblue's page.
    if (tab === 'Data' && window.__TAURI__) {
      const row = document.createElement('div'); row.className = 'row';
      row.innerHTML = '<label>meteoblue account (stays signed in)</label><button type="button" class="act">Sign in</button>';
      row.querySelector('button').onclick = () => window.__TAURI__.core.invoke('open_meteoblue', { url: 'https://www.meteoblue.com/en/user/login/index' });
      body.append(row);
    }
  }
  let cssOn = false;
  const ensureCss = () => { if (cssOn) return; cssOn = true; const st = document.createElement('style'); st.textContent = css; document.head.append(st); };
  function build() {
    ensureCss();
    el = document.createElement('div'); el.id = 'skiset'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Ski map settings');
    el.innerHTML = '<div class="hd"><span>SETTINGS</span><button type="button" title="Close (Esc)" aria-label="Close">×</button></div><div class="tabs"></div><div class="body"></div><div class="ft"><span></span><button type="button" class="rs">Reset this tab</button></div>';
    const tabs = el.querySelector('.tabs');
    for (const t of SECTIONS) { const b = document.createElement('button'); b.type = 'button'; b.dataset.t = t; b.textContent = t; b.onclick = () => { tab = t; try { localStorage.setItem('ski-map-settings-tab', t); } catch { /* fine */ } render(); }; tabs.append(b); }
    el.querySelector('.hd button').onclick = () => show(false);
    el.querySelector('.rs').onclick = () => { for (const s of S) if (s[5] === tab) set(s[0], s[1]); render(); };
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); show(false); } });
    // Map keys (layers, days) don't fire while typing in here.
    el.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(el);
  }
  function show(on = true) {
    if (!el) build();
    el.classList.toggle('on', on);
    if (on) { render(); el.querySelector('.tabs button.on')?.focus(); }
  }
  // ---- First-launch setup: how much this computer and connection should do. Then the tour.
  const QS = [
    { k: 'perf', q: 'How hard should the map work this computer?', o: [
      ['light', 'Light', 'Laptop on battery, or older graphics. Fewer wind streaks, standard sharpness, nothing prepared in the background.'],
      ['balanced', 'Balanced', 'Most computers.'],
      ['full', 'Full', 'Desktop with a good graphics card. More streaks, full screen resolution.']] },
    { k: 'refreshH', q: 'How often should it fetch a new forecast?', o: [
      [0, 'Every time the map opens', 'At most every 4 hours. The new forecast arrives about 3 minutes after opening; the saved one shows meanwhile.'],
      [6, 'When it opens, if the saved one is over 6 hours old', 'Each fetch is about 1,200 of Open-Meteo\'s 10,000 free calls a day.'],
      [12, 'When it opens, if over 12 hours old', 'Recommended: the models update a few times a day.'],
      [24, 'When it opens, if over a day old', 'Least data.']] },
    { k: 'mbUse', q: 'Use meteoblue\'s cloud when you open a meteogram?', o: [
      [true, 'Yes', 'Its cloud by height replaces the map\'s own near that spot, for a while.'],
      [false, 'No', 'Keep the map\'s own cloud everywhere.']] },
  ];
  let setupEl = null;
  function setup(then = true) {
    ensureCss(); setupEl?.remove(); let i = 0; const pick = {}; for (const q of QS) pick[q.k] = v[q.k];
    setupEl = document.createElement('div'); setupEl.id = 'skisetup'; setupEl.setAttribute('role', 'dialog'); setupEl.setAttribute('aria-label', 'Setup');
    const draw = () => {
      const q = QS[i];
      setupEl.innerHTML = `<div class="card"><div class="step">SETUP · ${i + 1} OF ${QS.length}</div><h2>${q.q}</h2><div class="opts">${q.o.map(([val, t, d], j) => `<button type="button" class="opt${pick[q.k] === val ? ' on' : ''}" data-j="${j}"><i></i><b>${t}</b><small>${d}</small></button>`).join('')}</div>
        <div class="nav"><button type="button" class="bk"${i ? '' : ' style="visibility:hidden"'}>Back</button><div class="dots">${QS.map((_, j) => `<span${j === i ? ' class="on"' : ''}></span>`).join('')}</div><button type="button" class="go">${i < QS.length - 1 ? 'Next' : 'Done'}</button></div></div>`;
      setupEl.querySelectorAll('.opt').forEach((b) => { b.onclick = () => { pick[q.k] = q.o[+b.dataset.j][0]; draw(); setupEl.querySelector('.go').focus(); }; });
      setupEl.querySelector('.bk').onclick = () => { i--; draw(); };
      setupEl.querySelector('.go').onclick = () => {
        if (i < QS.length - 1) { i++; draw(); return; }
        for (const qq of QS) set(qq.k, pick[qq.k]);
        try { localStorage.setItem('ski-map-setup-done', '1'); } catch { /* fine */ }
        setupEl.remove(); setupEl = null; if (then) tour();
      };
      (setupEl.querySelector('.opt.on') ?? setupEl.querySelector('.opt'))?.focus();
    };
    setupEl.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(setupEl); draw();
  }
  // ---- The tour: a ring round each part of the map, with a note. Parts not on screen yet are skipped.
  const STEPS = [
    ['#days', 'Days', 'The next 12 days. Alt+1 … Alt+= jumps to one; the bar under each is the forecast\'s confidence.'],
    ['#views', 'Views', 'Sets of layers: the ski grades, the snow, the cloud, avalanche danger.'],
    ['#find', 'Find', 'Type a peak or a run; Enter flies there.'],
    ['#best', 'The day\'s best run', 'Score, snow, light, avalanche danger, the drive and the times. Other choices under it; click a run on the map for its own card.'],
    ['#layers', 'Layers', 'Each tag switches a layer; every layer has a key (in the list). RANK lists every run on every day.'],
    [null, 'Anywhere on the map', 'Click for that spot: its snow, light, wind, the day hour by hour and a meteoblue meteogram. Arrows fly, Shift+arrows turn and tilt, Space climbs.'],
    ['#find .gear', 'Settings', 'Trip planning, run picks, the map, wind streaks, resources and data. Ctrl+, opens them too.'],
  ];
  let ring = null, tip = null;
  function tour() {
    ensureCss(); ring?.remove(); tip?.remove();
    const steps = STEPS.filter(([sel]) => !sel || (document.querySelector(sel)?.offsetParent ?? null));
    let i = 0;
    ring = document.createElement('div'); ring.id = 'skitour-ring';
    tip = document.createElement('div'); tip.id = 'skitour'; tip.setAttribute('role', 'dialog');
    document.body.append(ring, tip);
    const end = () => { ring?.remove(); tip?.remove(); ring = tip = null; removeEventListener('keydown', key, true); try { localStorage.setItem('ski-map-tour-done', '1'); } catch { /* fine */ } };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); end(); } else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); go(1); } else if (e.key === 'ArrowLeft') { e.stopPropagation(); e.preventDefault(); go(-1); } };
    addEventListener('keydown', key, true);
    const go = (d) => { i += d; if (i >= steps.length) return end(); i = Math.max(0, i); draw(); };
    const draw = () => {
      const [sel, t, d] = steps[i], tgt = sel && document.querySelector(sel), W = innerWidth, H = innerHeight;
      tip.innerHTML = `<b>${t}</b><p>${d}</p><div class="nav"><span>${i + 1} / ${steps.length}</span><div><button type="button" class="x">Skip</button>${i ? '<button type="button" class="bk">Back</button>' : ''}<button type="button" class="go">${i < steps.length - 1 ? 'Next' : 'Done'}</button></div></div>`;
      tip.querySelector('.x').onclick = end; tip.querySelector('.go').onclick = () => go(1); tip.querySelector('.bk')?.addEventListener('click', () => go(-1));
      let r = tgt ? tgt.getBoundingClientRect() : { left: W / 2 - 90, top: H / 2 - 90, width: 180, height: 180, right: W / 2 + 90, bottom: H / 2 + 90 };
      const p = 6; Object.assign(ring.style, { left: `${r.left - p}px`, top: `${r.top - p}px`, width: `${r.width + 2 * p}px`, height: `${r.height + 2 * p}px`, borderRadius: tgt ? '10px' : '50%' });
      // The note beside the ring: right of it if there's room, else left, else below.
      const tw = Math.min(320, W - 32), th = tip.offsetHeight || 140;
      let x = r.right + 18, y = r.top;
      if (x + tw > W - 16) x = r.left - 18 - tw;
      if (x < 16) { x = Math.min(Math.max(16, r.left), W - 16 - tw); y = r.bottom + 18; if (y + th > H - 16) y = r.top - 18 - th; }
      tip.style.left = `${x}px`; tip.style.top = `${Math.min(Math.max(16, y), H - 16 - th)}px`;
      tip.querySelector('.go').focus();
    };
    draw();
  }
  // First launch: once the map has had a moment to lay itself out.
  function firstRun() {
    let done = false; try { done = !!localStorage.getItem('ski-map-setup-done'); } catch { done = true; }
    if (!done) setTimeout(() => setup(true), 1500);
  }
  addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === ',') { e.preventDefault(); show(!el?.classList.contains('on')); } });
  window.__TAURI__?.event?.listen('open-settings', () => show(true));
  // The gear beside the search box (left of it), once the map has made it.
  const addGear = () => {
    const box = document.querySelector('#find'); if (!box || box.querySelector('.gear')) return !!box;
    const b = document.createElement('button'); b.className = 'gear'; b.textContent = '⚙'; b.title = 'Settings (Ctrl+,)'; b.onclick = () => show(!el?.classList.contains('on'));
    box.append(b); return true;
  };
  const mo = new MutationObserver(() => { if (addGear()) mo.disconnect(); });
  addEventListener('DOMContentLoaded', () => { if (!addGear()) mo.observe(document.body, { childList: true, subtree: true }); });
  window.SKISET = { v, D, set, on: (f) => subs.push(f), open: () => show(true), setup, tour, firstRun };
})();
