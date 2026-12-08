use std::path::Path;

const SAVE_ON_MAIN_ONLY: &str = "save-if: ${{ github.ref == 'refs/heads/main' }}";

fn indent(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

fn rust_cache_steps(workflow: &str) -> Vec<String> {
    let lines: Vec<&str> = workflow.lines().collect();
    lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains("uses: Swatinem/rust-cache@"))
        .map(|(start, line)| {
            let step_indent = indent(line);
            lines[start + 1..]
                .iter()
                .take_while(|next| next.trim().is_empty() || indent(next) > step_indent)
                .copied()
                .collect::<Vec<_>>()
                .join("\n")
        })
        .collect()
}

fn workflows() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../.github/workflows")
}

fn workflow(name: &str) -> String {
    std::fs::read_to_string(workflows().join(name)).unwrap()
}

#[test]
fn a_new_commit_cancels_older_pull_request_runs_while_runs_on_main_and_releases_finish() {
    for name in ["ci.yml", "app-tests.yml", "mutation.yml"] {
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
    let workflows = workflows();
    let mut steps = 0;
    for entry in std::fs::read_dir(&workflows).unwrap() {
        let path = entry.unwrap().path();
        let workflow = std::fs::read_to_string(&path).unwrap();
        for step in rust_cache_steps(&workflow) {
            steps += 1;
            assert!(step.contains(SAVE_ON_MAIN_ONLY), "{}:\n{step}", path.display());
        }
    }
    assert!(steps > 0, "no rust-cache steps found in {}", workflows.display());
}
