//! Persistent list of ideas, task proposals, and mockup elements rejected by the owner.
//! Stored privately in Desk's support directory so it survives conversation compaction and
//! app restarts. Agents receive it back in `<desk-note>` and have no tool to edit or erase it.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT: &str = "rejected://changed";
const MAX_PER_PROJECT: usize = 100;
const MAX_TOTAL: usize = 500;
const MAX_SUBJECT: usize = 120;
const MAX_TEXT: usize = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Mockup,
    Task,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedIdea {
    pub id: String,
    /// Canonical project root (empty for loose conversations).
    pub project: String,
    /// Optional conversation/chat identifier where the rejection happened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<String>,
    pub source: Source,
    /// Short subject (e.g. mockup name or task/tool subject).
    pub subject: String,
    /// What the owner disagreed with or rejected.
    pub text: String,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct StoreData {
    items: Vec<RejectedIdea>,
}

pub struct RejectedStore {
    path: PathBuf,
    data: Mutex<StoreData>,
}

pub struct AppRejected(pub Arc<RejectedStore>);

fn clean_line(raw: &str, max: usize) -> String {
    let flat: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    crate::automations::redact(&flat)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

fn norm_project(project: &str) -> String {
    let trimmed = project.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let root = crate::discovery::project_of(Path::new(trimmed));
    std::fs::canonicalize(&root)
        .unwrap_or(root)
        .display()
        .to_string()
}

impl RejectedStore {
    pub fn new(path: PathBuf) -> Self {
        let data = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<StoreData>(&b).ok())
            .unwrap_or_default();
        Self { path, data: Mutex::new(data) }
    }

    fn save(&self, data: &StoreData) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(&self.path, &bytes)
    }

    /// Lists rejected ideas matching `project` and/or `chat`, newest first.
    /// When both are `None`, returns all stored rejected ideas.
    pub fn list(&self, project: Option<&str>, chat: Option<&str>) -> Vec<RejectedIdea> {
        let proj = project.map(norm_project);
        let g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<RejectedIdea> = g
            .items
            .iter()
            .filter(|item| match (&proj, chat) {
                (Some(p), Some(c)) if !p.is_empty() => item.project == *p || item.chat.as_deref() == Some(c),
                (Some(p), _) if !p.is_empty() => item.project == *p,
                (_, Some(c)) => item.chat.as_deref() == Some(c),
                _ => true,
            })
            .cloned()
            .collect();
        out.sort_by_key(|i| std::cmp::Reverse(i.created_at_ms));
        out
    }

    /// Adds a rejected idea if non-empty and not an exact duplicate (case-insensitive).
    pub fn add(
        &self,
        project: &str,
        chat: Option<&str>,
        source: Source,
        subject: &str,
        text: &str,
    ) -> Result<Option<RejectedIdea>, String> {
        let text = clean_line(text, MAX_TEXT);
        if text.is_empty() {
            return Ok(None);
        }
        let subject = clean_line(subject, MAX_SUBJECT);
        let project = norm_project(project);
        let chat = chat
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let dup = g.items.iter().any(|i| {
            i.project == project
                && i.source == source
                && i.subject.eq_ignore_ascii_case(&subject)
                && i.text.eq_ignore_ascii_case(&text)
        });
        if dup {
            return Ok(None);
        }

        let now = chrono::Utc::now().timestamp_millis();
        let idea = RejectedIdea {
            id: format!("rej-{now}-{:06x}", rand::random::<u32>() & 0xff_ffff),
            project: project.clone(),
            chat,
            source,
            subject,
            text,
            created_at_ms: now,
        };
        let mut next = g.clone();
        next.items.insert(0, idea.clone());

        // Enforce per-project cap while preserving newest items.
        let mut per_proj = 0usize;
        next.items.retain(|i| {
            if i.project == project {
                per_proj += 1;
                per_proj <= MAX_PER_PROJECT
            } else {
                true
            }
        });
        next.items.truncate(MAX_TOTAL);

        self.save(&next)?;
        *g = next;
        Ok(Some(idea))
    }

    /// Removes one rejected idea by `id`. Returns true if an item was deleted.
    pub fn remove(&self, id: &str) -> Result<bool, String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let before = g.items.len();
        let mut next = g.clone();
        next.items.retain(|i| i.id != id);
        if next.items.len() == before {
            return Ok(false);
        }
        self.save(&next)?;
        *g = next;
        Ok(true)
    }

    /// Formats the active rejected ideas for injection into an agent's `<desk-note>`.
    pub fn format_for_agent(&self, project: Option<&str>, chat: Option<&str>) -> Option<String> {
        let items = self.list(project, chat);
        if items.is_empty() {
            return None;
        }
        let lines: Vec<String> = items
            .iter()
            .take(30)
            .map(|i| {
                let kind = match i.source {
                    Source::Mockup => "Makieta",
                    Source::Task => "Zadanie",
                };
                if i.subject.is_empty() {
                    format!("- [{kind}] {}", i.text)
                } else {
                    format!("- [{kind}: {}] {}", i.subject, i.text)
                }
            })
            .collect();
        Some(format!(
            "[Odrzucone pomysły — właściciel się na to nie zgodził; nie proponuj ponownie ani nie wdrażaj]\n{}",
            lines.join("\n")
        ))
    }
}

pub fn setup(app: &AppHandle, support: &Path) {
    let store = Arc::new(RejectedStore::new(support.join("rejected-ideas.json")));
    app.manage(AppRejected(store));
}

pub fn notify_changed(app: &AppHandle) {
    let _ = app.emit_to("main", EVENT, ());
}

#[tauri::command(async)]
pub fn rejected_list(
    lock: State<crate::lock::Lock>,
    rejected: State<AppRejected>,
    project: Option<String>,
    chat: Option<String>,
) -> Result<Vec<RejectedIdea>, String> {
    crate::unlocked(&lock)?;
    Ok(rejected.0.list(project.as_deref(), chat.as_deref()))
}

#[tauri::command(async)]
pub fn rejected_add(
    app: AppHandle,
    lock: State<crate::lock::Lock>,
    rejected: State<AppRejected>,
    project: String,
    chat: Option<String>,
    source: Source,
    subject: String,
    text: String,
) -> Result<Option<RejectedIdea>, String> {
    crate::unlocked(&lock)?;
    let added = rejected.0.add(&project, chat.as_deref(), source, &subject, &text)?;
    if added.is_some() {
        notify_changed(&app);
    }
    Ok(added)
}

#[tauri::command(async)]
pub fn rejected_remove(
    app: AppHandle,
    lock: State<crate::lock::Lock>,
    rejected: State<AppRejected>,
    id: String,
) -> Result<bool, String> {
    crate::unlocked(&lock)?;
    let removed = rejected.0.remove(&id)?;
    if removed {
        notify_changed(&app);
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_across_restart_deduplicates_redacts_and_removes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rejected-ideas.json");
        let store = RejectedStore::new(path.clone());

        let m = store
            .add(
                "/p/app",
                Some("chat-1"),
                Source::Mockup,
                "Ekran główny",
                "Bez karuzeli na górze i bez klucza ghp_1234567890abcdefghijklmnop1234567890",
            )
            .unwrap()
            .unwrap();
        assert!(!m.text.contains("ghp_1234567890"));
        assert!(m.text.contains("[REDACTED]"));

        // Exact duplicate is ignored.
        assert!(
            store
                .add(
                    "/p/app",
                    Some("chat-1"),
                    Source::Mockup,
                    "Ekran główny",
                    "Bez karuzeli na górze i bez klucza ghp_1234567890abcdefghijklmnop1234567890",
                )
                .unwrap()
                .is_none()
        );

        let t = store
            .add("/p/app", Some("chat-1"), Source::Task, "Bash", "Nie uruchamiaj migracji automatycznie")
            .unwrap()
            .unwrap();

        // Survives restart (new store instance on the same file).
        let reloaded = RejectedStore::new(path);
        let list = reloaded.list(Some("/p/app"), Some("chat-1"));
        assert_eq!(list.len(), 2);
        let prompt = reloaded.format_for_agent(Some("/p/app"), Some("chat-1")).unwrap();
        assert!(prompt.contains("[Odrzucone pomysły"));
        assert!(prompt.contains("[Makieta: Ekran główny]"));
        assert!(prompt.contains("[Zadanie: Bash] Nie uruchamiaj migracji automatycznie"));

        // Owner deletes one entry; it stays deleted after restart.
        assert!(reloaded.remove(&t.id).unwrap());
        assert!(!reloaded.remove(&t.id).unwrap());
        let after = RejectedStore::new(dir.path().join("rejected-ideas.json"));
        assert_eq!(after.list(Some("/p/app"), None).len(), 1);
        assert_eq!(after.list(Some("/p/app"), None)[0].id, m.id);
    }
}
