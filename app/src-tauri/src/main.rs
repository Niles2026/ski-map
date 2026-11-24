#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Ski Map: the Washington backcountry ski forecast in a 3D map (wallpaper/ski/map.html), with a tray icon (Open,
//! Settings, Start with Windows, Quit), the meteoblue meteogram window, and the local lidar / wind data server.
//! (Split out of Job Map Wallpaper, 22 Nov 2026: a separate project.)

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
/// In the meteogram window: meteoblue's cookie-consent dialog (Google Funding Choices) and other cover-the-page popups
/// are hidden, unanswered (so nothing is consented to), and the page stays scrollable. Re-applied as the page changes.
const HIDE_POPUPS: &str = r#"(() => {
  const css = '.fc-consent-root,.fc-dialog-overlay,.fc-ab-root,[id^="sp_message_container"],#onetrust-consent-sdk,.qc-cmp2-container,.tp-modal,.tp-backdrop{display:none!important}html,body{overflow:auto!important;position:static!important}';
  const put = () => { if (!document.getElementById('no-popups')) { const s = document.createElement('style'); s.id = 'no-popups'; s.textContent = css; (document.head || document.documentElement).appendChild(s); } };
  put(); new MutationObserver(put).observe(document.documentElement, { childList: true, subtree: true });
})();"#;

/// Also in the meteogram window: once the page's chart is drawn, its cloud cover by height (hourly, 5 days) is read
/// from the chart and handed to the map (meteoblue_cloud): the one page you opened, nothing fetched besides it.
const CAPTURE: &str = r#"(() => {
  if (location.hostname !== 'www.meteoblue.com' || !/meteogramweb\//.test(location.pathname)) return;
  const m = location.pathname.match(/(-?\d+(?:\.\d+)?)N(-?\d+(?:\.\d+)?)E(-?\d+)/); if (!m) return;
  const t0 = Date.now();
  const tick = () => {
    const el = document.querySelector('[data-highcharts-chart] svg g.highcharts-series-7 rect');
    const ch = el && el.point && el.point.series && el.point.series.chart;
    const s = ch && ch.series.find((x) => x.type === 'contour');
    if (!s) { if (Date.now() - t0 < 60000) setTimeout(tick, 500); return; }
    const d = s.options.data, xs = [...new Set(d.map((p) => p.x))].sort((a, b) => a - b), ys = [...new Set(d.map((p) => p.y))].sort((a, b) => b - a);
    const M = ys.map(() => new Array(xs.length).fill('a')), km = ys.map(() => null);
    d.forEach((p) => { const r = ys.indexOf(p.y); M[r][xs.indexOf(p.x)] = String.fromCharCode(97 + Math.max(0, Math.min(20, Math.round(p.value / 5)))); if (km[r] == null) km[r] = parseFloat(String(p.custom && p.custom.name).split(':')[1]); });
    const t0s = String(d[0].name || '').replace(' ', 'T');
    // meteoblue's own update time (local, on the chart: "Last update: YYYY-MM-DD HH:MM"), kept with the capture.
    const um = (document.querySelector('[data-highcharts-chart] svg') || document.body).textContent.match(/Last update: (\d{4}-\d\d-\d\d \d\d:\d\d)/);
    // Its precipitation too (rain + showers, mm per hour, same hours), for the map's forecast confidence.
    const pmm = new Array(xs.length).fill(0);
    for (const ps of ch.series.filter((x) => /^(Precipitation|Showers)$/.test(x.name))) {
      const k = /inch/i.test((ps.yAxis && ps.yAxis.options.title && ps.yAxis.options.title.text) || '') ? 25.4 : 1;
      for (const p of ps.options.data || []) { const i = Math.round((p.x - xs[0]) / 3600e3); if (i >= 0 && i < pmm.length && p.y > 0) pmm[i] += p.y * k; }
    }
    // Its temperature (°C, same hours, at the meteogram's height), so the map's rain / snow line can lean on it: the
    // line series named Temperature (not felt / dew point), in °F when its axis or tooltip says so (or it reads like it).
    const tc = new Array(xs.length).fill(null);
    const ts = ch.series.find((x) => /temperature/i.test(x.name) && !/felt|dew|wet|sea|min|max/i.test(x.name) && x.type !== 'contour');
    if (ts) {
      const pts = (ts.options.data || []).map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p)).filter((p) => p && p.x != null && typeof p.y === 'number');
      const unit = [ts.tooltipOptions && ts.tooltipOptions.valueSuffix, ts.yAxis && ts.yAxis.options.title && ts.yAxis.options.title.text, ts.yAxis && ts.yAxis.options.labels && ts.yAxis.options.labels.format].join(' ');
      const ys2 = pts.map((p) => p.y).sort((a, b) => a - b), med = ys2.length ? ys2[ys2.length >> 1] : 0;
      const isF = /°?\s*F\b|fahrenheit/i.test(unit) || (!/°?\s*C\b|celsius/i.test(unit) && med > 22);
      for (const p of pts) { const i = Math.round((p.x - xs[0]) / 3600e3); if (i >= 0 && i < tc.length) tc[i] = Math.round((isF ? (p.y - 32) / 1.8 : p.y) * 10) / 10; }
    }
    window.__TAURI_INTERNALS__.invoke('meteoblue_cloud', { cap: { lat: +m[1], lon: +m[2], elev: +m[3], t0: t0s, km, rows: M.map((r) => r.join('')), pmm: pmm.map((v) => Math.round(v * 100) / 100), tc, upd: um ? um[1] : '' } }).catch(() => {});
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick); else tick();
})();"#;

/// The cloud data the meteogram page hands over (CAPTURE): cover by height, rows from the bottom level up, one letter
/// per hour ('a' + cover / 5 %), from t0 (local time, "YYYY-MM-DDTHH:MM").
#[derive(serde::Deserialize, serde::Serialize, Clone)]
struct MbCloud { lat: f64, lon: f64, elev: f64, t0: String, km: Vec<f64>, rows: Vec<String>, #[serde(default)] at: u64, #[serde(default)] pmm: Vec<f64>, #[serde(default)] tc: Vec<Option<f64>>, #[serde(default)] upd: String }

static CAPTURES: AtomicU64 = AtomicU64::new(0); // (counts captures: the morning run waits on it)
static MB_AUTO: AtomicBool = AtomicBool::new(false); // the morning run is driving the meteogram window
static MB_TOUCHED: AtomicBool = AtomicBool::new(false); // and you used the window meanwhile (it got focus)
fn now_ms() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0) }
/// Captures are also kept in %USERPROFILE%\Ski map data\meteoblue\captures.json (the last 36 hours, one per spot), so
/// the map has them even when it wasn't open (it reads them at http://lidar.localhost/meteoblue/captures.json).
fn captures_file() -> Option<std::path::PathBuf> { std::env::var("USERPROFILE").ok().map(|h| std::path::PathBuf::from(h).join("Ski map data").join("meteoblue").join("captures.json")) }
fn load_captures() -> Vec<MbCloud> { captures_file().and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
fn near_km(a: &MbCloud, lat: f64, lon: f64) -> f64 { ((a.lat - lat).powi(2) + ((a.lon - lon) * (lat.to_radians().cos())).powi(2)).sqrt() * 111.2 }

/// Checked (size, letters, a place in range), saved, and passed to the ski map, which uses it for the cloud around there.
#[tauri::command]
fn meteoblue_cloud(app: tauri::AppHandle, webview: tauri::Webview, mut cap: MbCloud) {
    if webview.label() != "meteogram" { return; }
    let ok = (1..=60).contains(&cap.rows.len()) && cap.km.len() == cap.rows.len()
        && cap.rows.iter().all(|r| (24..=400).contains(&r.len()) && r.bytes().all(|b| (b'a'..=b'u').contains(&b)))
        && (-90.0..=90.0).contains(&cap.lat) && (-180.0..=180.0).contains(&cap.lon) && cap.km.iter().all(|k| k.is_finite())
        && cap.t0.len() == 16 && cap.t0.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'T' || b == b':')
        && cap.pmm.len() <= 400 && cap.pmm.iter().all(|v| v.is_finite() && (0.0..=200.0).contains(v))
        && cap.tc.len() <= 400 && cap.tc.iter().all(|v| v.map_or(true, |t| t.is_finite() && (-60.0..=50.0).contains(&t)))
        && cap.upd.len() <= 16 && cap.upd.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b' ' || b == b':');
    if !ok { return; }
    cap.at = now_ms();
    let mut all: Vec<MbCloud> = load_captures().into_iter().filter(|c| cap.at.saturating_sub(c.at) < 36 * 3600_000 && near_km(c, cap.lat, cap.lon) > 3.0).collect();
    all.push(cap.clone());
    if let (Some(f), Ok(s)) = (captures_file(), serde_json::to_vec(&all)) { let _ = std::fs::create_dir_all(f.parent().unwrap()); let _ = std::fs::write(f, s); }
    CAPTURES.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit_to("ski-map", "mb-cloud", cap);
}

/// The main ski zones (as the map's MB button): name, lat, lon, height (m).
const MB_ZONES: [(&str, f64, f64, i32); 9] = [("Mt Baker", 48.857, -121.665, 1300), ("Washington Pass", 48.525, -120.654, 1670), ("Stevens Pass", 47.745, -121.089, 1240),
    ("Snoqualmie Pass", 47.424, -121.413, 920), ("Crystal", 46.935, -121.475, 2000), ("Paradise", 46.786, -121.735, 1650),
    ("White Pass", 46.638, -121.391, 1370), ("Mission Ridge", 47.293, -120.399, 1700), ("Hurricane Ridge", 47.970, -123.497, 1600)];

/// Each morning (the first check from 5:30 am to noon, local time, once a day: a "mb-morning" marker holds the date),
/// the zones' meteograms are opened in turn in the meteogram window, without taking focus, a few seconds apart; zones
/// read in the last 6 hours are skipped, and a zone whose page doesn't give its chart within 45 s is passed over (no
/// retries). Then, if you haven't used the window in the meantime, it closes itself a minute later.
/// MB_MORNING_NOW=1 in the environment runs it right away (a test).
fn morning_runner(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let force = std::env::var("MB_MORNING_NOW").is_ok();
        std::thread::sleep(Duration::from_secs(if force { 10 } else { 90 }));
        loop {
            let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
            let today = format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay); let mins = t.wHour as u32 * 60 + t.wMinute as u32;
            let marker = app.path().app_config_dir().ok().map(|d| d.join("mb-morning"));
            let done = marker.as_ref().and_then(|m| std::fs::read_to_string(m).ok()).map(|s| s.trim() == today).unwrap_or(false);
            let busy = app.get_webview_window("meteogram").is_some(); // (you have it open: not now)
            if (force || (!done && (330..720).contains(&mins))) && !busy {
                if let Some(m) = &marker { let _ = std::fs::create_dir_all(m.parent().unwrap()); let _ = std::fs::write(m, &today); }
                if morning_prep_on(&app) { prep_map(&app); }
                run_zones(&app);
                if force { return; }
            }
            std::thread::sleep(Duration::from_secs(600));
        }
    });
}
fn run_zones(app: &tauri::AppHandle) {
    let have = load_captures(); let now = now_ms();
    let todo: Vec<_> = MB_ZONES.iter().filter(|(_, la, lo, _)| !have.iter().any(|c| near_km(c, *la, *lo) < 3.0 && now.saturating_sub(c.at) < 6 * 3600_000)).collect();
    if todo.is_empty() { return; }
    MB_TOUCHED.store(false, Ordering::SeqCst); MB_AUTO.store(true, Ordering::SeqCst);
    let mut got = 0;
    for (k, (_, la, lo, e)) in todo.iter().enumerate() {
        if MB_TOUCHED.load(Ordering::SeqCst) { break; } // (you've taken the window over: the run stops)
        let Ok(url) = format!("https://www.meteoblue.com/en/weather/forecast/meteogramweb/{la:.3}N{lo:.3}E{e}").parse::<tauri::Url>() else { continue };
        let n0 = CAPTURES.load(Ordering::SeqCst);
        match app.get_webview_window("meteogram") {
            Some(w) => { let _ = w.navigate(url); }
            None if k == 0 => {
                // (built from this background thread: Tauri hands it to the main thread itself; building it on the
                // main thread from here can deadlock on Windows)
                let r = WebviewWindowBuilder::new(app, "meteogram", WebviewUrl::External(url))
                    .initialization_script(HIDE_POPUPS).initialization_script(CAPTURE)
                    .title("Meteogram (morning update)").inner_size(1180.0, 900.0).min_inner_size(600.0, 400.0)
                    .focused(false).build();
                if r.is_err() { break; }
            }
            None => break, // (you closed it: the run stops)
        }
        let t0 = std::time::Instant::now();
        while CAPTURES.load(Ordering::SeqCst) == n0 && t0.elapsed() < Duration::from_secs(45) { std::thread::sleep(Duration::from_millis(500)); }
        if CAPTURES.load(Ordering::SeqCst) != n0 { got += 1; }
        std::thread::sleep(Duration::from_millis(3000 + (now_ms() % 3000)));
    }
    MB_AUTO.store(false, Ordering::SeqCst);
    // (a line per run in the config folder's mb-morning.log: when, and how many zones came in)
    if let Ok(d) = app.path().app_config_dir() { use std::io::Write; if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(d.join("mb-morning.log")) { let _ = writeln!(f, "{} ms: {} of {} zones", now_ms(), got, todo.len()); } }
    std::thread::sleep(Duration::from_secs(60));
    if !MB_TOUCHED.load(Ordering::SeqCst) { if let Some(w) = app.get_webview_window("meteogram") { let _ = w.close(); } }
}

/// NWAC's mountain weather forecast page (their forecaster's snow levels by zone, every 6 hours, for the map to steer its
/// freezing level by): fetched here because the page doesn't allow other sites to read it. The page's text, its tags
/// left in; the map reads the snow level table out of it. One request, when the map asks (a few times a day).
#[tauri::command]
async fn nwac_weather() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        ureq::get("https://nwac.us/weather/forecast").set("user-agent", "ski-map/1.0").timeout(Duration::from_secs(30)).call()
            .map_err(|e| e.to_string())?.into_string().map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

/// WSDOT's mountain pass reports, as its own travel site reads them (public, no access code; its pages don't let other
/// sites read them, so fetched here): each pass's restrictions - "Closed for the season" - for the map's winter
/// closures. One request when the map opens and every half hour.
#[tauri::command]
async fn wsdot_passes() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        ureq::get("https://wsdot.com/travel/real-time/service/api/MountainPass").set("user-agent", "ski-map/1.0").timeout(Duration::from_secs(30)).call()
            .map_err(|e| e.to_string())?.into_string().map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

/// The ski map's meteoblue meteogram link: opened in a window of the app (one, reused: a later click shows the new
/// place in it). meteoblue pages only. (Async: creating a window from a synchronous command can deadlock on Windows.)
#[tauri::command]
async fn open_meteoblue(app: tauri::AppHandle, url: String) {
    let os = url.starts_with("https://opensnow.com/"); // (OpenSnow's pages: their own window, signed in the same way)
    let ok = (os || url.starts_with("https://www.meteoblue.com/")) && url.chars().all(|c| c.is_ascii_alphanumeric() || "/:.-_".contains(c) || (os && c == ','));
    let Ok(parsed) = url.parse::<tauri::Url>() else { return };
    if !ok { return; }
    if os {
        if let Some(w) = app.get_webview_window("opensnow") { let _ = w.navigate(parsed); let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
        else { let _ = WebviewWindowBuilder::new(&app, "opensnow", WebviewUrl::External(parsed)).title("OpenSnow").inner_size(1180.0, 900.0).min_inner_size(600.0, 400.0).center().build(); }
        return;
    }
    if let Some(w) = app.get_webview_window("meteogram") {
        let _ = w.navigate(parsed);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    } else {
        let _ = WebviewWindowBuilder::new(&app, "meteogram", WebviewUrl::External(parsed))
            .initialization_script(HIDE_POPUPS)
            .initialization_script(CAPTURE)
            .title("Meteogram")
            .inner_size(1180.0, 900.0)
            .min_inner_size(600.0, 400.0)
            .center()
            .build();
    }
}

/// The ski map window: a normal window with the zoomable map, brought forward if it's already open. While it's
/// open, a "map-open" marker sits in the config folder, so a restart that didn't close it first (an update kills the
/// app) opens it again; closing the map, or Quit, removes the marker.
fn open_ski_map(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("ski-map") {
        if MAP_PREPPED.swap(false, Ordering::SeqCst) { let _ = w.set_skip_taskbar(false); let _ = w.center(); } // (the morning's, off screen: brought in)
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    } else {
        let _ = WebviewWindowBuilder::new(app, "ski-map", WebviewUrl::App("map.html".into()))
            .title("Ski Map")
            .inner_size(1500.0, 950.0)
            .min_inner_size(800.0, 500.0)
            .center()
            .build();
    }
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("map-open"), b"");
    }
}

/// Morning load and render (the tray's "Morning: load and render", on unless turned off: a "morning-prep" file holding
/// "0"): with the morning meteoblue run, the map is opened where you can't see it - off screen and out of the taskbar,
/// not focused - so it loads the day's forecast and draws (the days' grades, tiles for the view you left it at) as if
/// open; opening it then just brings that window in. (Off screen rather than hidden: a hidden WebView2 stops drawing and
/// slows its timers.) Not if the map is already open. MAP_PREP_NOW=1 in the environment does it right away (a test).
static MAP_PREPPED: AtomicBool = AtomicBool::new(false);
fn prep_file(app: &tauri::AppHandle) -> Option<std::path::PathBuf> { app.path().app_config_dir().ok().map(|d| d.join("morning-prep")) }
fn morning_prep_on(app: &tauri::AppHandle) -> bool { prep_file(app).and_then(|f| std::fs::read_to_string(f).ok()).map(|s| s.trim() != "0").unwrap_or(true) }
fn prep_map(app: &tauri::AppHandle) {
    if app.get_webview_window("ski-map").is_some() { return; }
    let r = WebviewWindowBuilder::new(app, "ski-map", WebviewUrl::App("map.html".into()))
        .title("Ski Map").inner_size(1500.0, 950.0).min_inner_size(800.0, 500.0)
        .visible(false).skip_taskbar(true).focused(false).build();
    // Moved off screen once made (a position given up front was put back on screen), then shown there. (Not −32000:
    // Windows keeps that for minimized windows.)
    if let Ok(w) = &r { let _ = w.set_position(tauri::PhysicalPosition::new(-12000, -12000)); std::thread::sleep(Duration::from_millis(200)); let _ = w.show(); let _ = w.set_position(tauri::PhysicalPosition::new(-12000, -12000)); MAP_PREPPED.store(true, Ordering::SeqCst); }
    // (a line per morning in the config folder's mb-morning.log)
    if let Ok(d) = app.path().app_config_dir() { use std::io::Write; if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(d.join("mb-morning.log")) { let _ = writeln!(f, "{} ms: map prepared off screen: {}", now_ms(), match &r { Ok(_) => "ok".to_string(), Err(e) => e.to_string() }); } }
}

/// --demo: the ski map at 1600×900 (for a 16:9 recording), then its 45-second tour (map.html skiDemo; it waits for
/// the map to load).
fn start_demo(app: &tauri::AppHandle) {
    open_ski_map(app);
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        if let Some(w) = app2.get_webview_window("ski-map") {
            let _ = w.set_size(tauri::LogicalSize::new(1600.0, 900.0));
            let _ = w.center();
            let _ = w.set_always_on_top(true); // (on top while the tour plays: a screen recording sees it whole)
            std::thread::sleep(Duration::from_millis(500));
            let _ = w.emit("ski-demo", ());
            std::thread::sleep(Duration::from_secs(200));
            let _ = w.set_always_on_top(false);
        }
    });
}

/// The settings panel in the map: the map opened (or brought forward), then told to show it (after a moment, so a map
/// that's just starting has its listener in place).
fn open_settings(app: &tauri::AppHandle) {
    let fresh = app.get_webview_window("ski-map").is_none();
    open_ski_map(app);
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(if fresh { 2500 } else { 50 }));
        let _ = app2.emit_to("ski-map", "open-settings", ());
    });
}

/// The map's pages and scripts, from %USERPROFILE%\Ski map data\web when it holds a newer copy than the one built into
/// the app (its version.txt, milliseconds, against the built-in one's), else built in. So an update to the map is just
/// new files in that folder (app/publish-web.mjs): the open map sees version.txt change and reloads itself, where it
/// was; no reinstall, no restart. Only changes to this program itself need the installer.
struct DiskAssets<R: tauri::Runtime> { inner: Box<dyn tauri::Assets<R>>, dir: Option<std::path::PathBuf>, built: u64 }
impl<R: tauri::Runtime> DiskAssets<R> {
    fn disk_newer(&self) -> Option<&std::path::Path> {
        let d = self.dir.as_deref()?;
        let v: u64 = std::fs::read_to_string(d.join("version.txt")).ok()?.trim().parse().ok()?;
        (v > self.built).then_some(d)
    }
}
impl<R: tauri::Runtime> tauri::Assets<R> for DiskAssets<R> {
    fn get(&self, key: &tauri::utils::assets::AssetKey) -> Option<std::borrow::Cow<'_, [u8]>> {
        let rel = key.as_ref().trim_start_matches('/');
        let safe = !rel.is_empty() && !rel.contains("..") && rel.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c));
        if safe { if let Some(d) = self.disk_newer() { if let Ok(b) = std::fs::read(d.join(rel)) { return Some(std::borrow::Cow::Owned(b)); } } }
        self.inner.get(key)
    }
    fn iter(&self) -> Box<tauri::utils::assets::AssetsIter<'_>> { self.inner.iter() }
    fn csp_hashes(&self, html_path: &tauri::utils::assets::AssetKey) -> Box<dyn Iterator<Item = tauri::utils::assets::CspHash<'_>> + '_> { self.inner.csp_hashes(html_path) }
}

/// Data packed onto the end of the exe itself (tools/pack-exe.mjs: the lidar tiles and WindNinja grids), so one file
/// carries everything: [the program][each file's bytes][index JSON {"lidar/14/x/y.png": [offset, length], …}]
/// [index length, u64 little-endian]["SKIPACK1"]. Read on demand; a file in %USERPROFILE%\Ski map data wins (newer
/// downloads), and a plain exe (no pack) just uses that folder.
struct Pack { file: std::sync::Mutex<std::fs::File>, index: std::collections::HashMap<String, (u64, u32)> }
static PACK: std::sync::OnceLock<Option<Pack>> = std::sync::OnceLock::new();
fn load_pack() -> Option<Pack> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(std::env::current_exe().ok()?).ok()?;
    let len = f.metadata().ok()?.len(); if len < 16 { return None; }
    let mut tail = [0u8; 16]; f.seek(SeekFrom::Start(len - 16)).ok()?; f.read_exact(&mut tail).ok()?;
    if &tail[8..] != b"SKIPACK1" { return None; }
    let n = u64::from_le_bytes(tail[..8].try_into().ok()?); if n > len - 16 { return None; }
    let mut idx = vec![0u8; n as usize]; f.seek(SeekFrom::Start(len - 16 - n)).ok()?; f.read_exact(&mut idx).ok()?;
    let index = serde_json::from_slice(&idx).ok()?;
    Some(Pack { file: std::sync::Mutex::new(f), index })
}
fn pack_read(key: &str) -> Option<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let p = PACK.get_or_init(load_pack).as_ref()?; let &(off, n) = p.index.get(key)?;
    let mut f = p.file.lock().ok()?; let mut b = vec![0u8; n as usize];
    f.seek(SeekFrom::Start(off)).ok()?; f.read_exact(&mut b).ok()?; Some(b)
}

// ---------- Data setup (the map's loading panel, map.html "Data setup"): the map fetches the close-in lidar and works
// out what to run; these keep the results in %USERPROFILE%\Ski map data and run WindNinja for the wind grids.
fn data_dir() -> Result<std::path::PathBuf, String> { std::env::var("USERPROFILE").map(|h| std::path::PathBuf::from(h).join("Ski map data")).map_err(|e| e.to_string()) }
fn safe_rel(rel: &str) -> bool { (rel.starts_with("lidar/") || rel.starts_with("wind/") || rel.starts_with("naip/")) && !rel.contains("..") && rel.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c)) }
/// One file (a lidar tile, a wind grid, the wind index): the bytes as the request body, its path (under the data
/// folder, lidar/… or wind/… only) in an x-path header. Written whole (to a .tmp, then renamed).
#[tauri::command]
fn save_data(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let rel = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("no x-path")?.to_string();
    if !safe_rel(&rel) { return Err(format!("not allowed: {rel}")); }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw bytes".into()) };
    let f = data_dir()?.join(&rel); std::fs::create_dir_all(f.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    let tmp = f.with_extension(format!("{}.tmp", f.extension().and_then(|e| e.to_str()).unwrap_or("")));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?; std::fs::rename(&tmp, &f).map_err(|e| e.to_string())?;
    if rel.starts_with("lidar/") || rel.starts_with("naip/") { if request.headers().get("x-pulled").is_some() { pulled_touch(&rel); } else { with_pulled(|m, ch| { if m.remove(&rel).is_some() { *ch = true; } }); } } // (a tile near a run: never pared back)
    Ok(())
}

// ---------- Lidar fetched while browsing (map.html's dem tiles, saved with x-pulled): kept, each with the day it was
// last used (lidar-pulled.json in the data folder, {path: day}). While the app goes unused - no map window in front for
// 7 days or more - the least recently used tenth of them is deleted each day, so the space comes back slowly; using the
// map stops it. (The tiles round the runs, fetched by the start-up data setup, aren't touched: they'd only come back.)
const PRUNE_IDLE_DAYS: u64 = 7;
static PULLED: std::sync::Mutex<Option<(std::collections::HashMap<String, u64>, bool)>> = std::sync::Mutex::new(None); // (paths -> day, changed)
fn today_n() -> u64 { now_ms() / 86_400_000 }
fn pulled_file() -> Option<std::path::PathBuf> { data_dir().ok().map(|d| d.join("lidar-pulled.json")) }
fn with_pulled<T>(f: impl FnOnce(&mut std::collections::HashMap<String, u64>, &mut bool) -> T) -> T {
    let mut g = PULLED.lock().unwrap_or_else(|e| e.into_inner());
    let (m, ch) = g.get_or_insert_with(|| (pulled_file().and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default(), false));
    f(m, ch)
}
fn pulled_touch(rel: &str) { let d = today_n(); with_pulled(|m, ch| { if m.get(rel) != Some(&d) { m.insert(rel.to_string(), d); *ch = true; } }); }
fn pulled_used(rel: &str) { let d = today_n(); with_pulled(|m, ch| { if let Some(v) = m.get_mut(rel) { if *v != d { *v = d; *ch = true; } } }); }
fn pulled_save() { with_pulled(|m, ch| { if *ch { if let (Some(p), Ok(b)) = (pulled_file(), serde_json::to_vec(m)) { let _ = std::fs::write(p, b); } *ch = false; } }); }
/// The day the map was last in front of you (config folder's last-used).
fn mark_used(app: &tauri::AppHandle) { if let Ok(d) = app.path().app_config_dir() { let _ = std::fs::create_dir_all(&d); let _ = std::fs::write(d.join("last-used"), today_n().to_string()); } }
fn prune_runner(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(600));
        pulled_save();
        let Ok(cfg) = app.path().app_config_dir() else { continue };
        let read = |f: &str| std::fs::read_to_string(cfg.join(f)).ok().and_then(|s| s.trim().parse::<u64>().ok());
        let today = today_n(); let used = read("last-used").unwrap_or(today);
        if today.saturating_sub(used) < PRUNE_IDLE_DAYS || read("last-prune") == Some(today) { continue; }
        let _ = std::fs::write(cfg.join("last-prune"), today.to_string());
        let Ok(base) = data_dir() else { continue };
        let gone: Vec<String> = with_pulled(|m, ch| {
            let mut v: Vec<(String, u64)> = m.iter().map(|(k, d)| (k.clone(), *d)).collect(); v.sort_by_key(|x| x.1);
            let n = (v.len() + 9) / 10; let out: Vec<String> = v.into_iter().take(n).map(|x| x.0).collect();
            for k in &out { m.remove(k); } if !out.is_empty() { *ch = true; } out
        });
        let mut freed = 0u64; for k in &gone { let f = base.join(k); freed += std::fs::metadata(&f).map(|m| m.len()).unwrap_or(0); let _ = std::fs::remove_file(f); }
        pulled_save();
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(cfg.join("mb-morning.log")) { use std::io::Write; let _ = writeln!(f, "{} ms: unused {} days: {} browsed lidar/imagery tiles removed ({:.1} MB)", now_ms(), today - used, gone.len(), freed as f64 / 1048576.0); }
    });
}
/// What's already there under lidar/ or wind/ (relative paths, '/'), so the setup only does what's missing.
#[tauri::command]
fn list_data(prefix: String) -> Result<Vec<String>, String> {
    if prefix != "lidar" && prefix != "wind" && prefix != "naip" { return Err("lidar, wind or naip".into()); }
    let base = data_dir()?; let mut out = Vec::new(); let mut stack = vec![base.join(&prefix)];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() { let p = e.path(); if p.is_dir() { stack.push(p); } else if let Ok(r) = p.strip_prefix(&base) { out.push(r.to_string_lossy().replace('\\', "/")); } }
    }
    Ok(out)
}
fn windninja_exe() -> Option<std::path::PathBuf> {
    let mut c = vec![std::path::PathBuf::from(r"C:\WindNinja\WindNinja-3.12.0\bin\WindNinja_cli.exe")];
    for root in [r"C:\WindNinja", r"C:\Program Files", r"C:\Program Files (x86)"] { if let Ok(rd) = std::fs::read_dir(root) { for e in rd.flatten() { let n = e.file_name().to_string_lossy().to_lowercase(); if n.starts_with("windninja") { c.push(e.path().join("bin").join("WindNinja_cli.exe")); } } } }
    c.into_iter().find(|p| p.exists())
}
#[tauri::command]
fn windninja_available() -> bool { windninja_exe().is_some() }
#[derive(serde::Serialize)]
struct WnOut { vel: String, ang: String, prj: String }
/// One WindNinja run (as windninja.mjs: the day's wind as the domain average, trees, a 100 m mesh, 10 m up) for an area
/// box; returns its speed and direction grids (ASCII) and projection for the map to resample. The area's elevation is
/// fetched once and kept (windninja\{id}\dem.tif). threads: how many cores this run may use.
#[tauri::command]
async fn windninja_run(id: String, iso: String, kph: f64, from: f64, n: f64, s: f64, e: f64, w: f64, threads: u32) -> Result<WnOut, String> {
    let ok_id = id.len() == 3 && id.starts_with('a') && id[1..].chars().all(|c| c.is_ascii_digit());
    let ok_iso = iso.len() == 10 && iso.chars().all(|c| c.is_ascii_digit() || c == '-');
    if !ok_id || !ok_iso || ![kph, from, n, s, e, w].iter().all(|v| v.is_finite()) { return Err("bad arguments".into()); }
    let exe = windninja_exe().ok_or("WindNinja not installed")?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = data_dir()?.join("windninja").join(&id); let run = dir.join(&iso); let dem = dir.join("dem.tif");
        let _ = std::fs::remove_dir_all(&run); std::fs::create_dir_all(&run).map_err(|e| e.to_string())?;
        let mut args: Vec<String> = vec!["--num_threads".into(), threads.clamp(1, 64).to_string()];
        if dem.exists() { args.extend(["--elevation_file".into(), dem.to_string_lossy().into()]); }
        else { args.extend(["--fetch_elevation".into(), dem.to_string_lossy().into(), "--north".into(), n.to_string(), "--south".into(), s.to_string(), "--east".into(), e.to_string(), "--west".into(), w.to_string(), "--elevation_source".into(), "srtm".into()]); }
        for (k, v) in [("--initialization_method", "domainAverageInitialization".to_string()), ("--input_speed", format!("{kph:.1}")), ("--input_speed_units", "kph".into()), ("--input_direction", format!("{}", from.round() as i64)),
            ("--input_wind_height", "10".into()), ("--units_input_wind_height", "m".into()), ("--output_wind_height", "10".into()), ("--units_output_wind_height", "m".into()), ("--vegetation", "trees".into()),
            ("--mesh_resolution", "100".into()), ("--units_mesh_resolution", "m".into()), ("--write_ascii_output", "true".into()), ("--ascii_out_resolution", "100".into()), ("--units_ascii_out_resolution", "m".into()),
            ("--output_speed_units", "kph".into()), ("--output_path", run.to_string_lossy().into())] { args.push(k.into()); args.push(v); }
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new(&exe).args(&args).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?; // (no console window)
        let files: Vec<_> = std::fs::read_dir(&run).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).collect();
        let find = |suf: &str| files.iter().find(|p| p.to_string_lossy().ends_with(suf)).cloned();
        let (Some(vel), Some(ang)) = (find("_vel.asc"), find("_ang.asc")) else { return Err(format!("no output: {}", String::from_utf8_lossy(&out.stderr).chars().take(200).collect::<String>())) };
        let prj = std::fs::read_to_string(vel.with_extension("prj")).unwrap_or_default();
        Ok(WnOut { vel: std::fs::read_to_string(&vel).map_err(|e| e.to_string())?, ang: std::fs::read_to_string(&ang).map_err(|e| e.to_string())?, prj })
    }).await.map_err(|e| e.to_string())?
}

struct NoAssets;
impl<R: tauri::Runtime> tauri::Assets<R> for NoAssets {
    fn get(&self, _: &tauri::utils::assets::AssetKey) -> Option<std::borrow::Cow<'_, [u8]>> { None }
    fn iter(&self) -> Box<tauri::utils::assets::AssetsIter<'_>> { Box::new(std::iter::empty()) }
    fn csp_hashes(&self, _: &tauri::utils::assets::AssetKey) -> Box<dyn Iterator<Item = tauri::utils::assets::CspHash<'_>> + '_> { Box::new(std::iter::empty()) }
}

fn main() {
    let mut ctx = tauri::generate_context!();
    let inner = ctx.set_assets(Box::new(NoAssets)); // (a placeholder while swapping)
    let built = inner.get(&"/version.txt".into()).and_then(|b| String::from_utf8_lossy(&b).trim().parse().ok()).unwrap_or(0);
    let dir = std::env::var("USERPROFILE").ok().map(|h| std::path::PathBuf::from(h).join("Ski map data").join("web"));
    ctx.set_assets(Box::new(DiskAssets { inner, dir, built }));
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_meteoblue, meteoblue_cloud, save_data, list_data, windninja_available, windninja_run, nwac_weather, wsdot_passes])
        // A second start (the desktop shortcut while the app runs in the tray): the map opens in this one.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|a| a == "--demo") { start_demo(app); } else { open_ski_map(app); }
        }))
        .on_window_event(|window, event| {
            // The meteogram window getting focus during or after a morning run: you're using it (it stays open).
            if window.label() == "meteogram" && matches!(event, tauri::WindowEvent::Focused(true)) { MB_TOUCHED.store(true, Ordering::SeqCst); }
            if window.label() == "ski-map" && matches!(event, tauri::WindowEvent::Focused(true)) { mark_used(window.app_handle()); } // (in use: no paring back)
            if window.label() == "ski-map" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Ok(dir) = window.app_handle().path().app_config_dir() { let _ = std::fs::remove_file(dir.join("map-open")); }
            }
        })
        // Start with Windows starts it in the tray (--tray): no map until you open it (or it was open at shutdown).
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--tray"])))
        // The map's preloaded lidar tiles (wallpaper/ski/lidar-preload.mjs), from %USERPROFILE%\Ski map data\lidar,
        // at http://lidar.localhost/{z}/{x}/{y}.png (404 when a tile isn't there: the map then asks USGS).
        .register_uri_scheme_protocol("lidar", |_ctx, req| {
            let path = req.uri().path().trim_start_matches('/').to_string();
            let safe = !path.is_empty() && !path.contains("..") && path.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '.' || c == '-' || c == '_');
            let res = tauri::http::Response::builder().header("Access-Control-Allow-Origin", "*");
            // wind/… : the WindNinja grids (wallpaper/ski/windninja.mjs); meteoblue/captures.json: the meteogram captures;
            // heat/skintracks.json: the skin tracks (tools/skintracks.mjs, this PC only); anything else: lidar tiles.
            let key = if path.starts_with("wind/") || path.starts_with("naip/") || path == "meteoblue/captures.json" || path == "heat/skintracks.json" { path.clone() } else { format!("lidar/{path}") };
            let file = std::env::var("USERPROFILE").ok().filter(|_| safe).map(|h| std::path::PathBuf::from(h).join("Ski map data").join(&key));
            // (the folder first; else what's packed in the exe)
            if safe && (key.starts_with("lidar/") || key.starts_with("naip/")) { pulled_used(&key); } // (a browsed tile in use: kept longer)
            match file.and_then(|f| std::fs::read(f).ok()).or_else(|| if safe { pack_read(&key) } else { None }) {
                Some(bytes) => res.status(200).header("Content-Type", if path.ends_with(".png") { "image/png" } else if path.ends_with(".jpg") { "image/jpeg" } else if path.ends_with(".json") { "application/json" } else { "application/octet-stream" }).body(bytes).unwrap(),
                None => res.status(404).body(Vec::new()).unwrap(),
            }
        })
        .setup(|app| {
            morning_runner(app.handle().clone());
            prune_runner(app.handle().clone());
            if std::env::var("MAP_PREP_NOW").is_ok() { let h = app.handle().clone(); std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(3)); prep_map(&h); }); }

            // The map at start: always, unless started with Windows into the tray (--tray), and then only if it was
            // open when the app last stopped without closing it (an update).
            let reopen = app.path().app_config_dir()?.join("map-open").exists();
            let tray_only = std::env::args().any(|a| a == "--tray");
            if std::env::args().any(|a| a == "--demo") { start_demo(app.handle()); }
            else if !tray_only || reopen { open_ski_map(app.handle()); }

            let open_item = MenuItem::with_id(app, "open", "Open Ski Map", true, None::<&str>)?;
            let settings_item = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
            let autostart = CheckMenuItem::with_id(app, "autostart", "Start with Windows", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let prep = CheckMenuItem::with_id(app, "prep", "Morning: load and render the map", true, morning_prep_on(app.handle()), None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &settings_item, &PredefinedMenuItem::separator(app)?, &autostart, &prep, &PredefinedMenuItem::separator(app)?, &quit])?;
            let autostart2 = autostart.clone(); let prep2 = prep.clone();
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Ski Map")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, ev| {
                    if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } = ev { open_ski_map(tray.app_handle()); }
                })
                .on_menu_event(move |app, ev| match ev.id().as_ref() {
                    "open" => open_ski_map(app),
                    "settings" => open_settings(app),
                    "autostart" => {
                        let al = app.autolaunch();
                        let on = al.is_enabled().unwrap_or(false);
                        let _ = if on { al.disable() } else { al.enable() };
                        let _ = autostart2.set_checked(al.is_enabled().unwrap_or(!on));
                    }
                    "prep" => {
                        let on = !morning_prep_on(app);
                        if let Some(f) = prep_file(app) { let _ = std::fs::create_dir_all(f.parent().unwrap()); let _ = std::fs::write(f, if on { "1" } else { "0" }); }
                        let _ = prep2.set_checked(on);
                    }
                    "quit" => {
                        // Quit on purpose: the map doesn't come back on the next start.
                        if let Ok(dir) = app.path().app_config_dir() { let _ = std::fs::remove_file(dir.join("map-open")); }
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .build(ctx)
        .expect("error while starting Ski Map");
    // Closing the map leaves the app in the tray (for the morning meteoblue update); Quit ends it.
    app.run(|_, ev| { if let tauri::RunEvent::ExitRequested { code: None, api, .. } = ev { api.prevent_exit(); } else if let tauri::RunEvent::Exit = ev { pulled_save(); } });
}