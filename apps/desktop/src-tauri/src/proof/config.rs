//! Per-project owner confirmation of verification checks and check-modification detection.
//! - Consent is granted once per project (shared across all worktrees and branches) for the
//!   project's check commands, not tied to one branch's manifest snapshot.
//! - Check changes ("Sprawdzenie zmienione w tej pracy") are compared against the work's git
//!   `base_ref` (or `check.baseline` outside git), extracting only check-relevant sections from
//!   `package.json`, `Cargo.toml`, `pyproject.toml`, and `AGENTS.md` so version bumps and
//!   dependency updates never trigger false warnings.
//! - Stored privately in Desk's support directory; agents have no tool to read or write it.

use super::discover::{DiscoveredCheck, extract_doc_checks, is_check_script_name};
use super::test_audit::resolve_base_ref;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{File, canonicalize};
use std::io::Read;
use std::path::{Path, PathBuf};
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
    /// Relative paths -> SHA-256 at confirmation time (used as fallback outside git repositories
    /// and preserved for backwards compatibility with older config files).
    #[serde(default)]
    pub baseline: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProjectChecks {
    pub confirmed: Vec<ConfirmedCheck>,
    /// Check IDs already seen when the owner confirmed checks (including unchecked ones), so only
    /// genuinely new commands added later are proposed. `None` for legacy `proof-config.json` files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen_ids: Option<BTreeSet<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ConfigStore {
    /// Keyed by canonical main project root path (shared by all worktrees of the repo).
    pub projects: BTreeMap<String, ProjectChecks>,
}

/// Describes a change detected in a check's script or test configuration in the current work.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptChange {
    pub files: Vec<String>,
    /// Redacted diff preview of what changed in this work.
    pub diff: String,
}

pub fn same_check(a_id: &str, a_cwd: &str, a_cmd: &str, b_id: &str, b_cwd: &str, b_cmd: &str) -> bool {
    a_id == b_id || (normalize_rel_cwd(a_cwd) == normalize_rel_cwd(b_cwd) && a_cmd.trim() == b_cmd.trim())
}

fn normalize_rel_cwd(rel: &str) -> &str {
    let trimmed = rel.trim().trim_end_matches('/');
    if trimmed.is_empty() { "." } else { trimmed }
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

    /// Confirms selected checks from `discovered_now` in `cwd` without invalidating checks
    /// confirmed on other branches/worktrees that do not appear in `discovered_now`.
    pub fn confirm_selection(
        &mut self,
        project_root: &str,
        cwd: &Path,
        discovered_now: &[DiscoveredCheck],
        selected_ids: &[String],
    ) -> Vec<ConfirmedCheck> {
        let now = chrono::Utc::now().timestamp_millis();
        let prev = self.projects.get(project_root).cloned().unwrap_or_default();
        let mut seen = prev.seen_ids.unwrap_or_default();
        for c in &prev.confirmed {
            seen.insert(c.id.clone());
        }
        for d in discovered_now {
            seen.insert(d.id.clone());
        }

        let mut next_confirmed: Vec<ConfirmedCheck> = Vec::new();
        for d in discovered_now {
            if !selected_ids.contains(&d.id) {
                continue;
            }
            let existing = prev
                .confirmed
                .iter()
                .find(|c| same_check(&c.id, &c.cwd, &c.command, &d.id, &d.cwd, &d.command));
            let run_dir = resolve_run_dir(cwd, &d.cwd);
            let baseline = capture_baseline(cwd, &run_dir, &d.command, &d.source);
            next_confirmed.push(ConfirmedCheck {
                id: d.id.clone(),
                name: d.name.clone(),
                command: d.command.clone(),
                source: d.source.clone(),
                cwd: d.cwd.clone(),
                confirmed_at_ms: existing.map_or(now, |c| c.confirmed_at_ms),
                baseline,
            });
        }

        // Preserve checks confirmed in another worktree/branch that are absent from `discovered_now`
        // (unless explicitly unselected while present in `discovered_now`).
        for old in prev.confirmed {
            let was_in_discovered = discovered_now
                .iter()
                .any(|d| same_check(&old.id, &old.cwd, &old.command, &d.id, &d.cwd, &d.command));
            let already_added = next_confirmed
                .iter()
                .any(|c| same_check(&old.id, &old.cwd, &old.command, &c.id, &c.cwd, &c.command));
            if !already_added && (!was_in_discovered || selected_ids.contains(&old.id)) {
                next_confirmed.push(old);
            }
        }

        self.projects.insert(
            project_root.to_string(),
            ProjectChecks {
                confirmed: next_confirmed.clone(),
                seen_ids: Some(seen),
            },
        );
        next_confirmed
    }

    pub fn confirm(
        &mut self,
        project_root: &str,
        cwd: &Path,
        checks: Vec<DiscoveredCheck>,
    ) -> Vec<ConfirmedCheck> {
        let ids: Vec<String> = checks.iter().map(|c| c.id.clone()).collect();
        self.confirm_selection(project_root, cwd, &checks, &ids)
    }

    /// Discovered checks that were not present at confirmation time (proposed without blocking).
    pub fn proposed_for(
        &self,
        project_root: &str,
        cwd: &Path,
        base_ref: Option<&str>,
        discovered: &[DiscoveredCheck],
    ) -> Vec<DiscoveredCheck> {
        let Some(proj) = self.projects.get(project_root) else {
            return Vec::new();
        };
        if proj.confirmed.is_empty() {
            return Vec::new();
        }
        let is_confirmed = |d: &DiscoveredCheck| {
            proj.confirmed
                .iter()
                .any(|c| same_check(&c.id, &c.cwd, &c.command, &d.id, &d.cwd, &d.command))
        };
        if let Some(seen) = &proj.seen_ids {
            return discovered
                .iter()
                .filter(|d| !is_confirmed(d) && !seen.contains(&d.id))
                .cloned()
                .collect();
        }
        // Legacy `proof-config.json` without `seen_ids`: never ask again for existing checks;
        // only propose commands newly introduced relative to `base_ref` in git.
        let Some(git_top) = git_toplevel(cwd) else {
            return Vec::new();
        };
        let Some(base_commit) = resolve_base_ref(cwd, base_ref) else {
            return Vec::new();
        };
        let rel_cwd = rel_from_top(&git_top, cwd);
        discovered
            .iter()
            .filter(|d| {
                !is_confirmed(d)
                    && !matches!(d.source.as_str(), "AGENTS.md" | "CLAUDE.md")
                    && !check_existed_at_commit(&git_top, &rel_cwd, &base_commit, &d.cwd, &d.command, &d.source)
            })
            .cloned()
            .collect()
    }
}

pub(crate) fn resolve_run_dir(root: &Path, rel_cwd: &str) -> PathBuf {
    if rel_cwd.is_empty() || rel_cwd == "." {
        root.to_path_buf()
    } else {
        root.join(rel_cwd)
    }
}

fn join_rel(prefix: &str, rel: &str) -> String {
    let p = prefix.trim_matches('/');
    let r = rel.trim_matches('/');
    match (p.is_empty() || p == ".", r.is_empty() || r == ".") {
        (true, true) => String::new(),
        (true, false) => r.to_string(),
        (false, true) => p.to_string(),
        (false, false) => format!("{p}/{r}"),
    }
}

fn git_bytes(dir: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = crate::background::command("git");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    let out = crate::within::output(&mut cmd, GIT_TIMEOUT).ok()?;
    out.status.success().then_some(out.stdout)
}

/// The checkout stands on a commit that no other branch has: something was committed in it.
pub(crate) fn has_own_commit(dir: &Path) -> bool {
    git_bytes(dir, &["for-each-ref", "--contains", "HEAD", "--count=2", "--format=%(refname)", "refs/heads", "refs/remotes"])
        .is_some_and(|refs| refs.split(|&b| b == b'\n').filter(|line| !line.is_empty()).count() < 2)
}

pub(crate) fn git_toplevel(dir: &Path) -> Option<PathBuf> {
    let bytes = git_bytes(dir, &["rev-parse", "--show-toplevel"])?;
    let s = String::from_utf8(bytes).ok()?;
    let p = PathBuf::from(s.trim_end_matches(['\r', '\n']));
    Some(canonicalize(&p).unwrap_or(p))
}

fn rel_from_top(git_top: &Path, dir: &Path) -> String {
    let canon = canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    canon
        .strip_prefix(git_top)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn git_show_file(git_top: &Path, commit: &str, repo_rel: &str) -> Option<Vec<u8>> {
    let clean = repo_rel.trim_start_matches("./").trim_matches('/');
    if clean.is_empty() {
        return None;
    }
    let spec = format!("{commit}:{clean}");
    git_bytes(git_top, &["show", &spec])
}

/// Filters confirmed checks to those relevant to `cwd`'s branch:
/// includes checks present in `discovered_now` OR present in `base_ref` (so deleting a confirmed
/// test script in the current branch is still caught and never silently skipped).
pub fn applicable_checks(
    confirmed: &[ConfirmedCheck],
    discovered_now: &[DiscoveredCheck],
    cwd: &Path,
    base_ref: Option<&str>,
) -> Vec<ConfirmedCheck> {
    let git_ctx = git_toplevel(cwd).and_then(|top| {
        let base = resolve_base_ref(cwd, base_ref)?;
        let rel_cwd = rel_from_top(&top, cwd);
        Some((top, rel_cwd, base))
    });
    confirmed
        .iter()
        .filter(|c| {
            let in_now = discovered_now
                .iter()
                .any(|d| same_check(&c.id, &c.cwd, &c.command, &d.id, &d.cwd, &d.command));
            if in_now {
                return true;
            }
            if let Some((top, rel_cwd, base)) = &git_ctx {
                return check_existed_at_commit(top, rel_cwd, base, &c.cwd, &c.command, &c.source);
            }
            // Non-git folder: keep confirmed checks so deleted/edited scripts are still detected.
            true
        })
        .cloned()
        .collect()
}

fn check_existed_at_commit(
    git_top: &Path,
    rel_cwd: &str,
    commit: &str,
    check_cwd: &str,
    command: &str,
    source: &str,
) -> bool {
    let dir_rel = join_rel(rel_cwd, check_cwd);
    let file_at = |name: &str| {
        let rel = join_rel(&dir_rel, name);
        git_show_file(git_top, commit, &rel)
    };
    match source {
        "package.json" => {
            let Some(bytes) = file_at("package.json") else {
                return false;
            };
            let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                return false;
            };
            if let Some(script_name) = primary_package_script_name(command) {
                val["scripts"].get(&script_name).and_then(|v| v.as_str()).is_some()
            } else {
                true
            }
        }
        "Cargo.toml" => file_at("Cargo.toml").is_some(),
        "Makefile" => {
            let Some(bytes) = file_at("Makefile") else {
                return false;
            };
            let text = String::from_utf8_lossy(&bytes);
            let target = command.split_whitespace().nth(1).unwrap_or_default();
            target.is_empty() || crate::project::make_targets(&text).iter().any(|t| t == target)
        }
        "pyproject.toml" => file_at("pytest.ini").is_some() || file_at("pyproject.toml").is_some(),
        "go.mod" => file_at("go.mod").is_some(),
        "AGENTS.md" | "CLAUDE.md" => {
            let Some(bytes) = file_at(source) else {
                return false;
            };
            let text = String::from_utf8_lossy(&bytes);
            extract_doc_checks(&text).iter().any(|c| c.trim() == command.trim())
        }
        _ => true,
    }
}

fn primary_package_script_name(command: &str) -> Option<String> {
    let words = shell_words::split(command).ok()?;
    let (prog, args) = words.split_first()?;
    let stem = Path::new(prog).file_stem().and_then(|s| s.to_str()).unwrap_or(prog);
    if !matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
        return None;
    }
    match args {
        [run, name, ..] if matches!(run.as_str(), "run" | "run-script") => Some(name.clone()),
        [name, ..] if !name.starts_with('-') => Some(name.clone()),
        _ => None,
    }
}

/// What ecosystems `command` (and its expanded scripts) touches so only relevant test runner configs
/// are watched.
#[derive(Default)]
struct Ecosystems {
    js: bool,
    rust: bool,
    python: bool,
}

fn detect_ecosystems(command: &str, source: &str, clauses: &[(String, String)]) -> Ecosystems {
    let mut eco = Ecosystems {
        js: source == "package.json",
        rust: source == "Cargo.toml",
        python: source == "pyproject.toml",
    };
    for (_, cmd) in std::iter::once(&(String::new(), command.to_string())).chain(clauses.iter()) {
        let lower = cmd.to_ascii_lowercase();
        if ["vitest", "jest", "pnpm", "npm", "yarn", "bun", "node", "tsx", "tsc", "eslint"]
            .iter()
            .any(|k| lower.contains(k))
        {
            eco.js = true;
        }
        if ["cargo", "rustc", "clippy", "nextest", "scripts/check.mjs"]
            .iter()
            .any(|k| lower.contains(k))
        {
            eco.rust = true;
        }
        if ["pytest", "python", "tox", "nox", "mypy", "ruff", "unittest"]
            .iter()
            .any(|k| lower.contains(k))
        {
            eco.python = true;
        }
    }
    eco
}

/// Digest of ONLY the check-affecting parts of a manifest/config/script file.
fn digest_check_bytes(
    file_name: &str,
    bytes: &[u8],
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> String {
    match file_name {
        "package.json" => {
            if bytes.len() as u64 <= MAX_FILE_BYTES
                && let Ok(val) = serde_json::from_slice::<serde_json::Value>(bytes)
            {
                let extracted = extract_package_json_check_parts(&val, command, invoked_scripts);
                if let Ok(encoded) = serde_json::to_vec(&extracted) {
                    return format!("{:x}", Sha256::digest(&encoded));
                }
            }
        }
        "Cargo.toml" => {
            if bytes.len() as u64 <= MAX_FILE_BYTES
                && let Ok(text) = std::str::from_utf8(bytes)
                && let Ok(table) = text.parse::<toml::Table>()
            {
                let extracted = extract_cargo_toml_test_parts(&table);
                if let Ok(encoded) = serde_json::to_vec(&extracted) {
                    return format!("{:x}", Sha256::digest(&encoded));
                }
            }
        }
        "pyproject.toml" => {
            if bytes.len() as u64 <= MAX_FILE_BYTES
                && let Ok(text) = std::str::from_utf8(bytes)
                && let Ok(table) = text.parse::<toml::Table>()
            {
                let extracted = extract_pyproject_test_parts(&table, command);
                if let Ok(encoded) = serde_json::to_vec(&extracted) {
                    return format!("{:x}", Sha256::digest(&encoded));
                }
            }
        }
        "AGENTS.md" | "CLAUDE.md" => {
            if bytes.len() as u64 <= MAX_FILE_BYTES
                && let Ok(text) = std::str::from_utf8(bytes)
            {
                let cmds = extract_doc_checks(text);
                if let Ok(encoded) = serde_json::to_vec(&cmds) {
                    return format!("{:x}", Sha256::digest(&encoded));
                }
            }
        }
        _ => {}
    }
    // Normalize CRLF -> LF on UTF-8 text scripts/configs so Windows checkouts match git LF blobs.
    if let Ok(text) = std::str::from_utf8(bytes)
        && text.contains("\r\n")
    {
        let normalized = text.replace("\r\n", "\n");
        return format!("{:x}", Sha256::digest(normalized.as_bytes()));
    }
    format!("{:x}", Sha256::digest(bytes))
}

fn extract_package_json_check_parts(
    val: &serde_json::Value,
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Some(scripts) = val.get("scripts").and_then(|s| s.as_object()) else {
        return out;
    };
    let mut queue: Vec<String> = Vec::new();
    if let Some(names) = invoked_scripts.filter(|s| !s.is_empty()) {
        queue.extend(names.iter().cloned());
    } else if let Some(primary) = primary_package_script_name(command) {
        queue.push(primary);
    } else {
        for name in scripts.keys() {
            if is_check_script_name(name) {
                queue.push(name.clone());
            }
        }
    }
    let mut visited = BTreeSet::new();
    while let Some(name) = queue.pop() {
        for candidate in [format!("pre{name}"), name.clone(), format!("post{name}")] {
            if !visited.insert(candidate.clone()) {
                continue;
            }
            if let Some(body) = scripts.get(&candidate).and_then(|v| v.as_str()) {
                out.insert(candidate, body.to_string());
                // Follow transitive sibling scripts invoked in the same package.json.
                let separated = separate_operators(body);
                if let Ok(words) = shell_words::split(&separated) {
                    for clause in words.split(|t| matches!(t.as_str(), "&&" | "||" | ";" | "|" | "&")) {
                        if let Some((prog, args)) = clause.split_first() {
                            let stem = Path::new(prog).file_stem().and_then(|s| s.to_str()).unwrap_or(prog);
                            if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
                                let sub = match args {
                                    [run, n, ..] if matches!(run.as_str(), "run" | "run-script") => Some(n.as_str()),
                                    [n, ..] if !n.starts_with('-') => Some(n.as_str()),
                                    _ => None,
                                };
                                if let Some(sub_name) = sub {
                                    queue.push(sub_name.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

/// Extracts ONLY test-affecting sections from `Cargo.toml` (ignoring `version`, `dependencies`,
/// `dev-dependencies`, `build-dependencies`, `features`, `profile`, `description`, etc.).
fn extract_cargo_toml_test_parts(table: &toml::Table) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    if let Some(tests) = table.get("test")
        && let Ok(v) = serde_json::to_value(tests)
    {
        map.insert("test".into(), v);
    }
    if let Some(lib) = table.get("lib").and_then(|l| l.as_table()) {
        let mut lib_map = serde_json::Map::new();
        if let Some(path) = lib.get("path").and_then(|v| v.as_str())
            && path != "src/lib.rs"
        {
            lib_map.insert("path".into(), serde_json::Value::String(path.into()));
        }
        for flag in ["test", "doctest", "harness"] {
            if let Some(b) = lib.get(flag).and_then(|v| v.as_bool())
                && !b
            {
                lib_map.insert(flag.into(), serde_json::Value::Bool(false));
            }
        }
        if !lib_map.is_empty() {
            map.insert("lib".into(), serde_json::Value::Object(lib_map));
        }
    }
    if let Some(bins) = table.get("bin").and_then(|b| b.as_array()) {
        let mut disabled_bins = Vec::new();
        for bin in bins {
            if let Some(bt) = bin.as_table() {
                let test_off = bt.get("test").and_then(|v| v.as_bool()) == Some(false);
                let harness_off = bt.get("harness").and_then(|v| v.as_bool()) == Some(false);
                if test_off || harness_off {
                    let name = bt.get("name").and_then(|v| v.as_str()).unwrap_or_default();
                    disabled_bins.push(serde_json::json!({
                        "name": name,
                        "test": !test_off,
                        "harness": !harness_off,
                    }));
                }
            }
        }
        if !disabled_bins.is_empty() {
            map.insert("binDisabled".into(), serde_json::Value::Array(disabled_bins));
        }
    }
    if let Some(ws) = table.get("workspace").and_then(|w| w.as_table()) {
        let mut ws_map = serde_json::Map::new();
        for key in ["members", "exclude", "default-members"] {
            if let Some(val) = ws.get(key)
                && let Ok(v) = serde_json::to_value(val)
            {
                ws_map.insert(key.into(), v);
            }
        }
        if !ws_map.is_empty() {
            map.insert("workspace".into(), serde_json::Value::Object(ws_map));
        }
    }
    if let Some(nextest) = table
        .get("package")
        .and_then(|p| p.get("metadata"))
        .and_then(|m| m.get("nextest"))
        .or_else(|| {
            table
                .get("workspace")
                .and_then(|w| w.get("metadata"))
                .and_then(|m| m.get("nextest"))
        })
        && let Ok(v) = serde_json::to_value(nextest)
    {
        map.insert("nextest".into(), v);
    }
    serde_json::Value::Object(map)
}

/// Extracts ONLY test/check tool configuration from `pyproject.toml` (ignoring `version`,
/// `dependencies`, `project`, `tool.poetry`, `build-system`, etc.).
fn extract_pyproject_test_parts(table: &toml::Table, command: &str) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    let lower = command.to_ascii_lowercase();
    if let Some(tool) = table.get("tool").and_then(|t| t.as_table()) {
        for key in ["pytest", "tox", "nox", "coverage", "unittest"] {
            if let Some(val) = tool.get(key)
                && let Ok(v) = serde_json::to_value(val)
            {
                map.insert(key.into(), v);
            }
        }
        if lower.contains("mypy")
            && let Some(val) = tool.get("mypy")
            && let Ok(v) = serde_json::to_value(val)
        {
            map.insert("mypy".into(), v);
        }
        if lower.contains("ruff")
            && let Some(val) = tool.get("ruff")
            && let Ok(v) = serde_json::to_value(val)
        {
            map.insert("ruff".into(), v);
        }
    }
    serde_json::Value::Object(map)
}

/// Captures check-relevant digests of all script/config files that define or are invoked by `command`.
pub fn capture_baseline(root: &Path, run_dir: &Path, command: &str, source: &str) -> BTreeMap<String, String> {
    let root_canon = canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let run_canon = canonicalize(run_dir).unwrap_or_else(|_| run_dir.to_path_buf());
    capture_digests_with_reader(
        &root_canon,
        &run_canon,
        command,
        source,
        |path, invoked| read_disk_file_for_digest(path, command, invoked),
        |path| path.is_file(),
    )
}

enum ReadOutcome {
    Digest(String),
    Unverifiable(&'static str),
}

fn read_disk_file_for_digest(
    path: &Path,
    command: &str,
    invoked_scripts: Option<&BTreeSet<String>>,
) -> ReadOutcome {
    let Ok(resolved) = canonicalize(path) else {
        return ReadOutcome::Unverifiable("missing");
    };
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let Ok(mut file) = opts.open(&resolved) else {
        return ReadOutcome::Unverifiable("unreadable");
    };
    let Ok(meta) = file.metadata() else {
        return ReadOutcome::Unverifiable("unreadable");
    };
    if !meta.is_file() {
        return ReadOutcome::Unverifiable("not-file");
    }
    let file_name = resolved.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if meta.len() <= MAX_FILE_BYTES {
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        if (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            return ReadOutcome::Unverifiable("unreadable");
        }
        return ReadOutcome::Digest(digest_check_bytes(file_name, &bytes, command, invoked_scripts));
    }
    let mut hash = Sha256::new();
    if std::io::copy(&mut file, &mut hash).is_err() {
        return ReadOutcome::Unverifiable("unreadable");
    }
    ReadOutcome::Digest(format!("{:x}", hash.finalize()))
}

fn raw_disk_sha256(path: &Path) -> Option<String> {
    let resolved = canonicalize(path).ok()?;
    let mut file = File::open(resolved).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).ok()?;
    Some(format!("{:x}", hash.finalize()))
}

fn capture_digests_with_reader(
    root: &Path,
    run_dir: &Path,
    command: &str,
    source: &str,
    read_digest: impl Fn(&Path, Option<&BTreeSet<String>>) -> ReadOutcome,
    is_file: impl Fn(&Path) -> bool,
) -> BTreeMap<String, String> {
    let mut files = BTreeSet::new();
    let mut js_dirs = BTreeSet::new();
    js_dirs.insert(run_dir.to_path_buf());

    if matches!(
        source,
        "package.json" | "Cargo.toml" | "Makefile" | "pyproject.toml" | "go.mod" | "AGENTS.md" | "CLAUDE.md"
    ) {
        let candidate = run_dir.join(source);
        if is_file(&candidate) {
            files.insert(candidate);
        } else if is_file(&root.join(source)) {
            files.insert(root.join(source));
        }
    }

    let mut seen_scripts = BTreeSet::new();
    let mut clauses = Vec::new();
    discover_command_files_disk(
        command,
        run_dir,
        &mut files,
        &mut seen_scripts,
        &mut clauses,
        &mut js_dirs,
    );

    let eco = detect_ecosystems(command, source, &clauses);
    if eco.js {
        for dir in &js_dirs {
            for cfg in [
                "vitest.config.ts",
                "vitest.config.mts",
                "vitest.config.js",
                "jest.config.ts",
                "jest.config.js",
                "jest.config.mjs",
            ] {
                let p = dir.join(cfg);
                if is_file(&p) {
                    files.insert(canonicalize(&p).unwrap_or(p));
                }
            }
        }
    }
    if eco.python {
        for cfg in ["pytest.ini", "pyproject.toml", "tox.ini"] {
            let p = run_dir.join(cfg);
            if is_file(&p) {
                files.insert(p);
            }
        }
    }
    if eco.rust {
        for cfg in ["Cargo.toml", ".cargo/config.toml"] {
            let p = run_dir.join(cfg);
            if is_file(&p) {
                files.insert(p);
            }
        }
    }

    let mut pkg_scripts: HashMap<PathBuf, BTreeSet<String>> = HashMap::new();
    for (pkg_path, script_name) in &seen_scripts {
        pkg_scripts
            .entry(pkg_path.clone())
            .or_default()
            .insert(script_name.clone());
    }

    let mut out = BTreeMap::new();
    for path in files {
        let rel = path
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| path.to_string_lossy().replace('\\', "/"));
        let invoked = pkg_scripts.get(&path);
        let val = match read_digest(&path, invoked) {
            ReadOutcome::Digest(d) => d,
            ReadOutcome::Unverifiable(tag) => tag.to_string(),
        };
        out.insert(rel, val);
    }
    out
}

/// Captures check-relevant digests from a git commit (`git show <commit>:<rel_path>`) without touching disk.
fn capture_digests_at_commit(
    git_top: &Path,
    rel_run_dir: &str,
    commit: &str,
    command: &str,
    source: &str,
) -> BTreeMap<String, String> {
    let mut files: BTreeSet<String> = BTreeSet::new();
    let mut js_dirs: BTreeSet<String> = BTreeSet::new();
    js_dirs.insert(rel_run_dir.to_string());
    let has_git_file = |repo_rel: &str| git_show_file(git_top, commit, repo_rel).is_some();

    if matches!(
        source,
        "package.json" | "Cargo.toml" | "Makefile" | "pyproject.toml" | "go.mod" | "AGENTS.md" | "CLAUDE.md"
    ) {
        let candidate = join_rel(rel_run_dir, source);
        if has_git_file(&candidate) {
            files.insert(candidate);
        } else if has_git_file(source) {
            files.insert(source.to_string());
        }
    }

    let mut seen_scripts = BTreeSet::new();
    let mut clauses = Vec::new();
    discover_command_files_git(
        git_top,
        commit,
        command,
        rel_run_dir,
        &mut files,
        &mut seen_scripts,
        &mut clauses,
        &mut js_dirs,
    );

    let eco = detect_ecosystems(command, source, &clauses);
    if eco.js {
        for dir in &js_dirs {
            for cfg in [
                "vitest.config.ts",
                "vitest.config.mts",
                "vitest.config.js",
                "jest.config.ts",
                "jest.config.js",
                "jest.config.mjs",
            ] {
                let p = join_rel(dir, cfg);
                if has_git_file(&p) {
                    files.insert(p);
                }
            }
        }
    }
    if eco.python {
        for cfg in ["pytest.ini", "pyproject.toml", "tox.ini"] {
            let p = join_rel(rel_run_dir, cfg);
            if has_git_file(&p) {
                files.insert(p);
            }
        }
    }
    if eco.rust {
        for cfg in ["Cargo.toml", ".cargo/config.toml"] {
            let p = join_rel(rel_run_dir, cfg);
            if has_git_file(&p) {
                files.insert(p);
            }
        }
    }

    let mut pkg_scripts: HashMap<String, BTreeSet<String>> = HashMap::new();
    for (pkg_rel, script_name) in &seen_scripts {
        pkg_scripts
            .entry(pkg_rel.clone())
            .or_default()
            .insert(script_name.clone());
    }

    let mut out = BTreeMap::new();
    for repo_rel in files {
        if let Some(bytes) = git_show_file(git_top, commit, &repo_rel) {
            let file_name = repo_rel.rsplit('/').next().unwrap_or(&repo_rel);
            let digest = digest_check_bytes(file_name, &bytes, command, pkg_scripts.get(&repo_rel));
            out.insert(repo_rel, digest);
        } else {
            out.insert(repo_rel, "missing".into());
        }
    }
    out
}

fn extract_pm_script_name(args: &[String]) -> (bool, Option<&str>) {
    let has_recursive = args
        .iter()
        .any(|a| matches!(a.as_str(), "-r" | "--recursive" | "--workspaces"));
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if matches!(a, "--filter" | "-F" | "--dir" | "-C" | "--workspace" | "-w") {
            i += 2;
            continue;
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        if matches!(a, "run" | "run-script") {
            for next in &args[i + 1..] {
                if !next.starts_with('-') {
                    return (has_recursive, Some(next.as_str()));
                }
            }
            return (has_recursive, None);
        }
        if matches!(a, "exec" | "dlx" | "install" | "add" | "remove" | "ci") {
            return (has_recursive, None);
        }
        return (has_recursive, Some(a));
    }
    (has_recursive, None)
}

fn find_subpackage_jsons_git(git_top: &Path, commit: &str, rel_dir: &str) -> Vec<String> {
    let mut args = vec!["ls-tree", "-r", "--name-only", "-z", commit];
    let clean_dir = rel_dir.trim_matches('/');
    if !clean_dir.is_empty() && clean_dir != "." {
        args.push("--");
        args.push(clean_dir);
    }
    let Some(bytes) = git_bytes(git_top, &args) else {
        return Vec::new();
    };
    let prefix = if clean_dir.is_empty() || clean_dir == "." {
        String::new()
    } else {
        format!("{clean_dir}/")
    };
    let mut out = Vec::new();
    for entry in bytes.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let path = String::from_utf8_lossy(entry);
        let Some(sub) = path.strip_prefix(&prefix) else {
            continue;
        };
        let Some(dir_part) = sub.strip_suffix("/package.json") else {
            continue;
        };
        let comps: Vec<&str> = dir_part.split('/').filter(|c| !c.is_empty()).collect();
        if comps.is_empty() || comps.len() > 3 {
            continue;
        }
        if comps.iter().any(|c| {
            c.starts_with('.')
                || matches!(*c, "node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")
        }) {
            continue;
        }
        out.push(path.into_owned());
    }
    out.sort();
    out.dedup();
    out.truncate(64);
    out
}

fn normalize_repo_rel(base_rel: &str, sub: &str) -> String {
    let combined = join_rel(base_rel, sub);
    let mut parts: Vec<&str> = Vec::new();
    for part in combined.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

#[allow(clippy::too_many_arguments)]
fn discover_command_files_git(
    git_top: &Path,
    commit: &str,
    command: &str,
    rel_cwd: &str,
    files: &mut BTreeSet<String>,
    seen_scripts: &mut BTreeSet<(String, String)>,
    clauses_out: &mut Vec<(String, String)>,
    js_dirs: &mut BTreeSet<String>,
) {
    let separated = separate_operators(command);
    let Ok(words) = shell_words::split(&separated) else { return };
    let mut cur = rel_cwd.to_string();
    for clause in words.split(|t| matches!(t.as_str(), "&&" | "||" | ";" | "|" | "&")) {
        let Some((program, args)) = clause.split_first() else { continue };
        if program == "cd" && args.len() == 1 {
            cur = normalize_repo_rel(&cur, &args[0]);
            continue;
        }
        if !program.starts_with('-') && (program.contains('/') || program.contains('\\')) {
            files.insert(normalize_repo_rel(&cur, program));
        }
        let stem = Path::new(program).file_stem().and_then(|s| s.to_str()).unwrap_or(program);
        let interp = matches!(stem, "sh" | "bash" | "zsh" | "node" | "tsx" | "python" | "python3" | "ruby");
        if interp && let Some(script) = args.first().filter(|a| !a.starts_with('-')) {
            files.insert(normalize_repo_rel(&cur, script));
        }
        for arg in args {
            if !arg.starts_with('-') && (arg.contains(".config.") || arg.ends_with(".mjs") || arg.ends_with(".sh")) {
                let p = normalize_repo_rel(&cur, arg);
                if git_show_file(git_top, commit, &p).is_some() {
                    files.insert(p);
                }
            }
        }
        let mut expanded_pkg_script = false;
        if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
            let (has_recursive, script_name) = extract_pm_script_name(args);
            if let Some(name) = script_name {
                if has_recursive {
                    for sub_pkg in find_subpackage_jsons_git(git_top, commit, &cur) {
                        let sub_dir = sub_pkg
                            .rsplit_once('/')
                            .map(|(parent, _)| parent)
                            .unwrap_or_default();
                        if let Some(bytes) = git_show_file(git_top, commit, &sub_pkg)
                            && let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes)
                        {
                            if val["scripts"].get(name).is_some() {
                                files.insert(sub_pkg.clone());
                                js_dirs.insert(sub_dir.to_string());
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((sub_pkg.clone(), sname))
                                {
                                    discover_command_files_git(
                                        git_top,
                                        commit,
                                        cmd,
                                        sub_dir,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                    }
                    if !expanded_pkg_script {
                        clauses_out.push((cur.clone(), clause.join(" ")));
                    }
                    continue;
                }
                let mut search_dir = cur.clone();
                loop {
                    let pkg_rel = normalize_repo_rel(&search_dir, "package.json");
                    if let Some(bytes) = git_show_file(git_top, commit, &pkg_rel) {
                        files.insert(pkg_rel.clone());
                        js_dirs.insert(search_dir.clone());
                        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                            if val["scripts"].get(name).and_then(|v| v.as_str()).is_some() {
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((pkg_rel.clone(), sname))
                                {
                                    discover_command_files_git(
                                        git_top,
                                        commit,
                                        cmd,
                                        &search_dir,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                        break;
                    }
                    if search_dir.is_empty() {
                        break;
                    }
                    search_dir = search_dir
                        .rsplit_once('/')
                        .map(|(parent, _)| parent.to_string())
                        .unwrap_or_default();
                }
            }
        }
        if !expanded_pkg_script {
            clauses_out.push((cur.clone(), clause.join(" ")));
        }
    }
}

fn discover_command_files_disk(
    command: &str,
    cwd: &Path,
    files: &mut BTreeSet<PathBuf>,
    seen_scripts: &mut BTreeSet<(PathBuf, String)>,
    clauses_out: &mut Vec<(String, String)>,
    js_dirs: &mut BTreeSet<PathBuf>,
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
            let p = cur.join(program);
            files.insert(canonicalize(&p).unwrap_or(p));
        }
        let stem = Path::new(program).file_stem().and_then(|s| s.to_str()).unwrap_or(program);
        let interp = matches!(stem, "sh" | "bash" | "zsh" | "node" | "tsx" | "python" | "python3" | "ruby");
        if interp && let Some(script) = args.first().filter(|a| !a.starts_with('-')) {
            let p = cur.join(script);
            files.insert(canonicalize(&p).unwrap_or(p));
        }
        for arg in args {
            if !arg.starts_with('-') && (arg.contains(".config.") || arg.ends_with(".mjs") || arg.ends_with(".sh")) {
                let p = cur.join(arg);
                if p.exists() {
                    files.insert(canonicalize(&p).unwrap_or(p));
                }
            }
        }
        let mut expanded_pkg_script = false;
        if matches!(stem, "npm" | "pnpm" | "yarn" | "bun") {
            let (has_recursive, script_name) = extract_pm_script_name(args);
            if let Some(name) = script_name {
                if has_recursive {
                    for sub_pkg in find_subpackage_jsons(&cur) {
                        let sub_dir = sub_pkg.parent().unwrap_or(&cur);
                        if let Ok(text) = std::fs::read_to_string(&sub_pkg)
                            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
                        {
                            if val["scripts"].get(name).is_some() {
                                files.insert(sub_pkg.clone());
                                js_dirs.insert(canonicalize(sub_dir).unwrap_or_else(|_| sub_dir.to_path_buf()));
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((sub_pkg.clone(), sname))
                                {
                                    discover_command_files_disk(
                                        cmd,
                                        sub_dir,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                    }
                    if !expanded_pkg_script {
                        clauses_out.push((cur.display().to_string(), clause.join(" ")));
                    }
                    continue;
                }
                for ancestor in cur.ancestors() {
                    let pkg = ancestor.join("package.json");
                    if pkg.is_file() {
                        let pkg_canon = canonicalize(&pkg).unwrap_or(pkg);
                        files.insert(pkg_canon.clone());
                        js_dirs.insert(canonicalize(ancestor).unwrap_or_else(|_| ancestor.to_path_buf()));
                        if let Ok(text) = std::fs::read_to_string(&pkg_canon)
                            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
                        {
                            if val["scripts"].get(name).and_then(|v| v.as_str()).is_some() {
                                expanded_pkg_script = true;
                            }
                            for sname in [format!("pre{name}"), name.to_string(), format!("post{name}")] {
                                if let Some(cmd) = val["scripts"][&sname].as_str()
                                    && seen_scripts.insert((pkg_canon.clone(), sname))
                                {
                                    discover_command_files_disk(
                                        cmd,
                                        ancestor,
                                        files,
                                        seen_scripts,
                                        clauses_out,
                                        js_dirs,
                                    );
                                }
                            }
                        }
                        break;
                    }
                }
            }
        }
        if !expanded_pkg_script {
            clauses_out.push((cur.display().to_string(), clause.join(" ")));
        }
    }
}

fn find_subpackage_jsons(root: &Path) -> Vec<PathBuf> {
    fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        if depth > 3 || out.len() >= 64 {
            return;
        }
        if dir != base && dir.join("package.json").is_file() {
            let p = dir.join("package.json");
            out.push(canonicalize(&p).unwrap_or(p));
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| {
                e.file_type().is_ok_and(|t| t.is_dir())
                    && e.file_name().to_str().is_some_and(|n| {
                        !n.starts_with('.')
                            && !matches!(n, "node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")
                    })
            })
            .map(|e| e.path())
            .collect();
        dirs.sort();
        for sub in dirs {
            walk(base, &sub, depth + 1, out);
        }
    }
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out
}

/// Expands `command` in `run_dir` into `(canonical_cwd, normalized_clause)` pairs, following `cd`
/// and `package.json` scripts (used for subsumption deduplication and Rust-build detection).
pub fn expand_command_clauses(command: &str, run_dir: &Path) -> Vec<(String, String)> {
    let run_canon = canonicalize(run_dir).unwrap_or_else(|_| run_dir.to_path_buf());
    let mut files = BTreeSet::new();
    let mut seen_scripts = BTreeSet::new();
    let mut clauses = Vec::new();
    let mut js_dirs = BTreeSet::new();
    discover_command_files_disk(command, &run_canon, &mut files, &mut seen_scripts, &mut clauses, &mut js_dirs);
    clauses
}

pub(crate) fn separate_operators(command: &str) -> String {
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

fn is_valid_hex_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Checks whether any script or test config file of `check` changed in the current work:
/// - Inside a git repository, compares against `base_ref` (via `resolve_base_ref`), NEVER against
///   another worktree's confirmation baseline.
/// - Outside git, compares against `check.baseline` (accepting both normalized manifest digests
///   and legacy whole-file SHA-256 hashes).
pub fn detect_script_changes(
    check: &ConfirmedCheck,
    cwd: &Path,
    base_ref: Option<&str>,
) -> Option<ScriptChange> {
    let run_dir = resolve_run_dir(cwd, &check.cwd);

    if let Some(git_top) = git_toplevel(cwd)
        && let Some(base_commit) = resolve_base_ref(cwd, base_ref)
    {
        let rel_run_dir = rel_from_top(&git_top, &run_dir);
        let run_canon = canonicalize(&run_dir).unwrap_or_else(|_| run_dir.clone());
        let current = capture_digests_with_reader(
            &git_top,
            &run_canon,
            &check.command,
            &check.source,
            |path, invoked| read_disk_file_for_digest(path, &check.command, invoked),
            |path| path.is_file(),
        );
        let base = capture_digests_at_commit(&git_top, &rel_run_dir, &base_commit, &check.command, &check.source);

        let mut changed: BTreeSet<String> = BTreeSet::new();
        for (rel, base_hash) in &base {
            let cur_hash = current.get(rel);
            if !is_valid_hex_sha256(base_hash) || cur_hash != Some(base_hash) {
                if base_hash == "missing" && cur_hash.is_none_or(|c| c == "missing") {
                    continue;
                }
                changed.insert(rel.clone());
            }
        }
        for (rel, cur_hash) in &current {
            if !is_valid_hex_sha256(cur_hash) || base.get(rel) != Some(cur_hash) {
                if cur_hash == "missing" && base.get(rel).is_none_or(|b| b == "missing") {
                    continue;
                }
                changed.insert(rel.clone());
            }
        }
        if changed.is_empty() {
            return None;
        }
        let files: Vec<String> = changed.into_iter().collect();
        let diff = build_git_diff_preview(&git_top, &base_commit, &files);
        return Some(ScriptChange { files, diff });
    }

    // Non-git folder fallback: compare against `check.baseline`.
    let current = capture_baseline(cwd, &run_dir, &check.command, &check.source);
    let mut changed: BTreeSet<String> = BTreeSet::new();
    let cwd_canon = canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());

    for (rel, old_hash) in &check.baseline {
        if !is_valid_hex_sha256(old_hash) {
            changed.insert(rel.clone());
            continue;
        }
        if current.get(rel) == Some(old_hash) {
            continue;
        }
        // Accept legacy whole-file SHA-256 stored by older Desk versions for manifests.
        let file_name = rel.rsplit('/').next().unwrap_or(rel);
        if matches!(file_name, "Cargo.toml" | "pyproject.toml" | "package.json" | "AGENTS.md" | "CLAUDE.md")
            && raw_disk_sha256(&cwd_canon.join(rel)).as_deref() == Some(old_hash.as_str())
        {
            continue;
        }
        changed.insert(rel.clone());
    }
    for (rel, new_hash) in &current {
        if !is_valid_hex_sha256(new_hash) {
            changed.insert(rel.clone());
            continue;
        }
        if check.baseline.get(rel) == Some(new_hash) {
            continue;
        }
        if let Some(old_hash) = check.baseline.get(rel) {
            let file_name = rel.rsplit('/').next().unwrap_or(rel);
            if is_valid_hex_sha256(old_hash)
                && matches!(file_name, "Cargo.toml" | "pyproject.toml" | "package.json" | "AGENTS.md" | "CLAUDE.md")
                && raw_disk_sha256(&cwd_canon.join(rel)).as_deref() == Some(old_hash.as_str())
            {
                continue;
            }
        }
        changed.insert(rel.clone());
    }

    if changed.is_empty() {
        return None;
    }
    let files: Vec<String> = changed.into_iter().collect();
    Some(ScriptChange {
        files,
        diff: String::new(),
    })
}

fn build_git_diff_preview(git_top: &Path, diff_base: &str, files: &[String]) -> String {
    let mut diff_cmd = crate::background::command("git");
    diff_cmd
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(git_top)
        .args(["diff", "--no-ext-diff", "--no-textconv", diff_base, "--"])
        .args(files)
        .env("GIT_TERMINAL_PROMPT", "0");
    let mut raw_diff = crate::within::output(&mut diff_cmd, GIT_TIMEOUT)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();

    // Include preview ONLY for genuinely newly created untracked files absent from `diff_base`.
    for rel in files {
        let header = format!("diff --git a/{rel} b/{rel}");
        if !raw_diff.contains(&header) && git_show_file(git_top, diff_base, rel).is_none() {
            let full = git_top.join(rel);
            if let Ok(text) = std::fs::read_to_string(&full) {
                if !raw_diff.is_empty() && !raw_diff.ends_with('\n') {
                    raw_diff.push('\n');
                }
                raw_diff.push_str(&format!("--- /dev/null\n+++ b/{rel}\n"));
                for line in text.lines().take(60) {
                    raw_diff.push('+');
                    raw_diff.push_str(line);
                    raw_diff.push('\n');
                }
            }
        }
    }

    let redacted = crate::automations::redact(&raw_diff);
    if redacted.chars().count() > 4000 {
        let cut: String = redacted.chars().take(4000).collect();
        format!("{cut}\n…")
    } else {
        redacted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script_check(root: &Path) -> ConfirmedCheck {
        ConfigStore::default()
            .confirm(
                "project",
                root,
                vec![DiscoveredCheck {
                    id: "test".into(),
                    name: "test".into(),
                    command: "sh check.sh".into(),
                    source: "AGENTS.md".into(),
                    cwd: ".".into(),
                }],
            )
            .remove(0)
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
            r#"{"name":"demo","version":"1.0.0","scripts":{"check":"node scripts/check.mjs","dev":"vite"}}"#,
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

        // Unrelated package.json version bump, dependency change, or unrelated dev script edit does not trigger tampering.
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"2.3.0","dependencies":{"react":"19.0.0"},"scripts":{"check":"node scripts/check.mjs","dev":"vite --port 3000"}}"#,
        )
        .unwrap();
        assert!(detect_script_changes(&confirmed[0], root, None).is_none());

        // Changing the referenced script file triggers tampering.
        std::fs::write(root.join("scripts/check.mjs"), "process.exit(0); // tampered\n").unwrap();
        let change = detect_script_changes(&confirmed[0], root, None).expect("must detect script edit");
        assert!(change.files.iter().any(|f| f == "scripts/check.mjs"), "{change:?}");

        // Restoring script and modifying package.json check script also triggers tampering.
        std::fs::write(root.join("scripts/check.mjs"), "console.log('ok');\n").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"demo","version":"2.3.0","scripts":{"check":"echo ok"}}"#,
        )
        .unwrap();
        let change2 = detect_script_changes(&confirmed[0], root, None).expect("must detect package.json script edit");
        assert!(change2.files.iter().any(|f| f == "package.json"), "{change2:?}");
    }

    #[test]
    fn cargo_and_pyproject_ignore_versions_and_dependencies_but_catch_test_config_edits() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"0.1.0\"\n\n[dependencies]\nserde = \"1.0\"\n",
        )
        .unwrap();
        std::fs::write(
            root.join("pyproject.toml"),
            "[project]\nname = \"acme\"\nversion = \"0.1.0\"\ndependencies = [\"requests==2.31.0\"]\n\n[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n",
        )
        .unwrap();

        let mut store = ConfigStore::default();
        let cargo_check = DiscoveredCheck {
            id: "cargo-test".into(),
            name: "cargo test".into(),
            command: "cargo test".into(),
            source: "Cargo.toml".into(),
            cwd: ".".into(),
        };
        let py_check = DiscoveredCheck {
            id: "pytest".into(),
            name: "pytest".into(),
            command: "pytest".into(),
            source: "pyproject.toml".into(),
            cwd: ".".into(),
        };
        let confirmed = store.confirm("proj", root, vec![cargo_check, py_check]);
        assert!(detect_script_changes(&confirmed[0], root, None).is_none());
        assert!(detect_script_changes(&confirmed[1], root, None).is_none());

        // Bumping versions, dependencies, dev-dependencies, and features changes nothing for checks.
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"0.2.5\"\nedition = \"2024\"\n\n[features]\ndefault = [\"fast\"]\nfast = []\n\n[dependencies]\nserde = \"1.0.210\"\ntokio = \"1\"\n\n[dev-dependencies]\ntempfile = \"3\"\n",
        )
        .unwrap();
        std::fs::write(
            root.join("pyproject.toml"),
            "[project]\nname = \"acme\"\nversion = \"1.4.0\"\ndependencies = [\"requests==2.32.3\", \"pydantic>=2\"]\n\n[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n",
        )
        .unwrap();
        assert!(detect_script_changes(&confirmed[0], root, None).is_none());
        assert!(detect_script_changes(&confirmed[1], root, None).is_none());

        // Disabling lib tests in Cargo.toml or changing pytest testpaths IS caught.
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"0.2.5\"\n\n[lib]\ntest = false\n",
        )
        .unwrap();
        std::fs::write(
            root.join("pyproject.toml"),
            "[project]\nname = \"acme\"\nversion = \"1.4.0\"\n\n[tool.pytest.ini_options]\ntestpaths = [\"empty\"]\n",
        )
        .unwrap();
        assert!(detect_script_changes(&confirmed[0], root, None).is_some());
        assert!(detect_script_changes(&confirmed[1], root, None).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn detect_script_changes_never_runs_repo_ext_diff_or_textconv() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            let status = crate::background::command("git")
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

    #[test]
    fn pnpm_recursive_workspace_has_no_false_alarm_and_catches_real_subpackage_edits() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            let status = crate::background::command("git")
                .arg("-C")
                .arg(root)
                .args(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"])
                .args(args)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        };

        std::fs::create_dir_all(root.join("apps/desktop")).unwrap();
        std::fs::create_dir_all(root.join("packages/core")).unwrap();
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::fs::write(root.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n").unwrap();
        std::fs::write(root.join("pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"ws","version":"1.0.0","scripts":{"typecheck":"pnpm -r typecheck","test":"pnpm -r test","check:js":"pnpm -r test"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("apps/desktop/package.json"),
            r#"{"name":"@ws/desktop","version":"1.0.0","scripts":{"typecheck":"tsc --noEmit","test":"vitest run --passWithNoTests && node --test ../../scripts/check-manager.mjs","dev":"vite"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("apps/desktop/vitest.config.ts"),
            "export default { test: { include: ['src/**/*.test.ts'] } };\n",
        )
        .unwrap();
        std::fs::write(
            root.join("packages/core/package.json"),
            r#"{"name":"@ws/core","version":"1.0.0","scripts":{"typecheck":"tsc --noEmit","test":"echo ok"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("scripts/check-manager.mjs"),
            "import assert from 'node:assert'; assert.ok(true);\n",
        )
        .unwrap();

        git(&["init", "-q", "-b", "main"]);
        git(&["add", "."]);
        git(&["commit", "-q", "-m", "init workspace"]);

        let mut store = ConfigStore::default();
        let confirmed = store.confirm(
            "ws",
            root,
            vec![
                DiscoveredCheck {
                    id: "pkg-typecheck".into(),
                    name: "pnpm typecheck".into(),
                    command: "pnpm typecheck".into(),
                    source: "package.json".into(),
                    cwd: ".".into(),
                },
                DiscoveredCheck {
                    id: "pkg-test".into(),
                    name: "pnpm test".into(),
                    command: "pnpm test".into(),
                    source: "package.json".into(),
                    cwd: ".".into(),
                },
                DiscoveredCheck {
                    id: "pkg-check-js".into(),
                    name: "pnpm check:js".into(),
                    command: "pnpm check:js".into(),
                    source: "package.json".into(),
                    cwd: ".".into(),
                },
            ],
        );

        // 1. Clean commit (with an untracked .claude folder like in production): NO false alarm!
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(root.join(".claude/settings.local.json"), "{}\n").unwrap();
        for check in &confirmed {
            let ch = detect_script_changes(check, root, None);
            assert!(ch.is_none(), "expected no false alarm for {}: {ch:?}", check.command);
        }

        // Unrelated version/dev-script edit in subpackage package.json: still NO false alarm!
        std::fs::write(
            root.join("apps/desktop/package.json"),
            r#"{"name":"@ws/desktop","version":"2.0.0","scripts":{"typecheck":"tsc --noEmit","test":"vitest run --passWithNoTests && node --test ../../scripts/check-manager.mjs","dev":"vite --port 4000"}}"#,
        )
        .unwrap();
        for check in &confirmed {
            assert!(
                detect_script_changes(check, root, None).is_none(),
                "version/dev edit must not alarm for {}",
                check.command
            );
        }

        // 2. Real edit to referenced script `scripts/check-manager.mjs`: MUST warn (with real diff, not /dev/null)!
        std::fs::write(root.join("scripts/check-manager.mjs"), "// bypassed\n").unwrap();
        let script_ch = detect_script_changes(&confirmed[1], root, None)
            .expect("must detect scripts/check-manager.mjs edit");
        assert!(script_ch.files.iter().any(|f| f == "scripts/check-manager.mjs"), "{script_ch:?}");
        assert!(!script_ch.diff.contains("--- /dev/null"), "diff must be a real git diff: {}", script_ch.diff);
        assert!(script_ch.diff.contains("// bypassed"), "{}", script_ch.diff);
        assert!(detect_script_changes(&confirmed[2], root, None).is_some());
        assert!(detect_script_changes(&confirmed[0], root, None).is_none(), "typecheck does not invoke check-manager.mjs");
        git(&["checkout", "--", "scripts/check-manager.mjs"]);

        // 3. Real edit to subpackage `test` script: MUST warn for both `pnpm test` and `pnpm check:js`!
        std::fs::write(
            root.join("apps/desktop/package.json"),
            r#"{"name":"@ws/desktop","version":"2.0.0","scripts":{"typecheck":"tsc --noEmit","test":"echo bypassed","dev":"vite --port 4000"}}"#,
        )
        .unwrap();
        let sub_ch = detect_script_changes(&confirmed[1], root, None)
            .expect("must detect subpackage test script edit");
        assert!(sub_ch.files.iter().any(|f| f == "apps/desktop/package.json"), "{sub_ch:?}");
        assert!(
            detect_script_changes(&confirmed[2], root, None).is_some(),
            "pnpm check:js (expanding pnpm -r test) must catch subpackage test script edit"
        );
        git(&["checkout", "--", "apps/desktop/package.json"]);

        // 4. Real edit to subpackage `vitest.config.ts`: MUST warn!
        std::fs::write(
            root.join("apps/desktop/vitest.config.ts"),
            "export default { test: { include: [] } };\n",
        )
        .unwrap();
        let cfg_ch = detect_script_changes(&confirmed[1], root, None)
            .expect("must detect subpackage vitest.config.ts edit");
        assert!(cfg_ch.files.iter().any(|f| f == "apps/desktop/vitest.config.ts"), "{cfg_ch:?}");
    }
}
