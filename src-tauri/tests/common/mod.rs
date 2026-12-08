//! What the tests of this folder share

/// An app with the updater plugin set up as tauri.conf.json sets it
pub fn app_with_updater() -> tauri::App<tauri::test::MockRuntime> {
    let config: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert("updater".into(), config["plugins"]["updater"].clone());
    tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap()
}
