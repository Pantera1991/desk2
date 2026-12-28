#[cfg(unix)]
use super::cache::{CACHE_VERSION, CacheStore, CachedPass, CachedStep};
use super::discover::DiscoverOptions;
use super::git::validate_base_ref;
use super::runner::{MAX_EXCERPT_LINES, RunLimits, SlotHost, extract_excerpt};
#[cfg(unix)]
use super::prepare_with_cache;
use super::{CheckRequest, execute, prepare};
use std::fs;
use std::path::Path;
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
#[cfg(unix)]
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::time::Duration;

struct FreeSlots;
impl SlotHost for FreeSlots {
    fn try_take_slot(&self, _id: &str, _owner: &str) -> Result<(), crate::heavy::Reason> {
        Ok(())
    }
    fn release_slot(&self, _id: &str) {}
}

#[cfg(unix)]
struct CountingSlots {
    busy_left: AtomicUsize,
    acquired: AtomicUsize,
    released: AtomicUsize,
    owners: Mutex<Vec<String>>,
}

#[cfg(unix)]
impl CountingSlots {
    fn new(busy_times: usize) -> Self {
        Self {
            busy_left: AtomicUsize::new(busy_times),
            acquired: AtomicUsize::new(0),
            released: AtomicUsize::new(0),
            owners: Mutex::new(Vec::new()),
        }
    }
}

#[cfg(unix)]
impl SlotHost for CountingSlots {
    fn try_take_slot(&self, _id: &str, owner: &str) -> Result<(), crate::heavy::Reason> {
        let prev = self.busy_left.load(Ordering::SeqCst);
        if prev > 0 {
            self.busy_left.store(prev - 1, Ordering::SeqCst);
            return Err(crate::heavy::Reason::Full { used: 1, limit: 1 });
        }
        self.acquired.fetch_add(1, Ordering::SeqCst);
        self.owners.lock().unwrap().push(owner.to_string());
        Ok(())
    }

    fn release_slot(&self, _id: &str) {
        self.released.fetch_add(1, Ordering::SeqCst);
    }
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let out = crate::background::command("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .output()
        .expect("git must run in tests");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn init_git_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    git_ok(dir, &["config", "user.name", "Test"]);
    git_ok(dir, &["config", "user.email", "test@example.com"]);
}

fn write_file(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

#[cfg(unix)]
fn write_fake_bin(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    write_file(path, body);
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
fn write_logging_stub(bin_path: &Path, log_path: &Path, label: &str) {
    let script = format!(
        "#!/bin/sh\nprintf '%s|%s|%s\\n' '{}' \"$PWD\" \"$*\" >> '{}'\nexit 0\n",
        label,
        log_path.display()
    );
    write_fake_bin(bin_path, &script);
}

#[test]
fn base_ref_validation_rejects_flags_and_ranges() {
    for good in ["origin/main", "main", "HEAD~1", "release/2.0.18", "abc1234"] {
        assert!(validate_base_ref(good).is_ok(), "{good}");
    }
    for bad in [
        "",
        "   ",
        "-n",
        "--exec=rm",
        "main..HEAD",
        "HEAD@{1}",
        "main origin",
        "bad\nref",
        &"a".repeat(201),
    ] {
        assert!(validate_base_ref(bad).is_err(), "{bad}");
    }
}

#[test]
fn rust_project_never_compiles_and_reports_crates_and_modules() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("rust-app");
    let support = tmp.path().join("support");
    init_git_repo(&repo);

    write_file(&repo.join("Cargo.toml"), "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n");
    write_file(&repo.join("src/lib.rs"), "pub fn a() {}\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    // Edit existing file and add a new untracked Rust module.
    write_file(&repo.join("src/lib.rs"), "pub fn a() -> u32 { 1 }\n");
    write_file(&repo.join("src/worker/mod.rs"), "pub fn run() {}\n");

    let prepared = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert!(prepared.plan.steps.is_empty(), "Rust must never schedule cargo steps");
    assert_eq!(prepared.plan.skipped.len(), 1);
    assert!(prepared.plan.skipped[0].what.contains("rust:."));
    assert!(prepared.plan.skipped[0].what.contains("lib"));
    assert!(prepared.plan.skipped[0].what.contains("worker"));
    assert!(prepared.plan.skipped[0].reason.to_lowercase().contains("not compiled"));

    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);
    assert_eq!(report.status, "nothing_to_run");
    assert!(report.checked.is_empty());
    assert_eq!(report.skipped.len(), 1);
}

#[test]
fn unknown_project_and_missing_node_bins_report_what_is_missing_without_guessing() {
    let tmp = tempfile::tempdir().unwrap();
    let support = tmp.path().join("support");

    // Case 1: package.json declares vitest + typescript, but node_modules is missing.
    let no_deps = tmp.path().join("no-deps");
    init_git_repo(&no_deps);
    write_file(
        &no_deps.join("package.json"),
        r#"{"name":"shop","devDependencies":{"vitest":"^3.0.0","typescript":"^5.0.0","eslint":"^9.0.0"}}"#,
    );
    write_file(&no_deps.join("tsconfig.json"), r#"{"compilerOptions":{"noEmit":true}}"#);
    write_file(&no_deps.join("src/cart.ts"), "export const x = 1;\n");
    git_ok(&no_deps, &["add", "."]);
    git_ok(&no_deps, &["commit", "-m", "init"]);

    write_file(&no_deps.join("src/cart.ts"), "export const x = 2;\n");

    let prepared = prepare(&no_deps, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert!(prepared.plan.steps.is_empty(), "must never run npx or install missing bins");
    let skipped_text = format!("{:?}", prepared.plan.skipped);
    assert!(skipped_text.contains("node_modules/.bin/tsc"), "{skipped_text}");
    assert!(skipped_text.contains("node_modules/.bin/vitest"), "{skipped_text}");
    assert!(skipped_text.contains("node_modules/.bin/eslint"), "{skipped_text}");

    // Case 2: unrecognized language / empty tooling.
    let ruby = tmp.path().join("ruby-app");
    init_git_repo(&ruby);
    write_file(&ruby.join("app.rb"), "puts 'hi'\n");
    git_ok(&ruby, &["add", "."]);
    git_ok(&ruby, &["commit", "-m", "init"]);
    write_file(&ruby.join("app.rb"), "puts 'hello'\n");

    let prepared = prepare(&ruby, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert!(prepared.plan.steps.is_empty());
    assert_eq!(prepared.plan.skipped.len(), 1);
    assert!(prepared.plan.skipped[0].reason.contains(".rb"));
    assert!(prepared.plan.skipped[0].reason.contains("Vitest"));
}

#[test]
fn excerpt_strips_ansi_redacts_secrets_and_caps_at_80_lines() {
    let mut raw = String::new();
    for i in 0..120 {
        raw.push_str(&format!("info line {i}\n"));
    }
    raw.push_str("\x1b[31mFAIL src/cart.test.ts\x1b[0m\n");
    raw.push_str("Error: token leaked sk-proj-abcdefghijklmnopqrstuvwxyz123456\n");
    for i in 0..120 {
        raw.push_str(&format!("stack detail {i}\n"));
    }
    raw.push_str("Test Files  1 failed (1)\n");

    let excerpt = extract_excerpt(&raw, MAX_EXCERPT_LINES);
    let lines: Vec<&str> = excerpt.lines().collect();
    assert!(lines.len() <= MAX_EXCERPT_LINES, "got {} lines", lines.len());
    assert!(!excerpt.contains("\x1b["), "ANSI escape codes must be stripped");
    assert!(
        !excerpt.contains("sk-proj-abcdefghijklmnopqrstuvwxyz123456"),
        "secrets must be redacted"
    );
    assert!(excerpt.contains("FAIL src/cart.test.ts"), "{excerpt}");
    assert!(excerpt.contains("Test Files  1 failed (1)"), "{excerpt}");
}

#[cfg(unix)]
#[test]
fn vitest_tsc_eslint_project_runs_targeted_checks_caches_and_writes_nothing_in_project() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("shop");
    let support = tmp.path().join("support");
    let log_file = tmp.path().join("calls.log");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), "node_modules/\n");
    write_file(
        &repo.join("package.json"),
        r#"{"name":"shop","devDependencies":{"vitest":"^3.0.0","typescript":"^5.0.0","eslint":"^9.0.0"}}"#,
    );
    write_file(&repo.join("tsconfig.json"), r#"{"compilerOptions":{"strict":true}}"#);
    write_file(&repo.join("eslint.config.mjs"), "export default [];\n");
    write_file(&repo.join("src/cart.ts"), "export const total = 1;\n");
    write_file(&repo.join("src/other.ts"), "export const other = 1;\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    // Install fake local binaries inside node_modules/.bin.
    write_logging_stub(&repo.join("node_modules/.bin/tsc"), &log_file, "tsc");
    write_logging_stub(&repo.join("node_modules/.bin/eslint"), &log_file, "eslint");
    write_logging_stub(&repo.join("node_modules/.bin/vitest"), &log_file, "vitest");

    // Edit one tracked file and create one untracked file.
    write_file(&repo.join("src/cart.ts"), "export const total = 2;\n");
    write_file(&repo.join("src/new.ts"), "export const added = true;\n");
    let status_before = git_ok(&repo, &["status", "--porcelain"]);

    let opts = DiscoverOptions { max_workers: 2, search_path: None };
    let prepared = prepare(&repo, &support, CheckRequest::default(), &opts).unwrap();
    assert_eq!(prepared.plan.steps.len(), 3);
    assert_eq!(
        prepared.plan.steps.iter().map(|s| s.tool.as_str()).collect::<Vec<_>>(),
        vec!["tsc", "eslint", "vitest"]
    );

    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);
    assert_eq!(report.status, "passed");
    assert!(!report.cached);
    assert_eq!(report.checked.len(), 3);

    // Nothing was written inside the project (tsBuildInfoFile lives in Desk's support dir).
    let status_after = git_ok(&repo, &["status", "--porcelain"]);
    assert_eq!(status_before, status_after);

    let log = fs::read_to_string(&log_file).unwrap();
    let lines: Vec<&str> = log.lines().collect();
    assert_eq!(lines.len(), 3, "{log}");
    assert!(lines[0].starts_with("tsc|"), "{log}");
    assert!(lines[0].contains("--noEmit --incremental --tsBuildInfoFile "), "{log}");
    assert!(
        lines[0].contains(&support.join("check-changed").join("tsbuildinfo").to_string_lossy().into_owned()),
        "tsBuildInfoFile must live outside project in support dir: {}",
        lines[0]
    );
    assert!(lines[1].starts_with("eslint|"), "{log}");
    assert!(lines[1].contains("src/cart.ts") && lines[1].contains("src/new.ts"), "{log}");
    assert!(!lines[1].contains("src/other.ts"), "unchanged file must not be linted: {log}");
    assert!(!lines[1].contains("--cache"), "eslint must not write .eslintcache into project: {log}");
    assert!(lines[2].starts_with("vitest|"), "{log}");
    assert!(
        lines[2].contains("related --run --passWithNoTests --maxWorkers=2 src/cart.ts src/new.ts"),
        "{log}"
    );
    assert!(!lines[2].contains("src/other.ts"), "{log}");

    // Second call with identical state hits the green cache immediately without running stubs.
    let prepared2 = prepare(&repo, &support, CheckRequest::default(), &opts).unwrap();
    let report2 = execute(&prepared2, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report2.ok);
    assert_eq!(report2.status, "cached");
    assert!(report2.cached);
    assert_eq!(fs::read_to_string(&log_file).unwrap().lines().count(), 3);

    // `force: true` bypasses cache and runs checks again.
    let forced = prepare(
        &repo,
        &support,
        CheckRequest { force: true, ..Default::default() },
        &opts,
    )
    .unwrap();
    let report3 = execute(&forced, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report3.ok);
    assert_eq!(report3.status, "passed");
    assert!(!report3.cached);
    assert_eq!(fs::read_to_string(&log_file).unwrap().lines().count(), 6);

    // Changing file content invalidates the cache.
    write_file(&repo.join("src/cart.ts"), "export const total = 3;\n");
    let changed = prepare(&repo, &support, CheckRequest::default(), &opts).unwrap();
    assert!(changed.cached.is_none());
}

#[cfg(unix)]
#[test]
fn jest_project_runs_find_related_tests_with_external_cache_dir() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("jest-app");
    let support = tmp.path().join("support");
    let log_file = tmp.path().join("jest.log");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), "node_modules/\n");
    write_file(
        &repo.join("package.json"),
        r#"{"name":"jest-app","devDependencies":{"jest":"^29.0.0"}}"#,
    );
    write_file(&repo.join("src/calc.js"), "module.exports = (a) => a + 1;\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    write_logging_stub(&repo.join("node_modules/.bin/jest"), &log_file, "jest");
    write_file(&repo.join("src/calc.js"), "module.exports = (a) => a + 2;\n");

    let prepared = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);
    let log = fs::read_to_string(&log_file).unwrap();
    assert!(log.contains("--findRelatedTests --passWithNoTests --maxWorkers=2 --cacheDirectory "), "{log}");
    assert!(log.contains(&support.join("check-changed").join("jest-cache").to_string_lossy().into_owned()), "{log}");
    assert!(log.contains("src/calc.js"), "{log}");
}

#[cfg(unix)]
#[test]
fn pnpm_and_yarn_monorepos_check_only_affected_packages_and_ts_dependents() {
    let tmp = tempfile::tempdir().unwrap();
    let support = tmp.path().join("support");
    let log_file = tmp.path().join("mono.log");

    // 1. pnpm workspace with packages/shared -> apps/web dependency and independent apps/admin.
    let mono = tmp.path().join("mono-pnpm");
    init_git_repo(&mono);
    write_file(&mono.join(".gitignore"), "node_modules/\n");
    write_file(&mono.join("pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n  - 'apps/*'\n");
    write_file(&mono.join("package.json"), r#"{"name":"root","private":true,"devDependencies":{"typescript":"^5.0.0"}}"#);
    write_file(
        &mono.join("packages/shared/package.json"),
        r#"{"name":"@shop/shared","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&mono.join("packages/shared/tsconfig.json"), r#"{"compilerOptions":{"noEmit":true}}"#);
    write_file(&mono.join("packages/shared/src/price.ts"), "export const p = 1;\n");
    write_file(
        &mono.join("apps/web/package.json"),
        r#"{"name":"@shop/web","dependencies":{"@shop/shared":"workspace:*"},"devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&mono.join("apps/web/tsconfig.json"), r#"{"compilerOptions":{"noEmit":true}}"#);
    write_file(&mono.join("apps/web/src/index.ts"), "export const w = 1;\n");
    write_file(
        &mono.join("apps/admin/package.json"),
        r#"{"name":"@shop/admin","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&mono.join("apps/admin/tsconfig.json"), r#"{"compilerOptions":{"noEmit":true}}"#);
    write_file(&mono.join("apps/admin/src/index.ts"), "export const a = 1;\n");
    git_ok(&mono, &["add", "."]);
    git_ok(&mono, &["commit", "-m", "init"]);

    write_logging_stub(&mono.join("node_modules/.bin/tsc"), &log_file, "tsc");
    write_logging_stub(&mono.join("node_modules/.bin/vitest"), &log_file, "vitest");

    // Edit only packages/shared/src/price.ts.
    write_file(&mono.join("packages/shared/src/price.ts"), "export const p = 2;\n");

    let prepared = prepare(&mono, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    let step_ids: Vec<&str> = prepared.plan.steps.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(
        step_ids,
        vec!["tsc:packages/shared", "tsc:apps/web", "vitest:packages/shared"],
        "must typecheck shared then dependent web, run vitest only in shared, and skip unrelated admin"
    );

    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);

    // 2. Yarn/npm object workspaces format.
    let yarn_mono = tmp.path().join("mono-yarn");
    init_git_repo(&yarn_mono);
    write_file(&yarn_mono.join(".gitignore"), "node_modules/\n");
    write_file(
        &yarn_mono.join("package.json"),
        r#"{"name":"yroot","private":true,"workspaces":{"packages":["pkgs/*"]}}"#,
    );
    write_file(
        &yarn_mono.join("pkgs/a/package.json"),
        r#"{"name":"pkg-a","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&yarn_mono.join("pkgs/a/src/a.js"), "export const a = 1;\n");
    write_file(
        &yarn_mono.join("pkgs/b/package.json"),
        r#"{"name":"pkg-b","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&yarn_mono.join("pkgs/b/src/b.js"), "export const b = 1;\n");
    git_ok(&yarn_mono, &["add", "."]);
    git_ok(&yarn_mono, &["commit", "-m", "init"]);

    write_logging_stub(&yarn_mono.join("node_modules/.bin/vitest"), &log_file, "vitest");
    write_file(&yarn_mono.join("pkgs/b/src/b.js"), "export const b = 2;\n");

    let prepared_y = prepare(&yarn_mono, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert_eq!(
        prepared_y.plan.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        vec!["vitest:pkgs/b"]
    );
}

#[cfg(unix)]
#[test]
fn pytest_runs_only_changed_and_corresponding_tests_without_writing_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("py-app");
    let support = tmp.path().join("support");
    let log_file = tmp.path().join("pytest.log");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), ".venv/\n");
    write_file(&repo.join("pyproject.toml"), "[tool.pytest.ini_options]\n");
    write_file(&repo.join("src/cart.py"), "def total(): return 1\n");
    write_file(&repo.join("tests/test_cart.py"), "def test_total(): assert True\n");
    write_file(&repo.join("tests/test_other.py"), "def test_other(): assert True\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    let stub = format!(
        "#!/bin/sh\nprintf '%s|%s\\n' \"$PYTHONDONTWRITEBYTECODE\" \"$*\" >> '{}'\nexit 0\n",
        log_file.display()
    );
    write_fake_bin(&repo.join(".venv/bin/pytest"), &stub);

    // Edit source module src/cart.py -> should match tests/test_cart.py only.
    write_file(&repo.join("src/cart.py"), "def total(): return 2\n");
    let prepared = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert_eq!(prepared.plan.steps.len(), 1);
    assert_eq!(prepared.plan.steps[0].tool, "pytest");

    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);

    let log = fs::read_to_string(&log_file).unwrap();
    assert!(log.contains("1|-p no:cacheprovider -q tests/test_cart.py"), "{log}");
    assert!(!log.contains("test_other.py"), "{log}");
}

#[cfg(unix)]
#[test]
fn go_project_tests_only_changed_packages() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("go-app");
    let support = tmp.path().join("support");
    let fake_bin_dir = tmp.path().join("fake-bin");
    let log_file = tmp.path().join("go.log");
    init_git_repo(&repo);

    write_file(&repo.join("go.mod"), "module example.com/app\n\ngo 1.23\n");
    write_file(&repo.join("pkg/a/a.go"), "package a\nfunc A() int { return 1 }\n");
    write_file(&repo.join("pkg/b/b.go"), "package b\nfunc B() int { return 1 }\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    write_logging_stub(&fake_bin_dir.join("go"), &log_file, "go");
    write_file(&repo.join("pkg/a/a.go"), "package a\nfunc A() int { return 2 }\n");

    let opts = DiscoverOptions {
        max_workers: 2,
        search_path: Some(fake_bin_dir.into_os_string()),
    };
    let prepared = prepare(&repo, &support, CheckRequest::default(), &opts).unwrap();
    assert_eq!(prepared.plan.steps.len(), 1);
    assert_eq!(prepared.plan.steps[0].tool, "go");

    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(report.ok);
    let log = fs::read_to_string(&log_file).unwrap();
    assert!(log.contains("|test ./pkg/a"), "{log}");
    assert!(!log.contains("pkg/b"), "{log}");
    assert!(!log.contains("..."), "{log}");
}

#[cfg(unix)]
#[test]
fn cache_is_shared_across_git_worktrees_and_enforces_age_and_size_limits() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("main-repo");
    let wt = tmp.path().join("wt-two");
    let support = tmp.path().join("support");
    let log_file = tmp.path().join("wt.log");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), "node_modules/\n");
    write_file(
        &repo.join("package.json"),
        r#"{"name":"shared","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&repo.join("src/a.js"), "export const a = 1;\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);
    git_ok(&repo, &["worktree", "add", "-b", "wf/two", wt.to_str().unwrap()]);

    write_logging_stub(&repo.join("node_modules/.bin/vitest"), &log_file, "wt1");
    write_logging_stub(&wt.join("node_modules/.bin/vitest"), &log_file, "wt2");

    // Apply the exact same edit in both worktrees.
    write_file(&repo.join("src/a.js"), "export const a = 42;\n");
    write_file(&wt.join("src/a.js"), "export const a = 42;\n");

    let p1 = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    let p2_before = prepare(&wt, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert_eq!(p1.changes.repo_key, p2_before.changes.repo_key);
    assert_eq!(p1.pass_key, p2_before.pass_key);

    let r1 = execute(&p1, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert_eq!(r1.status, "passed");
    assert_eq!(fs::read_to_string(&log_file).unwrap().lines().count(), 1);

    // Worktree 2 gets an instant cache hit without invoking vitest again.
    let p2 = prepare(&wt, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert!(p2.cached.is_some());
    let r2 = execute(&p2, "tile-2", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert_eq!(r2.status, "cached");
    assert!(r2.cached);
    assert_eq!(fs::read_to_string(&log_file).unwrap().lines().count(), 1);

    // Age & size limit pruning on CacheStore.
    let mut store = CacheStore::new(&tmp.path().join("prune-support"));
    store.ttl_secs = 60;
    store.max_bytes = 450;
    let make_entry = |key: &str, ts: u64| CachedPass {
        version: CACHE_VERSION,
        key: key.to_string(),
        passed_at_secs: ts,
        base_ref: "main".into(),
        base_commit: "11111111".into(),
        changed_count: 1,
        steps: vec![CachedStep {
            id: "vitest:.".into(),
            tool: "vitest".into(),
            package: ".".into(),
            command: "vitest related --run (., 1 file(s))".into(),
            duration_ms: 10,
        }],
    };
    store.write("repo1", &make_entry("expired", 100), 100).unwrap();
    assert!(store.read("repo1", "expired", 200).is_none(), "expired entry must not be returned");

    store.write("repo1", &make_entry("older", 1000), 1000).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    store.write("repo1", &make_entry("newer", 1010), 1010).unwrap();
    // With max_bytes = 450, only one JSON entry (~300 bytes) fits, so the older one is pruned.
    assert!(store.read("repo1", "newer", 1015).is_some());
    assert!(store.read("repo1", "older", 1015).is_none());
}

#[cfg(unix)]
#[test]
fn smooth_work_queue_timeout_and_cancellation_kill_child_process_trees() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("slow-app");
    let support = tmp.path().join("support");
    let child_pid_file = tmp.path().join("grandchild.pid");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), "node_modules/\n");
    write_file(
        &repo.join("package.json"),
        r#"{"name":"slow","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&repo.join("src/a.js"), "export const a = 1;\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    let sleeper = format!(
        "#!/bin/sh\nsleep 30 &\necho $! > '{}'\nwait\n",
        child_pid_file.display()
    );
    write_fake_bin(&repo.join("node_modules/.bin/vitest"), &sleeper);
    write_file(&repo.join("src/a.js"), "export const a = 2;\n");

    let prepared = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();

    // 1. Waits in Smooth work queue (2 busy responses), acquires slot, times out, kills grandchild, releases slot.
    let slots = CountingSlots::new(2);
    let limits = RunLimits {
        step_timeout: Duration::from_millis(300),
        total_timeout: Duration::from_secs(5),
        queue_timeout: Duration::from_secs(5),
        slot_poll: Duration::from_millis(20),
    };
    let report = execute(&prepared, "tile-timeout", &slots, &limits, &|| false).unwrap();
    assert!(!report.ok);
    assert_eq!(report.status, "timed_out");
    assert_eq!(slots.acquired.load(Ordering::SeqCst), 1);
    assert_eq!(slots.released.load(Ordering::SeqCst), 1);

    if let Ok(pid_str) = fs::read_to_string(&child_pid_file)
        && let Ok(pid) = pid_str.trim().parse::<i32>()
    {
        std::thread::sleep(Duration::from_millis(80));
        // SAFETY: `kill(pid, 0)` only probes whether the process still exists.
        let alive = unsafe { libc::kill(pid, 0) == 0 };
        assert!(!alive, "timed-out grandchild PID {pid} must be terminated");
    }

    // 2. Cancellation stops execution and kills grandchild process tree.
    let _ = fs::remove_file(&child_pid_file);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let trigger = stop_flag.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        trigger.store(true, Ordering::SeqCst);
    });
    let slots2 = CountingSlots::new(0);
    let long_limits = RunLimits {
        step_timeout: Duration::from_secs(30),
        total_timeout: Duration::from_secs(30),
        queue_timeout: Duration::from_secs(5),
        slot_poll: Duration::from_millis(20),
    };
    let report2 = execute(&prepared, "tile-cancel", &slots2, &long_limits, &|| {
        stop_flag.load(Ordering::SeqCst)
    })
    .unwrap();
    assert!(!report2.ok);
    assert_eq!(report2.status, "cancelled");
    assert_eq!(slots2.acquired.load(Ordering::SeqCst), 1);
    assert_eq!(slots2.released.load(Ordering::SeqCst), 1);

    if let Ok(pid_str) = fs::read_to_string(&child_pid_file)
        && let Ok(pid) = pid_str.trim().parse::<i32>()
    {
        std::thread::sleep(Duration::from_millis(80));
        // SAFETY: `kill(pid, 0)` only probes whether the process still exists.
        let alive = unsafe { libc::kill(pid, 0) == 0 };
        assert!(!alive, "cancelled grandchild PID {pid} must be terminated");
    }
}

#[cfg(unix)]
#[test]
fn failing_check_is_never_cached_and_returns_short_excerpt() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("fail-app");
    let support = tmp.path().join("support");
    init_git_repo(&repo);

    write_file(&repo.join(".gitignore"), "node_modules/\n");
    write_file(
        &repo.join("package.json"),
        r#"{"name":"fail","devDependencies":{"vitest":"^3.0.0"}}"#,
    );
    write_file(&repo.join("src/a.js"), "export const a = 1;\n");
    git_ok(&repo, &["add", "."]);
    git_ok(&repo, &["commit", "-m", "init"]);

    let fail_script = "#!/bin/sh\ni=0\nwhile [ \"$i\" -lt 110 ]; do echo \"noise $i\"; i=$((i + 1)); done\necho 'FAIL src/a.test.js'\necho 'AssertionError: expected 1 to be 2'\nexit 1\n";
    write_fake_bin(&repo.join("node_modules/.bin/vitest"), fail_script);
    write_file(&repo.join("src/a.js"), "export const a = 2;\n");

    let prepared = prepare_with_cache(
        &repo,
        CacheStore::new(&support),
        CheckRequest::default(),
        &DiscoverOptions::default(),
    )
    .unwrap();
    let report = execute(&prepared, "tile-1", &FreeSlots, &RunLimits::default(), &|| false).unwrap();
    assert!(!report.ok);
    assert_eq!(report.status, "failed");
    assert_eq!(report.checked.len(), 1);
    assert_eq!(report.checked[0].exit_code, Some(1));
    let excerpt = report.checked[0].excerpt.as_deref().unwrap();
    assert!(excerpt.lines().count() <= MAX_EXCERPT_LINES);
    assert!(excerpt.contains("FAIL src/a.test.js"));

    // Failures must never be cached as green.
    let again = prepare(&repo, &support, CheckRequest::default(), &DiscoverOptions::default()).unwrap();
    assert!(again.cached.is_none());
}
