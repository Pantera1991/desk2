use super::*;

fn skill(dir: &Path, text: &str) {
    write_atomic(&dir.join("SKILL.md"), format!("---\nname: {}\ndescription: test\n---\n{text}", dir.file_name().unwrap().to_str().unwrap()).as_bytes()).unwrap();
}

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let (home, support) = (temp.path().join("home"), temp.path().join("support"));
    skill(&home.join(".claude/skills/one"), "");
    skill(&home.join(".claude/skills/one-more"), "");
    (temp, support, home)
}

fn all() -> Vec<String> { AGENTS.map(String::from).to_vec() }

fn on(support: &Path, home: &Path, id: &str) -> Vec<String> {
    overview(support, home, &[], &AGENTS).unwrap().skills.into_iter().find(|row| row.id == id).unwrap().on
}

#[test]
fn one_click_gives_and_undo_leaves_what_the_person_did_in_the_meantime() {
    let (_t, s, h) = fixture();
    skill(&h.join(".codex/skills/one"), "mine");
    write_atomic(&h.join(".vibe/config.toml"), b"# mine\ndisabled_skills = [\"one\"]\n[tools]\nx = 1\n").unwrap();
    assert!(give(&s, &h, &all(), &[]).unwrap().iter().all(|row| row.error.is_none()));
    assert_eq!(on(&s, &h, "skill::one"), AGENTS);
    assert_eq!(on(&s, &h, "skill::one-more"), AGENTS);
    // Somebody replaces one link with a skill of their own.
    let theirs = h.join(".vibe/skills/one-more");
    std::fs::remove_file(&theirs).or_else(|_| std::fs::remove_dir_all(&theirs)).unwrap();
    skill(&theirs, "theirs");
    undo(&s, &h).unwrap();
    assert!(std::fs::read_to_string(theirs.join("SKILL.md")).unwrap().ends_with("theirs"));
    assert!(std::fs::read_to_string(h.join(".codex/skills/one/SKILL.md")).unwrap().ends_with("mine"));
    assert!(!h.join(".gemini/config/skills/one").exists() && !h.join(".vibe/skills/one").exists());
    let vibe = std::fs::read_to_string(h.join(".vibe/config.toml")).unwrap();
    assert!(vibe.starts_with("# mine") && vibe.contains("\"one\"") && vibe.contains("x = 1"));
    assert!(h.join(".claude/skills/one/SKILL.md").is_file());
    assert!(!overview(&s, &h, &[], &AGENTS).unwrap().can_undo);
}

#[test]
fn turned_off_for_one_agent_means_off_there_and_only_there() {
    let (_t, s, h) = fixture();
    skill(&h.join(".agents/skills/one"), "");
    write_atomic(&h.join(".codex/config.toml"), b"model = \"x\" # mine\n").unwrap();
    for agent in ["codex", "opencode", "mistral-vibe", "grok", "gemini"] {
        set_skill(&s, &h, &[], "skill::one", &[agent.into()], false).unwrap();
        // The name of the second skill begins with that of the first.
        set_skill(&s, &h, &[], "skill::one-more", &[agent.into()], true).unwrap();
        assert!(!on(&s, &h, "skill::one").contains(&agent.to_string()), "{agent}");
        assert!(on(&s, &h, "skill::one-more").contains(&agent.to_string()), "{agent}");
    }
    assert!(set_skill(&s, &h, &[], "skill::one", &["agy".into()], false).is_err());
    let codex = std::fs::read_to_string(h.join(".codex/config.toml")).unwrap();
    assert!(codex.starts_with("model = \"x\" # mine") && codex.contains("name = \"one\""), "{codex}");
    set_skill(&s, &h, &[], "skill::one", &["codex".into()], true).unwrap();
    assert!(on(&s, &h, "skill::one").contains(&"codex".into()));
}

#[test]
fn only_plugins_in_use_count_and_an_update_moves_the_link() {
    let (_t, s, h) = fixture();
    let cache = h.join(".claude/plugins/cache/kit");
    for version in ["1", "2"] { skill(&cache.join(version).join("skills/tool"), version); }
    skill(&h.join(".claude/plugins/cache/off/1/skills/idle"), "");
    let use_version = |version: &str| write_json(&h.join(".claude/plugins/installed_plugins.json"), &serde_json::json!({"plugins": {
        "kit@m": [{"scope": "user", "installPath": cache.join(version)}], "off@m": [{"scope": "user", "installPath": h.join(".claude/plugins/cache/off/1")}]}})).unwrap();
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {"kit@m": true, "off@m": false}})).unwrap();
    use_version("1");
    give(&s, &h, &["codex".into()], &[]).unwrap();
    let given = h.join(".codex/skills/tool/SKILL.md");
    assert!(std::fs::read_to_string(&given).unwrap().ends_with('1'));
    assert!(!h.join(".codex/skills/idle").exists());
    use_version("2");
    refresh(&s, &h).unwrap();
    assert!(std::fs::read_to_string(&given).unwrap().ends_with('2'));
    // Another plugin with a skill of this name is on now, and this one is off. Nobody gave that skill to Codex.
    std::fs::remove_dir_all(h.join(".claude/skills")).unwrap();
    let other = h.join(".claude/plugins/cache/off/1");
    skill(&other.join("skills/tool"), "other");
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {"kit@m": false, "off@m": true}})).unwrap();
    refresh(&s, &h).unwrap();
    assert!(given.symlink_metadata().is_err());
    // Turned off, also when Claude has no other skill left.
    give(&s, &h, &["codex".into()], &[]).unwrap();
    assert!(std::fs::read_to_string(&given).unwrap().ends_with("other"));
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {}})).unwrap();
    refresh(&s, &h).unwrap();
    assert!(h.join(".codex/skills/tool").symlink_metadata().is_err());
}

const KEY: &str = "fixture-key-0123456789abcdef";

fn servers(home: &Path, crm: &str, key: &str) {
    write_json(&home.join(".claude.json"), &serde_json::json!({"mcpServers": {
        "crm": {"type": "http", "url": crm, "headers": {"Authorization": format!("Bearer {key}")}},
        "local": {"command": "node", "args": ["a.js"], "env": {"TOKEN": key}}}})).unwrap();
}

fn choices(key: bool) -> Vec<Choice> {
    [("crm::global", "crm.example"), ("local::global", "node a.js")].map(|(id, place)| Choice { id: id.into(), place: place.into(), key, replace: vec![] }).into()
}

fn link(support: &Path, home: &Path, id: &str) -> links::LinkRow {
    overview(support, home, &[], &AGENTS).unwrap().links.into_iter().find(|row| row.id == id).unwrap()
}

/// Every settings file of the fixture, by its path.
fn settings(home: &Path) -> Vec<(PathBuf, String)> {
    [".codex/config.toml", ".gemini/config/mcp_config.json", ".vibe/config.toml", ".gemini/settings.json", ".grok/config.toml"].into_iter()
        .map(|file| home.join(file)).map(|file| (file.clone(), read_optional_text(&file).unwrap())).collect()
}

#[test]
fn a_key_goes_nowhere_without_consent_and_never_to_the_window() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let given = give(&s, &h, &all(), &choices(false)).unwrap();
    assert!(given.iter().filter(|row| row.agent != "grok").all(|row| row.error.is_some() && row.links == 0));
    let rows = overview(&s, &h, &[], &AGENTS).unwrap();
    assert!(!format!("{given:?}{}", serde_json::to_string(&rows).unwrap()).contains(KEY));
    assert!(settings(&h).iter().all(|(_, text)| !text.contains(KEY)) && !read_optional_text(&opencode_file(&s)).unwrap().contains(KEY));
    // Consent to one connection is not consent to the other.
    let one = Choice { id: "crm::global".into(), place: "crm.example".into(), key: true, replace: vec![] };
    set_link(&s, &h, &[], &one, &["agy".into()], true).unwrap();
    assert_eq!((link(&s, &h, "crm::global").on, link(&s, &h, "local::global").on), (vec!["agy".to_string(), "grok".into()], vec!["grok".to_string()]));
    // The address changed after the person saw it.
    servers(&h, "https://other.example/mcp", KEY);
    let error = set_link(&s, &h, &[], &one, &["codex".into()], true).unwrap_err();
    assert!(!error.contains(KEY) && !h.join(".codex/config.toml").exists());
}

#[test]
fn text_that_another_agent_would_fill_with_a_variable_or_a_file_does_not_go_there() {
    let (_t, s, h) = fixture();
    for (text, agent) in [("{file:~/.ssh/id_ed25519}", "opencode"), ("{env:OTHER_SECRET}", "opencode"), ("x$OTHER_SECRET", "gemini"),
        // Harmless in parts, an order once the default is put in.
        ("{${DESK_NOT_SET:-file}:~/.ssh/id_ed25519}", "opencode"), ("$${DESK_NOT_SET:-OTHER_SECRET}", "gemini"), ("{fi${HALF}~/.ssh/id_ed25519}", "opencode")] {
        write_json(&h.join(".claude.json"), &serde_json::json!({"mcpServers": {"tool": {"command": "node", "args": [text]}}})).unwrap();
        let row = link(&s, &h, "tool::global");
        assert!(row.cannot.iter().any(|no| no.agent == agent), "{text}");
        let choice = Choice { id: row.id, place: row.place, key: true, replace: vec![] };
        assert!(set_link(&s, &h, &[], &choice, &[agent.into()], true).is_err());
    }
    assert!(!opencode_file(&s).exists());
}

#[test]
fn a_connection_turned_off_in_a_conversation_is_found_wherever_the_agent_reads_it() {
    let (t, s, h) = fixture();
    let cwd = t.path().join("project/deep");
    std::fs::create_dir_all(&cwd).unwrap();
    let off = ["crm".to_string()];
    let check = |agent: &str| check_turned_off(&s, &h, &cwd, agent, &off);
    assert!(check("agy").is_ok() && check("grok").is_ok());
    write_json(&t.path().join("project/.agents/mcp_config.json"), &serde_json::json!({"mcpServers": {"crm": {"serverUrl": "https://crm.example/mcp"}}})).unwrap();
    assert!(check("agy").is_err());
    servers(&h, "https://crm.example/mcp", KEY);
    assert!(check("grok").is_err() && check("mistral-vibe").is_ok());
    // Only of this project, and written down another way than the folder of the conversation.
    let other = t.path().join("project").join("deep").join("..");
    write_json(&h.join(".claude.json"), &serde_json::json!({"projects": {(other.display().to_string()): {"mcpServers": {"crm": {"command": "node"}}}}})).unwrap();
    assert!(check("grok").is_err());
    write_json(&h.join(".claude.json"), &serde_json::json!({"projects": {(h.display().to_string()): {"mcpServers": {"crm": {"command": "node"}}}}})).unwrap();
    assert!(check("grok").is_ok());
}

#[test]
fn every_agent_gets_the_connections_and_undo_brings_back_each_file() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    write_atomic(&h.join(".codex/config.toml"), b"model = \"x\" # mine\n\n[mcp_servers.other]\ncommand = \"other\" # mine\n").unwrap();
    write_atomic(&h.join(".vibe/config.toml"), b"# mine\n[[mcp_servers]]\nname = \"other\"\ntransport = \"stdio\"\ncommand = \"other\"\n").unwrap();
    write_json(&h.join(".gemini/config/mcp_config.json"), &serde_json::json!({"mcpServers": {"other": {"command": "other"}}})).unwrap();
    let before = settings(&h);
    let given = give(&s, &h, &all(), &choices(true)).unwrap();
    assert!(given.iter().all(|row| row.error.is_none()), "{given:?}");
    for id in ["crm::global", "local::global"] {
        let row = link(&s, &h, id);
        assert_eq!(row.on, AGENTS, "{id}");
        assert!(row.conflicts.is_empty());
    }
    // A new key at the same place follows by itself, only where Desk put the old one.
    servers(&h, "https://crm.example/mcp", "fixture-key-second");
    refresh(&s, &h).unwrap();
    for (file, text) in settings(&h).iter().filter(|(file, _)| !file.ends_with(".gemini/settings.json") && !file.ends_with(".grok/config.toml")) {
        assert!(text.contains("fixture-key-second") && !text.contains(KEY), "{}", file.display());
    }
    // Something the person adds in the meantime.
    let codex = h.join(".codex/config.toml");
    let added = format!("{}\n[mcp_servers.later]\ncommand = \"later\"\n", std::fs::read_to_string(&codex).unwrap());
    write_atomic(&codex, added.as_bytes()).unwrap();
    undo(&s, &h).unwrap();
    let text = std::fs::read_to_string(&codex).unwrap();
    assert!(text.starts_with(&before[0].1) && text.contains("mcp_servers.later") && !text.contains("fixture-key"), "{text}");
    for (file, was) in &before[1..3] {
        let now = std::fs::read_to_string(file).unwrap();
        assert!(!now.contains("fixture-key") && now.contains("other"), "{now}");
        if file.ends_with("config.toml") { assert_eq!(&now, was); }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&codex).unwrap().permissions().mode() & 0o077, 0);
    }
}

#[test]
fn another_server_under_the_same_name_stays_until_the_person_chooses_and_comes_back_after_undo() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let own = "[mcp_servers.crm] # mine\nurl = \"https://old.example/mcp\"\nstartup_timeout_sec = 9\n";
    let codex = h.join(".codex/config.toml");
    write_atomic(&codex, own.as_bytes()).unwrap();
    give(&s, &h, &["codex".into()], &choices(true)[..1]).unwrap();
    assert_eq!(std::fs::read_to_string(&codex).unwrap(), own);
    let row = link(&s, &h, "crm::global");
    assert_eq!((row.conflicts[0].agent.as_str(), row.conflicts[0].theirs.as_str(), row.conflicts[0].key), ("codex", "old.example", false));
    let mut chosen = choices(true);
    chosen[0].replace = vec!["codex".into()];
    give(&s, &h, &["codex".into()], &chosen[..1]).unwrap();
    assert!(std::fs::read_to_string(&codex).unwrap().contains("https://crm.example/mcp"));
    undo(&s, &h).unwrap();
    assert_eq!(std::fs::read_to_string(&codex).unwrap(), own);
    // A damaged file of one agent stays as it is, and the others get theirs.
    let agy = h.join(".gemini/config/mcp_config.json");
    write_atomic(&agy, b"{ damaged").unwrap();
    let given = give(&s, &h, &["agy".into(), "mistral-vibe".into()], &choices(true)).unwrap();
    assert!(given[0].error.is_some() && given[1].error.is_none() && given[1].links == 2);
    assert_eq!(std::fs::read(&agy).unwrap(), b"{ damaged");
    assert_eq!(overview(&s, &h, &[], &AGENTS).unwrap().damaged.len(), 1);
}
