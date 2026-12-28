//! Project tool discovery and targeted check planning.
//!
//! Reads project files only; never executes, installs, or writes anything inside the project.
//! Recognizes:
//! - Vitest (`vitest related --run`)
//! - Jest (`jest --findRelatedTests`)
//! - TypeScript (`tsc --noEmit --incremental --tsBuildInfoFile <outside project>`)
//! - ESLint (only on changed files, without `--cache`)
//! - pytest (only changed and corresponding test files, with cache disabled + no bytecode)
//! - Go (`go test` of changed packages)
//! - Monorepos (pnpm / npm / yarn workspaces — only affected packages and dependents)
//! - Rust: never compiled; explicitly reported in `skipped`

use super::cache::CacheStore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedStep {
    pub id: String,
    pub tool: String,
    pub package: String,
    #[serde(skip)]
    pub program: PathBuf,
    #[serde(skip)]
    pub args: Vec<String>,
    #[serde(skip)]
    pub cwd: PathBuf,
    #[serde(skip)]
    pub env: Vec<(String, String)>,
    pub command: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedItem {
    pub what: String,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct CheckPlan {
    pub steps: Vec<PlannedStep>,
    pub skipped: Vec<SkippedItem>,
    pub config_files: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DiscoverOptions {
    pub max_workers: u32,
    /// Optional PATH override (used by tests to inject fake `pytest`/`go` binaries).
    pub search_path: Option<OsString>,
}

impl Default for DiscoverOptions {
    fn default() -> Self {
        Self {
            max_workers: 2,
            search_path: None,
        }
    }
}

#[derive(Debug, Clone)]
struct JsPackage {
    name: String,
    /// `"."` for repo root, or POSIX relative path like `"apps/web"`.
    dir: String,
    workspace_deps: Vec<String>,
    has_vitest: bool,
    has_jest: bool,
    has_tsc: bool,
    tsc_is_composite: bool,
    has_eslint: bool,
    eslint_in_pkg: bool,
}

const VITEST_CONFIGS: &[&str] = &[
    "vitest.config.ts",
    "vitest.config.mts",
    "vitest.config.cts",
    "vitest.config.js",
    "vitest.config.mjs",
    "vitest.config.cjs",
];

const JEST_CONFIGS: &[&str] = &[
    "jest.config.ts",
    "jest.config.mts",
    "jest.config.cts",
    "jest.config.js",
    "jest.config.mjs",
    "jest.config.cjs",
    "jest.config.json",
];

const ESLINT_CONFIGS: &[&str] = &[
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    "eslint.config.mts",
    "eslint.config.cts",
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
];

const ROOT_LOCKFILES: &[&str] = &[
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package-lock.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];

/// Builds a targeted verification plan for `changed_files` inside `root`.
pub fn plan_checks(
    root: &Path,
    repo_key: &str,
    changed_files: &[String],
    cache: &CacheStore,
    opts: &DiscoverOptions,
) -> CheckPlan {
    let mut steps = Vec::new();
    let mut skipped = Vec::new();
    let mut config_files = BTreeSet::new();

    if changed_files.is_empty() {
        return CheckPlan {
            steps,
            skipped,
            config_files: Vec::new(),
        };
    }

    let max_workers = opts.max_workers.max(1);
    let search_path = opts
        .search_path
        .clone()
        .or_else(|| std::env::var_os("PATH"));

    // 1. Rust: detect & report without ever compiling.
    let rust_crates = detect_rust_changes(root, changed_files);
    for (crate_dir, modules) in &rust_crates {
        let what = if modules.is_empty() {
            format!("rust:{crate_dir}")
        } else {
            format!("rust:{crate_dir} ({})", modules.join(", "))
        };
        skipped.push(SkippedItem {
            what,
            reason: "Rust is not compiled locally by check_changed; run cargo tests via Manager or CI."
                .into(),
        });
    }

    // 2. JS / TS / Monorepo (pnpm / npm / yarn) — TypeScript, ESLint, Vitest, Jest.
    let packages = discover_js_packages(root);
    collect_js_config_files(root, &packages, &mut config_files);
    plan_js_checks(
        root,
        repo_key,
        changed_files,
        &packages,
        &rust_crates,
        cache,
        max_workers,
        &mut steps,
        &mut skipped,
    );

    // 3. Python / pytest (only changed & corresponding test files).
    collect_python_config_files(root, &mut config_files);
    plan_python_checks(
        root,
        changed_files,
        search_path.as_deref(),
        &mut steps,
        &mut skipped,
    );

    // 4. Go (`go test` of changed packages).
    plan_go_checks(
        root,
        changed_files,
        search_path.as_deref(),
        &mut config_files,
        &mut steps,
        &mut skipped,
    );

    // 5. Nothing recognized -> explain clearly what is missing instead of guessing.
    if steps.is_empty() && skipped.is_empty() {
        skipped.push(explain_nothing_recognized(root, changed_files));
    }

    CheckPlan {
        steps,
        skipped,
        config_files: config_files.into_iter().collect(),
    }
}

fn explain_nothing_recognized(root: &Path, changed_files: &[String]) -> SkippedItem {
    if root.join("package.json").is_file() && !root.join("node_modules").is_dir() {
        return SkippedItem {
            what: "project".into(),
            reason: "package.json found, but node_modules is missing; install dependencies locally before running checks."
                .into(),
        };
    }
    let mut exts = BTreeSet::new();
    for file in changed_files {
        if let Some(ext) = Path::new(file).extension().and_then(|e| e.to_str()) {
            exts.insert(format!(".{ext}"));
        }
    }
    let ext_note = if exts.is_empty() {
        String::new()
    } else {
        format!(
            " ({})",
            exts.into_iter().take(6).collect::<Vec<_>>().join(", ")
        )
    };
    SkippedItem {
        what: "project".into(),
        reason: format!(
            "No recognized check tools configured or installed for the changed files{ext_note}. Supported: Vitest, Jest, TypeScript (tsc), ESLint, pytest, Go (Rust is reported without compiling)."
        ),
    }
}

// ── Rust detection (never compiles) ─────────────────────────────────────────

fn detect_rust_changes(root: &Path, changed_files: &[String]) -> BTreeMap<String, Vec<String>> {
    let mut by_crate: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for file in changed_files {
        if file.ends_with(".md") || file.contains("/target/") || file.starts_with("target/") {
            continue;
        }
        let is_rust_file = file.ends_with(".rs")
            || file.ends_with("/Cargo.toml")
            || file == "Cargo.toml"
            || file.ends_with("/Cargo.lock")
            || file == "Cargo.lock"
            || file.ends_with("/build.rs")
            || file == "build.rs";
        if !is_rust_file {
            continue;
        }
        let Some(crate_rel) = find_enclosing_cargo_crate(root, file) else {
            continue;
        };
        let rel_in_crate = if crate_rel == "." {
            file.as_str()
        } else {
            file.strip_prefix(&format!("{crate_rel}/")).unwrap_or(file)
        };
        let module = if let Some(sub) = rel_in_crate.strip_prefix("src/") {
            if let Some((first, _)) = sub.split_once('/') {
                first.to_string()
            } else {
                sub.trim_end_matches(".rs").to_string()
            }
        } else if let Some(sub) = rel_in_crate.strip_prefix("tests/") {
            format!("tests/{}", sub.trim_end_matches(".rs"))
        } else {
            rel_in_crate
                .split('/')
                .next()
                .unwrap_or(rel_in_crate)
                .to_string()
        };
        by_crate.entry(crate_rel).or_default().insert(module);
    }
    by_crate
        .into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect()
}

fn find_enclosing_cargo_crate(root: &Path, rel_file: &str) -> Option<String> {
    let full = root.join(rel_file);
    let mut cur = if full.is_dir() {
        Some(full.as_path())
    } else {
        full.parent()
    };
    while let Some(dir) = cur {
        if dir.join("Cargo.toml").is_file() {
            let rel = dir
                .strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            return Some(if rel.is_empty() { ".".into() } else { rel });
        }
        if dir == root {
            break;
        }
        cur = dir.parent();
    }
    None
}

// ── JS / TS / Monorepo workspace discovery ──────────────────────────────────

fn discover_js_packages(root: &Path) -> Vec<JsPackage> {
    let root_manifest = read_json(&root.join("package.json"));
    let root_has_eslint = has_eslint_marker(root, root_manifest.as_ref());
    let root_has_typescript = manifest_has_dep(root_manifest.as_ref(), "typescript");

    let mut pkg_dirs = BTreeSet::new();
    let workspace_patterns = read_workspace_patterns(root, root_manifest.as_ref());
    if !workspace_patterns.is_empty() {
        for dir in expand_workspace_patterns(root, &workspace_patterns) {
            pkg_dirs.insert(dir);
        }
    }
    if root_manifest.is_some() || root.join("tsconfig.json").is_file() {
        pkg_dirs.insert(".".to_string());
    }

    let has_subpackages = pkg_dirs.iter().any(|d| d != ".");
    let mut raw: Vec<(JsPackage, Vec<String>)> = Vec::new();
    for dir in pkg_dirs {
        let abs_dir = if dir == "." {
            root.to_path_buf()
        } else {
            root.join(&dir)
        };
        let manifest = read_json(&abs_dir.join("package.json"));
        let name = manifest
            .as_ref()
            .and_then(|v| v.get("name"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| dir.clone());

        let all_deps = collect_manifest_deps(manifest.as_ref());
        let has_vitest = has_any_file(&abs_dir, VITEST_CONFIGS)
            || manifest_has_dep(manifest.as_ref(), "vitest")
            || manifest_script_mentions(manifest.as_ref(), "vitest");
        let has_jest = has_any_file(&abs_dir, JEST_CONFIGS)
            || manifest_has_dep(manifest.as_ref(), "jest")
            || manifest.as_ref().and_then(|v| v.get("jest")).is_some()
            || manifest_script_mentions(manifest.as_ref(), "jest");

        let tsconfig_path = abs_dir.join("tsconfig.json");
        let (has_tsc, tsc_is_composite) = if tsconfig_path.is_file() {
            let text = fs::read_to_string(&tsconfig_path).unwrap_or_default();
            let is_solution_only = dir == "."
                && has_subpackages
                && text.contains("\"references\"")
                && text.contains("\"files\"")
                && text.replace(' ', "").contains("\"files\":[]");
            let is_composite = text.contains("\"composite\"") && text.contains("true");
            let declared = manifest_has_dep(manifest.as_ref(), "typescript")
                || root_has_typescript
                || resolve_node_bin(&abs_dir, root, "tsc").is_some();
            (!is_solution_only && declared, is_composite)
        } else {
            (false, false)
        };

        let eslint_in_pkg = has_eslint_marker(&abs_dir, manifest.as_ref());
        let has_eslint = eslint_in_pkg || root_has_eslint;

        raw.push((
            JsPackage {
                name,
                dir,
                workspace_deps: Vec::new(),
                has_vitest,
                has_jest,
                has_tsc,
                tsc_is_composite,
                has_eslint,
                eslint_in_pkg,
            },
            all_deps,
        ));
    }

    let known_names: HashSet<String> = raw.iter().map(|(p, _)| p.name.clone()).collect();
    raw.into_iter()
        .map(|(mut pkg, deps)| {
            pkg.workspace_deps = deps
                .into_iter()
                .filter(|d| d != &pkg.name && known_names.contains(d))
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            pkg
        })
        .collect()
}

fn read_json(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn has_any_file(dir: &Path, names: &[&str]) -> bool {
    names.iter().any(|n| dir.join(n).is_file())
}

fn manifest_has_dep(manifest: Option<&Value>, dep: &str) -> bool {
    let Some(val) = manifest else { return false };
    ["dependencies", "devDependencies", "peerDependencies"]
        .iter()
        .any(|sec| {
            val.get(*sec)
                .and_then(Value::as_object)
                .is_some_and(|m| m.contains_key(dep))
        })
}

fn manifest_script_mentions(manifest: Option<&Value>, needle: &str) -> bool {
    let Some(scripts) = manifest.and_then(|v| v.get("scripts")).and_then(Value::as_object) else {
        return false;
    };
    scripts
        .values()
        .filter_map(Value::as_str)
        .any(|s| s.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_').any(|w| w == needle))
}

fn has_eslint_marker(dir: &Path, manifest: Option<&Value>) -> bool {
    has_any_file(dir, ESLINT_CONFIGS)
        || manifest_has_dep(manifest, "eslint")
        || manifest.and_then(|v| v.get("eslintConfig")).is_some()
}

fn collect_manifest_deps(manifest: Option<&Value>) -> Vec<String> {
    let Some(val) = manifest else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for sec in ["dependencies", "devDependencies", "peerDependencies"] {
        if let Some(obj) = val.get(sec).and_then(Value::as_object) {
            out.extend(obj.keys().cloned());
        }
    }
    out
}

fn read_workspace_patterns(root: &Path, root_manifest: Option<&Value>) -> Vec<String> {
    let mut patterns = Vec::new();
    let pnpm_ws = root.join("pnpm-workspace.yaml");
    if let Ok(text) = fs::read_to_string(&pnpm_ws) {
        let mut in_packages = false;
        for raw_line in text.lines() {
            let line = raw_line.split('#').next().unwrap_or("");
            if line.trim_start().starts_with("packages:") && !line.starts_with(' ') && !line.starts_with('\t') {
                in_packages = true;
                continue;
            }
            if in_packages && !line.trim().is_empty() && !line.starts_with(' ') && !line.starts_with('\t') {
                in_packages = false;
                continue;
            }
            if in_packages {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix('-') {
                    let pat = rest.trim().trim_matches(|c| c == '"' || c == '\'').trim();
                    if !pat.is_empty() {
                        patterns.push(pat.to_string());
                    }
                }
            }
        }
    }
    if patterns.is_empty()
        && let Some(ws) = root_manifest.and_then(|v| v.get("workspaces"))
    {
        let arr = ws
            .as_array()
            .or_else(|| ws.get("packages").and_then(Value::as_array));
        if let Some(items) = arr {
            for item in items.iter().filter_map(Value::as_str) {
                let pat = item.trim();
                if !pat.is_empty() {
                    patterns.push(pat.to_string());
                }
            }
        }
    }
    patterns
}

fn expand_workspace_patterns(root: &Path, patterns: &[String]) -> Vec<String> {
    let mut includes = Vec::new();
    let mut excludes = Vec::new();
    for p in patterns {
        let norm = p.trim().trim_start_matches("./").trim_end_matches('/');
        if let Some(ex) = norm.strip_prefix('!') {
            if let Ok(pat) = glob::Pattern::new(ex.trim_start_matches("./")) {
                excludes.push(pat);
            }
        } else if !norm.is_empty() {
            includes.push(norm.to_string());
        }
    }

    let mut found = BTreeSet::new();
    for pat in includes {
        if !pat.contains('*') && !pat.contains('?') {
            if root.join(&pat).join("package.json").is_file() {
                found.insert(pat);
            }
            continue;
        }
        if let Some(prefix) = pat.strip_suffix("/*")
            && !prefix.contains('*')
        {
            let base = root.join(prefix);
            if let Ok(rd) = fs::read_dir(&base) {
                for entry in rd.flatten() {
                    if !entry.file_type().is_ok_and(|t| t.is_dir()) {
                        continue;
                    }
                    let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    if skip_walk_dir(&name) {
                        continue;
                    }
                    let rel = if prefix.is_empty() {
                        name
                    } else {
                        format!("{prefix}/{name}")
                    };
                    if root.join(&rel).join("package.json").is_file() {
                        found.insert(rel);
                    }
                }
            }
            continue;
        }
        if let Ok(matcher) = glob::Pattern::new(&pat) {
            walk_for_packages(root, root, 0, &matcher, &mut found);
        }
    }

    found
        .into_iter()
        .filter(|rel| !excludes.iter().any(|ex| ex.matches(rel)))
        .collect()
}

fn skip_walk_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__" | "venv"
        )
}

fn walk_for_packages(
    root: &Path,
    dir: &Path,
    depth: usize,
    matcher: &glob::Pattern,
    out: &mut BTreeSet<String>,
) {
    if depth > 4 || out.len() >= 256 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if skip_walk_dir(&name) {
            continue;
        }
        let path = entry.path();
        if let Ok(rel_p) = path.strip_prefix(root) {
            let rel = rel_p.to_string_lossy().replace('\\', "/");
            if matcher.matches(&rel) && path.join("package.json").is_file() {
                out.insert(rel);
            }
        }
        walk_for_packages(root, &path, depth + 1, matcher, out);
    }
}

/// Resolves a locally installed binary in `node_modules/.bin` walking up from `pkg_dir` to `root`.
/// Never downloads or installs anything.
fn resolve_node_bin(pkg_dir: &Path, root: &Path, bin_name: &str) -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(windows) {
        &[".cmd", ".exe", ""]
    } else {
        &[""]
    };
    let mut cur = Some(pkg_dir);
    while let Some(dir) = cur {
        let bin_dir = dir.join("node_modules").join(".bin");
        for suffix in candidates {
            let p = bin_dir.join(format!("{bin_name}{suffix}"));
            if is_executable_file(&p) {
                return Some(p);
            }
        }
        if dir == root {
            break;
        }
        cur = dir.parent();
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_on_path(bin_name: &str, search_path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let search = search_path?;
    let suffixes: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    for dir in std::env::split_paths(search) {
        for suffix in suffixes {
            let p = dir.join(format!("{bin_name}{suffix}"));
            if is_executable_file(&p) {
                return Some(p);
            }
        }
    }
    None
}

fn transitive_dependents(packages: &[JsPackage], start_name: &str) -> Vec<String> {
    let mut reverse: HashMap<&str, Vec<&str>> = HashMap::new();
    for pkg in packages {
        for dep in &pkg.workspace_deps {
            reverse.entry(dep.as_str()).or_default().push(pkg.name.as_str());
        }
    }
    let mut seen = BTreeSet::new();
    let mut queue = VecDeque::new();
    seen.insert(start_name.to_string());
    queue.push_back(start_name);
    while let Some(cur) = queue.pop_front() {
        if let Some(deps) = reverse.get(cur) {
            for &dep in deps {
                if seen.insert(dep.to_string()) {
                    queue.push_back(dep);
                }
            }
        }
    }
    seen.into_iter().collect()
}

fn topological_order(packages: &[JsPackage]) -> Vec<&JsPackage> {
    let by_name: HashMap<&str, &JsPackage> = packages.iter().map(|p| (p.name.as_str(), p)).collect();
    let mut visited = HashSet::new();
    let mut ordered = Vec::new();
    fn visit<'a>(
        pkg: &'a JsPackage,
        by_name: &HashMap<&str, &'a JsPackage>,
        visited: &mut HashSet<String>,
        ordered: &mut Vec<&'a JsPackage>,
    ) {
        if !visited.insert(pkg.name.clone()) {
            return;
        }
        for dep in &pkg.workspace_deps {
            if let Some(&dep_pkg) = by_name.get(dep.as_str()) {
                visit(dep_pkg, by_name, visited, ordered);
            }
        }
        ordered.push(pkg);
    }
    for pkg in packages {
        visit(pkg, &by_name, &mut visited, &mut ordered);
    }
    ordered
}

fn is_typed_file(rel: &str) -> bool {
    [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts"]
        .iter()
        .any(|ext| rel.ends_with(ext))
}

fn is_js_code_file(rel: &str) -> bool {
    [
        ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".css",
        ".json", ".tpl.html",
    ]
    .iter()
    .any(|ext| rel.ends_with(ext))
}

fn is_lintable_file(rel: &str) -> bool {
    [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"]
        .iter()
        .any(|ext| rel.ends_with(ext))
}

fn is_tsconfig_file(name: &str) -> bool {
    name.starts_with("tsconfig") && name.ends_with(".json")
}

fn is_inside_rust_crate(file: &str, rust_crates: &BTreeMap<String, Vec<String>>) -> bool {
    rust_crates.keys().any(|c| {
        c != "." && (file == c || file.starts_with(&format!("{c}/")))
    })
}

fn collect_js_config_files(
    root: &Path,
    packages: &[JsPackage],
    out: &mut BTreeSet<String>,
) {
    for lock in ROOT_LOCKFILES {
        if root.join(lock).is_file() {
            out.insert((*lock).to_string());
        }
    }
    for pkg in packages {
        let abs = if pkg.dir == "." {
            root.to_path_buf()
        } else {
            root.join(&pkg.dir)
        };
        let Ok(rd) = fs::read_dir(&abs) else { continue };
        for entry in rd.flatten() {
            if !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            let is_cfg = name == "package.json"
                || is_tsconfig_file(&name)
                || VITEST_CONFIGS.contains(&name.as_str())
                || JEST_CONFIGS.contains(&name.as_str())
                || ESLINT_CONFIGS.contains(&name.as_str());
            if is_cfg {
                let rel = if pkg.dir == "." {
                    name
                } else {
                    format!("{}/{name}", pkg.dir)
                };
                out.insert(rel);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn plan_js_checks(
    root: &Path,
    repo_key: &str,
    changed_files: &[String],
    packages: &[JsPackage],
    rust_crates: &BTreeMap<String, Vec<String>>,
    cache: &CacheStore,
    max_workers: u32,
    steps: &mut Vec<PlannedStep>,
    skipped: &mut Vec<SkippedItem>,
) {
    if packages.is_empty() {
        return;
    }

    // Longest subpackage directory matches first; root "." matches last.
    let mut by_dir: Vec<&JsPackage> = packages.iter().collect();
    by_dir.sort_by(|a, b| {
        let len_a = if a.dir == "." { 0 } else { a.dir.len() };
        let len_b = if b.dir == "." { 0 } else { b.dir.len() };
        len_b.cmp(&len_a).then_with(|| a.dir.cmp(&b.dir))
    });

    let pkg_of = |file: &str| -> Option<(&JsPackage, String)> {
        if is_inside_rust_crate(file, rust_crates) {
            return None;
        }
        for pkg in &by_dir {
            if pkg.dir == "." {
                return Some((*pkg, file.to_string()));
            }
            if let Some(rel) = file.strip_prefix(&format!("{}/", pkg.dir)) {
                return Some((*pkg, rel.to_string()));
            }
        }
        None
    };

    let mut tsc_pkgs: BTreeSet<String> = BTreeSet::new();
    let mut vitest_files: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut jest_files: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut eslint_files: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut test_config_only: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for file in changed_files {
        // Root workspace lockfile / tsconfig changes expand typecheck to all TS packages.
        if ROOT_LOCKFILES.contains(&file.as_str()) || is_tsconfig_file(file) {
            for pkg in packages {
                if pkg.has_tsc {
                    tsc_pkgs.insert(pkg.name.clone());
                }
            }
            continue;
        }
        if file == "package.json" {
            for pkg in packages {
                if pkg.has_tsc {
                    tsc_pkgs.insert(pkg.name.clone());
                }
            }
            continue;
        }

        let Some((pkg, rel)) = pkg_of(file) else {
            continue;
        };

        let file_name = Path::new(&rel)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&rel);

        if rel == "package.json" || is_tsconfig_file(file_name) {
            for dep_name in transitive_dependents(packages, &pkg.name) {
                tsc_pkgs.insert(dep_name);
            }
            continue;
        }

        if VITEST_CONFIGS.contains(&file_name) || JEST_CONFIGS.contains(&file_name) {
            test_config_only
                .entry(pkg.dir.clone())
                .or_default()
                .push(file.clone());
            if is_typed_file(&rel) {
                for dep_name in transitive_dependents(packages, &pkg.name) {
                    tsc_pkgs.insert(dep_name);
                }
            }
            continue;
        }

        if is_typed_file(&rel) {
            for dep_name in transitive_dependents(packages, &pkg.name) {
                tsc_pkgs.insert(dep_name);
            }
        }

        let exists = root.join(file).is_file();
        if exists && is_js_code_file(&rel) {
            if pkg.has_vitest {
                vitest_files
                    .entry(pkg.name.clone())
                    .or_default()
                    .insert(rel.clone());
            }
            if pkg.has_jest {
                jest_files
                    .entry(pkg.name.clone())
                    .or_default()
                    .insert(rel.clone());
            }
        }
        if exists && pkg.has_eslint && is_lintable_file(&rel) {
            eslint_files
                .entry(pkg.name.clone())
                .or_default()
                .insert(rel);
        }
    }

    let ordered = topological_order(packages);

    // Emit TypeScript checks (incremental, tsBuildInfoFile outside the project).
    for pkg in &ordered {
        if !tsc_pkgs.contains(&pkg.name) || !pkg.has_tsc {
            continue;
        }
        let abs_dir = if pkg.dir == "." {
            root.to_path_buf()
        } else {
            root.join(&pkg.dir)
        };
        let Some(tsc_bin) = resolve_node_bin(&abs_dir, root, "tsc") else {
            skipped.push(SkippedItem {
                what: format!("tsc:{}", pkg.dir),
                reason: "TypeScript is configured, but node_modules/.bin/tsc is not installed locally."
                    .into(),
            });
            continue;
        };
        let mut args = vec!["--noEmit".to_string()];
        if !pkg.tsc_is_composite {
            let info_path = cache.tsbuildinfo_path(repo_key, &pkg.dir);
            args.push("--incremental".into());
            args.push("--tsBuildInfoFile".into());
            args.push(info_path.to_string_lossy().into_owned());
        }
        let display = format!("tsc --noEmit ({})", pkg.dir);
        steps.push(PlannedStep {
            id: format!("tsc:{}", pkg.dir),
            tool: "tsc".into(),
            package: pkg.dir.clone(),
            program: tsc_bin,
            args,
            cwd: abs_dir,
            env: Vec::new(),
            command: display,
        });
    }

    // Emit ESLint checks (changed files only, never writing cache into project).
    for pkg in &ordered {
        let Some(files) = eslint_files.get(&pkg.name) else {
            continue;
        };
        if files.is_empty() {
            continue;
        }
        let abs_dir = if pkg.dir == "." {
            root.to_path_buf()
        } else {
            root.join(&pkg.dir)
        };
        let Some(eslint_bin) = resolve_node_bin(&abs_dir, root, "eslint") else {
            skipped.push(SkippedItem {
                what: format!("eslint:{}", pkg.dir),
                reason: "ESLint is configured, but node_modules/.bin/eslint is not installed locally."
                    .into(),
            });
            continue;
        };
        let (cwd, args): (PathBuf, Vec<String>) = if pkg.eslint_in_pkg || pkg.dir == "." {
            (abs_dir, files.iter().cloned().collect())
        } else {
            (
                root.to_path_buf(),
                files
                    .iter()
                    .map(|rel| format!("{}/{rel}", pkg.dir))
                    .collect(),
            )
        };
        let display = format!("eslint ({}, {} file(s))", pkg.dir, args.len());
        steps.push(PlannedStep {
            id: format!("eslint:{}", pkg.dir),
            tool: "eslint".into(),
            package: pkg.dir.clone(),
            program: eslint_bin,
            args,
            cwd,
            env: Vec::new(),
            command: display,
        });
    }

    // Emit Vitest checks (`vitest related --run`).
    for pkg in &ordered {
        let Some(files) = vitest_files.get(&pkg.name) else {
            continue;
        };
        if files.is_empty() {
            continue;
        }
        let abs_dir = if pkg.dir == "." {
            root.to_path_buf()
        } else {
            root.join(&pkg.dir)
        };
        let Some(vitest_bin) = resolve_node_bin(&abs_dir, root, "vitest") else {
            skipped.push(SkippedItem {
                what: format!("vitest:{}", pkg.dir),
                reason: "Vitest is configured, but node_modules/.bin/vitest is not installed locally."
                    .into(),
            });
            continue;
        };
        let mut args = vec![
            "related".to_string(),
            "--run".to_string(),
            "--passWithNoTests".to_string(),
            format!("--maxWorkers={max_workers}"),
        ];
        args.extend(files.iter().cloned());
        let display = format!(
            "vitest related --run ({}, {} file(s), maxWorkers={max_workers})",
            pkg.dir,
            files.len()
        );
        steps.push(PlannedStep {
            id: format!("vitest:{}", pkg.dir),
            tool: "vitest".into(),
            package: pkg.dir.clone(),
            program: vitest_bin,
            args,
            cwd: abs_dir,
            env: vec![(
                crate::heavy::VITEST_MAX_WORKERS.to_string(),
                max_workers.to_string(),
            )],
            command: display,
        });
    }

    // Emit Jest checks (`jest --findRelatedTests` with external cache dir).
    for pkg in &ordered {
        let Some(files) = jest_files.get(&pkg.name) else {
            continue;
        };
        if files.is_empty() {
            continue;
        }
        let abs_dir = if pkg.dir == "." {
            root.to_path_buf()
        } else {
            root.join(&pkg.dir)
        };
        let Some(jest_bin) = resolve_node_bin(&abs_dir, root, "jest") else {
            skipped.push(SkippedItem {
                what: format!("jest:{}", pkg.dir),
                reason: "Jest is configured, but node_modules/.bin/jest is not installed locally."
                    .into(),
            });
            continue;
        };
        let cache_dir = cache.jest_cache_dir(repo_key, &pkg.dir);
        let mut args = vec![
            "--findRelatedTests".to_string(),
            "--passWithNoTests".to_string(),
            format!("--maxWorkers={max_workers}"),
            "--cacheDirectory".to_string(),
            cache_dir.to_string_lossy().into_owned(),
        ];
        args.extend(files.iter().cloned());
        let display = format!(
            "jest --findRelatedTests ({}, {} file(s), maxWorkers={max_workers})",
            pkg.dir,
            files.len()
        );
        steps.push(PlannedStep {
            id: format!("jest:{}", pkg.dir),
            tool: "jest".into(),
            package: pkg.dir.clone(),
            program: jest_bin,
            args,
            cwd: abs_dir,
            env: Vec::new(),
            command: display,
        });
    }

    for (pkg_dir, cfgs) in test_config_only {
        skipped.push(SkippedItem {
            what: format!("test-config:{pkg_dir} ({})", cfgs.join(", ")),
            reason: "Test runner config changed; full test suite is not expanded automatically by check_changed."
                .into(),
        });
    }
}

// ── Python / pytest ─────────────────────────────────────────────────────────

fn collect_python_config_files(root: &Path, out: &mut BTreeSet<String>) {
    for name in ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini", "conftest.py"] {
        if root.join(name).is_file() {
            out.insert(name.to_string());
        }
    }
}

fn is_python_test_name(file_name: &str) -> bool {
    file_name.ends_with(".py")
        && (file_name.starts_with("test_") || file_name.ends_with("_test.py"))
}

fn resolve_pytest_bin(root: &Path, search_path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let venv_candidates: &[&str] = if cfg!(windows) {
        &[
            ".venv/Scripts/pytest.exe",
            "venv/Scripts/pytest.exe",
            ".venv/Scripts/pytest.cmd",
            "venv/Scripts/pytest.cmd",
        ]
    } else {
        &[".venv/bin/pytest", "venv/bin/pytest"]
    };
    for rel in venv_candidates {
        let p = root.join(rel);
        if is_executable_file(&p) {
            return Some(p);
        }
    }
    find_on_path("pytest", search_path)
}

fn collect_test_files_in_dir(root: &Path, rel_dir: &str, out: &mut BTreeSet<String>) {
    let abs = if rel_dir.is_empty() || rel_dir == "." {
        root.to_path_buf()
    } else {
        root.join(rel_dir)
    };
    let Ok(rd) = fs::read_dir(&abs) else { return };
    for entry in rd.flatten() {
        if !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if is_python_test_name(&name) {
            let rel = if rel_dir.is_empty() || rel_dir == "." {
                name
            } else {
                format!("{rel_dir}/{name}")
            };
            out.insert(rel);
        }
    }
}

fn walk_matching_python_tests(
    root: &Path,
    dir: &Path,
    depth: usize,
    targets: &[String],
    visited: &mut usize,
    out: &mut BTreeSet<String>,
) {
    if depth > 4 || *visited > 500 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        *visited += 1;
        if *visited > 500 {
            return;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if !skip_walk_dir(&name) {
                walk_matching_python_tests(root, &entry.path(), depth + 1, targets, visited, out);
            }
            continue;
        }
        if entry.file_type().is_ok_and(|t| t.is_file())
            && targets.iter().any(|t| t == &name)
            && let Ok(rel) = entry.path().strip_prefix(root)
        {
            out.insert(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

fn plan_python_checks(
    root: &Path,
    changed_files: &[String],
    search_path: Option<&std::ffi::OsStr>,
    steps: &mut Vec<PlannedStep>,
    skipped: &mut Vec<SkippedItem>,
) {
    let py_files: Vec<&String> = changed_files
        .iter()
        .filter(|f| f.ends_with(".py"))
        .collect();
    if py_files.is_empty() {
        return;
    }

    let mut matched_tests = BTreeSet::new();
    for file in &py_files {
        let rel_path = Path::new(file.as_str());
        let file_name = rel_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let parent_rel = rel_path
            .parent()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();

        if is_python_test_name(file_name) {
            if root.join(file.as_str()).is_file() {
                matched_tests.insert((*file).clone());
            }
            continue;
        }

        if file_name == "conftest.py" {
            collect_test_files_in_dir(root, &parent_rel, &mut matched_tests);
            continue;
        }

        let stem = file_name.trim_end_matches(".py");
        if stem.is_empty() || stem == "__init__" {
            continue;
        }
        let target_names = [format!("test_{stem}.py"), format!("{stem}_test.py")];

        // Check same directory, mirrored tests/ directory, and bounded walk under tests/ or test/.
        for target in &target_names {
            let direct = if parent_rel.is_empty() {
                target.clone()
            } else {
                format!("{parent_rel}/{target}")
            };
            if root.join(&direct).is_file() {
                matched_tests.insert(direct);
            }
            for test_root in ["tests", "test"] {
                let flat = format!("{test_root}/{target}");
                if root.join(&flat).is_file() {
                    matched_tests.insert(flat);
                }
                if !parent_rel.is_empty() {
                    let mirrored = format!("{test_root}/{parent_rel}/{target}");
                    if root.join(&mirrored).is_file() {
                        matched_tests.insert(mirrored);
                    }
                    if let Some(stripped) = parent_rel.strip_prefix("src/") {
                        let mirrored_src = format!("{test_root}/{stripped}/{target}");
                        if root.join(&mirrored_src).is_file() {
                            matched_tests.insert(mirrored_src);
                        }
                    }
                }
            }
        }
        for test_root in ["tests", "test"] {
            let abs_test_root = root.join(test_root);
            if abs_test_root.is_dir() {
                let mut visited = 0;
                walk_matching_python_tests(
                    root,
                    &abs_test_root,
                    0,
                    &target_names,
                    &mut visited,
                    &mut matched_tests,
                );
            }
        }
    }

    if matched_tests.is_empty() {
        skipped.push(SkippedItem {
            what: "pytest".into(),
            reason: "Changed Python files have no matching test_*.py / *_test.py files.".into(),
        });
        return;
    }

    let Some(pytest_bin) = resolve_pytest_bin(root, search_path) else {
        skipped.push(SkippedItem {
            what: "pytest".into(),
            reason: format!(
                "Matched {} Python test file(s), but pytest is not installed in .venv or PATH.",
                matched_tests.len()
            ),
        });
        return;
    };

    let mut args = vec![
        "-p".to_string(),
        "no:cacheprovider".to_string(),
        "-q".to_string(),
    ];
    args.extend(matched_tests.iter().cloned());
    let display = format!("pytest -q ({} file(s))", matched_tests.len());
    steps.push(PlannedStep {
        id: "pytest:.".into(),
        tool: "pytest".into(),
        package: ".".into(),
        program: pytest_bin,
        args,
        cwd: root.to_path_buf(),
        env: vec![("PYTHONDONTWRITEBYTECODE".into(), "1".into())],
        command: display,
    });
}

// ── Go (`go test` of changed packages) ──────────────────────────────────────

fn find_enclosing_go_mod(root: &Path, rel_file: &str) -> Option<PathBuf> {
    let full = root.join(rel_file);
    let mut cur = full.parent();
    while let Some(dir) = cur {
        if dir.join("go.mod").is_file() {
            return Some(dir.to_path_buf());
        }
        if dir == root {
            break;
        }
        cur = dir.parent();
    }
    None
}

fn dir_has_go_files(dir: &Path) -> bool {
    fs::read_dir(dir).ok().is_some_and(|rd| {
        rd.flatten().any(|e| {
            e.file_type().is_ok_and(|t| t.is_file())
                && e.file_name()
                    .to_str()
                    .is_some_and(|n| n.ends_with(".go"))
        })
    })
}

fn plan_go_checks(
    root: &Path,
    changed_files: &[String],
    search_path: Option<&std::ffi::OsStr>,
    config_files: &mut BTreeSet<String>,
    steps: &mut Vec<PlannedStep>,
    skipped: &mut Vec<SkippedItem>,
) {
    let mut by_mod: BTreeMap<PathBuf, BTreeSet<String>> = BTreeMap::new();
    let mut saw_go_file = false;

    for file in changed_files {
        if !file.ends_with(".go") {
            continue;
        }
        saw_go_file = true;
        let Some(mod_dir) = find_enclosing_go_mod(root, file) else {
            continue;
        };
        let file_dir = root
            .join(file)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| mod_dir.clone());
        if !dir_has_go_files(&file_dir) {
            continue;
        }
        let pkg_spec = match file_dir.strip_prefix(&mod_dir) {
            Ok(rel) if rel.as_os_str().is_empty() => ".".to_string(),
            Ok(rel) => format!("./{}", rel.to_string_lossy().replace('\\', "/")),
            Err(_) => ".".to_string(),
        };
        by_mod.entry(mod_dir).or_default().insert(pkg_spec);
    }

    if !saw_go_file {
        return;
    }

    if by_mod.is_empty() {
        skipped.push(SkippedItem {
            what: "go".into(),
            reason: "Changed .go files have no enclosing go.mod (or no remaining .go files in package)."
                .into(),
        });
        return;
    }

    for (mod_dir, pkgs) in by_mod {
        let mod_rel = mod_dir
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| ".".to_string());

        for name in ["go.mod", "go.sum"] {
            if mod_dir.join(name).is_file() {
                let rel = if mod_rel == "." {
                    name.to_string()
                } else {
                    format!("{mod_rel}/{name}")
                };
                config_files.insert(rel);
            }
        }

        let Some(go_bin) = find_on_path("go", search_path) else {
            skipped.push(SkippedItem {
                what: format!("go:{mod_rel}"),
                reason: "Go files changed, but 'go' binary was not found on PATH.".into(),
            });
            continue;
        };

        let mut args = vec!["test".to_string()];
        args.extend(pkgs.iter().cloned());
        let display = format!("go test {} ({mod_rel})", pkgs.iter().cloned().collect::<Vec<_>>().join(" "));
        steps.push(PlannedStep {
            id: format!("go:{mod_rel}"),
            tool: "go".into(),
            package: mod_rel,
            program: go_bin,
            args,
            cwd: mod_dir,
            env: Vec::new(),
            command: display,
        });
    }
}
