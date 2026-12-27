//! A folder that wakes a bot. Desk keeps what it has seen there and compares: after a sign from the system, every few
//! minutes, and first of all after a start. So one and the same look finds a new file now, after Desk was closed, after
//! the Mac slept, and on a disk that gives no signs.

use super::events::{self, Report};
use super::wakes::{Happening, What};
use super::{Automations, Trigger, now_ms, save_private};
use glob::Pattern;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// Several writes for one save, and a rename over the old file.
const DEBOUNCE: Duration = Duration::from_millis(400);
const LOOK_EVERY: Duration = Duration::from_secs(120);
/// A look may take at most this part of the time.
const REST: u32 = 20;
const MAX_FILES: usize = 20_000;
const MAX_WALK: usize = 200_000;
/// So long a file that is gone is still known: some programs take it away for a moment while they save.
const GONE_MS: i64 = 7 * 86_400_000;
const WEEK_MS: i64 = 7 * 86_400_000;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub(super) struct Folder {
    pub folder: PathBuf,
    pub glob: String,
    /// Only files that come. Otherwise also those that change or go.
    pub added: bool,
}

/// The folder of a trigger; without one of its own it is the project.
pub(super) fn of(trigger: &Trigger, project: &str) -> Option<Folder> {
    let Trigger::FileChange { glob, folder, added, .. } = trigger else { return None };
    let folder = if folder.is_empty() { project } else { folder };
    (!folder.is_empty()).then(|| Folder { folder: folder.into(), glob: glob.clone(), added: *added })
}

/// Does this file trigger match a file happening?
pub(super) fn matches_happening(trigger: &Trigger, project: &str, h: &Happening) -> bool {
    let Some(f) = of(trigger, project) else { return false };
    if Path::new(&h.folder) != f.folder || (f.added && h.what != What::Added) {
        return false;
    }
    Rule::new(&f.glob).is_ok_and(|rule| rule.wants(&h.name))
}

/// How troubles name this source.
pub(super) fn place(folder: &Path) -> String {
    format!("folder|{}", folder.display())
}

pub(super) fn validate(glob: &str, folder: &str) -> Result<(), String> {
    events::pattern(glob)?;
    let path = Path::new(folder);
    if !folder.is_empty() && (!path.is_absolute() || path.components().any(|c| c == Component::ParentDir)) {
        return Err(tr!("Podaj pełną ścieżkę folderu.", "Use the full path of the folder.").into());
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Mark {
    size: u64,
    /// When it was changed.
    ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gone: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
struct Seen(BTreeMap<String, Mark>);

/// What is kept between looks.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
struct Picture {
    /// Where the folder really is. A link that leads elsewhere later would show the bot files that nobody chose for it.
    real: PathBuf,
    seen: Seen,
}

struct Found {
    size: u64,
    ms: i64,
    /// When it came to be here, as far as the disk says.
    born: i64,
}

#[derive(Default)]
struct Look {
    real: PathBuf,
    files: BTreeMap<String, Found>,
    /// Folders inside that could not be read. What was seen there is not gone.
    closed: Vec<String>,
}

fn ms(time: std::io::Result<SystemTime>) -> i64 {
    time.ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0))
}

/// What programs leave beside the real file while they write or download it.
fn is_temporary(name: &str) -> bool {
    let name = name.to_lowercase();
    name.starts_with("~$") || [".tmp", ".part", ".partial", ".crdownload", ".download"].iter().any(|end| name.ends_with(end))
}

struct Rule {
    pattern: Pattern,
    /// Hidden names count only when the pattern names one.
    hidden: bool,
    /// The part of the pattern without wildcards: nothing outside of it can match.
    base: PathBuf,
    /// How deep a match can be, when the pattern says it.
    depth: Option<usize>,
}

impl Rule {
    fn new(glob: &str) -> Result<Rule, String> {
        let pattern = events::pattern(glob)?;
        let glob = glob.replace('\\', "/");
        let parts: Vec<&str> = glob.split('/').collect();
        Ok(Rule {
            pattern,
            hidden: parts.iter().any(|p| p.starts_with('.')),
            base: parts[..parts.len() - 1].iter().take_while(|p| !p.contains(['*', '?', '['])).collect(),
            depth: (!parts.contains(&"**")).then_some(parts.len()),
        })
    }

    fn enters(&self, name: &str) -> bool {
        !matches!(name, ".git" | "node_modules") && (self.hidden || !name.starts_with('.'))
    }

    fn wants(&self, path: &str) -> bool {
        let mut parts = path.split('/').rev();
        let name = parts.next().unwrap_or_default();
        !is_temporary(name) && (self.hidden || !name.starts_with('.')) && parts.all(|p| self.enters(p)) && events::matches_path(&self.pattern, path)
    }
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    (!rel.as_os_str().is_empty()).then(|| rel.to_string_lossy().replace('\\', "/"))
}

fn cannot_read(folder: &Path, e: &std::io::Error) -> String {
    let name = folder.file_name().map_or_else(|| folder.to_string_lossy(), |n| n.to_string_lossy()).into_owned();
    match e.kind() {
        std::io::ErrorKind::NotFound => tr!(format!("Folderu „{name}” nie ma na swoim miejscu."), format!("The folder \"{name}\" is not in its place.")),
        std::io::ErrorKind::PermissionDenied => tr!(
            format!("System nie pozwala Deskowi czytać folderu „{name}”."),
            format!("The system does not let Desk read the folder \"{name}\".")
        ),
        _ => tr!(format!("Nie można odczytać folderu „{name}”: {e}"), format!("Cannot read the folder \"{name}\": {e}")),
    }
}

impl Folder {
    /// Every matching file. Links are not followed. `own`: files and folders of Desk itself.
    fn look(&self, own: &[PathBuf]) -> Result<Look, String> {
        let rule = Rule::new(&self.glob)?;
        // The folder itself has to be there: an empty look would say that every file is gone.
        let root = self.folder.canonicalize().map_err(|e| cannot_read(&self.folder, &e))?;
        std::fs::read_dir(&root).map_err(|e| cannot_read(&self.folder, &e))?;
        let start = root.join(&rule.base);
        if start.canonicalize().is_ok_and(|real| !real.starts_with(&root)) {
            return Err(tr!("Wzorzec prowadzi przez dowiązanie poza ten folder.", "The pattern leads through a link out of this folder.").into());
        }
        let mut look = Look { real: root.clone(), ..Look::default() };
        let mut walked = 0;
        let mut open = vec![(start, rule.base.components().count())];
        while let Some((dir, depth)) = open.pop() {
            let entries = match std::fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        look.closed.extend(relative(&root, &dir));
                    }
                    continue;
                }
            };
            for entry in entries.flatten() {
                walked += 1;
                let path = entry.path();
                if own.iter().any(|o| &path == o) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() {
                    if rule.enters(&name) && rule.depth.is_none_or(|d| depth + 1 < d) {
                        open.push((path, depth + 1));
                    }
                } else if kind.is_file()
                    && let Some(rel) = relative(&root, &path).filter(|rel| rule.wants(rel))
                    && let Ok(meta) = entry.metadata()
                {
                    let changed = ms(meta.modified());
                    let born = Some(ms(meta.created())).filter(|at| *at > 0).unwrap_or(changed);
                    look.files.insert(rel, Found { size: meta.len(), ms: changed, born });
                }
                if walked > MAX_WALK || look.files.len() > MAX_FILES {
                    return Err(tr!("W tym folderze jest za dużo plików. Wybierz mniejszy.", "This folder has too many files. Choose a smaller one.").into());
                }
            }
        }
        Ok(look)
    }

    pub(super) fn newest(&self) -> Result<Option<String>, String> {
        Ok(self.look(&[])?.files.into_iter().max_by_key(|(_, f)| f.born.max(f.ms)).map(|(name, _)| name))
    }

    /// How often the last week would have woken a bot: things within the time of one run count once.
    pub(super) fn week(&self, now: i64) -> Result<usize, String> {
        let mut times: Vec<i64> = self.look(&[])?.files.into_values()
            .map(|f| if self.added { f.born } else { f.ms })
            .filter(|at| (now - WEEK_MS..=now).contains(at))
            .collect();
        times.sort_unstable();
        let (mut runs, mut until) = (0, i64::MIN);
        for at in times {
            if at >= until {
                runs += 1;
                until = at + super::wakes::MERGE_MS;
            }
        }
        Ok(runs)
    }
}

/// How often the last week would have woken a bot with this trigger.
pub fn week(folder: &str, glob: &str, added: bool) -> Result<usize, String> {
    validate(glob, folder)?;
    Folder { folder: folder.into(), glob: glob.into(), added }.week(now_ms())
}

impl Seen {
    /// Takes over what is there now. Returns what happened, each with what was known before.
    fn compare(&mut self, look: &Look, added: bool, now: i64) -> Vec<(Happening, Option<Mark>)> {
        let mut out = vec![];
        for (name, f) in &look.files {
            let mark = Mark { size: f.size, ms: f.ms, gone: None };
            let before = self.0.get(name).cloned();
            let what = match &before {
                None => What::Added,
                Some(b) if (b.size, b.ms) == (f.size, f.ms) => {
                    self.0.insert(name.clone(), mark);
                    continue;
                }
                // Away and back with something else in it: for the one who watches it is a new file.
                Some(b) if b.gone.is_some() => What::Added,
                Some(_) => What::Changed,
            };
            self.0.insert(name.clone(), mark);
            if !added || what == What::Added {
                out.push((Happening::new(format!("{name}|{}|{}", f.size, f.ms), what, name.clone()), before));
            }
        }
        let closed = |name: &str| look.closed.iter().any(|dir| name.strip_prefix(dir.as_str()).is_some_and(|rest| rest.starts_with('/')));
        for (name, mark) in &mut self.0 {
            if mark.gone.is_none() && !look.files.contains_key(name) && !closed(name) {
                let before = mark.clone();
                mark.gone = Some(now);
                if !added {
                    out.push((Happening::new(format!("{name}|{}|{}|gone", before.size, before.ms), What::Removed, name.clone()), Some(before)));
                }
            }
        }
        self.0.retain(|_, m| m.gone.is_none_or(|at| now - at < GONE_MS));
        out
    }
}

fn load(path: &Path) -> Option<Picture> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// One look for one bot: compares, hands over what happened, and only then keeps the new picture.
fn look(engine: &Automations, bot: &str, folder: &Folder, seen_at: &Path) -> Result<(), String> {
    let own = [engine.path.clone(), engine.path.with_file_name("automations")];
    let look = folder.look(&own)?;
    let now = now_ms();
    let before = load(seen_at);
    if before.as_ref().is_some_and(|b| b.real != look.real) {
        return Err(tr!(
            "Folder prowadzi teraz w inne miejsce. Jeśli tak ma być, wyłącz budzenie i włącz je ponownie.",
            "The folder leads to another place now. If that is right, switch the waking off and on again."
        ).into());
    }
    let mut seen = before.as_ref().map(|b| b.seen.clone()).unwrap_or_default();
    let happened = seen.compare(&look, folder.added, now);
    // The first look: what is there already is no news.
    if before.is_some() && !happened.is_empty() {
        let mut known: BTreeMap<String, (String, Option<Mark>)> = BTreeMap::new();
        let mut new = vec![];
        for (h, was) in happened {
            let h = h.in_folder(&folder.folder);
            known.insert(h.key.clone(), (h.name.clone(), was));
            new.push(h);
        }
        for key in engine.happened(bot, new, now)? {
            // No room for it now: the next look finds it again.
            match known.remove(&key) {
                Some((name, Some(was))) => seen.0.insert(name, was),
                Some((name, None)) => seen.0.remove(&name),
                None => None,
            };
        }
    }
    let picture = Picture { real: look.real, seen };
    if before.as_ref() != Some(&picture) {
        save_private(seen_at, serde_json::to_string(&picture).map_err(|e| e.to_string())?.as_bytes())?;
    }
    Ok(())
}

/// Signs of the system for files that could match. Without them the look every few minutes stays.
fn signs(folder: &Folder, sign: Arc<tokio::sync::Notify>) -> Option<RecommendedWatcher> {
    let root = folder.folder.canonicalize().ok()?;
    let rule = Rule::new(&folder.glob).ok()?;
    let at = root.clone();
    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<notify::Event>| {
            let look = match res {
                Ok(ev) => {
                    ev.need_rescan()
                        || matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_))
                            // A folder that is moved here says nothing of the files in it.
                            && ev.paths.iter().any(|p| relative(&at, p).is_none_or(|rel| rule.wants(&rel) || p.is_dir() && rel.split('/').all(|n| rule.enters(n))))
                }
                Err(_) => true,
            };
            if look {
                sign.notify_one();
            }
        },
        notify::Config::default().with_follow_symlinks(false),
    )
    .ok()?;
    watcher.watch(&root, RecursiveMode::Recursive).ok()?;
    Some(watcher)
}

/// Looks for one bot until its task is stopped.
pub(super) async fn watch(engine: Arc<Automations>, bot: String, folder: Folder, seen_at: PathBuf, report: Report) {
    let bots = [bot.clone()];
    let place = place(&folder.folder);
    let sign = Arc::new(tokio::sync::Notify::new());
    let mut asked = engine.looks.subscribe();
    let mut watcher = None;
    let mut failed = 0;
    loop {
        // Before the look, so that nothing falls between the two.
        if watcher.is_none() {
            let (folder, sign) = (folder.clone(), sign.clone());
            watcher = tokio::task::spawn_blocking(move || signs(&folder, sign)).await.ok().flatten();
        }
        let started = Instant::now();
        let result = {
            let (engine, bot, folder, seen_at) = (engine.clone(), bot.clone(), folder.clone(), seen_at.clone());
            tokio::task::spawn_blocking(move || look(&engine, &bot, &folder, &seen_at)).await
        };
        let took = started.elapsed();
        let wait = match result {
            Ok(Ok(())) => {
                failed = 0;
                engine.looked(&bots, &place, now_ms());
                LOOK_EVERY
            }
            Ok(Err(e)) => {
                if failed == 0 {
                    eprintln!("automations: {e}");
                }
                // The folder may come back as another one.
                watcher = None;
                failed += 1;
                engine.trouble(&bots, &place, &e, now_ms());
                events::pause_after(failed)
            }
            Err(e) => {
                report(e.to_string());
                return;
            }
        };
        tokio::select! {
            () = tokio::time::sleep(wait.max(took * REST)) => {}
            changed = asked.changed() => if changed.is_err() { return },
            () = sign.notified(), if watcher.is_some() => tokio::time::sleep(DEBOUNCE.max(took * REST)).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Idle;
    impl crate::automations::BotRunner for Idle {
        fn run(&self, _: &crate::automations::RunRequest) -> Result<String, String> {
            Ok(String::new())
        }
    }

    fn folder(at: &Path, glob: &str, added: bool) -> Folder {
        Folder { folder: at.into(), glob: glob.into(), added }
    }

    /// (what, name) of everything one more look finds.
    fn news(f: &Folder, seen: &mut Seen, now: i64) -> Vec<(What, String)> {
        seen.compare(&f.look(&[]).unwrap(), f.added, now).into_iter().map(|(h, _)| (h.what, h.name)).collect()
    }

    #[test]
    fn finds_new_changed_and_gone_files_and_leaves_out_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for d in ["2026/03", ".git", "node_modules/x", ".hidden"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        fs::write(root.join("old.pdf"), "1").unwrap();
        let (coming, all) = (folder(root, "**/*.pdf", true), folder(root, "**/*", false));
        let (mut a, mut b) = (Seen::default(), Seen::default());
        news(&coming, &mut a, 0);
        news(&all, &mut b, 0);
        for f in ["2026/03/new.PDF", ".git/x.pdf", "node_modules/x/x.pdf", ".hidden/x.pdf", ".x.pdf", "~$x.pdf", "x.pdf.crdownload"] {
            fs::write(root.join(f), "1").unwrap();
        }
        fs::write(root.join("old.pdf"), "longer").unwrap();
        // Linux tells big letters from small ones.
        let new = (What::Added, "2026/03/new.PDF".to_string());
        assert_eq!(news(&coming, &mut a, 1), if cfg!(target_os = "linux") { vec![] } else { vec![new.clone()] });
        assert_eq!(news(&all, &mut b, 1), [new, (What::Changed, "old.pdf".into())]);
        fs::remove_file(root.join("old.pdf")).unwrap();
        assert!(news(&coming, &mut a, 2).is_empty());
        assert_eq!(news(&all, &mut b, 2), [(What::Removed, "old.pdf".into())]);
        assert!(news(&all, &mut b, 3).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_does_not_lead_out_of_the_chosen_folder() {
        let dir = tempfile::tempdir().unwrap();
        let (chosen, foreign, way) = (dir.path().join("chosen"), dir.path().join("foreign"), dir.path().join("way"));
        for d in [&chosen, &foreign] {
            fs::create_dir(d).unwrap();
        }
        fs::write(foreign.join("x.pdf"), "1").unwrap();
        std::os::unix::fs::symlink(&foreign, chosen.join("link")).unwrap();
        assert!(folder(&chosen, "**/*.pdf", true).look(&[]).unwrap().files.is_empty());
        assert!(folder(&chosen, "link/*.pdf", true).look(&[]).is_err());

        // The owner may choose a link, but not get another folder behind it later.
        let engine = Automations::new(&dir.path().join("desk"), Arc::new(Idle), Arc::new(|_, _| {}));
        let seen_at = dir.path().join("seen.json");
        std::os::unix::fs::symlink(&chosen, &way).unwrap();
        look(&engine, "b", &folder(&way, "*.pdf", true), &seen_at).unwrap();
        look(&engine, "b", &folder(&way, "*.pdf", true), &seen_at).unwrap();
        fs::remove_file(&way).unwrap();
        std::os::unix::fs::symlink(&foreign, &way).unwrap();
        assert!(look(&engine, "b", &folder(&way, "*.pdf", true), &seen_at).is_err());
    }

    #[test]
    fn a_folder_that_is_away_is_a_trouble_and_not_a_folder_without_files() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("in");
        fs::create_dir(&at).unwrap();
        let f = folder(&at, "*.pdf", false);
        assert!(f.look(&[]).unwrap().files.is_empty());
        fs::remove_dir(&at).unwrap();
        assert!(f.look(&[]).is_err());
        assert!(validate("*.pdf", "in").is_err() && validate("*.pdf", "/a/../b").is_err() && validate("../*", "").is_err());
        validate("*.pdf", "").unwrap();
    }

    #[test]
    fn a_pattern_without_two_stars_goes_no_deeper_than_it_says() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("src/ui/deep")).unwrap();
        for f in ["src/a.rs", "src/ui/b.rs", "src/ui/deep/c.rs", "d.rs"] {
            fs::write(dir.path().join(f), "").unwrap();
        }
        let files = |glob: &str| folder(dir.path(), glob, true).look(&[]).unwrap().files.into_keys().collect::<Vec<_>>();
        assert_eq!(files("src/*.rs"), ["src/a.rs"]);
        assert_eq!(files("src/*/*.rs"), ["src/ui/b.rs"]);
        assert_eq!(files("src/**/*.rs"), ["src/a.rs", "src/ui/b.rs", "src/ui/deep/c.rs"]);
        assert_eq!(files("missing/*.rs"), Vec::<String>::new());
    }

    #[test]
    fn a_week_counts_runs_and_not_files() {
        let dir = tempfile::tempdir().unwrap();
        for f in ["a.pdf", "b.pdf", "c.txt"] {
            fs::write(dir.path().join(f), "").unwrap();
        }
        let f = folder(dir.path(), "*.pdf", true);
        assert_eq!(f.week(now_ms() + 1_000).unwrap(), 1);
        assert_eq!(f.week(now_ms() + 2 * WEEK_MS).unwrap(), 0);
        assert!(f.newest().unwrap().unwrap().ends_with(".pdf"));
    }

    #[test]
    fn full_queue_folder_keeps_refused_and_does_not_repeat_accepted() {
        let dir = tempfile::tempdir().unwrap();
        let inbox = dir.path().join("inbox");
        fs::create_dir(&inbox).unwrap();
        let told = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let sink = told.clone();
        let engine = Automations::new(
            &dir.path().join("desk"),
            Arc::new(Idle),
            Arc::new(move |run, bot| {
                if bot.is_some() && run.id.starts_with("wake-") {
                    sink.lock().unwrap().push(run.summary.clone());
                }
            }),
        );
        let bot = engine
            .create(crate::automations::BotSpec {
                name: "test".into(),
                triggers: vec![Trigger::FileChange {
                    glob: "*.pdf".into(),
                    folder: inbox.to_str().unwrap().into(),
                    added: true,
                    task: "Read PDF".into(),
                }],
                ..crate::automations::BotSpec::default()
            })
            .unwrap();
        let f = folder(&inbox, "*.pdf", true);
        let seen_at = dir.path().join("seen.json");
        // Baseline look.
        look(&engine, &bot.id, &f, &seen_at).unwrap();

        // Leave room for exactly 1 file.
        let fill: Vec<_> = (0..1_999)
            .map(|i| Happening::new(format!("pre-{i}.pdf|1"), What::Added, format!("pre-{i}.pdf")).in_folder(&inbox))
            .collect();
        assert!(engine.happened(&bot.id, fill, now_ms()).unwrap().is_empty());

        fs::write(inbox.join("a.pdf"), "1").unwrap();
        fs::write(inbox.join("b.pdf"), "2").unwrap();
        look(&engine, &bot.id, &f, &seen_at).unwrap();

        let pic = load(&seen_at).unwrap();
        assert!(pic.seen.0.contains_key("a.pdf"), "accepted file must stay in seen");
        assert!(!pic.seen.0.contains_key("b.pdf"), "refused file must be rolled back from seen");
        assert_eq!(engine.wake_view(&bot).unwrap().waiting, 2_000);
        assert_eq!(told.lock().unwrap().len(), 1);

        // Second look while full does not lose b.pdf and does not repeat the notice.
        look(&engine, &bot.id, &f, &seen_at).unwrap();
        assert!(!load(&seen_at).unwrap().seen.0.contains_key("b.pdf"));
        assert_eq!(told.lock().unwrap().len(), 1);

        // Drain one batch: next look queues only b.pdf, never a.pdf again.
        engine.wake_now(&bot.id, None).unwrap();
        let waiting_before = engine.wake_view(&bot).unwrap().waiting;
        look(&engine, &bot.id, &f, &seen_at).unwrap();
        assert!(load(&seen_at).unwrap().seen.0.contains_key("b.pdf"));
        assert_eq!(engine.wake_view(&bot).unwrap().waiting, waiting_before + 1);
    }
}
