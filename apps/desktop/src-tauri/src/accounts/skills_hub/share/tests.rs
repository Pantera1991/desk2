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
    assert!(give(&s, &h, &all()).unwrap().iter().all(|row| row.error.is_none()));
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
    give(&s, &h, &["codex".into()]).unwrap();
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
    give(&s, &h, &["codex".into()]).unwrap();
    assert!(std::fs::read_to_string(&given).unwrap().ends_with("other"));
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {}})).unwrap();
    refresh(&s, &h).unwrap();
    assert!(h.join(".codex/skills/tool").symlink_metadata().is_err());
}
