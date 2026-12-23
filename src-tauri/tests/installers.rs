//! The installers are built with our additions to Tauri's templates: the files the configuration names exist and
//! define what the templates pick up. What they do is checked on built installers by the installers workflow
//! (scripts/installer-checks.ps1), see docs/features.md.

use std::path::{Path, PathBuf};

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn each_store_description_opens_with_the_webview2_dependency() {
    let listing = include_str!("../../docs/store-listing.md");
    let descriptions = listing.split("**Description:**").skip(1);
    assert_eq!(descriptions.clone().count(), 13);
    for description in descriptions {
        let first = description.trim_start().lines().next().unwrap();
        assert!(first.contains("Microsoft Edge WebView2 Runtime"), "{first}");
    }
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

/// The .exe leaves its folder in the default value of HKCU, an .msi in InstallDir: made by Tauri CLI 2.13.0 and earlier
/// in HKCU, by a later one in HKLM
#[test]
fn the_msi_looks_for_the_install_folder_where_each_of_our_installers_leaves_it() {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let key = format!(
        r#"Key="Software\{}\{}""#,
        config["bundle"]["publisher"].as_str().unwrap(),
        config["productName"].as_str().unwrap()
    );
    let fragment = read(&bundle_windows()["wix"]["fragmentPaths"][0]);
    let property = |id: &str| {
        let opening = format!("<Property Id=\"{id}\">");
        let (_, rest) = fragment.split_once(&opening).expect("the property");
        rest.split_once("</Property>").expect("its end").0
    };
    assert!(property("NSISINSTALLDIR").contains(&format!(r#"Root="HKCU" {key} Type="raw""#)));
    for root in ["HKCU", "HKLM"] {
        let search = format!(r#"Root="{root}" {key} Name="InstallDir" Type="raw""#);
        assert!(property("MSIINSTALLDIR").contains(&search), "{search}");
    }
}

/// The fragment looks for the install folder where main.wxs of this CLI and of the earlier ones writes it. A later one
/// may write it elsewhere: an update of the CLI asks for the fragment to be compared with the new template first
#[test]
fn the_msi_fragment_was_compared_with_the_wix_template_of_the_tauri_cli_in_use() {
    let lock: serde_json::Value = serde_json::from_str(include_str!("../../package-lock.json")).unwrap();
    assert_eq!(
        lock["packages"]["node_modules/@tauri-apps/cli"]["version"], "2.13.1",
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

/// The workflow builds and checks the installers only for a pull request that changes what they are made of: our
/// additions where the configuration names them, the configurations, and the Tauri CLI with its templates
#[test]
fn the_installers_are_checked_when_a_pull_request_changes_what_they_are_made_of() {
    let workflow = include_str!("../../.github/workflows/installers.yml");
    let filter = workflow
        .lines()
        .find_map(|line| line.trim().strip_prefix("installers='")?.strip_suffix('\''))
        .expect("the filter of changed files");
    let changes = regex::Regex::new(filter).unwrap();
    let windows = bundle_windows();
    let ours = [&windows["nsis"]["installerHooks"], &windows["wix"]["fragmentPaths"][0]]
        .map(|path| format!("src-tauri/{}", path.as_str().unwrap()));
    let made_of = [
        "src-tauri/tauri.conf.json",
        "package-lock.json",
        "scripts/installer-checks.ps1",
        "scripts/build-msix.ps1",
        "src-tauri/msix/AppxManifest.xml",
        "src-tauri/src/webview2.rs",
        ".github/workflows/installers.yml",
    ];
    for path in ours.iter().map(String::as_str).chain(made_of) {
        assert!(changes.is_match(path), "{path}");
    }
    assert!(!changes.is_match("src-tauri/src/updater.rs"));

    assert!(workflow.contains("./scripts/installer-checks.ps1"));
    assert!(workflow.contains("./scripts/build-msix.ps1"));
    assert!(manifest_dir().join("../scripts/installer-checks.ps1").is_file());
}

/// The workflow checks installers built as the release builds the ones people download
#[test]
fn the_installers_are_checked_as_the_release_builds_them() {
    let build = |workflow: &str| {
        let mut lines = workflow.lines().map(str::trim);
        lines.find(|line| *line == "- name: Build installers").expect("the build step");
        lines.next().and_then(|line| line.strip_prefix("run: ")).expect("its command on one line").to_owned()
    };
    let release = build(include_str!("../../.github/workflows/release.yml"));
    assert!(release.starts_with("npm run tauri build"), "{release}");
    assert_eq!(build(include_str!("../../.github/workflows/installers.yml")), release);
}
