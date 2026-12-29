//! Skills of Claude in the folders of the other agents. There is one source: a link to the folder of Claude, and on
//! Windows, where a link asks for the rights of an administrator, a copy that Desk brings up to date.
use super::super::*;
use super::{Op, rules};

/// A skill that can be given to others, with the name of its folder.
pub(super) struct Source {
    pub folder: String,
    pub dir: PathBuf,
    pub skill: DiscoveredSkill,
    /// Claude has it and it is turned on there.
    pub claude: bool,
}

fn scan(dir: &Path, source: &str, seen: &mut HashSet<String>) -> Vec<DiscoveredSkill> {
    let mut found = Vec::new();
    claude_import::scan_skills_dir(dir, source, None, &mut found, seen);
    found.sort_by(|a, b| a.path.cmp(&b.path));
    found
}

/// Folders of the plugins that are turned on, each in the version in use.
pub(super) fn plugin_dirs(home: &Path) -> Result<Vec<PathBuf>, String> {
    let claude = home.join(".claude");
    let settings = read_json_object(&claude.join("settings.json"))?;
    let installed = read_json_object(&claude.join("plugins/installed_plugins.json"))?;
    let on = |id: &str| settings.get("enabledPlugins").and_then(|plugins| plugins.get(id)).and_then(Value::as_bool) == Some(true);
    let mut dirs = Vec::new();
    for (id, entries) in installed.get("plugins").and_then(Value::as_object).into_iter().flatten() {
        if !on(id) { continue; }
        let entries: Vec<&Value> = entries.as_array().map_or_else(|| vec![entries], |list| list.iter().collect());
        let user = entries.into_iter().find(|entry| matches!(entry["scope"].as_str(), None | Some("user" | "managed")));
        dirs.extend(user.and_then(|entry| entry["installPath"].as_str()).map(PathBuf::from));
    }
    // Plugins that the organisation of the account hands out.
    for account in std::fs::read_dir(claude.join("plugins/synced")).into_iter().flatten().flatten() {
        let root = read_json_object(&account.path().join("manifest.json")).unwrap_or_default();
        for plugin in root.get("plugins").and_then(Value::as_array).into_iter().flatten() {
            let Some(name) = plugin["name"].as_str().filter(|_| plugin["marketplaceKind"] == "org_marketplace") else { continue };
            if name.contains(['/', '\\']) || name.starts_with('.') { continue; }
            dirs.push(account.path().join(plugin["generation"].as_u64().map_or_else(|| name.to_string(), |n| format!("{name}~g{n}"))));
        }
    }
    Ok(dirs)
}

/// What can be given: first the skills of Claude, then those of the person in the folder that agents share.
pub(super) fn sources(support: &Path, home: &Path) -> Result<Vec<Source>, String> {
    let settings = home.join(".claude/settings.json");
    let mut seen = HashSet::new();
    let mut found = scan(&home.join(".claude/skills"), "claude-global", &mut seen);
    for dir in plugin_dirs(home)? { found.extend(scan(&dir.join("skills"), "claude-plugin", &mut seen)); }
    found.extend(scan(&home.join(".agents/skills"), "agents-global", &mut seen));
    let mut folders = HashSet::new();
    let mut out = Vec::new();
    for skill in found {
        if builtin::is_own(support, &skill.path) { continue; }
        let Some(dir) = Path::new(&skill.path).parent().map(Path::to_path_buf) else { continue };
        let Some(folder) = dir.file_name().and_then(|name| name.to_str()).map(str::to_string) else { continue };
        if !folders.insert(folder.clone()) { continue; }
        // A skill of the claude.ai account that somebody linked into the shared folder is still one of Claude.
        let of_claude = skill.source != "agents-global" || dir.canonicalize().is_ok_and(|dir| home.join(".claude").canonicalize().is_ok_and(|claude| dir.starts_with(claude)));
        let claude = of_claude && skill_allowed(&settings, &skill, "claude")?;
        out.push(Source { folder, dir, skill, claude });
    }
    Ok(out)
}

fn holds(dir: &Path, folder: &str) -> bool { dir.join(folder).join("SKILL.md").is_file() }

/// It is in a folder that the agent reads besides its own.
fn shared(home: &Path, agent: &str, folder: &str) -> bool {
    builtin::also_reads(home, agent).iter().any(|dir| holds(dir, folder))
}

fn present(support: &Path, home: &Path, agent: &str, folder: &str) -> bool {
    let own = builtin::own_folders(support, home, agent);
    shared(home, agent, folder) || !own.is_empty() && own.iter().all(|dir| holds(dir, folder))
}

pub(super) fn is_on(support: &Path, home: &Path, agent: &str, source: &Source) -> Result<bool, String> {
    Ok(present(support, home, agent, &source.folder) && rules::allows(support, home, agent, &source.skill)?)
}

/// Still as Desk left it: a link to the same place, or a copy that nobody has changed.
fn untouched(dst: &Path, managed: &ManagedSkill) -> bool {
    let Ok(kind) = dst.symlink_metadata().map(|meta| meta.file_type()) else { return false };
    if managed.symlink { return kind.is_symlink() && std::fs::read_link(dst).is_ok_and(|to| to == Path::new(&managed.source)); }
    kind.is_dir() && dir_fingerprint(dst).is_ok_and(|now| now == managed.fingerprint)
}

pub(super) fn give(support: &Path, home: &Path, agent: &str, source: &Source, op: &mut Op) -> Result<bool, String> {
    let mut changed = false;
    if !present(support, home, agent, &source.folder) {
        let mut manifest = load_manifest(support)?;
        for dir in builtin::own_folders(support, home, agent) {
            if holds(&dir, &source.folder) { continue; }
            std::fs::create_dir_all(&dir).map_err(|_| tr!("Nie można utworzyć folderu skilli.", "The folder of skills cannot be made.").to_string())?;
            let dst = dir.join(&source.folder);
            let Some(managed) = sync_skill_entry(&source.dir, &dst, None, cfg!(unix))? else {
                return Err(tr!("Miejsce na skill {name} zajmuje coś innego. Desk tego nie zmienił.", "Something else stands in the place of the skill {name}. Desk left it alone.").replace("{name}", &source.folder));
            };
            let key = normalize_key(&dir);
            manifest.skill_targets.entry(key.clone()).or_default().insert(source.folder.clone(), managed);
            // One by one, so that a failure later does not leave a link that nobody remembers.
            save_manifest(support, &manifest)?;
            op.skills.push((key, source.folder.clone()));
            changed = true;
        }
    }
    if !rules::allows(support, home, agent, &source.skill)? {
        rules::set(support, home, agent, &source.skill, true)?;
        op.rules.push((agent.into(), source.folder.clone()));
        changed = true;
    }
    Ok(changed)
}

/// Remove what Desk put in this folder. What the person made of it stays, and Desk forgets about it.
pub(super) fn remove(support: &Path, dir: &str, folder: &str) -> Result<(), String> {
    let mut manifest = load_manifest(support)?;
    let Some(managed) = manifest.skill_targets.get_mut(dir).and_then(|skills| skills.remove(folder)) else { return Ok(()) };
    let dst = Path::new(dir).join(folder);
    if untouched(&dst, &managed) { remove_managed_skill(&dst, &managed)?; }
    save_manifest(support, &manifest)
}

pub(super) fn take(support: &Path, home: &Path, agent: &str, source: &Source) -> Result<(), String> {
    // Without a way to skip it nothing may be half done.
    if agent == "agy" && shared(home, agent, &source.folder) { return rules::set(support, home, agent, &source.skill, false); }
    for dir in builtin::own_folders(support, home, agent) { remove(support, &normalize_key(&dir), &source.folder)?; }
    if !present(support, home, agent, &source.folder) { return Ok(()); }
    if agent == "agy" {
        return Err(tr!("Ten skill dodano w Antigravity poza Deskiem. Usuń go w ~/.gemini/config/skills.", "This skill was added to Antigravity outside Desk. Remove it in ~/.gemini/config/skills.").into());
    }
    if rules::allows(support, home, agent, &source.skill)? { rules::set(support, home, agent, &source.skill, false)?; }
    Ok(())
}

/// The plugin that a skill comes from, without its version. A skill of the same name from anywhere else is another skill,
/// and nobody agreed to give that one.
fn plugin_of(home: &Path, dir: &Path) -> Option<PathBuf> {
    let version = dir.parent()?.parent()?;
    if !version.starts_with(home.join(".claude/plugins")) { return None; }
    let name = version.file_name()?.to_str()?;
    let synced = version.starts_with(home.join(".claude/plugins/synced"));
    Some(version.parent()?.join(if synced { name.split("~g").next()? } else { "" }))
}

/// After an update of a plugin its folder has another number, and a copy may be older than its source. What is gone from
/// Claude, or belongs to a plugin that is turned off, goes from the others too.
pub(super) fn refresh(support: &Path, home: &Path) -> Result<(), String> {
    let mut manifest = load_manifest(support)?;
    if manifest.skill_targets.values().all(BTreeMap::is_empty) { return Ok(()); }
    // A folder that cannot be read now is not a folder without skills.
    std::fs::read_dir(home.join(".claude")).map_err(|_| "Nie można odczytać folderu Claude.".to_string())?;
    let current = sources(support, home)?;
    let mut problems = Vec::new();
    for (dir, skills) in &mut manifest.skill_targets {
        for (folder, managed) in std::mem::take(skills) {
            let dst = Path::new(dir).join(&folder);
            if !untouched(&dst, &managed) { continue; }
            let was = PathBuf::from(&managed.source);
            let now = match plugin_of(home, &was) {
                Some(plugin) => current.iter().find(|source| source.folder == folder && plugin_of(home, &source.dir).as_ref() == Some(&plugin)).map(|source| source.dir.clone()),
                None => was.join("SKILL.md").is_file().then(|| was.clone()),
            };
            let done = match now {
                Some(now) if normalize_key(&now) != normalize_key(&dst) => sync_skill_entry(&now, &dst, Some(&managed), cfg!(unix)),
                Some(_) => Ok(Some(managed.clone())),
                None => remove_managed_skill(&dst, &managed).map(|_| None),
            };
            match done {
                Ok(Some(managed)) => { skills.insert(folder, managed); }
                Ok(None) => {}
                Err(problem) => { problems.push(problem); skills.insert(folder, managed); }
            }
        }
    }
    save_manifest(support, &manifest)?;
    if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
}
