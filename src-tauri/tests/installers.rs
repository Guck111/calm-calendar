//! The installers are built with our additions to Tauri's templates: the files the configuration names exist and
//! define what the templates pick up. What they do is checked on built installers, see docs/features.md.

use std::path::{Path, PathBuf};

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn bundle_windows() -> serde_json::Value {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    config["bundle"]["windows"].clone()
}

fn read(relative: &serde_json::Value) -> String {
    let path: PathBuf = manifest_dir().join(relative.as_str().expect("a path"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn the_nsis_uninstaller_runs_our_hook_after_removing_the_app() {
    let hooks = read(&bundle_windows()["nsis"]["installerHooks"]);
    assert!(hooks.contains("!macro NSIS_HOOK_POSTUNINSTALL"));
}

#[test]
fn the_msi_reads_the_key_tauris_installers_write_the_install_folder_to() {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let key = format!(
        r#"Root="HKCU" Key="Software\{}\{}""#,
        config["bundle"]["publisher"].as_str().unwrap(),
        config["productName"].as_str().unwrap()
    );
    let fragment = read(&bundle_windows()["wix"]["fragmentPaths"][0]);
    assert_eq!(fragment.matches(&key).count(), 2, "{key}");
}

/// The fragment takes the install folder the way main.wxs of this CLI does, only from HKCU. A later main.wxs also looks
/// in HKLM: an update of the CLI asks for the fragment to be compared with the new template first
#[test]
fn the_msi_fragment_was_compared_with_the_wix_template_of_the_tauri_cli_in_use() {
    let lock: serde_json::Value = serde_json::from_str(include_str!("../../package-lock.json")).unwrap();
    assert_eq!(
        lock["packages"]["node_modules/@tauri-apps/cli"]["version"], "2.13.0",
        "compare src-tauri/wix/install-dir.wxs with main.wxs of the new Tauri CLI, then put its version here"
    );
}

#[test]
fn the_msi_links_our_fragment_through_the_component_group_it_defines() {
    let wix = &bundle_windows()["wix"];
    let fragments = wix["fragmentPaths"].as_array().expect("fragment paths");
    let groups = wix["componentGroupRefs"].as_array().expect("component group refs");
    assert_eq!(fragments.len(), groups.len());
    for (fragment, group) in fragments.iter().zip(groups) {
        let defined = format!("<ComponentGroup Id=\"{}\"", group.as_str().unwrap());
        assert!(read(fragment).contains(&defined), "{defined}");
    }
}
