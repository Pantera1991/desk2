//! Keep the link after git worktree remove has erased both sides of it.
use crate::{discovery, git, orchestrator, worktree_disk};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, PartialEq)]
pub(crate) struct Checkout {
    path: PathBuf,
    pub root: PathBuf,
    pub branch: Option<String>,
}

fn file(state: &Path, path: &Path) -> PathBuf {
    state.join(format!(
        "{:x}.checkout",
        Sha256::digest(path.as_os_str().as_encoded_bytes())
    ))
}

pub fn saved(state: &Path, path: &Path) -> Option<Checkout> {
    serde_json::from_slice::<Checkout>(&std::fs::read(file(state, path)).ok()?)
        .ok()
        .filter(|c| c.path == path)
}

pub fn observe(state: &Path, path: &Path) -> Option<String> {
    let branch = git::branch(path);
    if path.join(".git").is_file() {
        let root = discovery::project_of(path);
        if path
            .canonicalize()
            .map(discovery::strip_verbatim_on_windows)
            .is_ok_and(|p| p != root)
        {
            let now = Checkout {
                path: path.into(),
                root,
                branch: branch.clone(),
            };
            if saved(state, path).as_ref() != Some(&now) {
                if let Ok(data) = serde_json::to_vec(&now) {
                    let _ = crate::accounts::write_atomic(&file(state, path), &data);
                }
            }
        }
    } else if path.is_dir() {
        let _ = std::fs::remove_file(file(state, path));
    }
    branch
}

/// `create_worktree` made this worktree for a session of an agent. A workflow has its worktrees in the same place.
pub fn made(state: &Path, path: &Path) {
    let _ = std::fs::write(file(state, path).with_extension("made"), "");
}
pub fn was_made(state: &Path, path: &Path) -> bool {
    file(state, path).with_extension("made").is_file()
}
pub fn forget_made(state: &Path, path: &Path) {
    let _ = std::fs::remove_file(file(state, path).with_extension("made"));
}

pub fn missing(path: &Path) -> Result<bool, String> {
    worktree_disk::present(path)?;
    match path.symlink_metadata() {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Ok(rel) = path.strip_prefix("/Volumes") {
                if !rel
                    .components()
                    .next()
                    .is_some_and(|v| Path::new("/Volumes").join(v).is_dir())
                {
                    return Err(disk_away());
                }
            }
            Ok(true)
        }
        Err(e) => Err(e.to_string()),
    }
}

// Older sessions predate the saved link. Only Desk's own worktree layout
// identifies a branch after git has dropped its administrative directory.
fn legacy_branch(root: &Path, child: &Path) -> Option<String> {
    let project = discovery::project_of(root);
    let child = worktree_disk::real_path(child)?;
    for base in worktree_disk::roots(&project) {
        let Ok(rel) = child.strip_prefix(base) else {
            continue;
        };
        let parts = rel.iter().map(|x| x.to_str()).collect::<Option<Vec<_>>>()?;
        let branch = match parts.as_slice() {
            ["session", "_", name] => name.to_string(),
            ["session", group, name] => format!("{group}/{name}"),
            [group, name] if orchestrator::safe_id(group) && orchestrator::safe_id(name) => {
                return Some(format!("wf/{group}/{name}"));
            }
            _ => return None,
        };
        return orchestrator::parse_session_worktree_branch(&branch)
            .ok()
            .map(|t| t.branch);
    }
    None
}

pub fn same_project(state: &Path, project: &Path, child: &Path) -> bool {
    if missing(child) != Ok(true) {
        return orchestrator::same_project(project, child);
    }
    if let Some(c) = saved(state, child) {
        return orchestrator::same_project(project, &c.root);
    }
    worktree_disk::entry(project, child).is_some() || legacy_branch(project, child).is_some()
}

pub fn check(state: &Path, child: &Path, parent: Option<&Path>) -> Result<(), String> {
    use orchestrator::git;
    let last = saved(state, child);
    let Some(root) = last.as_ref().map(|c| c.root.as_path()).or(parent) else {
        return Ok(());
    };
    worktree_disk::present(root)?;
    let entry = worktree_disk::entry(root, child);
    let branch = match entry {
        Some(e) => Some(e.branch.ok_or_else(|| tr!("ten worktree nie stoi na żadnej gałęzi, więc nie wiadomo, czy jego praca jest scalona", "the worktree is on no branch, so Desk cannot tell whether its work is merged"))?),
        None => last
            .as_ref()
            .and_then(|c| c.branch.clone())
            .or_else(|| legacy_branch(root, child)),
    };
    let Some(branch) = branch else { return Ok(()) };
    let own = format!("refs/heads/{branch}");
    let refs = git(root, &["for-each-ref", "--format=%(refname)", &own])?;
    if !refs.lines().any(|r| r == own) {
        // git::branch displays a detached HEAD as a short object id.
        if branch.len() == 7 && branch.bytes().all(|b| b.is_ascii_hexdigit()) {
            let holders = git(
                root,
                &[
                    "for-each-ref",
                    "--contains",
                    &branch,
                    "--format=%(refname)",
                    "refs/heads",
                ],
            )?;
            if holders.trim().is_empty() {
                return Err(tr!(format!("commit {branch} nie jest jeszcze scalony"), format!("commit {branch} is not merged yet")));
            }
        }
        return Ok(());
    }
    let holders = git(
        root,
        &[
            "for-each-ref",
            "--contains",
            &own,
            "--format=%(refname)",
            "refs/heads",
        ],
    )?;
    if holders.lines().all(|r| r == own) {
        return Err(tr!(format!("commity na gałęzi {branch} nie są jeszcze scalone"), format!("the commits on branch {branch} are not merged yet")));
    }
    Ok(())
}

fn disk_away() -> String {
    tr!("dysk z tym worktree nie jest podłączony", "the disk with this worktree is not plugged in").into()
}

pub fn idle(working: bool, held: bool) -> Result<(), String> {
    if held {
        return Err(disk_away());
    }
    if working {
        return Err(tr!("ta sesja jeszcze pracuje", "the session is still working").into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::git;

    #[test]
    fn removed_and_manually_deleted_checkouts_keep_the_merge_guard() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        let root = state.join("repo");
        std::fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        let commit = |p: &Path| {
            git(
                p,
                &[
                    "-c",
                    "user.name=t",
                    "-c",
                    "user.email=t@example.test",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "test",
                ],
            )
            .unwrap()
        };
        commit(&root);
        for name in ["removed", "manual", "legacy"] {
            let child = if name == "legacy" {
                state.join("repo-worktrees/session/_/legacy")
            } else {
                state.join(name)
            };
            git(
                &root,
                &["worktree", "add", "-b", name, child.to_str().unwrap()],
            )
            .unwrap();
            if name != "legacy" {
                observe(state, &child);
            }
            commit(&child);
            if name == "manual" {
                std::fs::remove_dir_all(&child).unwrap();
            } else {
                git(&root, &["worktree", "remove", child.to_str().unwrap()]).unwrap();
            }
            assert!(missing(&child).unwrap());
            assert!(same_project(state, &root, &child), "{name}");
            assert!(
                check(state, &child, Some(&root))
                    .unwrap_err()
                    .contains(name)
            );
            if name != "legacy" {
                assert!(check(state, &child, None).unwrap_err().contains(name));
            }
            git(&root, &["merge", "--ff-only", name]).unwrap();
            check(state, &child, None).unwrap();
            check(state, &child, Some(&root)).unwrap();
        }
    }
    #[test]
    fn busy_or_disconnected_is_never_finished() {
        assert!(idle(true, false).is_err());
        assert!(idle(false, true).is_err());
    }
}
