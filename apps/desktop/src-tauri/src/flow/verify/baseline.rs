//! Which files decide what a test command does, with their digests: a change in them needs the
//! consent of the owner before the command runs.
use super::discover::{extract_doc_checks, is_check_script_name};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{File, canonicalize};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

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
