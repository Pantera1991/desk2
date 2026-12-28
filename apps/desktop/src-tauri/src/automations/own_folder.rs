//! A bot works in a project its owner chose, or in a folder of its own inside Desk's data. Never in the folder of
//! Rozmowy, where the owner talks, nor in the folder of another bot. Bots from before that had worked in Rozmowy move out
//! once, at a start, before anything runs. What they use there is copied; nothing there is changed or removed.

use super::{Automations, Bot, BotSpec, Trigger, ensure_private_dir, save_private};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};

/// The folder of plain conversations.
const LOOSE: &str = "rozmowa";
/// Where files wait until all of them are copied. Only Desk writes here.
const STAGE: &str = ".moving";
const MAX_DEPTH: usize = 4;
const MAX_FILES: usize = 100_000;
/// Desk gives the bot its memory itself.
const MEMORY: &str = "MEMORY.md";

/// `std::fs::copy`, or in a test one that fails.
pub(super) type CopyFile<'a> = &'a dyn Fn(&Path, &Path) -> io::Result<u64>;

/// How the move of one bot went.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct Move {
    /// The folder it had worked in.
    pub from: String,
    /// What was copied, relative to `from`.
    pub copied: Vec<String>,
    /// What it goes on using there: files that are not its alone, or that could not be told apart.
    pub left: Vec<String>,
    /// New names of files that lay in its own folder under the name of a copied one.
    pub renamed: Vec<String>,
    /// Why it is still there.
    pub error: Option<String>,
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// Also through a link, and also for a folder that is not there any more.
fn within(path: &Path, root: &Path) -> bool {
    let root = real(root);
    path.ancestors().any(|dir| real(dir).starts_with(&root))
}

fn in_loose(support: &Path, path: &str) -> bool {
    !path.is_empty() && within(Path::new(path), &support.join(LOOSE))
}

/// A folder that no bot gets by choice: the one of Rozmowy, or one that Desk made for a bot.
pub fn is_reserved(support: &Path, path: &str) -> bool {
    in_loose(support, path) || (!path.is_empty() && within(Path::new(path), &support.join("automations")))
}

/// A trigger without a folder watches the project. Without the project it would watch nothing.
fn watch_as_before(spec: &mut BotSpec, project: &str) {
    for trigger in &mut spec.triggers {
        if let Trigger::FileChange { folder, .. } = trigger
            && folder.is_empty()
        {
            *folder = project.into();
        }
    }
}

/// Every bot that is saved goes through here, whoever saves it.
pub(super) fn settle(support: &Path, spec: &mut BotSpec, before: Option<&BotSpec>) {
    let old = before.map(|b| b.project_path.as_str()).filter(|path| in_loose(support, path));
    if spec.project_path.is_empty() || is_reserved(support, &spec.project_path) {
        if let Some(old) = old {
            // It still waits for its move, which takes its files along.
            spec.project_path = old.into();
            return;
        }
        let project = std::mem::take(&mut spec.project_path);
        if !project.is_empty() {
            watch_as_before(spec, &project);
        }
    }
}

/// `name` as a whole word of `text`. `folders`: how the text may write the folder in which it lies.
fn names(text: &str, name: &str, folders: &[(String, String)]) -> bool {
    text.match_indices(name).any(|(at, _)| {
        let (head, tail) = (&text[..at], &text[at + name.len()..]);
        ends_word(tail) && match head.strip_suffix('/') {
            Some(dir) => (dir.ends_with('.') && !dir.ends_with("..")) || folders.iter().any(|(old, _)| dir.ends_with(old.as_str())),
            None => !head.chars().next_back().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.')),
        }
    })
}

/// "notes.md" ends before " ", "," or a full stop, not before "x" or ".bak".
fn ends_word(tail: &str) -> bool {
    let mut after = tail.chars();
    match after.next() {
        Some('.') => !after.next().is_some_and(char::is_alphanumeric),
        Some(c) => !(c.is_alphanumeric() || matches!(c, '_' | '-')),
        None => true,
    }
}

/// How a text may write `from`, and the same for `to`: in full, from "~", and with "\ " for a space.
fn spellings(from: &[&Path], to: &Path, home: &Path) -> Vec<(String, String)> {
    let mut all: Vec<(String, String)> = vec![];
    for old in from {
        let mut both = vec![(old.display().to_string(), to.display().to_string())];
        if let (Ok(old), Ok(new)) = (old.strip_prefix(home), to.strip_prefix(home)) {
            both.push((format!("~/{}", old.display()), format!("~/{}", new.display())));
        }
        for (old, new) in both {
            let escaped = (old.replace(' ', "\\ "), new.replace(' ', "\\ "));
            for pair in [(old, new), escaped] {
                if !all.iter().any(|(old, _)| *old == pair.0) {
                    all.push(pair);
                }
            }
        }
    }
    all
}

/// The full paths of the copied files lead to the copies.
fn lead_to_copies(text: &str, files: &[String], folders: &[(String, String)]) -> String {
    lead(text, files, folders, cfg!(windows))
}

fn lead(text: &str, files: &[String], folders: &[(String, String)], windows: bool) -> String {
    let mut text = text.to_string();
    for (old, new) in folders {
        for (file, slash) in files.iter().flat_map(|file| [(file, "/"), (file, "\\")]) {
            if slash != "/" && !windows {
                continue;
            }
            let file = file.replace('/', slash);
            let (old, new) = (format!("{old}{slash}{file}"), format!("{new}{slash}{file}"));
            let mut out = String::with_capacity(text.len());
            let mut rest = text.as_str();
            while let Some(at) = rest.find(&old) {
                let end = at + old.len();
                out.push_str(&rest[..at]);
                out.push_str(if ends_word(&rest[end..]) { &new } else { &old });
                rest = &rest[end..];
            }
            out.push_str(rest);
            text = out;
        }
    }
    text
}

struct Found {
    /// Relative, with "/".
    path: String,
    link: bool,
}

/// The files of a folder. Hidden folders and packages are not what a bot is told about.
fn files_in(folder: &Path) -> io::Result<Vec<Found>> {
    let mut found = vec![];
    let mut open = VecDeque::from([(folder.to_path_buf(), String::new(), 0)]);
    while let Some((dir, prefix, depth)) = open.pop_front() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if depth == 0 && e.kind() == io::ErrorKind::NotFound => return Ok(found),
            Err(e) => return Err(e),
        };
        for entry in entries {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else { continue };
            let kind = entry.file_type()?;
            let path = format!("{prefix}{name}");
            if kind.is_dir() {
                if depth + 1 < MAX_DEPTH && !name.starts_with('.') && name != "node_modules" {
                    open.push_back((entry.path(), format!("{path}/"), depth + 1));
                }
            } else if name != MEMORY {
                found.push(Found { path, link: kind.is_symlink() });
            }
            if found.len() > MAX_FILES {
                return Err(io::Error::other(tr!("w folderze Rozmów jest za dużo plików", "the folder of Conversations has too many files")));
            }
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

/// Names that stand for many files, such as "report-YYYY-MM-DD.md": which files those are, only the bot knows.
fn patterns(text: &str) -> Vec<String> {
    let mut found: Vec<String> = text
        .split(|c: char| c.is_whitespace() || matches!(c, '`' | '"' | '\'' | ',' | ';' | '(' | ')' | '„' | '”'))
        .map(|word| word.trim_end_matches(['.', ':']))
        .filter(|word| !word.contains('/') && ["*", "<", "{", "YYYY", "RRRR"].iter().any(|mark| word.contains(mark)))
        .filter(|word| word.rsplit_once('.').is_some_and(|(_, end)| (1..=5).contains(&end.len()) && end.bytes().all(|b| b.is_ascii_alphanumeric())))
        .map(str::to_string)
        .collect();
    found.sort();
    found.dedup();
    found
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Plan {
    copy: Vec<String>,
    left: Vec<String>,
}

fn base(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

/// Windows writes a path with "\\" as well; the files here are with "/".
fn with_slashes(text: &str, windows: bool) -> String {
    if windows { text.replace('\\', "/") } else { text.to_string() }
}

/// What of `files` the bot uses, by its prompt and its memory (`text`). `others`: what the other bots there are told.
fn plan(text: &str, files: &[Found], folders: &[(String, String)], others: &[String]) -> Plan {
    let plain = |text: &str| with_slashes(text, cfg!(windows));
    let text = &plain(text);
    let folders: &[(String, String)] = &folders.iter().map(|(old, new)| (plain(old), plain(new))).collect::<Vec<_>>();
    let others: &[String] = &others.iter().map(|other| plain(other)).collect::<Vec<_>>();
    let told = |text: &str, path: &str| {
        names(text, path, folders)
            // "reports/" is the whole folder.
            || path.match_indices('/').any(|(at, _)| names(text, &path[..=at], folders))
    };
    let mut plan = Plan::default();
    for file in files {
        let name = base(&file.path);
        let mut unsure = false;
        if !told(text, &file.path) {
            // Only a name, of a file that lies deeper: it is this one when no other has that name.
            if !file.path.contains('/') || !names(text, name, &[]) {
                continue;
            }
            let same: Vec<&Found> = files.iter().filter(|f| base(&f.path) == name).collect();
            if same.iter().any(|f| told(text, &f.path)) {
                continue;
            }
            unsure = same.len() > 1;
        }
        let shared = others.iter().any(|other| told(other, &file.path));
        if file.link || shared || unsure {
            plan.left.push(file.path.clone());
        } else {
            plan.copy.push(file.path.clone());
        }
    }
    if !files.is_empty() {
        plan.left.extend(patterns(text));
    }
    plan
}

fn stamp(path: &Path) -> io::Result<(u64, std::time::SystemTime)> {
    let meta = std::fs::metadata(path)?;
    Ok((meta.len(), meta.modified()?))
}

fn make_room(path: &Path) -> io::Result<()> {
    path.parent().map_or(Ok(()), std::fs::create_dir_all)
}

fn bring(from: &Path, stage: &Path, files: &[String], copy: CopyFile) -> io::Result<()> {
    for file in files {
        let (old, new) = (from.join(file), stage.join(file));
        make_room(&new)?;
        let before = stamp(&old)?;
        copy(&old, &new)?;
        if stamp(&old)? != before || std::fs::metadata(&new)?.len() != before.0 {
            return Err(io::Error::other(tr!(format!("{file} zmienił się w trakcie kopiowania"), format!("{file} changed while it was copied"))));
        }
    }
    Ok(())
}

/// A free name beside `path`.
fn aside(path: &Path) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let end = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("{stem} ({}){end}", tr!("wcześniejszy", "earlier")) } else { format!("{stem} ({} {n}){end}", tr!("wcześniejszy", "earlier")) };
        let free = path.with_file_name(name);
        if free.symlink_metadata().is_err() {
            return free;
        }
        n += 1;
    }
}

/// Puts the copies in the folder of the bot. A file that lies there under the same name gets another one.
fn hand_over(stage: &Path, workspace: &Path, files: &[String]) -> io::Result<Vec<String>> {
    let mut renamed = vec![];
    for file in files {
        let (ready, place) = (stage.join(file), workspace.join(file));
        make_room(&place)?;
        if place.symlink_metadata().is_ok() {
            // Left by a move that was cut short.
            if place.is_file() && std::fs::read(&place)? == std::fs::read(&ready)? {
                continue;
            }
            let free = aside(&place);
            std::fs::rename(&place, &free)?;
            renamed.push(free.file_name().unwrap_or_default().to_string_lossy().into_owned());
        }
        std::fs::rename(&ready, &place)?;
    }
    Ok(renamed)
}

impl Automations {
    pub(super) fn support(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new(""))
    }

    /// Bots that work in Rozmowy get folders of their own. For a start of Desk, before anything runs. A bot whose move fails
    /// stays where it was, and the next start tries again. Returns the names of those that moved, with what was done.
    pub(super) fn move_out_of_loose(&self, home: &Path, copy: CopyFile) -> Vec<(String, Move)> {
        let mut moved = vec![];
        for bot in self.list() {
            if !in_loose(self.support(), &bot.spec.project_path) || self.store.lock().is_ok_and(|s| s.active_runs.contains_key(&bot.id)) {
                continue;
            }
            match self.move_out(&bot, home, copy) {
                Ok(done) => moved.push((bot.spec.name.clone(), done)),
                Err(why) => {
                    eprintln!("automations: {} stays in the folder of Rozmowy: {why}", bot.id);
                    let stays = Move { from: bot.spec.project_path.clone(), error: Some(why), ..Move::default() };
                    let kept = self.with_store(|s| { s.moves.insert(bot.id.clone(), stays.clone()); Ok(()) });
                    // A full disk refuses this as well: said at least until Desk ends.
                    if kept.is_err() && let Ok(mut state) = self.store.lock() {
                        state.data.moves.insert(bot.id.clone(), stays);
                    }
                }
            }
        }
        moved
    }

    fn move_out(&self, bot: &Bot, home: &Path, copy: CopyFile) -> Result<Move, String> {
        let words = |e: io::Error| e.to_string();
        let from = PathBuf::from(&bot.spec.project_path);
        if bot.spec.triggers.iter().any(|t| matches!(t, Trigger::GitPush { .. } | Trigger::GitPr)) && from.join(".git").exists() {
            return Err(tr!("budzi go repozytorium w tym folderze, wybierz mu projekt", "a repository in this folder wakes it, choose a project for it").into());
        }
        let own = self.support().join("automations").join(&bot.id);
        let (workspace, stage, memory_file) = (own.join("workspace"), own.join(STAGE), own.join(MEMORY));
        let folders = spellings(&[&from, &real(&from)], &workspace, home);
        let memory = match std::fs::read_to_string(&memory_file) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(words(e)),
        };

        let here = real(&from);
        let told: Vec<String> = self.list().into_iter().filter(|b| b.id != bot.id).map(|b| {
            // Who works elsewhere can still be told the full path, and nothing else counts.
            let same = !b.spec.project_path.is_empty() && real(Path::new(&b.spec.project_path)) == here;
            if same { b.spec.prompt } else { only_full_paths(&b.spec.prompt, &folders) }
        }).collect();
        let Plan { copy: files, mut left } = plan(&format!("{}\n{memory}", bot.spec.prompt), &files_in(&from).map_err(words)?, &folders, &told);

        // Only Desk writes here, and what is here comes from a move that was cut short.
        if stage.exists() {
            std::fs::remove_dir_all(&stage).map_err(words)?;
        }
        ensure_private_dir(&workspace)?;
        let brought = bring(&from, &stage, &files, copy).and_then(|()| hand_over(&stage, &workspace, &files));
        let _ = std::fs::remove_dir_all(&stage);
        let renamed = brought.map_err(words)?;

        let mut prompt = lead_to_copies(&bot.spec.prompt, &files, &folders);
        if !left.is_empty() {
            let list = left.iter().map(|file| from.join(file).display().to_string()).collect::<Vec<_>>().join(", ");
            prompt.push_str(&tr!(
                format!("\n\n(Te pliki są poza Twoim folderem i dalej używasz ich tam, gdzie są: {list})"),
                format!("\n\n(These files are outside your folder, and you go on using them where they are: {list})")
            ));
        } else if folders.iter().any(|(old, _)| prompt.contains(old.as_str())) {
            // Told of the folder as a whole: which of its files it means, only the bot knows.
            left.push(".".into());
        }
        let done = Move { from: bot.spec.project_path.clone(), copied: files.clone(), left, renamed, error: None };

        let new_memory = lead_to_copies(&memory, &files, &folders);
        if new_memory != memory {
            save_private(&memory_file, new_memory.as_bytes())?;
        }
        let saved = self.with_store(|s| {
            let bot = s.bots.iter_mut().find(|b| b.id == bot.id).ok_or("no such bot")?;
            let project = std::mem::take(&mut bot.spec.project_path);
            watch_as_before(&mut bot.spec, &project);
            bot.spec.prompt = prompt;
            s.moves.insert(bot.id.clone(), done.clone());
            Ok(())
        });
        if let Err(why) = saved {
            if new_memory != memory {
                let _ = save_private(&memory_file, memory.as_bytes());
            }
            return Err(why);
        }
        Ok(done)
    }

    /// One sentence for the screen of the bot, while something about its folder is not as it should be.
    pub fn folder_note(&self, bot: &Bot) -> Option<String> {
        let moved = self.store.lock().ok()?.data.moves.get(&bot.id)?.clone();
        if let Some(why) = moved.error {
            return (bot.spec.project_path == moved.from).then(|| tr!(
                format!("Bot pracuje jeszcze w folderze Rozmów ({why}). Desk przeniesie go do własnego folderu przy następnym uruchomieniu."),
                format!("The bot still works in the folder of Conversations ({why}). Desk moves it to its own folder at the next start.")
            ));
        }
        let still = bot.spec.project_path.is_empty() && !moved.left.is_empty() && bot.spec.prompt.contains(moved.from.trim_end_matches('/'));
        still.then(|| {
            let what = if moved.left == ["."] { moved.from.clone() } else { moved.left.join(", ") };
            tr!(
                format!("Bot ma własny folder, ale dalej używa w folderze Rozmów: {what}."),
                format!("The bot has its own folder, but still uses in the folder of Conversations: {what}.")
            )
        })
    }
}

/// Desk made the folder, so no agent has to ask whether to trust it: nobody would answer.
pub(super) fn trust(agent: &str, args: &mut Vec<String>, folder: &Path) {
    match agent {
        "codex" => args.insert(1, "--skip-git-repo-check".into()),
        "agy" => {
            let at = args.iter().position(|arg| arg == "--settings").map(|at| at + 1);
            let mut settings = at.and_then(|at| serde_json::from_str(args.get(at)?).ok()).unwrap_or_else(|| serde_json::json!({}));
            settings["trustedWorkspaces"] = serde_json::json!([folder]);
            match at {
                Some(at) if at < args.len() => args[at] = settings.to_string(),
                _ => args.extend(["--settings".into(), settings.to_string()]),
            }
        }
        _ => {}
    }
}

/// The lines of `text` from where they name one of the folders.
fn only_full_paths(text: &str, folders: &[(String, String)]) -> String {
    let mut out = String::new();
    for (old, _) in folders {
        for (at, _) in text.match_indices(old.as_str()) {
            out.push_str(text[at..].lines().next().unwrap_or_default());
            out.push('\n');
        }
    }
    out
}

/// Title and text of the card that tells what moved.
pub(super) fn words(moved: &[(String, Move)]) -> (String, String) {
    let lines: Vec<String> = moved.iter().map(|(name, m)| {
        let mut said = vec![];
        if !m.copied.is_empty() { said.push(format!("{} {}", tr!("skopiowane", "copied"), m.copied.join(", "))); }
        if !m.left.is_empty() { said.push(format!("{} {}", tr!("zostaje na miejscu", "stays in place"), if m.left == ["."] { m.from.clone() } else { m.left.join(", ") })); }
        if !m.renamed.is_empty() { said.push(format!("{} {}", tr!("wcześniejszy plik ma nazwę", "an earlier file is now called"), m.renamed.join(", "))); }
        if said.is_empty() { name.clone() } else { format!("{name} ({})", said.join("; ")) }
    }).collect();
    let lines = lines.join(". ");
    (
        tr!("Boty mają własne foldery", "Bots have their own folders").into(),
        tr!(
            format!("Nie pracują już w folderze Rozmów. Oryginalne pliki zostały tam, gdzie były. {lines}."),
            format!("They no longer work in the folder of Conversations. The original files are where they were. {lines}.")
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::{BotRunner, RunRequest};
    use std::fs;
    use std::sync::Arc;

    struct Nothing;
    impl BotRunner for Nothing {
        fn run(&self, _: &RunRequest) -> Result<String, String> { Ok("done".into()) }
    }

    struct Desk { tmp: tempfile::TempDir }

    impl Desk {
        fn new() -> Desk {
            let tmp = tempfile::tempdir().unwrap();
            fs::create_dir_all(tmp.path().join(LOOSE)).unwrap();
            Desk { tmp }
        }
        fn loose(&self) -> PathBuf { self.tmp.path().join(LOOSE) }
        fn engine(&self) -> Automations { Automations::new(self.tmp.path(), Arc::new(Nothing), Arc::new(|_, _| {})) }
        /// A bot as an earlier Desk saved it.
        fn old_bot(&self, name: &str, prompt: &str, triggers: Vec<Trigger>) -> String {
            let e = self.engine();
            let id = e.create(BotSpec { name: name.into(), prompt: prompt.into(), triggers, ..BotSpec::default() }).unwrap().id;
            let project = self.loose().display().to_string();
            e.with_store(|s| { s.bots.iter_mut().find(|b| b.id == id).unwrap().spec.project_path = project; Ok(()) }).unwrap();
            id
        }
        fn own(&self, id: &str) -> PathBuf { self.tmp.path().join("automations").join(id).join("workspace") }
        fn start(&self) -> Automations {
            let e = self.engine();
            e.move_out_of_loose(Path::new("/nobody"), &|a, b| fs::copy(a, b));
            e
        }
    }

    fn bot(e: &Automations, id: &str) -> Bot { e.list().into_iter().find(|b| b.id == id).unwrap() }

    #[test]
    fn no_bot_is_saved_with_the_folder_of_rozmowy_or_of_another_bot() {
        let desk = Desk::new();
        let e = desk.engine();
        let project = desk.tmp.path().join("shop");
        fs::create_dir_all(&project).unwrap();
        let first = e.create(BotSpec { name: "A".into(), ..BotSpec::default() }).unwrap();
        let others = e.workspace_dir(&first.id).unwrap();
        for folder in [desk.loose(), desk.loose().join("notes"), others] {
            let made = e.create(BotSpec { name: "B".into(), project_path: folder.display().to_string(), ..BotSpec::default() }).unwrap();
            assert_eq!(made.spec.project_path, "", "{}", folder.display());
        }
        let mut spec = first.spec.clone();
        spec.project_path = project.display().to_string();
        assert_eq!(e.update(&first.id, spec.clone()).unwrap().spec.project_path, spec.project_path, "a project the owner chose");
        spec.project_path = desk.loose().display().to_string();
        assert_eq!(e.update(&first.id, spec).unwrap().spec.project_path, "");
    }

    #[test]
    fn a_bot_moves_once_with_the_files_it_names_and_the_originals_stay() {
        let desk = Desk::new();
        let loose = desk.loose();
        for (name, text) in [("history.md", "new"), ("private.md", "of the owner"), ("full.md", "by path")] { fs::write(loose.join(name), text).unwrap(); }
        let watch = Trigger::FileChange { glob: "*.pdf".into(), folder: String::new(), added: true, task: String::new() };
        let id = desk.old_bot("News", &format!("Read history.md, then add to `{}`.", loose.join("full.md").display()), vec![Trigger::Schedule { cron: "0 9 * * *".into() }, watch]);
        // An older file of the same name in its own folder.
        fs::create_dir_all(desk.own(&id)).unwrap();
        fs::write(desk.own(&id).join("history.md"), "older").unwrap();
        fs::write(desk.own(&id).with_file_name(MEMORY), format!("Sources: {}", loose.join("full.md").display())).unwrap();

        let e = desk.start();
        let own = desk.own(&id);
        let spec = bot(&e, &id).spec;
        assert_eq!(spec.project_path, "");
        assert_eq!(e.workspace_dir(&id).unwrap(), own);
        assert_eq!(fs::read_to_string(own.join("history.md")).unwrap(), "new");
        assert!(fs::read_dir(&own).unwrap().any(|f| fs::read_to_string(f.unwrap().path()).unwrap() == "older"), "nothing is overwritten");
        assert!(!own.join("private.md").exists());
        assert!(spec.prompt.contains(&own.join("full.md").display().to_string()) && !spec.prompt.contains(&loose.display().to_string()), "{}", spec.prompt);
        assert!(e.memory(&id).unwrap().contains(&own.join("full.md").display().to_string()));
        assert_eq!(fs::read_to_string(loose.join("history.md")).unwrap(), "new");
        assert!(matches!(&spec.triggers[1], Trigger::FileChange { folder, .. } if *folder == loose.display().to_string()));
        assert_eq!(e.folder_note(&bot(&e, &id)), None);

        // The next start has nothing to do: what the bot wrote since stays.
        fs::write(own.join("history.md"), "written by the bot").unwrap();
        let e = desk.start();
        assert_eq!(fs::read_to_string(own.join("history.md")).unwrap(), "written by the bot");
        assert_eq!(bot(&e, &id).spec, spec);
    }

    #[test]
    fn a_path_as_windows_writes_it_leads_to_the_copy_too() {
        let folders = [(r"C:\Desk\rozmowa".to_string(), r"C:\Desk\bot".to_string())];
        let files = ["full.md".to_string(), "reports/may.md".to_string()];
        let text = r"Add to `C:\Desk\rozmowa\full.md`, C:\Desk\rozmowa\reports\may.md and C:\Desk\rozmowa/full.md, not C:\Desk\rozmowa\full.md.bak";
        assert_eq!(
            lead(text, &files, &folders, true),
            r"Add to `C:\Desk\bot\full.md`, C:\Desk\bot\reports\may.md and C:\Desk\bot/full.md, not C:\Desk\rozmowa\full.md.bak"
        );
        assert_eq!(with_slashes(r"reports\may.md", true), "reports/may.md");
        assert_eq!(with_slashes(r"a\ b", false), r"a\ b");
    }

    #[test]
    fn a_file_of_two_bots_stays_one_file() {
        let desk = Desk::new();
        fs::write(desk.loose().join("shared.md"), "both").unwrap();
        let ids = [desk.old_bot("A", "Write to shared.md", vec![]), desk.old_bot("B", "Read shared.md", vec![])];
        let e = desk.start();
        for id in ids {
            let bot = bot(&e, &id);
            assert_eq!(bot.spec.project_path, "");
            assert!(bot.spec.prompt.contains(&desk.loose().join("shared.md").display().to_string()));
            assert!(!desk.own(&id).join("shared.md").exists());
            assert!(e.folder_note(&bot).unwrap().contains("shared.md"));
        }
    }

    #[test]
    fn a_failed_copy_leaves_the_bot_as_it_was_and_the_next_start_finishes() {
        let desk = Desk::new();
        for name in ["one.md", "two.md"] { fs::write(desk.loose().join(name), name).unwrap(); }
        let id = desk.old_bot("A", "Use one.md and two.md", vec![]);
        let e = desk.engine();
        let before = bot(&e, &id).spec;
        e.move_out_of_loose(Path::new("/nobody"), &|a, b| if a.ends_with("two.md") { Err(io::Error::from(io::ErrorKind::StorageFull)) } else { fs::copy(a, b) });
        assert_eq!(bot(&e, &id).spec, before);
        assert!(!desk.own(&id).join("one.md").exists());
        assert!(e.folder_note(&bot(&e, &id)).is_some());
        // Saving it meanwhile does not lose its files either.
        let mut edited = before.clone();
        (edited.name, edited.project_path) = ("A2".into(), String::new());
        assert_eq!(e.update(&id, edited).unwrap().spec.project_path, before.project_path);

        // Cut short after a part of the files: what lies there is not in the way.
        fs::create_dir_all(desk.own(&id).with_file_name(STAGE)).unwrap();
        fs::write(desk.own(&id).with_file_name(STAGE).join("one.md"), "half").unwrap();
        fs::write(desk.own(&id).join("one.md"), "one.md").unwrap();
        let e = desk.start();
        assert_eq!(bot(&e, &id).spec.project_path, "");
        assert_eq!(fs::read_dir(desk.own(&id)).unwrap().count(), 2);
        assert_eq!(e.folder_note(&bot(&e, &id)), None);
    }

    #[test]
    fn only_whole_names_of_the_right_folder_count() {
        let folders = [("/d/rozmowa".to_string(), "/d/own".to_string())];
        for (text, yes) in [("see a.md.", true), ("`a.md`", true), ("./a.md", true), ("/d/rozmowa/a.md", true), ("data.md", false), ("a.md.bak", false), ("../a.md", false), ("/other/a.md", false)] {
            assert_eq!(names(text, "a.md", &folders), yes, "{text}");
        }
        let files = ["a.md", "x/b.md", "y/b.md", "x/c.md", "reports/1.md"].map(|p| Found { path: p.into(), link: false });
        assert_eq!(plan("c.md, b.md, all of reports/ and day-YYYY.md", &files, &folders, &[]), Plan {
            copy: vec!["x/c.md".into(), "reports/1.md".into()],
            left: vec!["x/b.md".into(), "y/b.md".into(), "day-YYYY.md".into()],
        });
    }
}
