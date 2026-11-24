fn main() {
    // The app's own commands, as permissions (allow-open-meteoblue, allow-meteoblue-cloud): the capabilities say which
    // window may call which; the meteoblue page in the meteogram window may only hand over its cloud data.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["open_meteoblue", "meteoblue_cloud", "save_data", "list_data", "windninja_available", "windninja_run", "nwac_weather", "wsdot_passes"])))
        .expect("tauri build");
}
