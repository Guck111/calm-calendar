use std::path::{Path, PathBuf};

const SAVE_ON_MAIN_ONLY: &str = "save-if: ${{ github.ref == 'refs/heads/main' }}";

struct RustCache {
    saved_on_main_only: bool,
    shared_key: Option<String>,
}

fn indent(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

fn is_rust_cache(setting: &str) -> bool {
    setting.strip_prefix("uses:").is_some_and(|action| {
        action.trim().trim_matches(['"', '\'']).to_lowercase().starts_with("swatinem/rust-cache@")
    })
}

fn rust_caches(workflow: &str) -> Vec<RustCache> {
    let lines: Vec<&str> = workflow.lines().collect();
    lines
        .iter()
        .enumerate()
        .filter_map(|(start, line)| {
            let item = line.trim_start().strip_prefix("- ")?;
            let rest = lines[start + 1..]
                .iter()
                .take_while(|next| next.trim().is_empty() || indent(next) > indent(line))
                .map(|next| next.trim());
            let settings: Vec<&str> = std::iter::once(item.trim()).chain(rest).collect();
            settings.iter().any(|setting| is_rust_cache(setting)).then(|| RustCache {
                saved_on_main_only: settings.contains(&SAVE_ON_MAIN_ONLY),
                shared_key: settings
                    .iter()
                    .find_map(|setting| setting.strip_prefix("shared-key:"))
                    .map(|key| key.trim().to_owned()),
            })
        })
        .collect()
}

fn runs_on_main_by_itself(workflow: &str) -> bool {
    let lines: Vec<&str> = workflow.lines().collect();
    lines.contains(&"  schedule:")
        || lines.windows(2).any(|pair| pair == ["  push:", "    branches: [main]"])
}

fn workflows() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../.github/workflows")
}

fn workflow(name: &str) -> String {
    std::fs::read_to_string(workflows().join(name)).unwrap()
}

struct WorkflowCache {
    workflow: String,
    runs_on_main_by_itself: bool,
    cache: RustCache,
}

fn all_rust_caches() -> Vec<WorkflowCache> {
    let caches: Vec<WorkflowCache> = std::fs::read_dir(workflows())
        .unwrap()
        .flat_map(|entry| {
            let path = entry.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            let workflow = path.file_name().unwrap().to_string_lossy().into_owned();
            rust_caches(&text).into_iter().map(move |cache| WorkflowCache {
                workflow: workflow.clone(),
                runs_on_main_by_itself: runs_on_main_by_itself(&text),
                cache,
            })
        })
        .collect();
    assert!(!caches.is_empty(), "no rust-cache steps found in {}", workflows().display());
    caches
}

#[test]
fn a_new_commit_cancels_older_pull_request_runs_while_runs_on_main_and_releases_finish() {
    for name in ["ci.yml", "app-tests.yml", "mutation.yml", "installers.yml"] {
        assert!(
            workflow(name).contains("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"),
            "{name}"
        );
    }
    assert!(!workflow("release.yml").contains("cancel-in-progress"));
}

#[test]
fn debug_and_test_builds_in_ci_leave_out_debug_info() {
    for name in ["ci.yml", "app-tests.yml"] {
        let workflow = workflow(name);
        for setting in ["CARGO_PROFILE_DEV_DEBUG: 0", "CARGO_PROFILE_TEST_DEBUG: 0"] {
            assert!(workflow.contains(setting), "{name}: {setting}");
        }
    }
}

#[test]
fn rust_caches_are_saved_only_from_main_and_pull_requests_only_restore_them() {
    for found in all_rust_caches() {
        assert!(found.cache.saved_on_main_only, "{}", found.workflow);
    }
}

#[test]
fn every_rust_cache_gets_saved_on_main_without_a_manual_run() {
    let caches = all_rust_caches();
    for found in &caches {
        let key = &found.cache.shared_key;
        let shares_a_saved_key = key.is_some()
            && caches.iter().any(|other| &other.cache.shared_key == key && other.runs_on_main_by_itself);
        assert!(found.runs_on_main_by_itself || shares_a_saved_key, "{}", found.workflow);
    }
}

#[test]
fn a_commented_out_save_condition_does_not_count() {
    let step = "      - uses: Swatinem/rust-cache@v2\n        with:\n          # save-if: ${{ github.ref == 'refs/heads/main' }}\n";
    assert!(!rust_caches(step)[0].saved_on_main_only);
}

#[test]
fn a_rust_cache_step_is_found_however_its_action_is_written() {
    let save_if = "\n        with:\n          save-if: ${{ github.ref == 'refs/heads/main' }}\n";
    for start in [
        "      - name: Rust cache\n        uses: Swatinem/rust-cache@v2",
        "      - uses: \"Swatinem/rust-cache@v2\"",
        "      - uses: swatinem/rust-cache@v2",
    ] {
        let caches = rust_caches(&format!("{start}{save_if}      - run: cargo test\n"));
        assert_eq!(caches.len(), 1, "{start}");
        assert!(caches[0].saved_on_main_only, "{start}");
    }
}
