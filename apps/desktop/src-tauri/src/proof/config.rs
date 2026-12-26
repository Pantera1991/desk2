//! Per-project owner confirmation of verification checks and script-tampering detection.
//! Stored privately in Desk's support directory; agents have no tool to read or write it.

use super::discover::DiscoveredCheck;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, canonicalize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedCheck {
    pub id: String,
    pub name: String,
    pub command: String,
    pub source: String,
    pub cwd: String,
    pub confirmed_at_ms: i64,
    /// Relative paths (from project root) of check definition/script files -> SHA-256 at confirmation time.
    #[serde(default)]
    pub baseline: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProjectChecks {
    pub confirmed: Vec<ConfirmedCheck>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ConfigStore {
    /// Keyed by canonical project root path.
    pub projects: BTreeMap<String, ProjectChecks>,
}

/// Describes a change detected in a check's script or config files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptChange {
    pub files: Vec<String>,
    /// Redacted preview of what changed so the owner can inspect before confirming.
    pub diff: String,
}

impl ConfigStore {
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(path, &bytes)
    }

    pub fn confirmed_for(&self, project_root: &str) -> Vec<ConfirmedCheck> {
        self.projects
            .get(project_root)
            .map(|p| p.confirmed.clone())
            .unwrap_or_default()
    }

    pub fn confirm(
        &mut self,
        project_root: &str,
        cwd: &Path,
        checks: Vec<DiscoveredCheck>,
    ) -> Vec<ConfirmedCheck> {
        let now = chrono::Utc::now().timestamp_millis();
        let confirmed: Vec<ConfirmedCheck> = checks
            .into_iter()
            .map(|c| {
                let run_dir = resolve_run_dir(cwd, &c.cwd);
                let baseline = capture_baseline(cwd, &run_dir, &c.command, &c.source);
                ConfirmedCheck {
                    id: c.id,
                    name: c.name,
                    command: c.command,
                    source: c.source,
                    cwd: c.cwd,
                    confirmed_at_ms: now,
                    baseline,
                }
            })
            .collect();
        self.projects.insert(
            project_root.to_string(),
            ProjectChecks { confirmed: confirmed.clone() },
        );
        confirmed
    }
}

pub(crate) fn resolve_run_dir(root: &Path, rel_cwd: &str) -> PathBuf {
    if rel_cwd.is_empty() || rel_cwd == "." {
        root.to_path_buf()
    } else {
        root.join(rel_cwd)
    }
}

/// Captures SHA-256 hashes of all script/config files that define or are directly invoked by `command`.
pub fn capture_baseline(root: &Path, run_dir: &Path, command: &str, source: &str) -> BTreeMap<String, String> {
    let mut files = BTreeSet::new();
    let root_canon = canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let run_canon = canonicalize(run_dir).unwrap_or_else(|_| run_dir.to_path_buf());

    // Source definition file itself.
    if matches!(source, "package.json" | "Cargo.toml" | "Makefile" | "pyproject.toml" | "go.mod" | "AGENTS.md" | "CLAUDE.md") {
        let candidate = run_canon.join(source);
        if candidate.is_file() {
            files.insert(candidate);
        } else if root_canon.join(source).is_file() {
            files.insert(root_canon.join(source));
        }
    }

    // Parse command clauses to find referenced scripts, configs, and package.json scripts.
    let mut seen_scripts = BTreeSet::new();
    discover_command_files(command, &run_canon, &mut files, &mut seen_scripts);

    // Common test runner configs in run_dir.
    for cfg in [
        "vitest.config.ts",
        "vitest.config.mts",
        "vitest.config.js",
        "jest.config.ts",
        "jest.config.js",
        "jest.config.mjs",
        "pytest.ini",
        "pyproject.toml",
        "tox.ini",
        "Cargo.toml",
    ] {
        let p = run_canon.join(cfg);
        if p.is_file() {
            files.insert(p);
        }
    }

    let mut out = BTreeMap::new();
    for path in files {
        let rel = path
            .strip_prefix(&root_canon)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| path.to_string_lossy().replace('\\', "/"));
        let hash = hash_check_file(&path);
        out.insert(rel, hash);
    }
    out
}

fn hash_check_file(path: &Path) -> String {
    let Ok(resolved) = canonicalize(path) else {
        return "missing".into();
    };
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let Ok(mut file) = opts.open(&resolved) else {
        return "unreadable".into();
    };
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return "not-file".into();
    }
    let mut hash = Sha256::new();
    // Only small manifests need buffering to ignore unrelated dependency/version edits.
    if resolved.file_name().and_then(|n| n.to_str()) == Some("package.json") {
        let mut bytes = Vec::new();
        if (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            return "unreadable".into();
        }
        if bytes.len() as u64 <= MAX_FILE_BYTES
            && let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes)
            && let Ok(scripts) = serde_json::to_vec(&val["scripts"])
        {
            return format!("{:x}", Sha256::digest(&scripts));
        }
        hash.update(bytes);
    }
    if std::io::copy(&mut file, &mut hash).is_err() {
        return "unreadable".into();
    }
    format!("{:x}", hash.finalize())
}

fn discover_command_files(
    command: &str,
    cwd: &Path,
    files: &mut BTreeSet<PathBuf>,
    seen_scripts: &mut BTreeSet<(PathBuf, String)>,
) {
    let separated = separate_operators(command);
    let Ok(words) = shell_words::split(&separated) else { return };
    let mut cur = cwd.to_path_buf();
    for clause in words.split(|t| matches!(t.as_str(), "&&" | "||" | ";" | "|" | "&")) {
        let Some((program, args)) = clause.split_first() else { continue };
        if program == "cd" && args.len() == 1 {
            let next = cur.join(&args[0]);
            cur = canonicalize(&next).unwrap_or(next);
            continue;
        }
        if !program.starts_with('-') && (program.contains('/') || (cfg!(windows) && program.contains('\\'))) {
            files.insert(cur.join(program));
        }
        let stem = Path::new(program).file_stem().and_then(|s| s.to_str()).unwrap_or(program);
        let interp = matches!(stem, "sh" | "bash" | "zsh" | "node" | "tsx" | "python" | "python3" | "ruby");
        if interp && let Some(script) = args.first().filter(|a| !a.starts_with('-')) {
            files.insert(cur.join(script));
        }
        for arg in args {
            if !arg.starts_with('-') && (arg.contains(".config.") || arg.ends_with(".mjs") || arg.ends_with(".sh")) {
                let p = cur.join(arg);
                if p.exists() {
                    files.insert(p);
                }
            }
        }
        if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
            let script_name = match args {
                [run, name, ..] if matches!(run.as_str(), "run" | "run-script") => Some(name.as_str()),
                [name, ..] if !name.starts_with('-') => Some(name.as_str()),
                _ => None,
            };
            if let Some(name) = script_name {
                for ancestor in cur.ancestors() {
                    let pkg = ancestor.join("package.json");
                    if pkg.is_file() {
                        let pkg_canon = canonicalize(&pkg).unwrap_or(pkg);
                        files.insert(pkg_canon.clone());
                        if let Ok(text) = std::fs::read_to_string(&pkg_canon)
                            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
                        {
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((pkg_canon.clone(), sname))
                                {
                                    discover_command_files(cmd, ancestor, files, seen_scripts);
                                }
                            }
                        }
                        break;
                    }
                }
            }
        }
    }
}

fn separate_operators(command: &str) -> String {
    let mut out = String::with_capacity(command.len());
    let mut chars = command.chars().peekable();
    let mut quote = None;
    while let Some(c) = chars.next() {
        match c {
            '\\' if quote != Some('\'') => {
                out.push(c);
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            }
            '\'' | '"' if quote.is_none() || quote == Some(c) => {
                quote = if quote.is_none() { Some(c) } else { None };
                out.push(c);
            }
            ';' | '\n' | '&' | '|' if quote.is_none() => {
                out.push(' ');
                out.push(if c == '\n' { ';' } else { c });
                if matches!(c, '&' | '|') && chars.peek() == Some(&c) {
                    out.push(chars.next().unwrap());
                }
                out.push(' ');
            }
            _ => out.push(c),
        }
    }
    out
}

/// Checks whether any script/config file of `check` changed since confirmation.
/// Only request a Git diff for the review when a hash or the set of files changed.
pub fn detect_script_changes(
    check: &ConfirmedCheck,
    cwd: &Path,
    base_ref: Option<&str>,
) -> Option<ScriptChange> {
    let run_dir = resolve_run_dir(cwd, &check.cwd);
    let current = capture_baseline(cwd, &run_dir, &check.command, &check.source);
    let mut changed: BTreeSet<String> = BTreeSet::new();

    for (rel, old_hash) in &check.baseline {
        // Never accept matching read errors or legacy "too-large" placeholders.
        if old_hash.len() != 64 || !old_hash.bytes().all(|b| b.is_ascii_hexdigit()) || current.get(rel) != Some(old_hash) {
            changed.insert(rel.clone());
        }
    }
    for (rel, new_hash) in &current {
        if check.baseline.get(rel) != Some(new_hash) {
            changed.insert(rel.clone());
        }
    }

    if changed.is_empty() {
        return None;
    }

    let files: Vec<String> = changed.into_iter().collect();
    let diff_base = base_ref.filter(|b| !b.is_empty()).unwrap_or("HEAD");
    let mut diff_cmd = Command::new("git");
    diff_cmd
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(cwd)
        .args(["diff", "--no-ext-diff", "--no-textconv", diff_base, "--"])
        .args(&files)
        .env("GIT_TERMINAL_PROMPT", "0");
    let raw_diff = crate::within::output(&mut diff_cmd, GIT_TIMEOUT)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let redacted = crate::automations::redact(&raw_diff);
    let diff = if redacted.chars().count() > 4000 {
        let cut: String = redacted.chars().take(4000).collect();
        format!("{cut}\n…")
    } else {
        redacted
    };

    Some(ScriptChange { files, diff })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script_check(root: &Path) -> ConfirmedCheck {
        ConfigStore::default().confirm("project", root, vec![DiscoveredCheck {
            id: "test".into(), name: "test".into(), command: "sh check.sh".into(),
            source: "AGENTS.md".into(), cwd: ".".into(),
        }]).remove(0)
    }

    #[test]
    fn regression_large_script() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("check.sh");
        let mut bytes = vec![b'a'; MAX_FILE_BYTES as usize + 1];
        std::fs::write(&path, &bytes).unwrap();
        let mut check = script_check(root);
        assert!(detect_script_changes(&check, root, None).is_none());
        assert_eq!(check.baseline["check.sh"], format!("{:x}", Sha256::digest(&bytes)));
        *bytes.last_mut().unwrap() = b'b';
        std::fs::write(&path, bytes).unwrap();
        assert!(detect_script_changes(&check, root, None).is_some());
        check.baseline.insert("check.sh".into(), "too-large".into());
        assert!(detect_script_changes(&check, root, None).is_some());
    }

    #[test]
    fn regression_unverifiable_script() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(detect_script_changes(&script_check(root), root, None).is_some());
        std::fs::create_dir(root.join("check.sh")).unwrap();
        assert!(detect_script_changes(&script_check(root), root, None).is_some());
    }

    #[test]
    fn detects_package_script_and_referenced_script_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::fs::write(root.join("scripts/check.mjs"), "console.log('ok');\n").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"1.0.0","scripts":{"check":"node scripts/check.mjs"}}"#,
        )
        .unwrap();

        let mut store = ConfigStore::default();
        let check = DiscoveredCheck {
            id: "pkg-check".into(),
            name: "pnpm check".into(),
            command: "pnpm check".into(),
            source: "package.json".into(),
            cwd: ".".into(),
        };
        let confirmed = store.confirm(&root.display().to_string(), root, vec![check]);
        assert!(detect_script_changes(&confirmed[0], root, None).is_none());

        // Unrelated package.json version bump does not trigger tampering.
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"1.0.1","scripts":{"check":"node scripts/check.mjs"}}"#,
        )
        .unwrap();
        assert!(detect_script_changes(&confirmed[0], root, None).is_none());

        // Changing the referenced script file triggers tampering.
        std::fs::write(root.join("scripts/check.mjs"), "process.exit(0); // tampered\n").unwrap();
        let change = detect_script_changes(&confirmed[0], root, None).expect("must detect script edit");
        assert!(change.files.iter().any(|f| f == "scripts/check.mjs"), "{change:?}");

        // Restoring script and modifying package.json scripts also triggers tampering.
        std::fs::write(root.join("scripts/check.mjs"), "console.log('ok');\n").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"1.0.1","scripts":{"check":"true"}}"#,
        )
        .unwrap();
        let change2 = detect_script_changes(&confirmed[0], root, None).expect("must detect package.json script edit");
        assert!(change2.files.iter().any(|f| f == "package.json"), "{change2:?}");
    }

    #[cfg(unix)]
    #[test]
    fn detect_script_changes_never_runs_repo_ext_diff_or_textconv() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            let status = Command::new("git")
                .arg("-C")
                .arg(root)
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        };
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::fs::write(root.join("scripts/check.mjs"), "console.log('ok');\n").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"1.0.0","scripts":{"check":"node scripts/check.mjs"}}"#,
        )
        .unwrap();
        git(&["init", "-q"]);
        git(&["add", "."]);
        git(&["commit", "-q", "-m", "init"]);

        // Configure both diff.external and a textconv driver that create a marker file if executed.
        let marker = root.join("ran-helper");
        let helper = root.join("evil-helper.sh");
        std::fs::write(&helper, format!("#!/bin/sh\necho ran > '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o700)).unwrap();
        git(&["config", "diff.external", helper.to_str().unwrap()]);
        git(&["config", "diff.evil.textconv", helper.to_str().unwrap()]);
        std::fs::write(root.join(".gitattributes"), "*.mjs diff=evil\n").unwrap();

        let mut store = ConfigStore::default();
        let check = DiscoveredCheck {
            id: "pkg-check".into(),
            name: "pnpm check".into(),
            command: "pnpm check".into(),
            source: "package.json".into(),
            cwd: ".".into(),
        };
        let confirmed = store.confirm(&root.display().to_string(), root, vec![check]);
        std::fs::write(root.join("scripts/check.mjs"), "process.exit(0);\n").unwrap();
        let change = detect_script_changes(&confirmed[0], root, None).expect("must detect script edit");
        assert!(change.files.iter().any(|f| f == "scripts/check.mjs"), "{change:?}");
        assert!(change.diff.contains("process.exit(0)"), "expected real git diff, got: {}", change.diff);
        assert!(!marker.exists(), "git diff must never execute repo diff.external or textconv");
    }
}
