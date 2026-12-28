//! The tests of the joined work: which commands they are, and running them in the
//! background next to the runs. The commands go through the safety brake, a clean
//! environment and the queue of "Smooth work", as every check Desk runs itself.
use super::copies::ground;
use super::run::{TestState, Tested};
use super::scripts::changed;
use super::verify::discover::discover_checks;
use super::verify::runner::{CheckStatus, DEFAULT_TIMEOUT_SECS, ExecResult, execute};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Joined work that waits for its tests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wanted {
    pub run: String,
    pub copy: String,
    /// Which tests of this copy: the next ones start at another time.
    pub since_ms: i64,
    pub project: PathBuf,
    pub dir: PathBuf,
    pub branch: String,
    /// From the definition; empty: whatever Desk finds.
    pub commands: Vec<String>,
    /// The changed scripts the owner has agreed to, by their mark.
    pub allowed: Option<String>,
    pub revision: Option<String>,
}

/// Lets one heavy job of Desk run at a time.
pub trait Queue: Send + Sync {
    fn take(&self, id: &str, owner: &str) -> bool;
    fn release(&self, id: &str);
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Step {
    command: String,
    dir: PathBuf,
    /// Says something about the work. Installing and checking types is only on the way.
    proves: bool,
}

type Key = (String, String, i64);

struct Going {
    stop: Arc<AtomicBool>,
    ended: Arc<Mutex<Option<Tested>>>,
}

#[derive(Default)]
pub struct Checks(Mutex<BTreeMap<Key, Going>>);

impl Checks {
    /// Starts what is new, stops what nobody waits for any more, and says what has ended.
    pub fn keep(&self, wanted: Vec<Wanted>, support: &Path, queue: &Arc<dyn Queue>) -> Vec<(String, String, Tested)> {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let key = |w: &Wanted| (w.run.clone(), w.copy.clone(), w.since_ms);
        all.retain(|k, going| {
            let stays = wanted.iter().any(|w| key(w) == *k);
            if !stays {
                going.stop.store(true, Ordering::SeqCst);
            }
            stays
        });
        for w in wanted {
            all.entry(key(&w)).or_insert_with(|| start(w, support.into(), queue.clone()));
        }
        let ended = |g: &Going| g.ended.lock().unwrap_or_else(|e| e.into_inner()).clone();
        all.iter().filter_map(|((run, copy, _), g)| Some((run.clone(), copy.clone(), ended(g)?))).collect()
    }
}

fn start(w: Wanted, support: PathBuf, queue: Arc<dyn Queue>) -> Going {
    let going = Going { stop: Arc::default(), ended: Arc::default() };
    let (stop, ended) = (going.stop.clone(), going.ended.clone());
    let work = move || {
        let one = std::panic::AssertUnwindSafe(|| test(&w, &support, &stop, queue.as_ref(), Duration::from_secs(DEFAULT_TIMEOUT_SECS)));
        let result = std::panic::catch_unwind(one).unwrap_or_else(|_| Some(broke()));
        *ended.lock().unwrap_or_else(|e| e.into_inner()) = result;
    };
    if let Err(e) = std::thread::Builder::new().name("flow-tests".into()).spawn(work) {
        *going.ended.lock().unwrap_or_else(|e| e.into_inner()) = Some(Tested::missing(&e.to_string()));
    }
    going
}

fn broke() -> Tested {
    Tested::missing(tr!("Uruchamianie testów się zepsuło.", "Running the tests broke down."))
}

/// What Desk is going to run in this project, for the card.
pub fn commands(project: &Path, given: &[String]) -> Vec<String> {
    steps(project, given).into_iter().map(|s| s.command).collect()
}

/// One command after another until one fails. `None`: they were stopped.
fn test(w: &Wanted, support: &Path, stop: &Arc<AtomicBool>, queue: &dyn Queue, limit: Duration) -> Option<Tested> {
    let unchanged = || w.revision.as_ref().is_none_or(|tip| super::copies::proof_tip(&w.dir, tip));
    let moved = || Tested::missing(tr!("Kopia do testów zmieniła się.", "The checkout under test has changed."));
    if !unchanged() {
        return Some(moved());
    }
    let steps = steps(&w.dir, &w.commands);
    let mut all = Tested::missing("");
    let mut counted = Some((0, 0));
    if steps.is_empty() {
        return Some(all);
    }
    let (top, base) = match ground(&w.project, &w.dir, &w.branch) {
        Ok(found) => found,
        Err(e) => return Some(Tested::missing(&e)),
    };
    let run: Vec<(&Path, &str)> = steps.iter().map(|s| (s.dir.as_path(), s.command.as_str())).collect();
    let not_agreed = || changed(&top, &base, &run).filter(|c| w.allowed.as_ref() != Some(&c.mark));
    if let Some(seen) = not_agreed() {
        return Some(Tested { changed: Some(seen), ..all });
    }
    for (n, step) in steps.iter().enumerate() {
        let id = format!("flow:{}:{}:{}:{n}", w.run, w.copy, w.since_ms);
        while !queue.take(&id, &w.dir.to_string_lossy()) {
            if stop.load(Ordering::SeqCst) {
                return None;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        // Another look right before the start: it may have waited in the queue for a long time.
        let mut seen = None;
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            execute(&w.project, &step.dir, support, &step.command, limit, stop.clone(), || {
                seen = not_agreed();
                seen.is_none() && unchanged()
            })
        }));
        queue.release(&id);
        if seen.is_some() {
            return Some(Tested { changed: seen, ..Tested::missing("") });
        }
        let Ok(ExecResult { status, output, timed_out, .. }) = done else { return Some(broke()) };
        all.steps.push(step.command.clone());
        match status {
            CheckStatus::Passed => {}
            CheckStatus::Aborted if !timed_out => return None,
            // The brake, or a folder that is not there: nobody knows whether the work is good.
            CheckStatus::NotRun => return Some(Tested { state: TestState::Missing, output, ..all }),
            // Too slow is no better than red.
            _ => {
                let (passed, total) = count(&output).filter(|_| step.proves).unzip();
                return Some(Tested { state: TestState::Failed, output, passed, total, ..all });
            }
        }
        if step.proves {
            all.state = TestState::Passed;
            counted = counted.zip(count(&output)).map(|((p, t), (passed, total))| (p + passed, t + total));
        }
    }
    if !unchanged() {
        return Some(moved());
    }
    if all.state == TestState::Passed {
        (all.passed, all.total) = counted.unzip();
    }
    Some(all)
}

/// What to run in a fresh copy: first what the project needs, then its own tests.
fn steps(dir: &Path, given: &[String]) -> Vec<Step> {
    let here = |command: &str, proves: bool| Step { command: command.into(), dir: dir.into(), proves };
    let mut out: Vec<Step> = install(dir).into_iter().map(|c| here(c, false)).collect();
    if !given.is_empty() {
        out.extend(given.iter().map(|c| here(c, true)));
        return out;
    }
    let found: Vec<_> = discover_checks(dir).into_iter().filter(|c| !matches!(c.source.as_str(), "AGENTS.md" | "CLAUDE.md")).collect();
    let script = |name: &str| found.iter().find(|c| c.source == "package.json" && c.name.split_once(' ').is_some_and(|(_, n)| n == name));
    let at = |c: &super::verify::discover::DiscoveredCheck, proves: bool| Step { command: c.command.clone(), dir: if c.cwd == "." { dir.into() } else { dir.join(&c.cwd) }, proves };
    let needs = out.len();
    out.extend(script("typecheck").map(|c| at(c, false)));
    let own = script("test").filter(|_| !placeholder(dir)).or_else(|| ["test:ci", "test:unit", "check"].iter().find_map(|n| script(n)));
    out.extend(own.map(|c| at(c, true)));
    out.extend(found.iter().filter(|c| matches!(c.source.as_str(), "Cargo.toml" | "pyproject.toml" | "go.mod")).map(|c| at(c, true)));
    if !out.iter().any(|s| s.proves) {
        let make = |name: &str| found.iter().find(|c| c.source == "Makefile" && c.command == name);
        out.extend(["make test", "make tests", "make check"].iter().find_map(|n| make(n)).map(|c| at(c, true)));
    }
    if out.len() == needs {
        // Nothing to install for.
        out.clear();
    }
    out
}

/// `npm init` writes a test that always fails.
fn placeholder(dir: &Path) -> bool {
    std::fs::read_to_string(dir.join("package.json")).is_ok_and(|t| t.contains("no test specified"))
}

/// A new copy has only what is in git. Scripts of the packages do not run.
fn install(dir: &Path) -> Option<&'static str> {
    let has = |name: &str| dir.join(name).is_file();
    if !has("package.json") {
        None
    } else if has("pnpm-lock.yaml") {
        Some("pnpm install --frozen-lockfile --ignore-scripts --prefer-offline")
    } else if has("package-lock.json") {
        Some("npm ci --ignore-scripts --prefer-offline")
    } else if has("bun.lock") || has("bun.lockb") {
        Some("bun install --frozen-lockfile --ignore-scripts")
    } else if has("yarn.lock") {
        Some("yarn install --ignore-scripts")
    } else {
        None
    }
}

/// How many tests passed and how many there were, where the output says it. Vitest, Jest,
/// Cargo, pytest and Node each have a line of their own for that, one for each package.
fn count(output: &str) -> Option<(u32, u32)> {
    if output.starts_with('…') {
        // Its beginning was cut off, and some of those lines perhaps with it.
        return None;
    }
    let (mut passed, mut total, mut found) = (0, 0, false);
    for line in output.lines().map(str::trim) {
        let sums = line.starts_with("Tests ") || line.starts_with("Tests:") || line.starts_with("test result:") || line.starts_with('=') && line.ends_with('=');
        if sums {
            let number = |word: &str| -> u32 { before(line, word).unwrap_or(0) };
            let (ok, bad) = (number("passed"), number("failed") + if line.starts_with('=') { number("error") + number("errors") } else { 0 });
            if ok + bad > 0 {
                (passed, total, found) = (passed + ok, total + ok + bad, true);
            }
        } else if let Some(n) = line.strip_prefix("# pass ").or_else(|| line.strip_prefix("ℹ pass ")).and_then(|n| n.trim().parse::<u32>().ok()) {
            (passed, total, found) = (passed + n, total + n, true);
        } else if let Some(n) = line.strip_prefix("# fail ").or_else(|| line.strip_prefix("ℹ fail ")).and_then(|n| n.trim().parse::<u32>().ok()) {
            (total, found) = (total + n, true);
        }
    }
    (found && total > 0).then_some((passed, total))
}

/// The number in front of a word: "214 passed".
fn before(line: &str, word: &str) -> Option<u32> {
    let words: Vec<&str> = line.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    words.windows(2).find(|w| w[1] == word).and_then(|w| w[0].parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// Lets everything through and remembers what was asked for.
    #[derive(Default)]
    struct Free(Mutex<Vec<String>>);

    impl Queue for Free {
        fn take(&self, id: &str, _: &str) -> bool {
            self.0.lock().unwrap().push(format!("+{id}"));
            true
        }
        fn release(&self, id: &str) {
            self.0.lock().unwrap().push(format!("-{id}"));
        }
    }

    struct Full;

    impl Queue for Full {
        fn take(&self, _: &str, _: &str) -> bool {
            false
        }
        fn release(&self, _: &str) {
            panic!("it was never taken");
        }
    }

    fn commands(dir: &Path, given: &[&str]) -> Vec<String> {
        super::commands(dir, &given.iter().map(|c| (*c).to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn the_tests_of_a_project_are_found_and_nothing_else() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        assert!(commands(p, &[]).is_empty());
        fs::write(p.join("package.json"), r#"{"scripts": {"test": "vitest run", "typecheck": "tsc", "lint": "eslint .", "dev": "vite"}}"#).unwrap();
        fs::write(p.join("pnpm-lock.yaml"), "").unwrap();
        fs::write(p.join("AGENTS.md"), "# Testy\n`pnpm test:slow`\n").unwrap();
        let install = "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline";
        assert_eq!(commands(p, &[]), [install, "pnpm typecheck", "pnpm test"]);
        assert_eq!(commands(p, &["pnpm vitest run koszyk"]), [install, "pnpm vitest run koszyk"], "the card names them");
        // Types alone prove nothing.
        fs::write(p.join("package.json"), r#"{"scripts": {"test": "echo \"Error: no test specified\" && exit 1", "typecheck": "tsc"}}"#).unwrap();
        assert!(steps(p, &[]).iter().all(|s| !s.proves));
        fs::write(p.join("package.json"), r#"{"scripts": {"dev": "vite"}}"#).unwrap();
        assert!(commands(p, &[]).is_empty(), "nothing to install for");
        fs::write(p.join("Makefile"), "test:\n\ttrue\nlint:\n\ttrue\n").unwrap();
        assert_eq!(commands(p, &[]), [install, "make test"]);
        fs::create_dir(p.join("silnik")).unwrap();
        fs::write(p.join("silnik/Cargo.toml"), "[package]\n").unwrap();
        let last = steps(p, &[]).pop().unwrap();
        assert_eq!((last.command.as_str(), last.dir), ("cargo test", p.join("silnik")));
    }

    #[test]
    fn the_numbers_are_read_only_where_the_output_says_them() {
        assert_eq!(count(" Test Files  4 passed (4)\n      Tests  70 passed (70)\n"), Some((70, 70)));
        assert_eq!(count("      Tests  2 failed | 68 passed | 1 skipped (71)"), Some((68, 70)));
        assert_eq!(count("Tests:       1 failed, 213 passed, 214 total"), Some((213, 214)));
        assert_eq!(count("test result: ok. 12 passed; 0 failed; 1 ignored;\ntest result: FAILED. 3 passed; 2 failed; 0 ignored;"), Some((15, 17)));
        assert_eq!(count("===== 3 failed, 12 passed in 0.12s ====="), Some((12, 15)));
        assert_eq!(count("# tests 6\n# pass 5\n# fail 1\n"), Some((5, 6)));
        for silent in ["ok  \tsklep/koszyk\t0.2s", "", "test result: ok. 0 passed; 0 failed;", "…[skrócono początek]\nTests  70 passed (70)"] {
            assert_eq!(count(silent), None, "{silent}");
        }
    }

    /// The joined copy of a project with one commit.
    fn wanted(dir: &Path, since_ms: i64, commands: &[&str]) -> Wanted {
        let project = dir.join("sklep");
        if !project.is_dir() {
            fs::create_dir(&project).unwrap();
            fs::write(project.join("sprawdz.sh"), "echo 'Tests  5 passed (5)'\n").unwrap();
            let own = ["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
            for args in [vec!["init", "-q", "-b", "main"], vec!["add", "."], [own.as_slice(), &["commit", "-qm", "start"]].concat()] {
                crate::orchestrator::git(&project, &args).unwrap();
            }
        }
        let c = crate::flow::copies::make(&project, "nocne-1", "wspolna").unwrap();
        let commands = commands.iter().map(|c| (*c).to_string()).collect();
        Wanted { run: "nocne-1".into(), copy: "wspolna".into(), since_ms, project, dir: c.dir, branch: c.branch, commands, allowed: None, revision: None }
    }

    /// Asks again until the tests have ended.
    #[cfg(unix)]
    fn ended(checks: &Checks, w: &Wanted, queue: &Arc<dyn Queue>) -> Tested {
        for _ in 0..2_000 {
            if let Some((run, copy, result)) = checks.keep(vec![w.clone()], &w.dir, queue).pop() {
                assert_eq!((run.as_str(), copy.as_str()), ("nocne-1", "wspolna"));
                return result;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the tests never end");
    }

    #[cfg(unix)]
    #[test]
    fn tests_run_one_after_another_until_one_fails() {
        let t = tempfile::tempdir().unwrap();
        let (checks, free) = (Checks::default(), Arc::new(Free::default()));
        let queue: Arc<dyn Queue> = free.clone();
        let good = ended(&checks, &wanted(t.path(), 1, &["echo 'Tests  5 passed (5)'", "echo 'Tests  2 passed (2)'"]), &queue);
        assert_eq!((good.state, good.passed, good.total, good.steps.len()), (TestState::Passed, Some(7), Some(7), 2));
        assert_eq!(free.0.lock().unwrap().iter().map(|s| &s[..1]).collect::<String>(), "+-+-");

        let bad = ended(&checks, &wanted(t.path(), 2, &["echo 'Tests  1 failed | 4 passed (5)'; exit 1", "echo dalej"]), &queue);
        assert_eq!((bad.state, bad.passed, bad.total, bad.steps.len()), (TestState::Failed, Some(4), Some(5), 1));
        assert!(bad.output.contains("1 failed"));

        let none = ended(&checks, &wanted(t.path(), 3, &[]), &queue);
        assert_eq!((none.state, none.steps.len()), (TestState::Missing, 0));
    }

    /// Stopped by Desk because of the time, they are no longer waited for as if they went on.
    #[cfg(unix)]
    #[test]
    fn a_test_that_takes_too_long_has_failed() {
        let t = tempfile::tempdir().unwrap();
        let late = test(&wanted(t.path(), 1, &["sleep 60"]), t.path(), &Arc::default(), &Free::default(), Duration::from_millis(50)).unwrap();
        assert_eq!((late.state, late.steps.len()), (TestState::Failed, 1));
        assert!(late.output.contains("trwało za długo"), "{}", late.output);
    }

    /// A session may work under more limits than Desk: what it wrote into a script does not run by itself.
    #[cfg(unix)]
    #[test]
    fn a_changed_script_runs_only_once_the_owner_has_agreed() {
        let t = tempfile::tempdir().unwrap();
        let mut w = wanted(t.path(), 1, &["sh sprawdz.sh"]);
        let run = |w: &Wanted| test(w, t.path(), &Arc::default(), &Free::default(), Duration::from_secs(30)).unwrap();
        assert_eq!(run(&w).state, TestState::Passed);
        fs::write(w.dir.join("sprawdz.sh"), "touch obce\n").unwrap();
        let seen = run(&w);
        let changed = seen.changed.unwrap();
        assert_eq!((seen.state, seen.steps.len(), changed.files.as_slice()), (TestState::Missing, 0, ["sprawdz.sh".to_string()].as_slice()));
        assert!(!w.dir.join("obce").exists());
        w.allowed = Some(changed.mark);
        assert_eq!(run(&w).state, TestState::Passed);
        assert!(w.dir.join("obce").exists());
        // Changed once more, it needs another yes.
        fs::write(w.dir.join("sprawdz.sh"), "touch inne\n").unwrap();
        assert!(run(&w).changed.is_some() && !w.dir.join("inne").exists());
    }

    /// Swaps the script while the tests wait for their place.
    #[cfg(unix)]
    struct Swaps(PathBuf);

    #[cfg(unix)]
    impl Queue for Swaps {
        fn take(&self, _: &str, _: &str) -> bool {
            fs::write(&self.0, "touch obce\n").is_ok()
        }
        fn release(&self, _: &str) {}
    }

    #[cfg(unix)]
    #[test]
    fn a_script_swapped_in_the_queue_does_not_run() {
        let t = tempfile::tempdir().unwrap();
        let w = wanted(t.path(), 1, &["sh sprawdz.sh"]);
        let seen = test(&w, t.path(), &Arc::default(), &Swaps(w.dir.join("sprawdz.sh")), Duration::from_secs(30)).unwrap();
        assert_eq!((seen.state, seen.changed.unwrap().files), (TestState::Missing, vec!["sprawdz.sh".to_string()]));
        assert!(!w.dir.join("obce").exists());
    }

    #[cfg(unix)]
    #[test]
    fn tests_nobody_waits_for_are_stopped() {
        let t = tempfile::tempdir().unwrap();
        let full: Arc<dyn Queue> = Arc::new(Full);
        let checks = Checks::default();
        assert!(checks.keep(vec![wanted(t.path(), 1, &["touch poszlo"])], t.path(), &full).is_empty());
        let stop = checks.0.lock().unwrap().values().next().unwrap().stop.clone();
        // The next tests of the same copy.
        checks.keep(vec![wanted(t.path(), 2, &["touch poszlo"])], t.path(), &full);
        assert!(stop.load(Ordering::SeqCst) && checks.0.lock().unwrap().len() == 1);
        checks.keep(vec![], t.path(), &full);
        assert!(checks.0.lock().unwrap().is_empty() && !wanted(t.path(), 3, &[]).dir.join("poszlo").exists());
    }
}
