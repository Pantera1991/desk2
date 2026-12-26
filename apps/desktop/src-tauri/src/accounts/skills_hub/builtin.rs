//! Skills that come with Desk. Their files live in Desk's own folder, and each
//! agent gets a link (a copy on Windows) in the folder where it looks for skills.
//! What a person keeps there under the same name is never changed or removed.
use super::*;

struct Shipped {
    name: &'static str,
    text: &'static str,
}

const SHIPPED: &[Shipped] = &[Shipped { name: MOCKUPS, text: include_str!("../../../skills/desk-mockups/SKILL.md") }];

/// Named in the description of `save_artifact`, for agents that have no skills.
pub(crate) const MOCKUPS: &str = "desk-mockups";
pub(super) const SOURCE: &str = "desk-builtin";
const ROOT: &str = "builtin-skills";
const STATE: &str = "builtin-skills.json";
const AGENTS: [&str; 7] = ["claude", "codex", "gemini", "agy", "grok", "opencode", "mistral-vibe"];

#[derive(Default, Serialize, Deserialize)]
struct State {
    /// skill -> agents it is turned off for. Kept over updates.
    #[serde(default)]
    off: BTreeMap<String, BTreeSet<String>>,
    /// skills folder -> skill -> what Desk put there.
    #[serde(default)]
    placed: BTreeMap<String, BTreeMap<String, ManagedSkill>>,
}

impl State {
    fn read(support: &Path) -> Result<Self, String> {
        let text = read_optional_text(&support.join(STATE))?;
        if text.is_empty() { return Ok(Self::default()); }
        serde_json::from_str(&text).map_err(|_| "Nie można odczytać ustawień wbudowanych skilli.".into())
    }

    fn write(&self, support: &Path) -> Result<(), String> {
        write_atomic(&support.join(STATE), &serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?)
    }

    fn is_off(&self, skill: &str, agent: &str) -> bool {
        self.off.get(skill).is_some_and(|agents| agents.contains(agent))
    }

    fn placed(&self, dir: &Path, name: &str) -> Option<&ManagedSkill> {
        self.placed.get(&normalize_key(dir))?.get(name)
    }
}

fn source(support: &Path, name: &str) -> PathBuf {
    support.join(ROOT).join(name)
}

/// Whether a discovered skill is Desk's own, also when it was found through the folder of an agent.
pub(crate) fn is_own(support: &Path, skill_md: &str) -> bool {
    let Some(dir) = Path::new(skill_md).parent() else { return false };
    let Some(name) = dir.file_name().and_then(|n| n.to_str()) else { return false };
    if !SHIPPED.iter().any(|s| s.name == name) { return false; }
    let state = State::read(support).unwrap_or_default();
    dir.parent().is_some_and(|skills| ours(dir, name, state.placed(skills, name)).is_some())
}

/// What Desk itself put at `dst`, or `None` when nothing is there or it belongs to the person.
fn ours(dst: &Path, name: &str, placed: Option<&ManagedSkill>) -> Option<ManagedSkill> {
    let kind = dst.symlink_metadata().ok()?.file_type();
    if kind.is_symlink() {
        let target = std::fs::read_link(dst).ok()?;
        return target.ends_with(Path::new(ROOT).join(name))
            .then(|| ManagedSkill { source: target.display().to_string(), fingerprint: String::new(), symlink: true });
    }
    // A copy somebody has changed since is theirs now.
    placed.filter(|p| !p.symlink && dir_fingerprint(dst).is_ok_and(|now| now == p.fingerprint)).cloned()
}

/// The skills folders of `agent`, only where the agent has already been set up.
fn folders(support: &Path, home: &Path, agent: &str) -> Vec<PathBuf> {
    let custom = |var: &str| std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute() && home == crate::env::home());
    let accounts = |agent: &str| list(support, home).into_iter().filter(|a| a.agent == agent).map(|a| PathBuf::from(a.dir)).collect::<Vec<_>>();
    let roots = match agent {
        "claude" | "codex" => accounts(agent),
        "gemini" => accounts(agent).into_iter().map(|dir| dir.join(".gemini")).collect(),
        "agy" => vec![home.join(".gemini/config")],
        "grok" => vec![grok::user_dir(home)],
        // An API account has a configuration folder of its own.
        "opencode" => std::iter::once(home.join(".config/opencode"))
            .chain(accounts(agent).into_iter().map(|dir| dir.join("config/opencode"))).collect(),
        "mistral-vibe" => vec![custom("VIBE_HOME").unwrap_or_else(|| home.join(".vibe"))],
        _ => vec![],
    };
    let mut dirs: Vec<PathBuf> = roots.into_iter().filter(|root| root.is_dir()).map(|root| root.join("skills")).collect();
    dirs.sort();
    dirs.dedup();
    dirs
}

/// Give `agent` the skill. Returns whether at least one of its folders has it now.
fn place(support: &Path, home: &Path, state: &mut State, name: &str, agent: &str) -> Result<bool, String> {
    let src = source(support, name);
    let mut has = false;
    for dir in folders(support, home, agent) {
        std::fs::create_dir_all(&dir).map_err(|_| "Nie można utworzyć folderu skilli.".to_string())?;
        let dst = dir.join(name);
        let previous = ours(&dst, name, state.placed(&dir, name));
        let key = normalize_key(&dir);
        if let Some(now) = sync_skill_entry(&src, &dst, previous.as_ref(), cfg!(unix))? {
            state.placed.entry(key).or_default().insert(name.into(), now);
            has = true;
        } else if let Some(skills) = state.placed.get_mut(&key) {
            skills.remove(name);
        }
    }
    Ok(has)
}

fn take_away(state: &mut State, dir: &Path, name: &str) -> Result<(), String> {
    let dst = dir.join(name);
    if let Some(own) = ours(&dst, name, state.placed(dir, name)) { remove_managed_skill(&dst, &own)?; }
    if let Some(skills) = state.placed.get_mut(&normalize_key(dir)) { skills.remove(name); }
    Ok(())
}

fn write_sources(support: &Path) -> Result<(), String> {
    for skill in SHIPPED {
        let file = source(support, skill.name).join("SKILL.md");
        if read_optional_text(&file).ok().as_deref() != Some(skill.text) { write_atomic(&file, skill.text.as_bytes())?; }
    }
    Ok(())
}

/// On the start of Desk and after a new account: every agent gets the skills it has not turned off.
/// One agent whose folder cannot be written does not keep the others from theirs.
pub(crate) fn install(support: &Path, home: &Path) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        write_sources(support)?;
        let mut state = State::read(support)?;
        // A skill that this version no longer brings.
        let gone: Vec<(String, String)> = state.placed.iter()
            .flat_map(|(dir, skills)| skills.keys().map(|name| (dir.clone(), name.clone())))
            .filter(|(_, name)| !SHIPPED.iter().any(|s| s.name == name)).collect();
        let mut problems = Vec::new();
        for (dir, name) in gone { problems.extend(take_away(&mut state, Path::new(&dir), &name).err()); }
        for skill in SHIPPED {
            for agent in AGENTS {
                if !state.is_off(skill.name, agent) { problems.extend(place(support, home, &mut state, skill.name, agent).err()); }
            }
        }
        state.write(support)?;
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// OpenCode and Grok also read the folder of Claude, so for them a rule in their configuration decides too.
fn reads_claude(agent: &str) -> bool {
    matches!(agent, "opencode" | "grok")
}

fn allowed(support: &Path, home: &Path, skill: &DiscoveredSkill, agent: &str) -> Result<bool, String> {
    match agent {
        "opencode" => skill_allowed(&opencode_file(support), skill, agent),
        "grok" => grok::skill_enabled(home, &skill.name),
        _ => Ok(true),
    }
}

/// The rows of the Skills screen, in place of the links that were found in the folders of agents.
pub(super) fn rows(support: &Path, home: &Path, found: &mut Vec<DiscoveredSkill>) -> Result<(), String> {
    found.retain(|skill| !is_own(support, &skill.path));
    let state = State::read(support)?;
    for shipped in SHIPPED {
        let (_, description) = claude_import::parse_skill_frontmatter(shipped.text);
        let mut row = DiscoveredSkill {
            id: format!("{SOURCE}::{}", shipped.name),
            name: shipped.name.into(),
            description: description.unwrap_or_default(),
            path: source(support, shipped.name).join("SKILL.md").display().to_string(),
            source: SOURCE.into(),
            project_path: None,
            has_scripts: false,
            synced_agents: vec![],
            inject_mode: "auto-inject".into(),
            content: Some(shipped.text.into()),
        };
        for agent in AGENTS {
            let has = !state.is_off(shipped.name, agent)
                && folders(support, home, agent).iter().any(|dir| ours(&dir.join(shipped.name), shipped.name, state.placed(dir, shipped.name)).is_some());
            if has && allowed(support, home, &row, agent)? { row.synced_agents.push(agent.into()); }
        }
        found.push(row);
    }
    Ok(())
}

/// The switch of one agent. The caller holds the lock of the accounts.
pub(super) fn set(support: &Path, home: &Path, skill: &DiscoveredSkill, agent: &str, enabled: bool) -> Result<(), String> {
    if !AGENTS.contains(&agent) { return Err("Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into()); }
    let name = skill.name.as_str();
    let mut state = State::read(support)?;
    if enabled {
        write_sources(support)?;
        if !place(support, home, &mut state, name, agent)? {
            let taken = folders(support, home, agent).iter().any(|dir| dir.join(name).symlink_metadata().is_ok());
            return Err(if taken { "Folder skilla został utworzony poza Desk. Nie zostanie nadpisany ani usunięty." } else { "Tego agenta nie ma jeszcze na tym komputerze." }.into());
        }
        if let Some(agents) = state.off.get_mut(name) { agents.remove(agent); }
    } else {
        // Two agents can share one folder through a link. It stays while the other one uses it.
        let used: BTreeSet<String> = AGENTS.into_iter().filter(|other| *other != agent && !state.is_off(name, other))
            .flat_map(|other| folders(support, home, other)).map(|dir| normalize_key(&dir)).collect();
        let (shared, own): (Vec<_>, Vec<_>) = folders(support, home, agent).into_iter().partition(|dir| used.contains(&normalize_key(dir)));
        if !shared.is_empty() && !reads_claude(agent) {
            return Err("Ten agent ma wspólny folder skilli z innym agentem. Wyłącz skill najpierw u tamtego.".into());
        }
        for dir in own { take_away(&mut state, &dir, name)?; }
        state.off.entry(name.into()).or_default().insert(agent.into());
    }
    state.write(support)?;
    if reads_claude(agent) && allowed(support, home, skill, agent)? != enabled {
        return if agent == "grok" { grok::set_skill(home, name, enabled) } else { skill_config(support, home, skill, agent, enabled) };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const ID: &str = "desk-builtin::desk-mockups";

    /// A temporary home where every agent has been set up.
    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("support"), t.path().join("home"));
        for dir in [".claude", ".codex", ".gemini/config", ".grok", ".config/opencode", ".vibe"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        (t, support, home)
    }

    fn at(home: &Path, agent: &str) -> PathBuf {
        home.join(match agent {
            "claude" => ".claude",
            "codex" => ".codex",
            "gemini" => ".gemini",
            "agy" => ".gemini/config",
            "grok" => ".grok",
            "opencode" => ".config/opencode",
            _ => ".vibe",
        }).join("skills").join(MOCKUPS)
    }

    fn row(support: &Path, home: &Path) -> DiscoveredSkill {
        let mut all = load(support, home, &[]).unwrap().summary.skills;
        all.retain(|s| s.source == SOURCE);
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    #[test]
    fn every_agent_gets_the_skill_where_it_looks_for_skills() {
        let (_t, support, home) = fixture();
        let second = super::super::super::add(&support, &home, "claude", "Second").unwrap().account.dir;
        install(&support, &home).unwrap();
        for agent in AGENTS {
            let text = std::fs::read_to_string(at(&home, agent).join("SKILL.md")).unwrap();
            assert_eq!(text, SHIPPED[0].text, "{agent}");
        }
        assert!(Path::new(&second).join("skills").join(MOCKUPS).join("SKILL.md").is_file());
        let row = row(&support, &home);
        assert_eq!(row.synced_agents, AGENTS);
        assert_eq!(row.content.as_deref(), Some(SHIPPED[0].text));
        // The links in the folders of agents are not listed again as skills of the person.
        assert_eq!(load(&support, &home, &[]).unwrap().summary.skills.len(), 1);
    }

    #[test]
    fn an_agent_that_was_never_set_up_gets_no_folder() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("support"), t.path().join("home"));
        std::fs::create_dir_all(home.join(".vibe")).unwrap();
        install(&support, &home).unwrap();
        let there: Vec<_> = std::fs::read_dir(&home).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(there, [".vibe"]);
        assert_eq!(row(&support, &home).synced_agents, ["mistral-vibe"]);
        assert!(toggle(&support, &home, &[], "skill", ID, "codex", true).is_err());
    }

    #[test]
    fn turned_off_for_one_agent_stays_off_after_an_update_and_comes_back() {
        let (_t, support, home) = fixture();
        install(&support, &home).unwrap();
        for agent in AGENTS {
            toggle(&support, &home, &[], "skill", ID, agent, false).unwrap();
            // The next version brings another text and installs again.
            std::fs::write(source(&support, MOCKUPS).join("SKILL.md"), "an older text").unwrap();
            install(&support, &home).unwrap();
            assert!(at(&home, agent).symlink_metadata().is_err(), "{agent}");
            let on = row(&support, &home).synced_agents;
            assert!(!on.contains(&agent.to_string()) && on.len() == AGENTS.len() - 1, "{agent}: {on:?}");
            toggle(&support, &home, &[], "skill", ID, agent, true).unwrap();
            assert_eq!(row(&support, &home).synced_agents, AGENTS, "{agent}");
            assert_eq!(std::fs::read_to_string(at(&home, agent).join("SKILL.md")).unwrap(), SHIPPED[0].text);
        }
    }

    #[test]
    fn agents_that_also_read_the_folder_of_claude_are_told_no_in_their_configuration() {
        let (_t, support, home) = fixture();
        install(&support, &home).unwrap();
        assert!(!opencode_file(&support).exists() && !home.join(".grok/config.toml").exists(), "installing edits no configuration");
        toggle(&support, &home, &[], "skill", ID, "opencode", false).unwrap();
        toggle(&support, &home, &[], "skill", ID, "grok", false).unwrap();
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert_eq!(opencode_skill_rules(&support).unwrap()[MOCKUPS], "deny");
        assert!(std::fs::read_to_string(home.join(".grok/config.toml")).unwrap().contains(MOCKUPS));
    }

    #[test]
    fn a_skill_of_the_person_under_the_same_name_is_left_alone() {
        let (t, support, home) = fixture();
        write_atomic(&at(&home, "claude").join("SKILL.md"), b"mine").unwrap();
        install(&support, &home).unwrap();
        assert!(toggle(&support, &home, &[], "skill", ID, "claude", true).is_err());
        toggle(&support, &home, &[], "skill", ID, "claude", false).unwrap();
        assert_eq!(std::fs::read_to_string(at(&home, "claude").join("SKILL.md")).unwrap(), "mine");
        let all = load(&support, &home, &[]).unwrap().summary.skills;
        assert_eq!(all.iter().filter(|s| s.source == "claude-global").count(), 1);

        // The person put a skill of their own in place of the one of Desk.
        let own = t.path().join("own");
        write_atomic(&own.join("SKILL.md"), b"also mine").unwrap();
        let dst = at(&home, "codex");
        if cfg!(unix) { std::fs::remove_file(&dst).unwrap() } else { std::fs::remove_dir_all(&dst).unwrap() }
        if cfg!(unix) { create_symlink(&own, &dst).unwrap() } else { copy_dir_contents(&own, &dst).unwrap() }
        install(&support, &home).unwrap();
        toggle(&support, &home, &[], "skill", ID, "codex", false).unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("SKILL.md")).unwrap(), "also mine");
    }

    #[test]
    fn sharing_the_skills_of_claude_does_not_bring_it_back() {
        let (_t, support, home) = fixture();
        let codex = PathBuf::from(super::super::super::add(&support, &home, "codex", "Second").unwrap().account.dir);
        install(&support, &home).unwrap();
        assert_eq!(sync_shared(&support, &home, &[]).unwrap().skills, 0);
        assert!(codex.join("skills").join(MOCKUPS).join("SKILL.md").is_file());
        toggle(&support, &home, &[], "skill", ID, "codex", false).unwrap();
        sync_shared(&support, &home, &[]).unwrap();
        assert!(codex.join("skills").join(MOCKUPS).symlink_metadata().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_two_agents_share_keeps_the_skill_while_one_of_them_uses_it() {
        let (_t, support, home) = fixture();
        std::fs::create_dir_all(home.join(".claude/skills")).unwrap();
        create_symlink(&home.join(".claude/skills"), &home.join(".codex/skills")).unwrap();
        install(&support, &home).unwrap();
        assert!(toggle(&support, &home, &[], "skill", ID, "codex", false).is_err());
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert_eq!(row(&support, &home).synced_agents, AGENTS);
    }

    #[cfg(unix)]
    #[test]
    fn a_dead_link_of_an_earlier_desk_is_repaired_and_a_dropped_skill_is_removed() {
        let (t, support, home) = fixture();
        std::fs::create_dir_all(home.join(".claude/skills")).unwrap();
        create_symlink(&t.path().join("old").join(ROOT).join(MOCKUPS), &at(&home, "claude")).unwrap();
        let dropped = home.join(".claude/skills/desk-old");
        create_symlink(&source(&support, "desk-old"), &dropped).unwrap();
        let mut state = State::default();
        state.placed.entry(normalize_key(&home.join(".claude/skills"))).or_default()
            .insert("desk-old".into(), ManagedSkill { source: String::new(), fingerprint: String::new(), symlink: true });
        state.write(&support).unwrap();
        install(&support, &home).unwrap();
        assert!(at(&home, "claude").join("SKILL.md").is_file());
        assert!(dropped.symlink_metadata().is_err());
    }

    /// Prepares a home to ask the real programs of agents what they see in it:
    /// `DESK_SKILLS_HOME=<empty folder> DESK_SKILLS_OFF=opencode,grok cargo test --lib skills_for_real_agents -- --ignored`
    #[test]
    #[ignore = "writes to the folder in DESK_SKILLS_HOME"]
    fn skills_for_real_agents() {
        let home = PathBuf::from(std::env::var("DESK_SKILLS_HOME").unwrap());
        assert_ne!(home, crate::env::home());
        let support = home.join("desk");
        for dir in [".claude", ".codex", ".gemini/config", ".grok", ".config/opencode", ".vibe"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        install(&support, &home).unwrap();
        for agent in std::env::var("DESK_SKILLS_OFF").unwrap_or_default().split(',').filter(|a| !a.is_empty()) {
            toggle(&support, &home, &[], "skill", ID, agent, false).unwrap();
        }
    }

    #[test]
    fn the_shipped_text_is_short_and_has_what_agents_choose_a_skill_by() {
        let text = SHIPPED[0].text;
        let (name, description) = claude_import::parse_skill_frontmatter(text);
        assert_eq!(name.as_deref(), Some(MOCKUPS));
        let description = description.unwrap();
        assert!(description.len() < 1024 && ["mockup", "makieta", "new screen", "redesign"].iter().all(|w| description.contains(w)));
        assert!(text.lines().count() <= 60);
        for page in [
            "https://developer.apple.com/design/human-interface-guidelines/layout",
            "https://m3.material.io/foundations/layout/canonical-examples/overview",
            "https://ant.design/docs/spec/layout",
            "https://fluent2.microsoft.design/layout",
            "https://atlassian.design/foundations/spacing",
            "https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview",
        ] {
            assert_eq!(text.lines().filter(|l| l.starts_with("- ") && l.contains(page)).count(), 1, "{page}");
        }
    }
}
