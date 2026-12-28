//! Discovers verification check commands from the project's own files:
//! `package.json`, `Cargo.toml`, `Makefile`, `pyproject.toml`, `go.mod`, and `AGENTS.md`/`CLAUDE.md`.
//! Never executes anything; only produces candidates for the owner to confirm once per project.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

/// One candidate verification check found in a project.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCheck {
    pub id: String,
    pub name: String,
    pub command: String,
    /// Where the check came from: "package.json", "Cargo.toml", "Makefile", "AGENTS.md", etc.
    pub source: String,
    /// Relative folder inside the project root (e.g. "." or "apps/desktop/src-tauri").
    pub cwd: String,
}

const CHECK_SCRIPTS: &[&str] = &[
    "check",
    "typecheck",
    "test",
    "test:unit",
    "test:ci",
    "lint",
];

fn script_rank(name: &str) -> usize {
    CHECK_SCRIPTS.iter().position(|&n| n == name).unwrap_or(99)
}

pub(crate) fn is_check_script_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if ["dev", "start", "serve", "preview", "watch", "format", "clean", "release", "publish", "deploy"]
        .iter()
        .any(|skip| lower == *skip || lower.starts_with(&format!("{skip}:")))
    {
        return false;
    }
    CHECK_SCRIPTS.contains(&lower.as_str())
        || lower.starts_with("test:")
        || lower.starts_with("check:")
}

fn package_manager(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if root.join("yarn.lock").is_file() {
        "yarn"
    } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        "bun"
    } else {
        "npm"
    }
}

fn script_arg(name: &str) -> String {
    let plain = !name.is_empty()
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || ":_.-/@".contains(c));
    if plain {
        name.to_string()
    } else {
        crate::tmux::shell_quote(name)
    }
}

fn slug_id(source: &str, cwd: &str, command: &str) -> String {
    use sha2::{Digest, Sha256};

    let raw = format!("{source}:{cwd}:{command}");
    let mut prefix = String::with_capacity(48);
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() {
            prefix.push(c.to_ascii_lowercase());
        } else if !prefix.ends_with('-') {
            prefix.push('-');
        }
        if prefix.len() >= 48 {
            break;
        }
    }
    let prefix = prefix.trim_matches('-');
    let mut hasher = Sha256::new();
    hasher.update(source.as_bytes());
    hasher.update(b"\0");
    hasher.update(cwd.as_bytes());
    hasher.update(b"\0");
    hasher.update(command.as_bytes());
    let digest = hasher.finalize();
    let mut hash = String::with_capacity(12);
    for b in &digest[..6] {
        use std::fmt::Write;
        let _ = write!(&mut hash, "{b:02x}");
    }
    if prefix.is_empty() {
        hash
    } else {
        format!("{prefix}-{hash}")
    }
}

/// Discovers verification checks defined in `root`. Read-only.
pub fn discover_checks(root: &Path) -> Vec<DiscoveredCheck> {
    let mut out = Vec::new();
    let mut seen: BTreeSet<(String, String)> = BTreeSet::new();
    let mut push = |name: String, command: String, source: &str, cwd: &str| {
        let cmd = command.trim().to_string();
        if cmd.is_empty() || !seen.insert((cwd.to_string(), cmd.clone())) {
            return;
        }
        out.push(DiscoveredCheck {
            id: slug_id(source, cwd, &cmd),
            name,
            command: cmd,
            source: source.to_string(),
            cwd: cwd.to_string(),
        });
    };

    // 1. package.json scripts
    if let Ok(text) = std::fs::read_to_string(root.join("package.json"))
        && let Ok(val) = serde_json::from_str::<Value>(&text)
        && let Some(scripts) = val.get("scripts").and_then(Value::as_object)
    {
        let pm = package_manager(root);
        let mut names: Vec<&String> = scripts.keys().filter(|n| is_check_script_name(n)).collect();
        names.sort_by_key(|n| (script_rank(n), n.to_string()));
        for name in names {
            let arg = script_arg(name);
            let cmd = match pm {
                "npm" if name == "test" => "npm test".to_string(),
                "npm" => format!("npm run {arg}"),
                _ => format!("{pm} {arg}"),
            };
            push(format!("{pm} {name}"), cmd, "package.json", ".");
        }
    }

    // 2. Cargo.toml at root or up to 3 nested crates (skipping target/node_modules)
    let mut cargo_dirs = Vec::new();
    find_cargo_dirs(root, root, 0, &mut cargo_dirs);
    cargo_dirs.sort();
    for rel in cargo_dirs.into_iter().take(3) {
        let label = if rel == "." {
            "cargo test".to_string()
        } else {
            format!("cargo test ({rel})")
        };
        push(label, "cargo test".to_string(), "Cargo.toml", &rel);
    }

    // 3. Makefile targets: test / check
    if let Ok(text) = std::fs::read_to_string(root.join("Makefile")) {
        for target in crate::project::make_targets(&text) {
            if matches!(target.as_str(), "check" | "test" | "tests" | "lint") {
                push(format!("make {target}"), format!("make {target}"), "Makefile", ".");
            }
        }
    }

    // 4. Python (pytest)
    if root.join("pytest.ini").is_file()
        || std::fs::read_to_string(root.join("pyproject.toml"))
            .is_ok_and(|t| t.contains("[tool.pytest") || t.contains("pytest"))
    {
        push("pytest".to_string(), "pytest".to_string(), "pyproject.toml", ".");
    }

    // 5. Go
    if root.join("go.mod").is_file() {
        push("go test".to_string(), "go test ./...".to_string(), "go.mod", ".");
    }

    // 6. AGENTS.md / CLAUDE.md check sections (suggested candidates only, never auto-run)
    for doc in ["AGENTS.md", "CLAUDE.md"] {
        if let Ok(text) = std::fs::read_to_string(root.join(doc)) {
            for cmd in extract_doc_checks(&text) {
                push(format!("{doc}: {cmd}"), cmd, doc, ".");
            }
        }
    }

    out
}

fn find_cargo_dirs(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 3 || out.len() >= 3 {
        return;
    }
    if dir.join("Cargo.toml").is_file() {
        let rel = dir
            .strip_prefix(root)
            .ok()
            .map(|p| {
                let s = p.to_string_lossy().replace('\\', "/");
                if s.is_empty() { ".".to_string() } else { s }
            })
            .unwrap_or_else(|| ".".to_string());
        out.push(rel);
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut dirs: Vec<_> = entries
        .flatten()
        .filter(|e| {
            e.file_type().is_ok_and(|t| t.is_dir())
                && e.file_name().to_str().is_some_and(|n| {
                    !n.starts_with('.') && !matches!(n, "node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")
                })
        })
        .collect();
    dirs.sort_by_key(|e| e.file_name());
    for entry in dirs {
        find_cargo_dirs(root, &entry.path(), depth + 1, out);
    }
}

/// Extracts plausible check commands mentioned in backticks under Checks/Tests/Sprawdzenia headings.
pub(crate) fn extract_doc_checks(markdown: &str) -> Vec<String> {
    let mut in_section = false;
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    for line in markdown.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix('#') {
            let heading = rest.trim_start_matches('#').trim().to_ascii_lowercase();
            in_section = ["check", "test", "verify", "sprawdzeni", "weryfikacj"]
                .iter()
                .any(|kw| heading.contains(kw));
            continue;
        }
        if !in_section {
            continue;
        }
        let mut rest = trimmed;
        while let Some(start) = rest.find('`') {
            let after = &rest[start + 1..];
            let Some(end) = after.find('`') else { break };
            let candidate = after[..end].trim();
            rest = &after[end + 1..];
            if looks_like_check_command(candidate) && seen.insert(candidate.to_string()) {
                out.push(candidate.to_string());
            }
        }
    }
    out
}

fn looks_like_check_command(cmd: &str) -> bool {
    if cmd.len() < 4 || cmd.len() > 120 || cmd.contains('\n') || cmd.contains('<') || cmd.contains('>') {
        return false;
    }
    let first = cmd.split_whitespace().next().unwrap_or_default();
    let known = matches!(
        first,
        "pnpm" | "npm" | "yarn" | "bun" | "cargo" | "pytest" | "make" | "go" | "vitest" | "jest" | "mypy" | "ruff"
    );
    if !known {
        return false;
    }
    let lower = cmd.to_ascii_lowercase();
    ["test", "check", "lint", "typecheck", "clippy", "pytest", "vitest", "jest", "mypy", "ruff"]
        .iter()
        .any(|kw| lower.contains(kw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_package_cargo_make_and_agents_md_checks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"scripts":{"dev":"vite","test":"vitest run","typecheck":"tsc --noEmit","check":"node check.mjs","deploy":"./deploy.sh"}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(root.join("crates/core")).unwrap();
        std::fs::write(root.join("crates/core/Cargo.toml"), "[package]\nname = \"core\"\n").unwrap();
        std::fs::write(root.join("Makefile"), "all:\n\techo ok\ntest:\n\techo test\n").unwrap();
        std::fs::write(
            root.join("AGENTS.md"),
            "# Project\n\n## Checks\nRun `pnpm check` before finishing, or `pnpm check --full` once before merge. Never run `rm -rf /` or `pnpm exec vitest run <file>`.\n\n## Other\nRun `pnpm test:other`.\n",
        )
        .unwrap();

        let found = discover_checks(root);
        let cmds: Vec<(&str, &str, &str)> = found
            .iter()
            .map(|c| (c.source.as_str(), c.cwd.as_str(), c.command.as_str()))
            .collect();
        assert_eq!(
            cmds,
            vec![
                ("package.json", ".", "pnpm check"),
                ("package.json", ".", "pnpm typecheck"),
                ("package.json", ".", "pnpm test"),
                ("Cargo.toml", "crates/core", "cargo test"),
                ("Makefile", ".", "make test"),
                ("AGENTS.md", ".", "pnpm check --full"),
            ]
        );
    }

    #[test]
    fn empty_project_discovers_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(discover_checks(dir.path()).is_empty());
    }

    #[test]
    fn long_commands_with_same_prefix_get_distinct_ids() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let shared = "test:very-long-package-script-name-that-exceeds-sixty-four-characters-prefix";
        let script_a = format!("{shared}-alpha");
        let script_b = format!("{shared}-beta");
        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "scripts": {
                    &script_a: "echo alpha",
                    &script_b: "echo beta",
                }
            })
            .to_string(),
        )
        .unwrap();

        let found = discover_checks(root);
        assert_eq!(found.len(), 2);
        assert_ne!(
            found[0].id, found[1].id,
            "long commands sharing a >64 char prefix must never share the same id"
        );
        // Same inputs remain deterministic.
        assert_eq!(
            slug_id("package.json", ".", &found[0].command),
            found[0].id
        );
    }
}
