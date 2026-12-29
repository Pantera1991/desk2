//! „Give the others the same as Claude”: who has what, giving it with one click, and taking exactly that back.
use super::*;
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
}

impl Op {
    fn is_empty(&self) -> bool { self.skills.is_empty() && self.rules.is_empty() }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    done: Vec<Op>,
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
    pub can_undo: bool,
}

/// What one agent got.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Given {
    pub agent: String,
    pub skills: usize,
    pub error: Option<String>,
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
    Ok(Overview {
        agents: here.iter().map(|agent| agent.to_string()).collect(),
        missing: AGENTS.into_iter().filter(|agent| !here.contains(agent) && !matches!(*agent, "grok" | "gemini")).map(str::to_string).collect(),
        skills: rows,
        can_undo: !State::read(support)?.done.is_empty(),
    })
}

/// Everything that Claude has and `agents` lack. An agent that cannot be changed does not stop the others.
pub(crate) fn give(support: &Path, home: &Path, agents: &[String]) -> Result<Vec<Given>, String> {
    with_store_lock(support, "accounts.json", || {
        let mut state = State::read(support)?;
        let sources = skills::sources(support, home)?;
        let mut op = Op::default();
        let mut out = Vec::new();
        for agent in agents {
            let agent = known(agent)?;
            let mut row = Given { agent: agent.into(), skills: 0, error: None };
            for source in sources.iter().filter(|source| source.claude) {
                match skills::give(support, home, agent, source, &mut op) {
                    Ok(changed) => row.skills += usize::from(changed),
                    Err(problem) => { row.error.get_or_insert(problem); }
                }
            }
            out.push(row);
        }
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

/// On the start of Desk.
pub(crate) fn refresh(support: &Path, home: &Path) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || skills::refresh(support, home))
}

#[cfg(test)]
mod tests;
