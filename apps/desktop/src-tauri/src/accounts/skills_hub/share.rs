//! „Give the others the same as Claude”: who has what, giving it with one click, and taking exactly that back.
use super::*;
mod links;
mod rules;
mod skills;
pub(super) use rules::{codex_allows, codex_text, vibe_dir};

/// Agents that can take skills and servers from Claude, in the order of the screen.
pub(crate) const AGENTS: [&str; 6] = ["codex", "agy", "opencode", "mistral-vibe", "grok", "gemini"];
const STATE: &str = "share.json";
/// How many clicks on „Give” can be undone.
const KEPT: usize = 5;

/// What one click added, and nothing else.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Op {
    /// folder of an agent, folder of the skill.
    #[serde(default)]
    skills: Vec<(String, String)>,
    /// agent, folder of a skill that its settings had turned off.
    #[serde(default)]
    rules: Vec<(String, String)>,
    #[serde(default)]
    links: Vec<mcp_entry::Change>,
}

impl Op {
    fn is_empty(&self) -> bool { self.skills.is_empty() && self.rules.is_empty() && self.links.is_empty() }
}

/// The person agreed that these agents get the key of a connection, at this place and no other.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Consent { place: String, agents: BTreeSet<String> }

/// It can hold the key of an entry that was replaced, so that it can be put back. It never goes to the window.
#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    done: Vec<Op>,
    /// „Keep them the same” was turned off.
    #[serde(default)]
    apart: bool,
    /// Who got everything with the last click. Nobody: there is nothing to keep the same.
    #[serde(default)]
    agents: BTreeSet<String>,
    /// Folders of skills and ids of connections that the person has already decided about.
    #[serde(default)]
    known_skills: BTreeSet<String>,
    #[serde(default)]
    known_links: BTreeSet<String>,
    #[serde(default)]
    only_claude: BTreeSet<String>,
    #[serde(default)]
    consents: BTreeMap<String, Consent>,
}

impl State {
    fn read(support: &Path) -> Result<Self, String> {
        let text = read_optional_text(&support.join(STATE))?;
        if text.is_empty() { return Ok(Self::default()); }
        serde_json::from_str(&text).map_err(|_| "Nie można odczytać zapisu wspólnych skilli.".into())
    }

    fn write(&self, support: &Path) -> Result<(), String> {
        write_atomic(&support.join(STATE), &serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?)
    }

    fn agree(&mut self, id: &str, place: &str, agent: &str) {
        let consent = self.consents.entry(id.into()).or_default();
        if consent.place != place { *consent = Consent { place: place.into(), agents: BTreeSet::new() }; }
        consent.agents.insert(agent.into());
    }

    fn remember(&mut self, op: Op) {
        if op.is_empty() { return; }
        self.done.push(op);
        let old = self.done.len().saturating_sub(KEPT);
        self.done.drain(..old);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRow {
    pub id: String,
    pub name: String,
    pub about: String,
    pub path: String,
    pub scripts: bool,
    /// "claude", "shared", "builtin", "grok" or "project".
    pub kind: &'static str,
    pub project: Option<String>,
    /// Claude uses it now.
    pub claude: bool,
    pub on: Vec<String>,
    /// Agents whose switch cannot be moved here.
    pub locked: Vec<String>,
    /// The whole text of a skill that comes with Desk.
    pub content: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// Agents on this computer, and those that are not.
    pub agents: Vec<String>,
    pub missing: Vec<String>,
    pub skills: Vec<SkillRow>,
    pub links: Vec<links::LinkRow>,
    /// Agents whose settings cannot be read.
    pub damaged: Vec<links::Cannot>,
    /// Names of what stays with Claude: connectors of its account, and plugins with more than skills.
    pub connectors: Vec<String>,
    pub plugins: Vec<String>,
    pub can_undo: bool,
    pub keep: bool,
    /// Connections that came to Claude after the others got the same.
    pub waiting: Vec<String>,
}

/// One connection of a click on „Give”.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    pub id: String,
    /// What the person saw, so that a change in the meantime does not get their consent.
    pub place: String,
    pub key: bool,
    /// Agents where the settings of Claude take the place of their own.
    pub replace: Vec<String>,
}

/// What one agent got.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Given {
    pub agent: String,
    pub skills: usize,
    pub links: usize,
    pub error: Option<String>,
    /// The settings file that could not be changed, for „Show the file”.
    pub file: Option<String>,
}

/// Agents whose program is on this computer.
pub(crate) fn installed() -> Vec<&'static str> {
    AGENTS.into_iter().filter(|id| {
        let entry = if *id == "agy" { "antigravity" } else { *id };
        crate::agent_catalog::CATALOG.iter().find(|agent| agent.id == entry).is_some_and(|agent| crate::agents::which(agent.cmd).is_some())
    }).collect()
}

fn known(agent: &str) -> Result<&'static str, String> {
    AGENTS.into_iter().find(|id| *id == agent).ok_or_else(|| "Ten agent nie ma obsługiwanej ścieżki zapisu konfiguracji.".into())
}

/// Connections that Desk can test, also those of plugins.
pub(super) fn specs(support: &Path, home: &Path) -> Result<Vec<McpSpec>, String> {
    Ok(links::sources(support, home)?.into_iter().map(|source| source.spec).collect())
}

/// A conversation where a connection was turned off must not start while the agent has it in its own settings.
pub(crate) fn check_turned_off(support: &Path, home: &Path, cwd: &Path, agent: &str, names: &[String]) -> Result<(), String> {
    if names.is_empty() || !AGENTS.contains(&agent) { return Ok(()); }
    match mcp_entry::reachable(support, home, cwd, agent, names)? {
        None => Ok(()),
        Some(name) => Err(tr!("W tej rozmowie wyłączono połączenie {name}, a ten agent nie umie wyłączyć go tylko tutaj. Włącz je w tej rozmowie albo wyłącz temu agentowi na ekranie „Skille i połączenia”.", "The connection {name} is turned off in this conversation, and this agent cannot turn it off only here. Turn it on in this conversation, or turn it off for this agent on the screen “Skills & connections”.").replace("{name}", name)),
    }
}

/// What an account of claude.ai has, as Claude itself wrote it down.
fn connectors(home: &Path) -> Vec<String> {
    let root = read_json_object(&home.join(".claude.json")).unwrap_or_default();
    let mut names: Vec<String> = root.get("claudeAiMcpEverConnected").and_then(Value::as_array).into_iter().flatten()
        .filter_map(Value::as_str).map(|name| name.trim_start_matches("claude.ai ").to_string()).collect();
    names.sort();
    names.dedup();
    names
}

/// Plugins with commands, hooks, helpers or servers of their own kind, which only Claude can use.
fn whole_plugins(home: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for dir in skills::plugin_dirs(home)? {
        let own_server = read_optional_text(&dir.join(".mcp.json")).is_ok_and(|text| text.contains("CLAUDE_PLUGIN"));
        if !own_server && !["commands", "hooks", "agents", ".lsp.json"].iter().any(|part| dir.join(part).exists()) { continue; }
        let manifest = read_json_object(&dir.join(".claude-plugin/plugin.json")).unwrap_or_default();
        names.extend(manifest.get("name").and_then(Value::as_str).map(str::to_string));
    }
    names.sort();
    names.dedup();
    Ok(names)
}

pub(crate) fn overview(support: &Path, home: &Path, projects: &[String], here: &[&str]) -> Result<Overview, String> {
    let mut rows = Vec::new();
    for source in skills::sources(support, home)? {
        let mut on = Vec::new();
        for agent in here { if skills::is_on(support, home, agent, &source)? { on.push(agent.to_string()); } }
        rows.push(SkillRow {
            id: format!("skill::{}", source.folder),
            name: source.skill.name.clone(),
            about: source.skill.description.clone(),
            path: source.skill.path.clone(),
            scripts: source.skill.has_scripts,
            kind: if source.skill.source == "agents-global" && !source.claude { "shared" } else { "claude" },
            project: None,
            claude: source.claude,
            on,
            locked: vec![],
            content: None,
        });
    }
    // Skills of Desk have switches of their own, and those of a project stay in the project.
    let shown = |agent: &&str| here.contains(agent);
    for skill in super::skills(support, home, projects, claude_import::discover_all(home, projects).skills)? {
        let kind = match skill.source.as_str() {
            builtin::SOURCE => "builtin",
            "grok-global" if here.contains(&"grok") => "grok",
            "claude-project" | "grok-project" => "project",
            _ => continue,
        };
        rows.push(SkillRow {
            claude: skill.source == "claude-project" || kind == "builtin" && skill.synced_agents.iter().any(|agent| agent == "claude"),
            on: match kind {
                "project" if skill.source == "claude-project" => vec![],
                _ => skill.synced_agents.iter().map(String::as_str).filter(shown).map(str::to_string).collect(),
            },
            locked: match kind { "builtin" => vec![], "grok" => here.iter().filter(|agent| **agent != "grok").map(|agent| agent.to_string()).collect(), _ => here.iter().map(|agent| agent.to_string()).collect() },
            id: skill.id, name: skill.name, about: skill.description, path: skill.path, scripts: skill.has_scripts, kind, project: skill.project_path, content: skill.content,
        });
    }
    let state = State::read(support)?;
    let (links, damaged) = links::rows(support, home, projects, here, &state.only_claude)?;
    let waiting = if state.apart || state.agents.is_empty() { vec![] } else {
        links.iter().filter(|row| row.kind == "claude" && row.claude && !row.only_claude && !state.known_links.contains(&row.id)).map(|row| row.id.clone()).collect()
    };
    Ok(Overview {
        agents: here.iter().map(|agent| agent.to_string()).collect(),
        missing: AGENTS.into_iter().filter(|agent| !here.contains(agent) && !matches!(*agent, "grok" | "gemini")).map(str::to_string).collect(),
        skills: rows,
        links,
        damaged,
        connectors: connectors(home),
        plugins: whole_plugins(home)?,
        can_undo: !state.done.is_empty(),
        keep: !state.apart,
        waiting,
    })
}

/// Everything that Claude has and `agents` lack. An agent that cannot be changed does not stop the others.
pub(crate) fn give(support: &Path, home: &Path, agents: &[String], choices: &[Choice]) -> Result<Vec<Given>, String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let sources = skills::sources(support, home)?;
        let connections = links::sources(support, home)?;
        let mut op = Op::default();
        let mut out = Vec::new();
        for agent in agents {
            let agent = known(agent)?;
            let mut row = Given { agent: agent.into(), skills: 0, links: 0, error: None, file: None };
            for source in sources.iter().filter(|source| source.claude) {
                match skills::give(support, home, agent, source, &mut op) {
                    Ok(changed) => row.skills += usize::from(changed),
                    Err(problem) => { row.error.get_or_insert(problem); }
                }
            }
            for choice in choices {
                let Some(source) = connections.iter().find(|source| source.claude && source.spec.id() == choice.id) else { continue };
                // What the agent cannot have at all was said in the preview.
                if mcp_entry::refusal(&source.spec, agent).is_some() { continue; }
                match links::give(support, home, agent, source, &choice.place, choice.key, choice.replace.iter().any(|to| to == agent), &mut op) {
                    Ok(changed) => {
                        row.links += usize::from(changed);
                        if choice.key { state.agree(&choice.id, &choice.place, agent); }
                    }
                    Err(problem) => {
                        if row.file.is_none() { row.file = mcp_entry::files(support, home, agent)?.into_iter().find(|file| file.is_file()).map(|file| file.display().to_string()); }
                        row.error.get_or_insert(problem);
                    }
                }
            }
            out.push(row);
        }
        state.agents = agents.iter().cloned().collect();
        state.known_skills.extend(sources.iter().filter(|source| source.claude).map(|source| source.folder.clone()));
        state.known_links.extend(connections.iter().filter(|source| source.claude).map(|source| source.spec.id()));
        state.remember(op);
        state.write(support)?;
        Ok(out)
    })
}

/// Take back the last click on „Give”. What somebody changed since then stays.
pub(crate) fn undo(support: &Path, home: &Path) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let Some(op) = state.done.pop() else { return Ok(()) };
        let mut problems = Vec::new();
        let mut left = Op::default();
        for change in op.links.into_iter().rev() {
            if let Err(problem) = mcp_entry::undo(support, &change) { problems.push(problem); left.links.insert(0, change); }
        }
        for (dir, folder) in op.skills {
            if let Err(problem) = skills::remove(support, &dir, &folder) { problems.push(problem); left.skills.push((dir, folder)); }
        }
        if !op.rules.is_empty() {
            let sources = skills::sources(support, home)?;
            for (agent, folder) in op.rules {
                let Some(source) = sources.iter().find(|source| source.folder == folder) else { continue };
                if let Err(problem) = rules::set(support, home, &agent, &source.skill, false) { problems.push(problem); left.rules.push((agent, folder)); }
            }
        }
        // Nothing is kept the same any more.
        if state.done.is_empty() { state.agents.clear(); }
        // What could not be taken back can be tried again.
        state.remember(left);
        state.write(support)?;
        problems.dedup();
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// The switch of one skill, for one agent or for all of them at once. `claude` is the switch in Claude itself.
pub(crate) fn set_skill(support: &Path, home: &Path, projects: &[String], id: &str, agents: &[String], enabled: bool) -> Result<(), String> {
    let Some(folder) = id.strip_prefix("skill::") else {
        for agent in agents { toggle(support, home, projects, "skill", id, agent, enabled)?; }
        return Ok(());
    };
    with_store_lock(support, "accounts.json", || {
        let source = skills::sources(support, home)?.into_iter().find(|source| source.folder == folder).ok_or("Nie znaleziono skilla. Odśwież listę.")?;
        let mut problems = Vec::new();
        for agent in agents {
            let done = if agent == "claude" { skill_config(support, home, &source.skill, agent, enabled) }
                else if enabled { skills::give(support, home, known(agent)?, &source, &mut Op::default()).map(|_| ()) }
                else { skills::take(support, home, known(agent)?, &source) };
            problems.extend(done.err());
        }
        problems.dedup();
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// The switch of one connection. `key`: the person agreed to hand over its key now.
pub(crate) fn set_link(support: &Path, home: &Path, projects: &[String], choice: &Choice, agents: &[String], enabled: bool) -> Result<(), String> {
    if choice.id.starts_with("grok::") {
        for agent in agents { toggle(support, home, projects, "mcp", &choice.id, agent, enabled)?; }
        return Ok(());
    }
    with_store_lock(support, "accounts.json", || {
        if let Some(name) = choice.id.strip_prefix("left::") {
            for agent in agents.iter().filter(|_| !enabled) { mcp_entry::drop_left(support, home, known(agent)?, name)?; }
            return Ok(());
        }
        let source = links::sources(support, home)?.into_iter().find(|source| source.spec.id() == choice.id).ok_or("Nie znaleziono serwera MCP. Odśwież listę.")?;
        let mut state = State::read(support)?;
        let mut problems = Vec::new();
        for agent in agents {
            let agent = known(agent)?;
            let done = if enabled { links::give(support, home, agent, &source, &choice.place, choice.key, false, &mut Op::default()).map(|_| ()) } else { links::take(support, home, agent, &source) };
            match done {
                Ok(()) if enabled && choice.key => state.agree(&choice.id, &choice.place, agent),
                Ok(()) => if !enabled && let Some(consent) = state.consents.get_mut(&choice.id) { consent.agents.remove(agent); },
                Err(problem) => problems.push(problem),
            }
        }
        state.known_links.insert(choice.id.clone());
        if enabled { state.only_claude.remove(&choice.id); }
        state.write(support)?;
        problems.dedup();
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

/// „Only for Claude”: the screen does not ask about this connection again.
pub(crate) fn only_claude(support: &Path, id: &str) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        state.known_links.insert(id.into());
        state.only_claude.insert(id.into());
        state.write(support)
    })
}

pub(crate) fn set_keep(support: &Path, keep: bool) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        state.apart = !keep;
        state.write(support)
    })
}

/// On the start of Desk and when the screen opens: links follow the plugins, a new skill goes to those who got the
/// others, and a new key to those who have the old one with consent. A new connection waits for the person.
pub(crate) fn refresh(support: &Path, home: &Path) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut problems = Vec::new();
        problems.extend(skills::refresh(support, home).err());
        let mut state = State::read(support)?;
        if !state.consents.is_empty() {
            for source in links::sources(support, home)? {
                let Some(consent) = state.consents.get(&source.spec.id()).filter(|consent| consent.place == mcp_entry::place(&source.spec)) else { continue };
                for agent in &consent.agents { problems.extend(links::renew(support, home, agent, &source).err()); }
            }
        }
        if !state.apart && !state.agents.is_empty() {
            let new: Vec<_> = skills::sources(support, home)?.into_iter().filter(|source| source.claude && !state.known_skills.contains(&source.folder)).collect();
            for source in &new {
                for agent in &state.agents { problems.extend(skills::give(support, home, agent, source, &mut Op::default()).err()); }
                state.known_skills.insert(source.folder.clone());
            }
            if !new.is_empty() { state.write(support)?; }
        }
        problems.dedup();
        if problems.is_empty() { Ok(()) } else { Err(problems.join(" ")) }
    })
}

#[cfg(test)]
mod tests;
