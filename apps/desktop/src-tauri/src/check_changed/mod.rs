//! On-demand changed-files verification (`desk.check_changed` MCP tool).
//!
//! Runs ONLY when an agent explicitly invokes `check_changed` via MCP — never automatically
//! after replies, with no chat card and no notifications.
//!
//! - Detects changed files in the calling session's git worktree (vs. base branch or last commit,
//!   including staged, unstaged, and untracked files).
//! - Discovers installed project tools from project files without installing or downloading
//!   anything and without writing inside the project.
//! - Applies Desk's safety brake to every planned command.
//! - Uses the existing Smooth work (`heavy`) test queue, low priority, timeouts, and full
//!   child-process-tree termination on cancellation.
//! - Caches passing results in Desk's data directory (`<support_dir>/check-changed/`),
//!   shared across worktrees of the same repository, bounded by age and disk size.

pub mod cache;
pub mod discover;
pub mod git;
pub mod runner;

#[cfg(test)]
mod tests;

use cache::{CacheStore, CachedPass, CachedStep, compute_pass_key, now_unix_secs};
use discover::{CheckPlan, DiscoverOptions, PlannedStep, SkippedItem, plan_checks};
use git::{GitChangeSet, collect_changes};
use runner::{QueueOutcome, RunLimits, SlotHost, StepResult, acquire_slot, run_step};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

pub const TOOL: &str = "check_changed";

static SLOT_SEQ: AtomicU64 = AtomicU64::new(1);

/// MCP tool definition exposed to all Desk-connected agents (excluding computer-only bots).
pub fn definition() -> Value {
    json!({
        "name": TOOL,
        "description": "Run fast targeted checks (Vitest related, Jest findRelatedTests, TypeScript tsc --noEmit, ESLint on changed files, pytest on matching tests, Go test on changed packages) ONLY for files changed in this session's worktree. Never installs packages, never writes into the project, never compiles Rust (reports changed Rust crates instead), uses Smooth work queue limits and caches green results across worktrees. Read-only sessions cannot run it.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "base": {
                    "type": "string",
                    "maxLength": 200,
                    "description": "Optional git ref to compare against (default: base branch such as origin/main or main, else HEAD / HEAD~1)."
                },
                "force": {
                    "type": "boolean",
                    "default": false,
                    "description": "Ignore a cached passing result and re-run checks."
                },
                "list": {
                    "type": "boolean",
                    "default": false,
                    "description": "Plan checks without running them."
                }
            },
            "additionalProperties": false
        }
    })
}

#[derive(Debug, Clone, Default)]
pub struct CheckRequest {
    pub base: Option<String>,
    pub force: bool,
    pub list: bool,
}

/// Prepared, read-only plan + cache state evaluated before approval/brake/execution.
pub struct PreparedCheck {
    pub changes: GitChangeSet,
    pub plan: CheckPlan,
    pub pass_key: String,
    pub cached: Option<CachedPass>,
    pub cache: CacheStore,
    pub req: CheckRequest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckReport {
    pub ok: bool,
    /// `"passed"` | `"failed"` | `"cached"` | `"listed"` | `"nothing_to_run"` | `"cancelled"` | `"timed_out"`
    pub status: String,
    pub base: String,
    pub changed_files: usize,
    pub cached: bool,
    pub duration_ms: u64,
    pub checked: Vec<StepResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<SkippedItem>,
    pub summary: String,
}

/// Inspects git changes, discovers tools, computes the cache key, and checks the green cache.
/// Purely read-only (spawns only `git` read commands).
pub fn prepare(
    project_path: &Path,
    support_dir: &Path,
    req: CheckRequest,
    discover_opts: &DiscoverOptions,
) -> Result<PreparedCheck, String> {
    prepare_with_cache(project_path, CacheStore::new(support_dir), req, discover_opts)
}

pub fn prepare_with_cache(
    project_path: &Path,
    cache: CacheStore,
    req: CheckRequest,
    discover_opts: &DiscoverOptions,
) -> Result<PreparedCheck, String> {
    let changes = collect_changes(project_path, req.base.as_deref())?;
    let plan = plan_checks(
        &changes.root,
        &changes.repo_key,
        &changes.files,
        &cache,
        discover_opts,
    );
    let pass_key = compute_pass_key(
        &changes.root,
        &changes.base_commit,
        &changes.files,
        &plan.config_files,
        &plan.steps,
    );
    let cached = if !req.force && !req.list && !plan.steps.is_empty() {
        cache.read(&changes.repo_key, &pass_key, now_unix_secs())
    } else {
        None
    };
    Ok(PreparedCheck {
        changes,
        plan,
        pass_key,
        cached,
        cache,
        req,
    })
}

/// Builds the shell-formatted command line for a planned step so Desk's safety brake
/// evaluates the exact command that would run.
pub fn step_shell_command(step: &PlannedStep) -> String {
    let mut parts = Vec::with_capacity(step.args.len() + 1);
    parts.push(crate::tmux::shell_quote(&step.program.display().to_string()));
    for arg in &step.args {
        parts.push(crate::tmux::shell_quote(arg));
    }
    parts.join(" ")
}

/// Evaluates all planned steps against Desk's safety brake (`crate::brake::check`).
pub fn check_safety_brake(
    prepared: &PreparedCheck,
    support_dir: &Path,
) -> Option<crate::brake::Stop> {
    let mut ask_hits = Vec::new();
    for step in &prepared.plan.steps {
        let place = crate::front::baseline::brake_place(&prepared.changes.root, &step.cwd, support_dir);
        let cmd_line = step_shell_command(step);
        match crate::brake::check("Bash", &json!({ "command": cmd_line }), &place) {
            None => {}
            Some(crate::brake::Stop::Refuse(reason)) => {
                return Some(crate::brake::Stop::Refuse(reason));
            }
            Some(crate::brake::Stop::Ask(hits)) => {
                for hit in hits {
                    if !ask_hits.contains(&hit) {
                        ask_hits.push(hit);
                    }
                }
            }
        }
    }
    (!ask_hits.is_empty()).then_some(crate::brake::Stop::Ask(ask_hits))
}

fn base_label(changes: &GitChangeSet) -> String {
    if changes.base_commit.is_empty() {
        changes.base_ref.clone()
    } else {
        let short: String = changes.base_commit.chars().take(8).collect();
        format!("{} ({short})", changes.base_ref)
    }
}

/// Returns an immediate report when no execution is required (`list: true`, no steps, or cache hit).
pub fn immediate_report(prepared: &PreparedCheck) -> Option<CheckReport> {
    let base = base_label(&prepared.changes);
    let changed_files = prepared.changes.files.len();

    if prepared.req.list {
        let checked = prepared
            .plan
            .steps
            .iter()
            .map(|s| StepResult {
                id: s.id.clone(),
                tool: s.tool.clone(),
                package: s.package.clone(),
                command: s.command.clone(),
                status: "planned".into(),
                exit_code: None,
                duration_ms: 0,
                excerpt: None,
            })
            .collect::<Vec<_>>();
        let summary = format!(
            "Planned {} check(s) for {} changed file(s) against {base}.",
            checked.len(),
            changed_files
        );
        return Some(CheckReport {
            ok: true,
            status: "listed".into(),
            base,
            changed_files,
            cached: false,
            duration_ms: 0,
            checked,
            skipped: prepared.plan.skipped.clone(),
            summary,
        });
    }

    if prepared.plan.steps.is_empty() {
        let summary = if changed_files == 0 {
            format!("No changed files against {base}.")
        } else {
            format!(
                "No runnable checks for {changed_files} changed file(s) against {base}; see skipped."
            )
        };
        return Some(CheckReport {
            ok: true,
            status: "nothing_to_run".into(),
            base,
            changed_files,
            cached: false,
            duration_ms: 0,
            checked: Vec::new(),
            skipped: prepared.plan.skipped.clone(),
            summary,
        });
    }

    if let Some(hit) = &prepared.cached {
        let checked = hit
            .steps
            .iter()
            .map(|s| StepResult {
                id: s.id.clone(),
                tool: s.tool.clone(),
                package: s.package.clone(),
                command: s.command.clone(),
                status: "cached".into(),
                exit_code: Some(0),
                duration_ms: s.duration_ms,
                excerpt: None,
            })
            .collect::<Vec<_>>();
        let summary = format!(
            "Cached pass: {} check(s) already passed for these {changed_files} changed file(s) against {base}.",
            checked.len()
        );
        return Some(CheckReport {
            ok: true,
            status: "cached".into(),
            base,
            changed_files,
            cached: true,
            duration_ms: 0,
            checked,
            skipped: prepared.plan.skipped.clone(),
            summary,
        });
    }

    None
}

/// Executes a prepared check plan through the Smooth work queue, saving a green cache entry
/// only when every step succeeds and the files did not change during execution.
pub fn execute(
    prepared: &PreparedCheck,
    owner: &str,
    slot_host: &dyn SlotHost,
    limits: &RunLimits,
    stop: &dyn Fn() -> bool,
) -> Result<CheckReport, String> {
    if let Some(report) = immediate_report(prepared) {
        return Ok(report);
    }

    let started = Instant::now();
    let base = base_label(&prepared.changes);
    let changed_files = prepared.changes.files.len();
    let slot_id = format!(
        "check-changed-{}",
        SLOT_SEQ.fetch_add(1, Ordering::Relaxed)
    );

    let _slot_guard = match acquire_slot(slot_host, slot_id, owner, limits, stop) {
        QueueOutcome::Acquired(guard) => guard,
        QueueOutcome::Cancelled => {
            return Ok(CheckReport {
                ok: false,
                status: "cancelled".into(),
                base,
                changed_files,
                cached: false,
                duration_ms: started.elapsed().as_millis() as u64,
                checked: Vec::new(),
                skipped: prepared.plan.skipped.clone(),
                summary: "Cancelled while waiting in Smooth work queue.".into(),
            });
        }
        QueueOutcome::Locked => {
            return Err("Desk is locked; action aborted.".into());
        }
        QueueOutcome::TimedOut(reason) => {
            return Ok(CheckReport {
                ok: false,
                status: "timed_out".into(),
                base,
                changed_files,
                cached: false,
                duration_ms: started.elapsed().as_millis() as u64,
                checked: Vec::new(),
                skipped: prepared.plan.skipped.clone(),
                summary: format!(
                    "Timed out waiting for Smooth work queue ({:?}).",
                    reason
                ),
            });
        }
    };

    // Re-check cache after waiting in queue (another worktree may have just verified the same state).
    if !prepared.req.force
        && let Some(hit) = prepared
            .cache
            .read(&prepared.changes.repo_key, &prepared.pass_key, now_unix_secs())
    {
        let checked = hit
            .steps
            .iter()
            .map(|s| StepResult {
                id: s.id.clone(),
                tool: s.tool.clone(),
                package: s.package.clone(),
                command: s.command.clone(),
                status: "cached".into(),
                exit_code: Some(0),
                duration_ms: s.duration_ms,
                excerpt: None,
            })
            .collect::<Vec<_>>();
        let summary = format!(
            "Cached pass: {} check(s) already passed for these {changed_files} changed file(s) against {base}.",
            checked.len()
        );
        return Ok(CheckReport {
            ok: true,
            status: "cached".into(),
            base,
            changed_files,
            cached: true,
            duration_ms: started.elapsed().as_millis() as u64,
            checked,
            skipped: prepared.plan.skipped.clone(),
            summary,
        });
    }

    ensure_external_cache_dirs(&prepared.plan.steps);

    let total_deadline = started + limits.total_timeout;
    let mut results = Vec::with_capacity(prepared.plan.steps.len());
    let mut any_failed = false;
    let mut any_cancelled = false;
    let mut any_timed_out = false;

    for step in &prepared.plan.steps {
        if stop() {
            any_cancelled = true;
            break;
        }
        let remaining = total_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            any_timed_out = true;
            break;
        }
        let step_budget = limits.step_timeout.min(remaining);
        let res = run_step(step, step_budget, stop);
        match res.status.as_str() {
            "passed" => {}
            "cancelled" => any_cancelled = true,
            "timed_out" => any_timed_out = true,
            _ => any_failed = true,
        }
        results.push(res);
        if any_cancelled || any_timed_out {
            break;
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let ok = !any_failed && !any_cancelled && !any_timed_out && results.len() == prepared.plan.steps.len();

    if ok {
        // Re-hash before caching so edits made while checks ran are never stored as passing.
        let after_files = collect_changes(&prepared.changes.root, prepared.req.base.as_deref())
            .map(|c| c.files)
            .unwrap_or_default();
        let after_key = compute_pass_key(
            &prepared.changes.root,
            &prepared.changes.base_commit,
            &after_files,
            &prepared.plan.config_files,
            &prepared.plan.steps,
        );
        if after_key == prepared.pass_key {
            let entry = CachedPass {
                version: cache::CACHE_VERSION,
                key: prepared.pass_key.clone(),
                passed_at_secs: now_unix_secs(),
                base_ref: prepared.changes.base_ref.clone(),
                base_commit: prepared.changes.base_commit.clone(),
                changed_count: changed_files,
                steps: results
                    .iter()
                    .map(|r| CachedStep {
                        id: r.id.clone(),
                        tool: r.tool.clone(),
                        package: r.package.clone(),
                        command: r.command.clone(),
                        duration_ms: r.duration_ms,
                    })
                    .collect(),
            };
            let _ = prepared
                .cache
                .write(&prepared.changes.repo_key, &entry, entry.passed_at_secs);
        }
    }

    let status = if any_cancelled {
        "cancelled"
    } else if any_timed_out {
        "timed_out"
    } else if ok {
        "passed"
    } else {
        "failed"
    };

    let passed_count = results.iter().filter(|r| r.status == "passed").count();
    let failed_ids: Vec<&str> = results
        .iter()
        .filter(|r| r.status != "passed")
        .map(|r| r.id.as_str())
        .collect();
    let summary = if ok {
        format!(
            "Passed {passed_count}/{} check(s) for {changed_files} changed file(s) against {base}.",
            results.len()
        )
    } else if any_cancelled {
        "Cancelled check_changed; child processes terminated.".into()
    } else if any_timed_out {
        format!("Timed out during check_changed ({}).", failed_ids.join(", "))
    } else {
        format!(
            "Failed {} check(s) ({}) out of {} for {changed_files} changed file(s) against {base}.",
            failed_ids.len(),
            failed_ids.join(", "),
            results.len()
        )
    };

    Ok(CheckReport {
        ok,
        status: status.into(),
        base,
        changed_files,
        cached: false,
        duration_ms,
        checked: results,
        skipped: prepared.plan.skipped.clone(),
        summary,
    })
}

/// Creates external cache directories referenced by `--tsBuildInfoFile` / `--cacheDirectory`
/// strictly outside the project right before execution.
fn ensure_external_cache_dirs(steps: &[PlannedStep]) {
    for step in steps {
        let mut iter = step.args.iter();
        while let Some(arg) = iter.next() {
            if arg == "--tsBuildInfoFile"
                && let Some(path) = iter.next()
                && let Some(parent) = Path::new(path).parent()
            {
                let _ = std::fs::create_dir_all(parent);
            } else if arg == "--cacheDirectory"
                && let Some(dir) = iter.next()
            {
                let _ = std::fs::create_dir_all(dir);
            }
        }
    }
}

/// Short PL/EN human-readable approval description for `Permission::Ask` / `Permission::Edit` chats.
pub fn approval_details(prepared: &PreparedCheck) -> (String, String) {
    let title = tr!(
        format!(
            "Sprawdź zmienione pliki ({} sprawdzeń)",
            prepared.plan.steps.len()
        ),
        format!(
            "Check changed files ({} check(s))",
            prepared.plan.steps.len()
        )
    );
    let mut lines = vec![
        tr!(
            format!("Folder: {}", prepared.changes.root.display()),
            format!("Folder: {}", prepared.changes.root.display())
        ),
        tr!(
            format!(
                "Baza: {} ({} zmienionych plików)",
                base_label(&prepared.changes),
                prepared.changes.files.len()
            ),
            format!(
                "Base: {} ({} changed file(s))",
                base_label(&prepared.changes),
                prepared.changes.files.len()
            )
        ),
        tr!("Polecenia:", "Commands:").to_string(),
    ];
    for step in &prepared.plan.steps {
        lines.push(format!("- {}", step.command));
    }
    (title, lines.join("\n"))
}
