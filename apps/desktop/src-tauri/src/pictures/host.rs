//! Pictures in the running Desk: the tool of the sessions, the picture in the window and the copy in a project.
use super::run::{self, Fail, Made, Order, Place};
use super::{Pictures, Settings, Way, World};
use crate::artifacts::host as saved;
use crate::artifacts::store::{Draft, Store};
use crate::artifacts::tools::Caller;
use crate::artifacts::{Artifact, Format, Kind};
use crate::{App, accounts, lock, unlocked};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

/// How wide a picture the window may ask for.
const WIDTHS: std::ops::RangeInclusive<u32> = 100..=2000;

pub struct AppPictures(pub Pictures);

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(AppPictures(Pictures::new(support.into())));
}

pub fn settings(app: &AppHandle) -> Settings {
    let layout = crate::layout::load(&app.state::<App>().layout_path);
    Settings { on: layout.pictures, per_chat: layout.pictures_per_chat.clamp(1, super::MAX_PER_CHAT) }
}

struct Desk<'a> {
    app: &'a AppHandle,
    project: String,
    stop: &'a dyn Fn() -> bool,
}

impl World for Desk<'_> {
    fn settings(&self) -> Settings {
        settings(self.app)
    }

    /// Antigravity tells its limits without a model; an account that says nothing is simply tried.
    fn spent(&self, way: Way) -> Option<u64> {
        if way != Way::Antigravity || crate::agents::which("agy").is_none() {
            return None;
        }
        full_until(&crate::usage::agy_usage_json()?, self.now())
    }

    fn run(&self, way: Way, order: &Order) -> Result<Made, Fail> {
        let home = crate::env::home();
        let codex = codex_account(&crate::env::support_dir(), &home);
        run::run(way, order, &Place { find: &crate::agents::which, home, codex, timeout: run::TIMEOUT }, self.stop)
    }

    fn save(&self, name: &str, draft: Draft) -> Result<Artifact, String> {
        let artifact = saved::of(self.app)?.store.create(&self.project, name, Kind::Other, draft)?;
        saved::tell(self.app, artifact.clone(), true);
        Ok(artifact)
    }

    fn stopped(&self) -> bool {
        (self.stop)()
    }

    fn locked(&self) -> bool {
        self.app.state::<lock::Lock>().is_locked()
    }

    fn now(&self) -> u64 {
        chrono::Utc::now().timestamp().max(0) as u64
    }
}

/// When the last of the full windows of the Gemini models, which make the pictures, begins anew.
fn full_until(usage: &Value, now: u64) -> Option<u64> {
    let groups = crate::usage::agy_groups(usage, now);
    let gemini = groups.iter().filter(|(name, _)| name.to_ascii_lowercase().contains("gemini")).flat_map(|(_, windows)| windows);
    gemini.filter(|w| w.used_percent >= 99.5).map(|w| w.resets_at).max()
}

/// The person's default Codex account, or their first one that has a plan. One with a key would pay for every picture.
fn codex_account(support: &Path, home: &Path) -> Option<Vec<(String, String)>> {
    let mut plans: Vec<_> = accounts::list(support, home).into_iter().filter(|a| a.agent == "codex" && a.api_provider.is_none()).collect();
    plans.sort_by_key(|a| !a.is_default);
    accounts::env_for(support, home, "codex", Some(&plans.first()?.id)).ok()
}

/// `make_picture` of a session. `stop`: the agent no longer waits for it.
pub fn tool(app: &AppHandle, mut who: Caller, args: &Value, stop: &dyn Fn() -> bool) -> Result<Value, String> {
    let pictures = app.try_state::<AppPictures>().ok_or_else(|| tr!("Desk jeszcze się uruchamia. Spróbuj za chwilę.", "Desk is still starting. Try again in a moment.").to_string())?;
    who.project = saved::project_of(&who.folder);
    who.lead = saved::lead_of(app, who.tile.as_deref());
    pictures.0.make(&who, args, &Desk { app, project: who.project.clone(), stop })
}

fn no_picture() -> String {
    tr!("Tego obrazka nie ma już w Desku.", "This picture is no longer in Desk.").into()
}

/// A picture among the artifacts, small enough to show.
fn view(store: &Store, id: &str, version: u32, width: u32) -> Result<String, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let known = store.get(id).map_err(|_| no_picture())?;
    if known.format.is_text() || !WIDTHS.contains(&width) {
        return Err(no_picture());
    }
    let (_, bytes) = store.read(id, Some(version)).map_err(|_| no_picture())?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(crate::phone::picture::jpeg(&bytes, width)?)))
}

/// The file of a picture for the phone, which may see the artifacts of every project anyway.
pub fn file_of(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let artifacts = saved::of(app)?;
    let artifact = artifacts.store.get(id).ok().filter(|a| !a.format.is_text()).ok_or_else(no_picture)?;
    artifacts.store.file(id, artifact.latest().n, artifact.format)
}

/// A copy in the folder of the session. It never replaces a file. Answers with its place in that folder.
fn copy_to(store: &Store, id: &str, version: u32, root: &Path, project: &str) -> Result<String, String> {
    let known = store.get(id).ok().filter(|a| !a.format.is_text() && a.project == project).ok_or_else(no_picture)?;
    if project.is_empty() {
        return Err(tr!("Ta rozmowa nie jest w projekcie.", "This conversation is not in a project.").into());
    }
    let (_, bytes) = store.read(id, Some(version)).map_err(|_| no_picture())?;
    write_new(root, &crate::flow::def::slug(&known.name), known.format, &bytes)
}

fn write_new(root: &Path, name: &str, format: Format, bytes: &[u8]) -> Result<String, String> {
    use std::io::Write;
    let failed = |e: std::io::Error| tr!(format!("Nie udało się zapisać obrazka: {e}"), format!("The picture could not be saved: {e}"));
    let folder = tr!("obrazki", "pictures");
    let root = root.canonicalize().map_err(failed)?;
    let place = root.join(folder);
    std::fs::create_dir_all(&place).map_err(failed)?;
    // A link with this name could lead out of the project.
    if place.canonicalize().map_err(failed)? != place {
        return Err(tr!("Folder „obrazki” prowadzi poza projekt.", "The folder \"pictures\" leads out of the project.").into());
    }
    let name = if name.is_empty() { tr!("obrazek", "picture") } else { name };
    for n in 1..1000 {
        let file = if n == 1 { format!("{name}.{}", format.extension()) } else { format!("{name}-{n}.{}", format.extension()) };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(place.join(&file)) {
            Ok(mut to) => {
                to.write_all(bytes).map_err(failed)?;
                return Ok(format!("{folder}/{file}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(failed(e)),
        }
    }
    Err(tr!("W folderze „obrazki” jest już za dużo plików o tej nazwie.", "The folder \"pictures\" has too many files with this name.").into())
}

/// Saves the picture `id` in the folder of a session, for the window and for the phone.
pub fn save_in(app: &AppHandle, id: &str, version: Option<u32>, root: &Path) -> Result<String, String> {
    let artifacts = saved::of(app)?;
    let version = version.map_or_else(|| artifacts.store.get(id).map(|a| a.latest().n), Ok).map_err(|_| no_picture())?;
    copy_to(&artifacts.store, id, version, root, &saved::project_of(root))
}

#[tauri::command(async)]
pub fn picture_view(app: AppHandle, lock: State<lock::Lock>, id: String, version: u32, width: u32) -> Result<String, String> {
    unlocked(&lock)?;
    view(&saved::of(&app)?.store, &id, version, width)
}

#[tauri::command(async)]
pub fn picture_save(app: AppHandle, lock: State<lock::Lock>, id: String, version: u32, root: String) -> Result<String, String> {
    unlocked(&lock)?;
    save_in(&app, &id, Some(version), Path::new(&root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::store::tests::{by, html, png};
    use serde_json::json;

    fn store(tmp: &Path) -> (Store, String) {
        let store = Store::new(tmp.join("artifacts"));
        let draft = Draft { bytes: png(400, 200), format: Format::Png, note: String::new(), author: by("claude"), token: None };
        let id = store.create("/p", "Żółty Latawiec!", Kind::Other, draft).unwrap().id;
        (store, id)
    }

    #[test]
    fn the_window_gets_a_picture_of_the_width_it_shows_and_no_page() {
        let tmp = tempfile::tempdir().unwrap();
        let (store, id) = store(tmp.path());
        use base64::{Engine, engine::general_purpose::STANDARD};
        let url = view(&store, &id, 1, 100).unwrap();
        let bytes = STANDARD.decode(url.strip_prefix("data:image/jpeg;base64,").unwrap()).unwrap();
        assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 100);
        let page = store.create("/p", "A", Kind::Mockup, html("<p>x</p>")).unwrap();
        assert!(view(&store, &page.id, 1, 100).is_err());
        assert!(view(&store, &id, 2, 100).is_err() && view(&store, "../x", 1, 100).is_err() && view(&store, &id, 1, 90_000).is_err());
    }

    #[test]
    fn a_copy_never_replaces_a_file_and_stays_in_its_own_project() {
        let tmp = tempfile::tempdir().unwrap();
        let (store, id) = store(tmp.path());
        let root = tmp.path().join("p");
        std::fs::create_dir(&root).unwrap();
        let first = copy_to(&store, &id, 1, &root, "/p").unwrap();
        assert!(first.starts_with("obrazki/") && first.ends_with(".png"), "{first}");
        std::fs::write(root.join(&first), "mine").unwrap();
        let second = copy_to(&store, &id, 1, &root, "/p").unwrap();
        assert_ne!(first, second);
        assert_eq!(std::fs::read(root.join(&first)).unwrap(), b"mine");
        assert_eq!(std::fs::read(root.join(&second)).unwrap(), png(400, 200));
        assert!(copy_to(&store, &id, 1, &root, "/other").is_err());
        assert!(copy_to(&store, &id, 1, &root, "").is_err());
        #[cfg(unix)]
        {
            let (inside, outside) = (tmp.path().join("q"), tmp.path().join("out"));
            std::fs::create_dir(&inside).unwrap();
            std::fs::create_dir(&outside).unwrap();
            std::os::unix::fs::symlink(&outside, inside.join("obrazki")).unwrap();
            assert!(copy_to(&store, &id, 1, &inside, "/p").is_err());
            assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        }
    }

    #[test]
    fn a_full_window_of_gemini_is_known_without_a_try() {
        let usage = |left: f64| json!({ "command": { "data": { "groups": [
            { "name": "Gemini Models", "buckets": [
                { "window": "5h", "remaining_fraction": left, "reset_time": "2030-01-01T10:00:00Z" },
                { "window": "weekly", "remaining_fraction": 0.4, "reset_time": "2030-01-05T10:00:00Z" }
            ] },
            { "name": "Claude and GPT models", "buckets": [{ "window": "5h", "remaining_fraction": 0.0, "reset_time": "2030-01-01T09:00:00Z" }] }
        ] } } });
        assert_eq!(full_until(&usage(0.0), 1_800_000_000), crate::usage::iso_seconds("2030-01-01T10:00:00Z"));
        assert_eq!(full_until(&usage(0.5), 1_800_000_000), None, "the limit of other models is not this one");
        assert_eq!(full_until(&json!({}), 1_800_000_000), None);
    }
}
