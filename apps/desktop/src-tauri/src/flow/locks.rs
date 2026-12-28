//! A lockfile says where each package comes from, and that is what gets installed before
//! the tests. Another package from the usual registry is work like any other; an address
//! anywhere else counts as a change of what the tests run.
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

pub(super) const LOCKS: &[&str] =
    &["pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb", "Cargo.lock", "uv.lock", "poetry.lock"];

const REGISTRIES: &[&str] = &["registry.npmjs.org", "registry.yarnpkg.com", "npm.jsr.io", "index.crates.io", "pypi.org", "files.pythonhosted.org"];

/// The addresses outside the usual registries. A file nobody can read is all of it.
pub(super) fn sources(file: &str, text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    if file.ends_with(".json") {
        match serde_json::from_str(text) {
            Ok(all) => resolved(&all, &mut out),
            Err(_) => drop(out.insert(text.into())),
        }
        return out;
    }
    if file == "bun.lockb" {
        out.insert(text.into());
        return out;
    }
    // pnpm: the package of the project whose links follow.
    let (mut at, mut inside) = ("", 0i32);
    for line in text.lines() {
        // An address can be spelled with escapes, and no tool writes them here by itself.
        if line.contains('\\') {
            out.insert(line.trim().into());
        }
        // A note for whoever installs it, often with a link. Between brackets the line may
        // hold more than the note.
        if inside == 0 && line.trim_start().starts_with("deprecated:") {
            continue;
        }
        inside += line.chars().map(|c| i32::from("{[".contains(c)) - i32::from("}]".contains(c))).sum::<i32>();
        if let Some(name) = line.strip_prefix("  ").filter(|l| !l.starts_with(' ')).and_then(|l| l.strip_suffix(':')) {
            at = name.trim_matches('\'');
        }
        for word in line.split(|c: char| c.is_whitespace() || "\"'`,{}[]()".contains(c)) {
            match word.strip_prefix("link:") {
                Some(to) if flat(&Path::new(at).join(to)).is_some_and(|p| p.is_relative()) => {}
                Some(_) => drop(out.insert(word.into())),
                None => out.extend(elsewhere(word)),
            }
        }
    }
    out
}

/// npm keeps the address of a package in `resolved`, older ones in `version`.
fn resolved(all: &Value, out: &mut BTreeSet<String>) {
    match all {
        Value::Object(all) => {
            for (key, value) in all {
                match value.as_str() {
                    Some(from) if key == "resolved" && from.starts_with(['.', '/', '~']) => drop(out.insert(from.into())),
                    Some(from) if key == "resolved" || key == "version" => out.extend(elsewhere(from)),
                    _ => resolved(value, out),
                }
            }
        }
        Value::Array(all) => all.iter().for_each(|v| resolved(v, out)),
        _ => {}
    }
}

fn elsewhere(word: &str) -> Option<String> {
    let word = word.trim_start_matches("registry+").trim_end_matches(':');
    if word == "https://github.com/rust-lang/crates.io-index" {
        return None;
    }
    if let Some((scheme, rest)) = word.split_once("://") {
        let host = rest.split('/').next().unwrap_or_default();
        let secure = matches!(scheme, "https" | "sparse+https");
        if secure && REGISTRIES.contains(&host) {
            return None;
        }
        // Another registry: one address for everything in it.
        return Some(registry(rest).filter(|_| secure).map_or_else(|| word.into(), |all| format!("https://{all}")));
    }
    let starts = |s: &str| word.starts_with(s) || word.contains(&format!("@{s}"));
    (["github:", "gitlab:", "bitbucket:", "gist:", "file:"].into_iter().any(starts) || word.starts_with("git@") && word.contains(':')).then(|| word.into())
}

/// The part before the package in `npm.example.com/team/@a/b/-/b-1.0.0.tgz`.
fn registry(address: &str) -> Option<&str> {
    let (package, file) = address.split_once("/-/")?;
    let (all, name) = package.rsplit_once('/')?;
    let file = file.split(['#', '?']).next().unwrap_or_default();
    if file.contains('/') || !file.ends_with(".tgz") || !file.strip_prefix(name)?.starts_with('-') {
        return None;
    }
    Some(all.rsplit_once('/').filter(|(_, scope)| scope.starts_with('@')).map_or(all, |(all, _)| all))
}

/// Without `.` and `..`; `None`: it leads out.
pub(super) fn flat(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if !out.pop() => return None,
            Component::ParentDir => {}
            part => out.push(part),
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(file: &str, text: &str) -> Vec<String> {
        sources(file, text).into_iter().collect()
    }

    #[test]
    fn packages_from_the_usual_registry_say_nothing() {
        let pnpm = "importers:\n\n  .:\n    dependencies:\n      a:\n        specifier: ^1.0\n        version: 1.0.2(react@18.0.0)\n\n  apps/sklep:\n    dependencies:\n      b:\n        specifier: workspace:*\n        version: link:../../packages/b\n\npackages:\n\n  a@1.0.2:\n    resolution: {integrity: sha512-x==}\n    deprecated: see https://example.com/a\n";
        assert_eq!(found("pnpm-lock.yaml", pnpm), [""; 0]);
        let npm = r#"{"packages": {"": {"version": "1.0.0"}, "node_modules/a": {"version": "1.0.2", "resolved": "https://registry.npmjs.org/a/-/a-1.0.2.tgz", "funding": {"url": "https://example.com/a"}}, "node_modules/b": {"resolved": "packages/b", "link": true}}}"#;
        assert_eq!(found("package-lock.json", npm), [""; 0]);
        assert_eq!(found("yarn.lock", "a@^1:\n  version \"1.0.2\"\n  resolved \"https://registry.yarnpkg.com/a/-/a-1.0.2.tgz#abc\"\n"), [""; 0]);
        assert_eq!(found("Cargo.lock", "source = \"registry+https://github.com/rust-lang/crates.io-index\"\n"), [""; 0]);
        assert_eq!(found("uv.lock", "source = { registry = \"https://pypi.org/simple\" }\nsdist = { url = \"https://files.pythonhosted.org/a.tar.gz\" }\n"), [""; 0]);
    }

    #[test]
    fn an_address_anywhere_else_is_named() {
        let npm = |from: &str| found("package-lock.json", &format!(r#"{{"packages": {{"node_modules/a": {{"version": "1.0.2", "resolved": "{from}"}}}}}}"#));
        for from in ["https://example.com/a.tgz", "https://registry.npmjs.org@example.com/a.tgz", "http://registry.npmjs.org/a.tgz", "git+ssh://git@example.com/a.git", "file:../obcy.tgz", "../obcy"] {
            assert_eq!(npm(from), [from]);
        }
        assert_eq!(found("pnpm-lock.yaml", "  a@1.0.2:\n    resolution: {tarball: https://example.com/a.tgz}\n"), ["https://example.com/a.tgz"]);
        assert_eq!(found("pnpm-lock.yaml", "  apps/sklep:\n        version: link:../../../obcy\n"), ["link:../../../obcy"]);
        assert_eq!(found("yarn.lock", "  resolution: \"a@https://example.com/a.git\"\n"), ["a@https://example.com/a.git"]);
        assert_eq!(found("bun.lock", "\"a\": [\"a@github:ktos/a#1\", {}]\n"), ["a@github:ktos/a#1"]);
        assert_eq!(found("Cargo.lock", "source = \"git+https://example.com/a#1\"\n"), ["git+https://example.com/a#1"]);
        assert_eq!(found("package-lock.json", "{"), ["{"], "nobody can say what is in it");
    }

    #[test]
    fn a_registry_of_the_project_counts_once() {
        let line = |name: &str| format!("  resolved \"https://npm.example.com/{name}/-/{name}-1.0.0.tgz\"\n");
        assert_eq!(found("yarn.lock", &(line("a") + &line("b"))), ["https://npm.example.com"]);
        assert_eq!(found("yarn.lock", "resolved https://npm.example.com/team/@a/b/-/b-1.0.0.tgz#1"), ["https://npm.example.com/team"]);
        // Something else in the same place is named in full.
        for whole in ["https://git.example.com/ktos/obcy/-/archive/x.tgz", "https://npm.example.com/a/-/b-1.0.0.tgz"] {
            assert_eq!(found("yarn.lock", &format!("resolved {whole}")), [whole]);
        }
    }

    #[test]
    fn an_address_cannot_hide() {
        assert_eq!(found("pnpm-lock.yaml", "resolution: {tarball: \"\\u0068ttps:x\"}"), ["resolution: {tarball: \"\\u0068ttps:x\"}"]);
        assert_eq!(found("pnpm-lock.yaml", "resolution: {\n  deprecated: x, tarball: https://example.com/a.tgz}\n"), ["https://example.com/a.tgz"]);
    }
}
