use std::path::{Path, PathBuf};

const SAVE_ON_MAIN: &str = "save-if: ${{ github.ref == 'refs/heads/main' }}";
const CANCEL_PULL_REQUESTS_ONLY: &str = "cancel-in-progress: ${{ github.event_name == 'pull_request' }}";

struct RustCache {
    save_if: Option<String>,
    shared_key: Option<String>,
    matrix: Option<String>,
    saved_on_main_by_itself: bool,
}

fn indent(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

fn has_line(text: &str, wanted: &str) -> bool {
    text.lines().any(|line| line.trim() == wanted)
}

fn block<'a>(lines: &[&'a str], start: usize) -> Vec<&'a str> {
    let nested = lines[start + 1..]
        .iter()
        .take_while(|next| next.trim().is_empty() || indent(next) > indent(lines[start]))
        .map(|next| next.trim());
    std::iter::once(lines[start].trim()).chain(nested).collect()
}

fn enclosing_job<'a>(lines: &[&'a str], step: usize) -> Vec<&'a str> {
    let is_job_header = |line: &str| indent(line) == 2 && !line.trim().is_empty() && !line.trim().starts_with('#');
    (0..step).rev().find(|&i| is_job_header(lines[i])).map_or_else(Vec::new, |header| block(lines, header))
}

fn is_rust_cache(setting: &str) -> bool {
    setting.strip_prefix("uses:").is_some_and(|action| {
        action.trim().trim_matches(['"', '\'']).to_lowercase().starts_with("swatinem/rust-cache@")
    })
}

fn setting<'a>(settings: &[&'a str], name: &str) -> Option<&'a str> {
    settings.iter().find_map(|setting| setting.strip_prefix(name)).map(str::trim)
}

fn rust_caches(workflow: &str) -> Vec<RustCache> {
    let lines: Vec<&str> = workflow.lines().collect();
    let on_schedule = lines.contains(&"  schedule:");
    let on_push_to_main = lines.windows(2).any(|pair| pair == ["  push:", "    branches: [main]"]);
    (0..lines.len())
        .filter(|&start| lines[start].trim_start().starts_with("- "))
        .filter_map(|start| {
            let mut settings = block(&lines, start);
            settings[0] = settings[0].trim_start_matches("- ").trim();
            if !settings.iter().any(|setting| is_rust_cache(setting)) {
                return None;
            }
            let job = enclosing_job(&lines, start);
            let skips_push =
                job.iter().any(|line| line.starts_with("if:") && line.contains("github.event_name != 'push'"));
            Some(RustCache {
                save_if: setting(&settings, "save-if:").map(|value| format!("save-if: {value}")),
                shared_key: setting(&settings, "shared-key:").map(str::to_owned),
                matrix: job.windows(2).find(|pair| pair[0] == "matrix:").map(|pair| pair[1].to_owned()),
                saved_on_main_by_itself: on_schedule || (on_push_to_main && !skips_push),
            })
        })
        .collect()
}

fn saved_from_main_once_per_run(cache: &RustCache) -> bool {
    let Some(save_if) = cache.save_if.as_deref() else { return false };
    let Some((key, values)) = cache.matrix.as_deref().and_then(|entry| entry.split_once(':')) else {
        return save_if == SAVE_ON_MAIN;
    };
    let one_of_the_runs =
        format!(r"^save-if: \$\{{\{{ github\.ref == 'refs/heads/main' && matrix\.{key} == (\d+) \}}\}}$");
    let numbers = regex::Regex::new(r"\d+").unwrap();
    regex::Regex::new(&one_of_the_runs)
        .unwrap()
        .captures(save_if)
        // a list counted by scripts/mutation-plan.mjs always starts from 0
        .is_some_and(|value| if values.contains("fromJSON(") { &value[1] == "0" } else { numbers.find_iter(values).any(|number| number.as_str() == &value[1]) })
}

fn workflows() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../.github/workflows")
}

fn workflow(name: &str) -> String {
    std::fs::read_to_string(workflows().join(name)).unwrap()
}

fn all_rust_caches() -> Vec<(String, RustCache)> {
    let caches: Vec<(String, RustCache)> = std::fs::read_dir(workflows())
        .unwrap()
        .flat_map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            rust_caches(&std::fs::read_to_string(&path).unwrap()).into_iter().map(move |cache| (name.clone(), cache))
        })
        .collect();
    assert!(!caches.is_empty(), "no rust-cache steps found in {}", workflows().display());
    caches
}

#[test]
fn a_new_commit_cancels_older_pull_request_runs_while_every_run_on_main_finishes() {
    for name in ["ci", "app-tests", "installers"] {
        let workflow = workflow(&format!("{name}.yml"));
        let own_group_off_pull_requests =
            format!("group: {name}-${{{{ github.event_name == 'pull_request' && github.ref || github.run_id }}}}");
        assert!(has_line(&workflow, &own_group_off_pull_requests), "{name}");
        assert!(has_line(&workflow, CANCEL_PULL_REQUESTS_ONLY), "{name}");
    }
    assert!(has_line(&workflow("mutation.yml"), CANCEL_PULL_REQUESTS_ONLY));
    assert!(!workflow("release.yml").lines().any(|line| line.trim().starts_with("concurrency:")));
}

/// The scripts named in a text, as "scripts/css-types.mjs"
fn scripts_in(text: &str) -> Vec<&str> {
    regex::Regex::new(r"scripts/[\w-]+\.mjs").unwrap().find_iter(text).map(|found| found.as_str()).collect()
}

/// A pull request that changes only one of these could break the build and still pass
#[test]
fn a_pull_request_that_changes_what_the_app_is_built_from_runs_the_tests_of_the_app() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let read = |file: &str| std::fs::read_to_string(root.join(file)).unwrap();
    let workflow = workflow("app-tests.yml");
    let filter = workflow.lines().find_map(|line| line.trim().strip_prefix("app='")?.strip_suffix('\'')).unwrap();
    let filter = regex::Regex::new(filter).unwrap();
    let (package, vite) = (read("package.json"), read("vite.config.ts"));
    let build = package.lines().find(|line| line.trim().starts_with("\"build:e2e\":")).unwrap();
    let imports = vite.lines().filter(|line| line.starts_with("import "));
    let scripts: Vec<&str> = scripts_in(build).into_iter().chain(imports.flat_map(scripts_in)).collect();
    assert!(scripts.contains(&"scripts/css-types.mjs"), "{scripts:?}");
    let sources = ["src/main.tsx", "src-tauri/src/lib.rs", "public/icon.png", "index.html", "package-lock.json"];
    let settings = ["vite.config.ts", "tsconfig.json", "tsconfig.node.json", ".env.e2e"];
    for file in [&sources[..], &settings, &scripts].concat() {
        assert!(filter.is_match(file), "{file}");
    }
    for file in ["README.md", "docs/features.md", "site/index.html"] {
        assert!(!filter.is_match(file), "{file}");
    }
}

#[test]
fn debug_and_test_builds_in_ci_leave_out_debug_info() {
    for name in ["ci.yml", "app-tests.yml"] {
        let workflow = workflow(name);
        for setting in ["CARGO_PROFILE_DEV_DEBUG: 0", "CARGO_PROFILE_TEST_DEBUG: 0"] {
            assert!(has_line(&workflow, setting), "{name}: {setting}");
        }
    }
}

#[test]
fn a_commented_out_setting_does_not_count() {
    for setting in [CANCEL_PULL_REQUESTS_ONLY, "CARGO_PROFILE_DEV_DEBUG: 0"] {
        assert!(!has_line(&format!("  # {setting}\n"), setting), "{setting}");
        assert!(has_line(&format!("  {setting}\n"), setting), "{setting}");
    }
}

#[test]
fn rust_caches_are_saved_only_from_main_once_per_run_and_pull_requests_only_restore_them() {
    for (workflow, cache) in all_rust_caches() {
        assert!(saved_from_main_once_per_run(&cache), "{workflow}: {:?}", cache.save_if);
    }
}

#[test]
fn every_rust_cache_gets_saved_on_main_without_a_manual_run() {
    let caches = all_rust_caches();
    for (workflow, cache) in &caches {
        let shares_a_saved_key = cache.shared_key.is_some()
            && caches.iter().any(|(_, other)| other.shared_key == cache.shared_key && other.saved_on_main_by_itself);
        assert!(cache.saved_on_main_by_itself || shares_a_saved_key, "{workflow}");
    }
}

#[test]
fn a_job_that_skips_pushes_saves_on_main_only_on_schedule() {
    let workflow = |schedule: &str| {
        format!(
            "on:\n  pull_request:\n  push:\n    branches: [main]\n{schedule}\njobs:\n  rust-shard:\n    if: github.event_name != 'push'\n    steps:\n      - uses: Swatinem/rust-cache@v2\n"
        )
    };
    assert!(!rust_caches(&workflow(""))[0].saved_on_main_by_itself);
    assert!(rust_caches(&workflow("  schedule:\n    - cron: \"0 3 * * 1\"\n"))[0].saved_on_main_by_itself);
}

#[test]
fn a_commented_out_save_condition_does_not_count() {
    let step = "      - uses: Swatinem/rust-cache@v2\n        with:\n          # save-if: ${{ github.ref == 'refs/heads/main' }}\n";
    assert_eq!(rust_caches(step)[0].save_if, None);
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
        assert_eq!(caches[0].save_if.as_deref(), Some(SAVE_ON_MAIN), "{start}");
    }
}

#[test]
fn a_job_with_a_matrix_saves_its_rust_cache_from_one_of_its_runs() {
    let saved_once = |shards: &str, save_if: &str| {
        let job = format!(
            "jobs:
  rust-shard:
    strategy:
      matrix:
        shard: {shards}
    steps:
      - uses: Swatinem/rust-cache@v2
        with:
          {save_if}
"
        );
        saved_from_main_once_per_run(&rust_caches(&job)[0])
    };
    let on_shard = |shard: u32| format!("save-if: ${{{{ github.ref == 'refs/heads/main' && matrix.shard == {shard} }}}}");
    assert!(!saved_once("[0, 1, 2, 3]", SAVE_ON_MAIN));
    assert!(!saved_once("[0, 1, 2, 3]", &on_shard(4)));
    assert!(saved_once("[0, 1, 2, 3]", &on_shard(0)));
    assert!(!saved_once("[10, 11]", &on_shard(1)));
    assert!(saved_once("[10, 11]", &on_shard(11)));
    assert!(saved_once("${{ fromJSON(needs.changes.outputs.rust) }}", &on_shard(0)));
    assert!(!saved_once("${{ fromJSON(needs.changes.outputs.rust) }}", &on_shard(1)));
}

fn job<'a>(workflow: &'a str, name: &str) -> Vec<&'a str> {
    let lines: Vec<&str> = workflow.lines().collect();
    let header = format!("  {name}:");
    let start = lines.iter().position(|line| *line == header).unwrap_or_else(|| panic!("no job {name}"));
    block(&lines, start).into_iter().map(|line| line.trim_start_matches("- ")).collect()
}

fn step<'a>(job: &[&'a str], name: &str) -> Vec<&'a str> {
    let start = job.iter().position(|line| *line == format!("name: {name}")).unwrap_or_else(|| panic!("no step {name}"));
    job[start..].iter().skip(1).take_while(|line| !line.is_empty()).copied().collect()
}

fn texts_only_pattern() -> regex::Regex {
    let workflow = workflow("ci.yml");
    let pattern = workflow
        .lines()
        .find_map(|line| line.trim().strip_prefix("texts='"))
        .and_then(|rest| rest.strip_suffix('\''))
        .expect("texts='...' in ci.yml");
    regex::Regex::new(pattern).unwrap()
}

#[test]
fn the_interface_tests_run_in_four_shards_and_the_test_check_waits_for_all_of_them() {
    let workflow = workflow("ci.yml");
    let shards = job(&workflow, "interface");
    assert!(shards.contains(&"shard: [1, 2, 3, 4]"));
    assert!(shards.contains(&"run: npx playwright test --shard=${{ matrix.shard }}/4"));
    let test = job(&workflow, "test");
    assert!(test.contains(&"if: always()"));
    assert!(test.contains(&"needs: [changes, checks, interface]"));
    assert!(test.contains(&r#"test "$CHECKS" = success"#));
    assert!(test.contains(&r#"test "$INTERFACE" = success || { test "$INTERFACE" = skipped && test "$APP" = false; }"#));
}

#[test]
fn a_pull_request_counts_as_texts_only_when_no_file_old_or_new_is_outside_the_texts() {
    let workflow = workflow("ci.yml");
    let changes = job(&workflow, "changes");
    assert!(changes.contains(&r#"files=$(git diff --name-only --no-renames "origin/$BASE...HEAD")"#));
    assert!(changes.contains(
        &r#"if [ -n "$(grep -vE "$texts" <<< "$files")" ]; then echo "app=true"; else echo "app=false"; fi | tee -a "$GITHUB_OUTPUT""#
    ));
}

#[test]
fn a_pull_request_that_changes_only_texts_or_the_website_runs_no_app_tests() {
    let texts = texts_only_pattern();
    let texts_only = [
        "docs/features.md",
        "docs/store/screenshot-event.png",
        "site/index.html",
        "site/i18n/de.json",
        "README.md",
        "CHANGELOG.md",
        "analytics/README.md",
    ];
    for file in texts_only {
        assert!(texts.is_match(file), "{file}");
    }
    let app = [
        "src/app/App.tsx",
        "src-tauri/src/lib.rs",
        "e2e/ui/site.e2e.ts",
        "package.json",
        "scripts/build-site.mjs",
        ".github/workflows/ci.yml",
        "src/docs/x.ts",
        "NOTICE",
    ];
    for file in app {
        assert!(!texts.is_match(file), "{file}");
    }
}

#[test]
fn without_app_changes_the_test_check_still_checks_the_website() {
    let workflow = workflow("ci.yml");
    let checks = job(&workflow, "checks");
    let website = step(&checks, "Website in the browser");
    assert_eq!(website, ["if: needs.changes.outputs.app == 'false'", "run: npx playwright test e2e/ui/site.e2e.ts"]);
    assert!(checks.contains(&"run: npm test"));
    let interface = job(&workflow, "interface");
    assert!(interface.contains(&"if: ${{ !cancelled() && needs.changes.outputs.app != 'false' }}"));
}

#[test]
fn the_rust_tests_and_their_mutants_build_with_a_google_client_like_a_release() {
    for (file, name) in [("ci.yml", "checks"), ("mutation.yml", "rust-shard")] {
        let workflow = workflow(file);
        let lines = job(&workflow, name);
        for variable in ["CALM_GOOGLE_CLIENT_ID", "CALM_GOOGLE_CLIENT_SECRET"] {
            assert!(lines.iter().any(|line| line.starts_with(&format!("{variable}: ")) && !line.contains("secrets.")), "{file} {variable}");
        }
    }
}

#[test]
fn a_push_to_main_runs_the_tests_once_like_a_pull_request() {
    let workflow = workflow("ci.yml");
    assert!(!workflow.contains("matrix.run"));
    assert!(job(&workflow, "checks").iter().all(|line| !line.starts_with("matrix:")));
}

#[test]
fn the_mutation_tests_tell_texts_only_pull_requests_apart_the_same_way_as_ci() {
    let lines = |name: &str| -> Vec<String> {
        job(&workflow(name), "changes").into_iter().filter(|line| line.starts_with("texts=") || line.starts_with("files=") || line.starts_with("if [")).map(str::to_owned).collect()
    };
    assert_eq!(lines("mutation.yml"), lines("ci.yml"));
    assert_eq!(lines("ci.yml").len(), 4);
}

#[test]
fn a_texts_only_pull_request_skips_the_mutation_shards_and_their_checks_still_pass() {
    let workflow = workflow("mutation.yml");
    let skips_texts_only = "needs.changes.outputs.app != 'false'";
    assert!(job(&workflow, "ts-shard").iter().any(|line| line.starts_with("if:") && line.contains(skips_texts_only)));
    assert!(job(&workflow, "rust-shard").iter().any(|line| line.starts_with("if:") && line.contains(skips_texts_only)));
    for (check, gate) in [
        ("ts", r#"run: test "$TS_SHARDS" = success || { test "$TS_SHARDS" = skipped && test "$APP" = false; }"#),
        ("rust", r#"run: test "$RUST_SHARDS" = success || { test "$RUST_SHARDS" = skipped && { test "$APP" = false || test "$PLAN" = "[]"; }; }"#),
    ] {
        assert!(job(&workflow, check).contains(&gate), "{check}");
    }
}

#[test]
fn every_full_mutation_run_saves_its_results_under_a_key_of_its_own_that_ends_with_the_commit() {
    let workflow = workflow("mutation.yml");
    let save = "uses: actions/cache/save@";
    let check = job(&workflow, "ts");
    let saved = check.iter().position(|line| line.starts_with(save)).expect("the results are saved");
    assert_eq!(check[saved - 1], "if: always() && hashFiles('stryker-start.json') != ''");
    assert!(saved < check.iter().position(|line| line.contains(r#"test "$TS_SHARDS" = success"#)).unwrap(), "a failed shard keeps the results from being saved");
    assert!(check.contains(&"key: stryker-results-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.sha }}"));
    assert!(!workflow.contains("cache-hit"));
}

#[test]
fn a_mutation_run_leaves_runners_to_the_other_workflows() {
    let workflow = workflow("mutation.yml");
    for name in ["ts-shard", "rust-shard"] {
        assert!(job(&workflow, name).iter().any(|line| line.starts_with("max-parallel: ")), "{name}");
    }
}

#[test]
fn a_push_to_main_forgets_stale_results_of_every_commit_since_the_restored_stryker_cache() {
    let workflow = workflow("mutation.yml");
    assert!(has_line(&workflow, "MATCHED_KEY: ${{ steps.incremental.outputs.cache-matched-key }}"));
    assert!(!workflow.contains("github.event.before"));
}

#[test]
fn the_test_check_finds_unused_files_exports_and_dependencies_in_the_app_and_the_worker() {
    let workflow = workflow("ci.yml");
    let checks = job(&workflow, "checks");
    assert_eq!(step(&checks, "Unused files, exports and dependencies"), ["run: npx knip"]);
    let worker_packages = checks.iter().position(|line| *line == "run: npm ci --prefix analytics");
    let knip = checks.iter().position(|line| *line == "name: Unused files, exports and dependencies");
    assert!(worker_packages.is_some() && worker_packages < knip);
}
