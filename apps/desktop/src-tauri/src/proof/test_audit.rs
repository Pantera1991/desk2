//! Detects modified, deleted, removed, or disabled existing tests from the real git diff.
//! - Runs on the actual git working tree diff against the base commit, so edits made via
//!   Bash (`rm`, `sed`, scripts, etc.) are caught identically to editor tool edits.
//! - Purely new test files and purely additive new tests in existing test files never warn.
//! - Informational only for the human reviewer; never blocks verification or completion.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

const GIT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TestWarningKind {
    Modified,
    Deleted,
    Removed,
    Disabled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestWarning {
    pub path: String,
    pub kind: TestWarningKind,
    pub detail: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestAudit {
    pub base_ref: Option<String>,
    pub warnings: Vec<TestWarning>,
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = crate::background::command("git");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    let out = crate::within::output(&mut cmd, GIT_TIMEOUT).ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn valid_commit(dir: &Path, rev: &str) -> Option<String> {
    git(dir, &["rev-parse", "--verify", "-q", &format!("{rev}^{{commit}}")])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Resolves the comparison base commit for `cwd`:
/// 1. On a feature branch, the nearest merge-base with `release/*`, `main`, or `master`
///    (preferring an explicit `base_ref` only when it is not an intermediate commit inside the branch).
/// 2. Explicit `base_ref` when on `main`/`master` or when no default branch exists.
/// 3. `HEAD` (catches all uncommitted changes on the current branch).
pub fn resolve_base_ref(dir: &Path, explicit: Option<&str>) -> Option<String> {
    let explicit_sha = explicit
        .filter(|s| !s.trim().is_empty())
        .and_then(|base| valid_commit(dir, base.trim()));
    let Some(head) = valid_commit(dir, "HEAD") else {
        return explicit_sha;
    };
    let branch = git(dir, &["symbolic-ref", "--short", "-q", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let mut nearest_mb: Option<(usize, String)> = None;
    if !branch.is_empty() && !matches!(branch.as_str(), "main" | "master" | "trunk") && !branch.starts_with("release/") {
        let mut targets: Vec<String> = vec![
            "public/main".into(),
            "origin/main".into(),
            "main".into(),
            "origin/master".into(),
            "master".into(),
        ];
        if let Some(refs) = git(
            dir,
            &[
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads/release",
                "refs/remotes/origin/release",
                "refs/remotes/public/release",
            ],
        ) {
            for r in refs.lines().map(str::trim).filter(|r| !r.is_empty() && *r != branch) {
                targets.push(r.to_string());
            }
        }
        for target in targets {
            if let Some(mb) = git(dir, &["merge-base", "HEAD", &target])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && *s != head)
            {
                let ahead = git(dir, &["rev-list", "--count", &format!("{mb}..HEAD")])
                    .and_then(|s| s.trim().parse::<usize>().ok())
                    .unwrap_or(usize::MAX);
                if nearest_mb.as_ref().is_none_or(|(best, _)| ahead < *best) {
                    nearest_mb = Some((ahead, mb));
                }
            }
        }
    }

    if let (Some((_, mb)), Some(exp)) = (&nearest_mb, &explicit_sha) {
        // If `exp` is a later commit on the same feature branch (mb is ancestor of exp),
        // keep `mb` so edits committed in earlier turns of this branch are still visible.
        let mb_is_older = crate::background::command("git")
            .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
            .arg(dir)
            .args(["merge-base", "--is-ancestor", mb, exp])
            .env("GIT_TERMINAL_PROMPT", "0")
            .status()
            .is_ok_and(|s| s.success());
        if mb_is_older {
            return Some(mb.clone());
        }
        return Some(exp.clone());
    }
    if let Some(exp) = explicit_sha {
        return Some(exp);
    }
    if let Some((_, mb)) = nearest_mb {
        return Some(mb);
    }
    Some(head)
}

/// Audits the real git diff in `dir` against `base_ref` (or resolved default) for edits to existing tests.
pub fn audit_tests(dir: &Path, base_ref: Option<&str>) -> TestAudit {
    let Some(base) = resolve_base_ref(dir, base_ref) else {
        return TestAudit::default();
    };
    let Some(diff) = git(dir, &["diff", "--no-ext-diff", "-M", "-U3", &base]) else {
        return TestAudit { base_ref: Some(base), warnings: vec![] };
    };
    let warnings = analyze_diff(&diff, |rel| std::fs::read_to_string(dir.join(rel)).ok());
    TestAudit { base_ref: Some(base), warnings }
}

pub(crate) fn is_dedicated_test_file(path: &str) -> bool {
    let norm = path.replace('\\', "/").to_ascii_lowercase();
    let file = norm.rsplit('/').next().unwrap_or(&norm);
    if norm.contains("/__tests__/")
        || norm.contains("/tests/")
        || norm.contains("/test/")
        || norm.contains("/spec/")
        || norm.starts_with("__tests__/")
        || norm.starts_with("tests/")
        || norm.starts_with("test/")
        || norm.starts_with("spec/")
    {
        return true;
    }
    file.contains(".test.")
        || file.contains(".spec.")
        || file.ends_with("_test.rs")
        || file.ends_with("_tests.rs")
        || file.ends_with("_test.go")
        || file.ends_with("_test.py")
        || file.ends_with("_test.ts")
        || file.ends_with("_test.tsx")
        || file.ends_with("_test.js")
        || file.starts_with("test_")
        || file.starts_with("tests_")
}

fn is_rust_file(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".rs")
}

fn is_test_decl(line: &str) -> bool {
    let t = line.trim();
    if t.starts_with("//") || t.starts_with('#') && !t.starts_with("#[") {
        return false;
    }
    t.starts_with("#[test")
        || t.starts_with("#[tokio::test")
        || t.starts_with("#[async_std::test")
        || t.starts_with("it(")
        || t.starts_with("it.each(")
        || t.starts_with("test(")
        || t.starts_with("test.each(")
        || t.starts_with("describe(")
        || t.starts_with("def test_")
        || t.starts_with("async def test_")
        || t.starts_with("func Test")
        || t.contains(" it(")
        || t.contains(" test(")
}

fn is_disable_line(line: &str, removed_lines: &[&str]) -> bool {
    let t = line.trim();
    let disable_tokens = [
        ".skip(",
        ".only(",
        "xit(",
        "xtest(",
        "xdescribe(",
        "fit(",
        "fdescribe(",
        "test.fixme(",
        "test.todo(",
        "it.todo(",
        "#[ignore",
        "@pytest.mark.skip",
        "@unittest.skip",
        "pytest.skip(",
        "t.Skip(",
        "t.SkipNow(",
        "t.Skipf(",
    ];
    if disable_tokens.iter().any(|tok| t.contains(tok)) {
        return true;
    }
    // Commented out a previously active test declaration or assertion.
    if let Some(uncommented) = t.strip_prefix("//").or_else(|| t.strip_prefix('#')).map(str::trim)
        && (is_test_decl(uncommented) || is_assertion_line(uncommented))
        && removed_lines.iter().any(|r| r.trim() == uncommented)
    {
        return true;
    }
    false
}

fn is_assertion_line(line: &str) -> bool {
    let t = line.trim();
    t.contains("expect(")
        || t.contains("assert!")
        || t.contains("assert_eq!")
        || t.contains("assert_ne!")
        || t.starts_with("assert ")
        || t.starts_with("assert(")
}

fn is_meaningful_code_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() || t == "{" || t == "}" || t == ");" || t == "});" || t == "]" || t == "];" {
        return false;
    }
    !(t.starts_with("//") || t.starts_with("/*") || t.starts_with('*'))
}

fn parse_hunk_old_start(header: &str) -> Option<(usize, usize)> {
    // @@ -old_start,old_count +new_start,new_count @@
    let after = header.strip_prefix("@@ -")?;
    let old_part = after.split_whitespace().next()?;
    let (start, count) = match old_part.split_once(',') {
        Some((s, c)) => (s.parse().ok()?, c.parse().ok()?),
        None => (old_part.parse().ok()?, 1),
    };
    Some((start, count))
}

fn parse_hunk_new_start(header: &str) -> Option<(usize, usize)> {
    let plus = header.split_once(" +")?.1;
    let new_part = plus.split_whitespace().next()?;
    let (start, count) = match new_part.split_once(',') {
        Some((s, c)) => (s.parse().ok()?, c.parse().ok()?),
        None => (new_part.parse().ok()?, 1),
    };
    Some((start, count))
}

fn first_cfg_test_line(content: &str) -> Option<usize> {
    content
        .lines()
        .enumerate()
        .find(|(_, l)| {
            let t = l.trim();
            t.starts_with("#[cfg(test)]") || t.starts_with("#[cfg(all(test,") || t.starts_with("mod tests")
        })
        .map(|(i, _)| i + 1)
}

struct FileDiff<'a> {
    old_path: String,
    new_path: String,
    is_new: bool,
    is_deleted: bool,
    hunks: Vec<Hunk<'a>>,
}

struct Hunk<'a> {
    header: &'a str,
    removed: Vec<(usize, &'a str)>,
    added: Vec<(usize, &'a str)>,
}

fn parse_diff<'a>(diff: &'a str) -> Vec<FileDiff<'a>> {
    fn flush_hunk<'a>(file: &mut Option<FileDiff<'a>>, hunk: &mut Option<Hunk<'a>>) {
        if let (Some(f), Some(h)) = (file.as_mut(), hunk.take()) {
            f.hunks.push(h);
        }
    }

    let mut files = Vec::new();
    let mut current: Option<FileDiff<'a>> = None;
    let mut cur_hunk: Option<Hunk<'a>> = None;
    let mut old_ln: usize = 0;
    let mut new_ln: usize = 0;

    for line in diff.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            flush_hunk(&mut current, &mut cur_hunk);
            if let Some(f) = current.take() {
                files.push(f);
            }
            let (old_p, new_p) = parse_git_paths(rest);
            current = Some(FileDiff {
                old_path: old_p,
                new_path: new_p,
                is_new: false,
                is_deleted: false,
                hunks: Vec::new(),
            });
            continue;
        }
        let Some(f) = current.as_mut() else { continue };
        if line.starts_with("new file mode ") || line == "--- /dev/null" {
            f.is_new = true;
        } else if line.starts_with("deleted file mode ") || line == "+++ /dev/null" {
            f.is_deleted = true;
        } else if let Some(p) = line.strip_prefix("rename from ") {
            f.old_path = p.trim().trim_matches('"').to_string();
        } else if let Some(p) = line.strip_prefix("rename to ") {
            f.new_path = p.trim().trim_matches('"').to_string();
        } else if line.starts_with("@@ ") {
            flush_hunk(&mut current, &mut cur_hunk);
            old_ln = parse_hunk_old_start(line).map_or(1, |(s, _)| s);
            new_ln = parse_hunk_new_start(line).map_or(1, |(s, _)| s);
            cur_hunk = Some(Hunk {
                header: line,
                removed: Vec::new(),
                added: Vec::new(),
            });
        } else if let Some(h) = cur_hunk.as_mut() {
            if let Some(r) = line.strip_prefix('-')
                && !line.starts_with("---")
            {
                h.removed.push((old_ln, r));
                old_ln += 1;
            } else if let Some(a) = line.strip_prefix('+')
                && !line.starts_with("+++")
            {
                h.added.push((new_ln, a));
                new_ln += 1;
            } else if !line.starts_with('\\') {
                old_ln += 1;
                new_ln += 1;
            }
        }
    }
    flush_hunk(&mut current, &mut cur_hunk);
    if let Some(f) = current {
        files.push(f);
    }
    files
}

fn parse_git_paths(rest: &str) -> (String, String) {
    // Handles both `a/foo b/foo` and `"a/foo bar" "b/foo bar"`.
    if let Some((a, b)) = rest.split_once(" b/") {
        return (
            a.strip_prefix("a/").unwrap_or(a).trim_matches('"').to_string(),
            b.trim_matches('"').to_string(),
        );
    }
    let parts: Vec<&str> = rest.split_whitespace().collect();
    if parts.len() >= 2 {
        let a = parts[0].trim_matches('"');
        let b = parts[1].trim_matches('"');
        return (
            a.strip_prefix("a/").unwrap_or(a).to_string(),
            b.strip_prefix("b/").unwrap_or(b).to_string(),
        );
    }
    (rest.to_string(), rest.to_string())
}

/// Pure analyzer over a unified git diff. `read_file` reads the current file for Rust `#[cfg(test)]` bounds.
pub(crate) fn analyze_diff(diff: &str, read_file: impl Fn(&str) -> Option<String>) -> Vec<TestWarning> {
    let mut warnings = Vec::new();
    for file in parse_diff(diff) {
        // New files NEVER trigger warnings ("Nowe testy nie ostrzegają").
        if file.is_new {
            continue;
        }
        let dedicated = is_dedicated_test_file(&file.old_path) || is_dedicated_test_file(&file.new_path);
        let rust = is_rust_file(&file.old_path) || is_rust_file(&file.new_path);
        if !dedicated && !rust {
            continue;
        }

        if file.is_deleted {
            let had_tests = dedicated
                || file
                    .hunks
                    .iter()
                    .flat_map(|h| &h.removed)
                    .any(|(_, l)| is_test_decl(l) || l.trim().starts_with("#[cfg(test)]"));
            if had_tests {
                warnings.push(TestWarning {
                    path: file.old_path,
                    kind: TestWarningKind::Deleted,
                    detail: tr!(
                        "Usunięto istniejący plik z testami.",
                        "An existing test file was deleted."
                    )
                    .into(),
                });
            }
            continue;
        }

        let cfg_test_line = if !dedicated && rust {
            read_file(&file.new_path).and_then(|c| first_cfg_test_line(&c))
        } else {
            None
        };

        let mut disabled = false;
        let mut removed_decl = false;
        let mut modified = false;

        for hunk in &file.hunks {
            let (removed, added): (Vec<&str>, Vec<&str>) = if !dedicated && rust {
                let in_new = |ln: usize, l: &str| {
                    cfg_test_line.is_some_and(|t| ln >= t)
                        || is_test_decl(l)
                        || l.contains("#[cfg(test)]")
                        || l.contains("#[ignore")
                };
                // For removed lines in a Rust file with #[cfg(test)], check whether they sit at/after
                // the test module boundary (shifted by net delta before the test module).
                let delta_before_test: isize = match cfg_test_line {
                    Some(t) => {
                        let add_b = hunk.added.iter().filter(|(ln, _)| *ln < t).count() as isize;
                        let rem_b = hunk.removed.iter().filter(|(ln, _)| (*ln as isize) < (t as isize - add_b)).count() as isize;
                        add_b - rem_b
                    }
                    None => 0,
                };
                let old_test_line = cfg_test_line.map(|t| (t as isize - delta_before_test).max(1) as usize);
                let in_old = |ln: usize, l: &str| {
                    old_test_line.is_some_and(|t| ln >= t)
                        || is_test_decl(l)
                        || l.contains("#[cfg(test)]")
                };
                (
                    hunk.removed.iter().filter(|(ln, l)| in_old(*ln, l)).map(|(_, l)| *l).collect(),
                    hunk.added.iter().filter(|(ln, l)| in_new(*ln, l)).map(|(_, l)| *l).collect(),
                )
            } else {
                (
                    hunk.removed.iter().map(|(_, l)| *l).collect(),
                    hunk.added.iter().map(|(_, l)| *l).collect(),
                )
            };

            if removed.is_empty() && added.is_empty() {
                continue;
            }
            let _ = hunk.header;

            if added.iter().any(|a| is_disable_line(a, &removed)) {
                disabled = true;
            }
            let removed_test_count = removed.iter().filter(|l| is_test_decl(l)).count();
            let added_test_count = added.iter().filter(|l| is_test_decl(l)).count();
            if removed_test_count > added_test_count {
                removed_decl = true;
            }
            if removed.iter().any(|l| is_meaningful_code_line(l)) {
                modified = true;
            }
        }

        if disabled {
            warnings.push(TestWarning {
                path: file.new_path,
                kind: TestWarningKind::Disabled,
                detail: tr!(
                    "Wyłączono lub pominięto istniejący test (np. skip / ignore / zakomentowanie).",
                    "An existing test was disabled or skipped (e.g. skip / ignore / commented out)."
                )
                .into(),
            });
        } else if removed_decl {
            warnings.push(TestWarning {
                path: file.new_path,
                kind: TestWarningKind::Removed,
                detail: tr!(
                    "Usunięto przypadek testowy z istniejącego pliku.",
                    "A test case was removed from an existing test file."
                )
                .into(),
            });
        } else if modified {
            warnings.push(TestWarning {
                path: file.new_path,
                kind: TestWarningKind::Modified,
                detail: tr!(
                    "Zmieniono istniejący test lub jego asercje.",
                    "An existing test or its assertions were modified."
                )
                .into(),
            });
        }
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_repo(dir: &Path) {
        let run = |args: &[&str]| {
            let st = crate::background::command("git").arg("-C").arg(dir).args(args).status().unwrap();
            assert!(st.success(), "git {args:?} failed");
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "test@example.com"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "commit.gpgsign", "false"]);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("src/math.test.ts"),
            "import { expect, it } from 'vitest';\nit('adds', () => {\n  expect(1 + 1).toBe(2);\n});\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("src/lib.rs"),
            "pub fn add(a: i32, b: i32) -> i32 { a + b }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn adds() { assert_eq!(add(1, 1), 2); }\n}\n",
        )
        .unwrap();
        run(&["add", "."]);
        run(&["commit", "-q", "-m", "init"]);
    }

    #[test]
    fn new_tests_and_production_edits_do_not_warn() {
        let dir = tempfile::tempdir().unwrap();
        init_repo(dir.path());

        // Brand new test file (untracked or staged) does not warn.
        std::fs::write(
            dir.path().join("src/extra.test.ts"),
            "it('new', () => expect(true).toBe(true));\n",
        )
        .unwrap();
        // Purely additive new test appended to existing test file does not warn.
        std::fs::write(
            dir.path().join("src/math.test.ts"),
            "import { expect, it } from 'vitest';\nit('adds', () => {\n  expect(1 + 1).toBe(2);\n});\nit('subs', () => {\n  expect(2 - 1).toBe(1);\n});\n",
        )
        .unwrap();
        // Production code edit above #[cfg(test)] in Rust file does not warn.
        std::fs::write(
            dir.path().join("src/lib.rs"),
            "pub fn add(a: i32, b: i32) -> i32 { a.saturating_add(b) }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn adds() { assert_eq!(add(1, 1), 2); }\n}\n",
        )
        .unwrap();

        let audit = audit_tests(dir.path(), None);
        assert!(audit.warnings.is_empty(), "unexpected warnings: {:?}", audit.warnings);
    }

    #[test]
    fn catches_modified_disabled_and_deleted_existing_tests_even_via_shell() {
        let dir = tempfile::tempdir().unwrap();
        init_repo(dir.path());

        // 1. Modify assertion in existing TS test via shell/write.
        std::fs::write(
            dir.path().join("src/math.test.ts"),
            "import { expect, it } from 'vitest';\nit('adds', () => {\n  expect(1 + 1).toBe(3);\n});\n",
        )
        .unwrap();
        let a1 = audit_tests(dir.path(), None);
        assert_eq!(a1.warnings.len(), 1);
        assert_eq!(a1.warnings[0].path, "src/math.test.ts");
        assert_eq!(a1.warnings[0].kind, TestWarningKind::Modified);

        // 2. Disable test with it.skip + #[ignore] in Rust test section.
        std::fs::write(
            dir.path().join("src/math.test.ts"),
            "import { expect, it } from 'vitest';\nit.skip('adds', () => {\n  expect(1 + 1).toBe(2);\n});\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("src/lib.rs"),
            "pub fn add(a: i32, b: i32) -> i32 { a + b }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    #[ignore]\n    fn adds() { assert_eq!(add(1, 1), 2); }\n}\n",
        )
        .unwrap();
        let a2 = audit_tests(dir.path(), None);
        assert_eq!(a2.warnings.len(), 2, "{a2:?}");
        assert!(a2.warnings.iter().all(|w| w.kind == TestWarningKind::Disabled));

        // 3. Delete existing test file (simulating `rm` via Bash).
        std::fs::remove_file(dir.path().join("src/math.test.ts")).unwrap();
        let a3 = audit_tests(dir.path(), None);
        assert!(a3.warnings.iter().any(|w| w.path == "src/math.test.ts" && w.kind == TestWarningKind::Deleted));
    }
}
