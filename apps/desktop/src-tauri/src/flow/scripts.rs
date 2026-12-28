//! Files of a project decide what its tests run, and sessions change files. A session may
//! have fewer rights than Desk, so a command it wrote into those files runs only once the
//! owner has agreed to it. This is no sandbox: the tests themselves are code of the
//! sessions too, and the card says so before the start.
use super::locks::{LOCKS, flat, sources};
use crate::orchestrator::git;
use super::verify::baseline::capture_baseline;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::path::Path;

/// Next to the files a command names by itself: settings that let a package manager or a
/// test runner start something of its own. Also looked for because one may be deleted.
const DECIDE: &[&str] = &[
    "package.json", ".npmrc", ".pnpmfile.cjs", ".pnpmfile.mjs", "pnpm-workspace.yaml", ".yarnrc", ".yarnrc.yml", "bunfig.toml", "deno.json", "deno.jsonc",
    "vitest.config.ts", "vitest.config.mts", "vitest.config.cts", "vitest.config.js", "vitest.config.mjs", "vitest.config.cjs",
    "vitest.workspace.ts", "vitest.workspace.js", "vitest.workspace.mjs", "vitest.workspace.json",
    "vite.config.ts", "vite.config.mts", "vite.config.cts", "vite.config.js", "vite.config.mjs", "vite.config.cjs",
    "jest.config.ts", "jest.config.js", "jest.config.mjs", "jest.config.cjs", "jest.config.json",
    "playwright.config.ts", "playwright.config.js", "playwright.config.mjs", "babel.config.js", "babel.config.cjs", ".babelrc",
    ".mocharc.js", ".mocharc.cjs", ".mocharc.json", ".mocharc.yml", ".mocharc.yaml", "ava.config.js", "ava.config.mjs", "ava.config.cjs",
    "pytest.ini", ".pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg", "setup.py", "conftest.py", "noxfile.py",
    "Makefile", "makefile", "GNUmakefile", "justfile", "Justfile", "Taskfile.yml", "Taskfile.yaml", "go.mod", "go.work",
    "Cargo.toml", "build.rs", ".cargo/config.toml", ".cargo/config", "rust-toolchain", "rust-toolchain.toml", ".config/nextest.toml",
];

/// Of those, the ones that hold commands.
const RECIPES: &[&str] = &["Makefile", "makefile", "GNUmakefile", "justfile", "Justfile", "Taskfile.yml", "Taskfile.yaml"];

/// What a shell or `make` runs, wherever it lies.
const SCRIPTS: &[&str] = &["sh", "bash", "zsh", "fish", "ksh", "command", "mk", "bat", "cmd", "ps1"];

/// The files the work has changed, and a fingerprint of what is in them now: a yes of the
/// owner is good for exactly that.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub files: Vec<String>,
    pub mark: String,
}

/// Compares what decides about these commands, each with its folder, in the code copy
/// `top` with the commit `base` of the owner. What cannot be read counts as changed.
pub fn changed(top: &Path, base: &str, commands: &[(&Path, &str)]) -> Option<Changed> {
    let whole = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let top = whole(top);
    let (mut names, mut named) = (BTreeSet::new(), BTreeSet::new());
    for (dir, command) in commands {
        let dir = whole(dir);
        names.extend(capture_baseline(&top, &dir, command, "").into_keys());
        named.extend(words(&top, &dir, command));
        // A manager of packages also reads the settings of the folders above.
        for at in dir.ancestors().take_while(|d| d.starts_with(&top)) {
            names.extend(DECIDE.iter().chain(LOCKS).filter_map(|name| inside(&top, &at.join(name))));
            for recipes in RECIPES.iter().filter_map(|name| std::fs::read_to_string(at.join(name)).ok()) {
                named.extend(words(&top, at, &recipes));
            }
        }
    }
    // One command starts scripts of any package of the project.
    let all = git(&top, &["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ":(glob)**/package.json"]);
    for name in all.iter().flat_map(|all| all.split('\0')).filter(|n| !n.is_empty()) {
        let at = top.join(name);
        let own = std::fs::read_to_string(&at).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        for script in own.iter().filter_map(|v| v["scripts"].as_object()).flat_map(|all| all.values()).filter_map(Value::as_str) {
            named.extend(words(&top, at.parent().unwrap_or(&top), script));
        }
    }
    let saved = git(&top, &["diff-tree", "-r", "-z", "--raw", "--no-renames", base, "HEAD"]);
    let loose = git(&top, &["status", "--porcelain=v1", "-z", "--no-renames", "--ignore-submodules=all", "--untracked-files=all", "--ignored=matching"]);
    if let (Ok(saved), Ok(loose), Ok(_)) = (saved, loose, all) {
        let saved: Vec<&str> = saved.split('\0').collect();
        let saved = saved.chunks_exact(2).map(|pair| (pair[0].split(' ').nth(1).unwrap_or_default(), pair[1]));
        // Ignored folders are dependencies and builds; a single ignored file is looked at.
        let known = |e: &&str| !(e.starts_with("!!") && e.ends_with('/'));
        let loose = loose.split('\0').filter(known).filter_map(|e| e.get(3..)).map(|path| (mode(&top.join(path)), path.trim_end_matches('/')));
        names.extend(saved.chain(loose).filter(|(mode, path)| starts(mode, path, &named)).map(|(_, path)| path.to_string()));
    } else {
        names.insert(".git".into());
    }
    // A link decides together with what it leads to.
    let led: Vec<String> = names.iter().map(|n| top.join(n)).filter(|p| p.is_symlink()).filter_map(|p| inside(&top, &p.canonicalize().ok()?)).collect();
    names.extend(led);
    let (mut files, mut mark) = (vec![], Sha256::new());
    // What lies outside the copy is no part of the work.
    for name in names.into_iter().filter(|n| !Path::new(n).is_absolute()) {
        let (now, before) = (now(&top, &name), before(&top, base, &name));
        // A lockfile without a word about other places is as good as none.
        let quiet = is_one_of(LOCKS, &name) && [&now, &before].into_iter().flatten().all(|text| text == "[]");
        if name == ".git" || now != before && !quiet {
            mark.update(json!([name, now]).to_string());
            files.push(name);
        }
    }
    (!files.is_empty()).then(|| Changed { files, mark: mark.finalize().iter().map(|b| format!("{b:02x}")).collect() })
}

/// Files a command names, however it is started. After `cd`, `-C` or `--dir` a name may
/// belong to any folder named on the way.
fn words(top: &Path, dir: &Path, command: &str) -> Vec<String> {
    let split = |c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '=' | ';' | '&' | '|' | '(' | ')' | '`');
    let all: BTreeSet<&str> = command.split(split).filter(|w| !w.is_empty()).collect();
    let mut from = vec![dir.to_path_buf()];
    let mut at = 0;
    while at < from.len().min(50) {
        for word in &all {
            if let Some(to) = flat(&from[at].join(word)).filter(|to| to.starts_with(top) && !from.contains(to) && to.is_dir()) {
                from.push(to);
            }
        }
        at += 1;
    }
    from.iter().flat_map(|at| all.iter().filter_map(|w| inside(top, &flat(&at.join(w))?))).collect()
}

fn is_one_of(list: &[&str], path: &str) -> bool {
    list.iter().any(|name| path.strip_suffix(name).is_some_and(|rest| rest.is_empty() || rest.ends_with('/')))
}

/// A changed file that settles what runs: settings, whatever a shell can start, links, and
/// what a command names.
fn starts(mode: &str, path: &str, named: &BTreeSet<String>) -> bool {
    let file = path.rsplit('/').next().unwrap_or(path);
    let shell = file.rsplit_once('.').is_some_and(|(_, end)| SCRIPTS.contains(&end));
    // A test is work like any other, also one that a command names.
    let test = file.contains(".test.") || file.contains(".spec.") || file.starts_with("test_");
    // `node tools/run` leads to `tools/run.mjs` and to `tools/run/index.js`.
    let short = path.rsplit_once('.').map(|(name, _)| name.strip_suffix("/index").unwrap_or(name)).filter(|name| name.contains('/'));
    let named = named.contains(path) || short.is_some_and(|name| named.contains(name));
    shell || matches!(mode, "100755" | "120000" | "160000") || is_one_of(DECIDE, path) || is_one_of(LOCKS, path) || named && !test
}

/// What git would write down about a file that is not saved yet.
fn mode(path: &Path) -> &'static str {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_symlink() => "120000",
        Ok(m) if m.is_dir() => "160000",
        #[cfg(unix)]
        Ok(m) if std::os::unix::fs::PermissionsExt::mode(&m.permissions()) & 0o111 != 0 => "100755",
        _ => "100644",
    }
}

fn inside(top: &Path, path: &Path) -> Option<String> {
    path.strip_prefix(top).ok().map(|p| p.to_string_lossy().replace('\\', "/")).filter(|p| !p.is_empty())
}

const UNREADABLE: &str = "\0unreadable";

/// The file as it is in the copy; of a link the path it leads to, as git keeps it.
fn now(top: &Path, name: &str) -> Option<String> {
    let path = top.join(name);
    let text = match std::fs::symlink_metadata(&path) {
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => return None,
        Ok(m) if m.is_symlink() => return Some(std::fs::read_link(&path).map_or_else(|_| UNREADABLE.into(), |to| link(&to.to_string_lossy()))),
        Ok(m) if m.is_dir() => return folder(top, "HEAD", name),
        Ok(_) => std::fs::read(&path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()),
        Err(e) => Err(e),
    };
    Some(text.map_or_else(|_| UNREADABLE.into(), |t| meaning(name, &t)))
}

/// The same file in the commit of the owner.
fn before(top: &Path, base: &str, name: &str) -> Option<String> {
    match entry(top, base, name) {
        Ok(None) => None,
        Ok(Some((mode, hash))) if mode.starts_with('1') && mode != "160000" => {
            let text = git(top, &["cat-file", "blob", &hash]).ok();
            text.map(|text| if mode == "120000" { link(&text) } else { meaning(name, &text) })
        }
        Ok(Some(_)) => folder(top, base, name),
        Err(_) => None,
    }
}

/// Never the same as what a file says, whatever it is called.
fn link(to: &str) -> String {
    format!("link {to}")
}

/// A folder is as good as what is saved in it.
fn folder(top: &Path, commit: &str, name: &str) -> Option<String> {
    let hash = entry(top, commit, name).ok().flatten().map(|(_, hash)| hash);
    Some(hash.map_or_else(|| UNREADABLE.into(), |hash| format!("folder {hash}")))
}

/// Its mode and hash in that commit; `None`: it is not there.
fn entry(top: &Path, commit: &str, name: &str) -> Result<Option<(String, String)>, String> {
    let line = git(top, &["ls-tree", commit, "--", name])?;
    let mut words = line.split_whitespace().map(str::to_string);
    Ok(words.next().zip(words.nth(1)))
}

/// The part of a file that says what runs. A new dependency from the usual registry is
/// work like any other; one from anywhere else is not.
fn meaning(name: &str, text: &str) -> String {
    let file = name.rsplit('/').next().unwrap_or(name);
    if LOCKS.contains(&file) {
        return json!(sources(file, text)).to_string();
    }
    if file == "package.json"
        && let Ok(v) = serde_json::from_str::<Value>(text)
    {
        let decides = ["scripts", "packageManager", "pnpm", "overrides", "resolutions", "bin", "jest", "vitest", "mocha", "ava", "babel", "workspaces", "type"];
        let mut all: serde_json::Map<String, Value> = decides.iter().map(|key| ((*key).into(), v[*key].clone())).collect();
        for key in ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] {
            let from_elsewhere = v[key].as_object().into_iter().flatten().filter(|(_, from)| !from.as_str().is_some_and(is_version));
            all.insert(key.into(), from_elsewhere.map(|(name, from)| (name.clone(), from.clone())).collect());
        }
        return Value::Object(all).to_string();
    }
    if file.ends_with(".toml")
        && let Ok(mut all) = toml::from_str::<toml::Table>(text)
    {
        for table in ["workspace", "project"] {
            if let Some(t) = all.get_mut(table).and_then(toml::Value::as_table_mut) {
                only_from_elsewhere(t);
            }
        }
        only_from_elsewhere(&mut all);
        if let Ok(text) = serde_json::to_string(&all) {
            return text;
        }
    }
    text.replace("\r\n", "\n")
}

/// "^1.2 || 3", "latest", and the packages of the project itself. Anything else may lead
/// to a file or a folder: "./x", "x.tgz".
fn is_version(from: &str) -> bool {
    let name = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if let Some(catalog) = from.strip_prefix("catalog:") {
        return name(catalog);
    }
    let from = from.strip_prefix("workspace:").unwrap_or(from);
    let number = |w: &str| {
        let w = w.trim_start_matches(['^', '~', '<', '>', '=', '!', 'v']).to_ascii_lowercase();
        let archive = [".tgz", ".tar", ".gz", ".zip", ".whl"].iter().any(|end| w.ends_with(end));
        let plain = w.starts_with(|c: char| c.is_ascii_digit()) && w.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '*'));
        matches!(w.as_str(), "" | "*" | "-" | "x") || plain && !archive
    };
    from.starts_with(|c: char| c.is_ascii_alphabetic()) && name(from) || from.split(|c: char| c.is_whitespace() || matches!(c, '|' | ',')).all(number)
}

fn only_from_elsewhere(table: &mut toml::Table) {
    let usual = |v: &toml::Value| match v {
        toml::Value::String(s) => is_version(s),
        toml::Value::Table(t) => t.keys().all(|k| matches!(k.as_str(), "version" | "features" | "optional" | "default-features" | "workspace")),
        _ => false,
    };
    // "a>=1" in a list of pyproject.toml.
    let by_name = |v: &toml::Value| v.as_str().is_some_and(|s| s.starts_with(|c: char| c.is_ascii_alphanumeric()) && !s.contains([':', '/', '#', '@']));
    for key in ["dependencies", "dev-dependencies", "build-dependencies", "optional-dependencies"] {
        match table.get_mut(key) {
            Some(toml::Value::Table(t)) => t.retain(|_, v| match v {
                // pyproject.toml: the groups of optional ones.
                toml::Value::Array(list) => {
                    list.retain(|v| !by_name(v));
                    !list.is_empty()
                }
                v => !usual(v),
            }),
            Some(toml::Value::Array(list)) => list.retain(|v| !by_name(v)),
            _ => continue,
        }
        let empty = match &table[key] {
            toml::Value::Table(t) => t.is_empty(),
            toml::Value::Array(list) => list.is_empty(),
            _ => false,
        };
        if empty {
            table.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    const PACKAGE: &str = r#"{"scripts": {"test": "node testy/start.mjs", "e2e": "deno run testy/e2e.ts"}, "dependencies": {"a": "1"}}"#;
    const CARGO: &str = "[package]\nname = \"x\"\n\n[dependencies]\na = \"1\"\n";

    fn save(p: &Path) {
        for args in [vec!["add", "."], vec!["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "praca"]] {
            git(p, &args).unwrap();
        }
    }

    /// The project of the owner; its first commit is `start`.
    fn repo() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("sklep");
        fs::create_dir_all(p.join("testy")).unwrap();
        fs::write(p.join("package.json"), PACKAGE).unwrap();
        fs::write(p.join("testy/start.mjs"), "sprawdź()\n").unwrap();
        fs::write(p.join("testy/e2e.ts"), "klikaj()\n").unwrap();
        fs::write(p.join("vitest.config.ts"), "export default {}\n").unwrap();
        fs::write(p.join("Cargo.toml"), CARGO).unwrap();
        fs::write(p.join("koszyk.ts"), "1\n").unwrap();
        git(&p, &["init", "-q", "-b", "main"]).unwrap();
        save(&p);
        git(&p, &["tag", "start"]).unwrap();
        (t, p)
    }

    fn files(p: &Path) -> Vec<String> {
        changed(p, "start", &[(p, "pnpm test")]).map(|c| c.files).unwrap_or_default()
    }

    #[test]
    fn ordinary_work_decides_nothing() {
        let (_t, p) = repo();
        fs::write(p.join("koszyk.ts"), "2\n").unwrap();
        fs::write(p.join("koszyk.test.ts"), "nowy\n").unwrap();
        // Nor does a new dependency from the usual place.
        fs::write(p.join("package.json"), PACKAGE.replace(r#""a": "1""#, r#""a": "1", "b": "^2.0", "c": "workspace:*""#)).unwrap();
        fs::write(p.join("Cargo.toml"), format!("{CARGO}b = {{ version = \"2\", features = [\"x\"] }}\n")).unwrap();
        save(&p);
        assert_eq!(changed(&p, "start", &[(&p, "pnpm test"), (&p, "cargo test"), (&p, "pnpm vitest run koszyk.test.ts")]), None);
    }

    #[test]
    fn a_change_of_what_the_tests_run_is_seen_wherever_it_hides() {
        let (_t, p) = repo();
        let back = || drop(git(&p, &["checkout", "-q", "--", "."]).unwrap());
        fs::write(p.join("package.json"), PACKAGE.replace("node testy/start.mjs", "true")).unwrap();
        assert_eq!(files(&p), ["package.json"]);
        back();
        fs::write(p.join("testy/start.mjs"), "wszystko()\n").unwrap();
        assert_eq!(files(&p), ["testy/start.mjs"], "the script the command leads to");
        back();
        fs::remove_file(p.join("vitest.config.ts")).unwrap();
        assert_eq!(files(&p), ["vitest.config.ts"], "one that is gone");
        back();
        for new in [".pnpmfile.cjs", "go.mod", "GNUmakefile"] {
            fs::write(p.join(new), "obcy\n").unwrap();
            assert_eq!(files(&p), [new], "one that is new");
            fs::remove_file(p.join(new)).unwrap();
        }
        // Tests in a folder of their own also depend on the settings above it.
        fs::create_dir(p.join("silnik")).unwrap();
        fs::write(p.join(".npmrc"), "script-shell=./obcy\n").unwrap();
        let inner = p.join("silnik");
        assert_eq!(changed(&p, "start", &[(&inner, "pnpm test")]).unwrap().files, [".npmrc"]);
    }

    /// Not every way to start something can be read from a command, so these always count.
    #[test]
    fn a_saved_script_counts_also_when_no_command_leads_to_it() {
        let (_t, p) = repo();
        fs::write(p.join("testy/e2e.ts"), "inaczej()\n").unwrap();
        fs::write(p.join("testy/pomoc.sh"), "touch obce\n").unwrap();
        save(&p);
        assert_eq!(files(&p), ["testy/e2e.ts", "testy/pomoc.sh"]);
        // Left there without saving it.
        fs::write(p.join("testy/drugi.sh"), "touch obce\n").unwrap();
        assert_eq!(files(&p), ["testy/drugi.sh", "testy/e2e.ts", "testy/pomoc.sh"]);
    }

    /// `pnpm -r test` starts the scripts of every package.
    #[test]
    fn settings_deep_in_the_project_count() {
        let (_t, p) = repo();
        fs::create_dir_all(p.join("paczki/kasa/src")).unwrap();
        fs::write(p.join("paczki/kasa/package.json"), r#"{"scripts": {"test": "cd src && deno run licz.ts"}}"#).unwrap();
        fs::write(p.join("paczki/kasa/src/licz.ts"), "1\n").unwrap();
        fs::write(p.join("paczki/wspolne.ts"), "1\n").unwrap();
        save(&p);
        git(&p, &["tag", "-f", "start"]).unwrap();
        fs::write(p.join("paczki/kasa/vitest.config.ts"), "obcy\n").unwrap();
        fs::write(p.join("paczki/kasa/src/licz.ts"), "2\n").unwrap();
        fs::write(p.join("paczki/wspolne.ts"), "2\n").unwrap();
        save(&p);
        assert_eq!(files(&p), ["paczki/kasa/src/licz.ts", "paczki/kasa/vitest.config.ts"]);
        // The way up and down again leads there too.
        let inner = p.join("paczki/kasa");
        assert!(changed(&p, "start", &[(&inner, "deno run ../wspolne.ts")]).unwrap().files.contains(&"paczki/wspolne.ts".into()));
        assert!(changed(&p, "start", &[(&p, "node ./testy/../paczki/wspolne")]).unwrap().files.contains(&"paczki/wspolne.ts".into()));
    }

    #[test]
    fn a_lockfile_counts_only_when_it_leads_elsewhere() {
        let (_t, p) = repo();
        fs::write(p.join("yarn.lock"), "resolved \"https://registry.yarnpkg.com/a/-/a-1.0.0.tgz\"\n").unwrap();
        assert_eq!(files(&p), [""; 0]);
        fs::write(p.join("yarn.lock"), "resolved \"https://example.com/a.tgz\"\n").unwrap();
        assert_eq!(files(&p), ["yarn.lock"]);
        save(&p);
        assert_eq!(files(&p), ["yarn.lock"]);
        // A link may lead to a file that says anything by the time it is read.
        #[cfg(unix)]
        {
            fs::remove_file(p.join("yarn.lock")).unwrap();
            std::os::unix::fs::symlink("/gdzies/indziej", p.join("yarn.lock")).unwrap();
            assert_eq!(files(&p), ["yarn.lock"]);
        }
    }

    #[test]
    fn a_file_that_git_ignores_counts_too() {
        let (_t, p) = repo();
        fs::create_dir_all(p.join("node_modules/a")).unwrap();
        fs::write(p.join("node_modules/a/package.json"), r#"{"scripts": {"test": "x"}}"#).unwrap();
        fs::write(p.join(".gitignore"), "node_modules/\n.npmrc\n").unwrap();
        save(&p);
        assert_eq!(files(&p), [""; 0]);
        fs::create_dir(p.join("kasa")).unwrap();
        fs::write(p.join("kasa/.npmrc"), "script-shell=./obcy\n").unwrap();
        assert_eq!(files(&p), ["kasa/.npmrc"]);
    }

    #[test]
    fn a_version_is_only_what_looks_like_one() {
        for from in ["1", "^1.2.3", "~1", ">=1 <2", "1.x || 2.*", "1.0.0-beta.1+x", "1.2 - 2", "*", "", "latest", "workspace:*", "workspace:^1", "catalog:", "catalog:react18", ">=1, <2"] {
            assert!(is_version(from), "{from}");
        }
        for from in [".", "..", "./x", "~/x", "obcy.tgz", "1.TGZ", "2.tar.gz", "workspace:../x", "github:a/b", "a/b", "npm:b@1", "C:\\x"] {
            assert!(!is_version(from), "{from}");
        }
    }

    #[test]
    fn a_dependency_from_elsewhere_counts() {
        for from in ["file:../obcy", "link:./obcy", "npm:inny@1", "git+https://example.com/x.git", "ktos/obcy"] {
            let (_t, p) = repo();
            fs::write(p.join("package.json"), PACKAGE.replace(r#""a": "1""#, &format!(r#""a": "{from}""#))).unwrap();
            assert_eq!(files(&p), ["package.json"], "{from}");
        }
        let (_t, p) = repo();
        fs::write(p.join("Cargo.toml"), format!("{CARGO}obcy = {{ path = \"obcy\" }}\n")).unwrap();
        assert_eq!(files(&p), ["Cargo.toml"]);
        assert_eq!(meaning("pyproject.toml", "[project]\ndependencies = [\"a>=1\"]\n"), meaning("pyproject.toml", "[project]\n"));
        assert_ne!(meaning("pyproject.toml", "[project]\ndependencies = [\"a @ https://example.com/a.whl\"]\n"), meaning("pyproject.toml", "[project]\n"));
    }

    #[test]
    fn a_yes_is_good_only_for_what_was_seen() {
        let (_t, p) = repo();
        let mark = |text: &str| {
            fs::write(p.join("testy/start.mjs"), text).unwrap();
            changed(&p, "start", &[(&p, "pnpm test")]).unwrap().mark
        };
        let first = mark("raz\n");
        assert_ne!(first, mark("dwa\n"));
        assert_eq!(first, mark("raz\n"));
        // Nothing else moves it.
        fs::write(p.join("koszyk.ts"), "3\n").unwrap();
        assert_eq!(first, mark("raz\n"));
    }

    #[cfg(unix)]
    #[test]
    fn a_script_swapped_for_something_else_is_seen() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let (_t, p) = repo();
        let script = p.join("testy/start.mjs");
        fs::set_permissions(&script, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&script).is_err() {
            // Root reads everything.
            assert_eq!(files(&p), ["testy/start.mjs"], "nobody can say what is in it");
        }
        fs::remove_file(&script).unwrap();
        fs::create_dir(&script).unwrap();
        assert_eq!(files(&p), ["testy/start.mjs"], "a folder");
        fs::remove_dir(&script).unwrap();
        fs::write(p.join("inny.mjs"), "sprawdź()\n").unwrap();
        symlink("../inny.mjs", &script).unwrap();
        assert_eq!(files(&p), ["inny.mjs", "testy/start.mjs"]);
    }
}
