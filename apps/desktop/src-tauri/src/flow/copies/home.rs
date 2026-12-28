use super::*;
use crate::flow::run::{FileChange, MAIN_PROOF, Run, Way};

fn clean(path: &Path) -> Result<(), String> {
    let changes = git(path, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])?;
    if !changes.trim().is_empty() {
        return Err(tr!("W kopii są niezapisane zmiany.", "The checkout has uncommitted changes.").into());
    }
    Ok(())
}

pub fn proof_tip(dir: &Path, expected: &str) -> bool {
    at(dir, "HEAD").as_deref() == Some(expected) && clean(dir).is_ok()
}

pub fn summary(run: &Run, copy: &str) -> Result<(Vec<FileChange>, String, String), String> {
    let project = Path::new(&run.project);
    if run.copies.iter().any(|(name, c)| name != copy && !c.retired && c.into.is_none() && c.commits > 0) {
        return Err(tr!("Wynik jest w kilku odrębnych gałęziach.", "The result is in multiple separate branches.").into());
    }
    let shared = run.copies.get(copy).ok_or("missing code copy")?;
    let dir = shared.path.as_deref().ok_or("missing checkout")?;
    let branch = shared.branch.as_deref().ok_or("missing branch")?;
    let top = root(project, Path::new(dir), branch)?;
    let source = last(&top, branch)?;
    let base = run.result_base.clone().or_else(|| at(&top, START)).ok_or("missing start commit")?;
    let stats = git(&top, &["diff", "--numstat", "-z", "--no-renames", &base, &source, "--"])?;
    let files = stats.split_terminator('\0').filter_map(|line| {
        let mut cols = line.splitn(3, '\t');
        let added = cols.next()?.parse().unwrap_or_default();
        let removed = cols.next()?.parse().unwrap_or_default();
        let path = cols.next()?.into();
        Some(FileChange { path, added, removed })
    }).collect();
    Ok((files, base, source))
}

pub fn diff(run: &Run, path: Option<&str>) -> Result<String, String> {
    let main = run.main.as_ref().filter(|m| !m.source.is_empty()).ok_or("missing finished change")?;
    let (top, _) = place(Path::new(&run.project))?;
    let mut args = vec!["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", &main.base, &main.source, "--"];
    args.extend(path);
    let diff = git(&top, &args)?;
    Ok(diff.chars().take(200_000).collect())
}

fn git_refusal(detail: String) -> String {
    eprintln!("workflow: git refused a main operation: {detail}");
    tr!(
        "Git nie mógł wykonać operacji na main. Sprawdź stan repozytorium i spróbuj ponownie.",
        "Git could not complete the operation on main. Check the repository status and try again."
    ).into()
}

fn merge_tree(top: &Path, before: &str, source: &str) -> Result<String, String> {
    let out = crate::orchestrator::git_output(top, &["merge-tree", "--write-tree", "--name-only", "-z", before, source]).map_err(git_refusal)?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut rows = stdout.split('\0');
    let tree = rows.next().unwrap_or_default();
    if out.status.success() && !tree.is_empty() {
        return Ok(tree.to_string());
    }
    let files = rows.take_while(|r| !r.is_empty()).take(8).collect::<Vec<_>>().join(", ");
    if out.status.code() == Some(1) && !files.is_empty() {
        return Err(tr!(
            format!("Zmiana koliduje z main w plikach: {files}. Zleć poprawkę uwzględniającą aktualny main."),
            format!("The change conflicts with main in these files: {files}. Request a correction that accounts for the current main.")
        ));
    }
    Err(git_refusal(String::from_utf8_lossy(&out.stderr).into_owned()))
}

fn check_local_files(path: &Path, from: &str, to: &str) -> Result<(), String> {
    let changed = git(path, &["diff", "--name-only", "-z", "--no-renames", from, to, "--"]).map_err(git_refusal)?;
    let paths: Vec<_> = changed.split_terminator('\0').collect();
    for batch in paths.chunks(64) {
        let mut args = vec!["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--no-renames", "--"];
        args.extend_from_slice(batch);
        let status = git(path, &args).map_err(git_refusal)?;
        let files = status.split_terminator('\0').filter_map(|row| row.get(3..)).take(8).collect::<Vec<_>>().join(", ");
        if !files.is_empty() {
            return Err(tr!(
                format!("Te pliki w kopii main przeszkadzają: {files}. Zatwierdź lub przenieś własne zmiany, a potem spróbuj ponownie."),
                format!("These files in the main checkout are in the way: {files}. Commit or move your local changes, then try again.")
            ));
        }
    }
    Ok(())
}

/// Prepares the tested commit without changing main.
pub fn approach(run: &Run) -> Result<Way, String> {
    let main = run.main.as_ref().ok_or("missing finished change")?;
    let project = Path::new(&run.project);
    let (top, _) = place(project).map_err(git_refusal)?;
    let before = at(&top, "refs/heads/main").ok_or_else(|| tr!("Projekt nie ma lokalnej gałęzi main.", "The project has no local main branch.").to_string())?;
    if main.tested.as_deref() == Some(&main.source) && within(&top, &before, &main.source) {
        return Ok(Way::Free { before, tip: main.source.clone() });
    }

    // Reuse the exact commit already tested while main was at the same revision.
    let branch = node_branch(&run.id, MAIN_PROOF);
    let proof = at(&top, &format!("refs/heads/{branch}"));
    if let Some(tip) = proof.filter(|tip| main.tested.as_ref() == Some(tip)) {
        let folder = worktree_folder(&top, &run.id, MAIN_PROOF).map_err(git_refusal)?;
        if at(&top, &format!("{tip}^1")).as_ref() == Some(&before)
            && at(&top, &format!("{tip}^2")).as_ref() == Some(&main.source)
            && proof_tip(&folder, &tip)
        {
            return Ok(Way::Free { before, tip });
        }
    }

    let tree = merge_tree(&top, &before, &main.source)?;
    let message = describe_files(&top, &before, &tree, tr!("Scal zmiany roju", "Merge swarm changes")).map_err(git_refusal)?;
    let tip = write(&top, &tree, &[&before, &main.source], &message).map_err(git_refusal)?;
    let prepared = make(project, &run.id, MAIN_PROOF).map_err(git_refusal)?;
    let folder = root(project, &prepared.dir, &prepared.branch).map_err(git_refusal)?;
    clean(&folder)?;
    git(&folder, &["reset", "--quiet", "--keep", &tip]).map_err(git_refusal)?;
    git(&folder, &["update-ref", LAST, &tip]).map_err(git_refusal)?;
    Ok(Way::Untested { tip, dir: prepared.dir.to_string_lossy().into_owned(), branch: prepared.branch })
}

/// Moves main only from the revision recorded before the effect was queued.
pub fn move_main(project: &Path, from: &str, to: &str, forward: bool) -> Result<(), String> {
    let (top, _) = place(project).map_err(git_refusal)?;
    let head = at(&top, "refs/heads/main");
    // The branch may already have moved before Desk saved the result.
    if head.as_deref() == Some(to) {
        return Ok(());
    }
    if head.as_deref() != Some(from) {
        return Err(tr!("Na main jest już inny commit.", "Main is already at a different commit.").into());
    }
    if forward && !within(&top, from, to) {
        return Err(tr!("Zmiana nie zawiera aktualnego main.", "The change does not contain the current main.").into());
    }
    let entries = crate::worktree_disk::entries(&top).map_err(git_refusal)?;
    if let Some(entry) = entries.iter().find(|e| e.branch.as_deref() == Some("main")) {
        let path = &entry.path;
        if git(path, &["symbolic-ref", "-q", "HEAD"]).map_err(git_refusal)?.trim() != "refs/heads/main" || at(path, "HEAD").as_deref() != Some(from) {
            return Err(tr!("Kopia main zmieniła się.", "The main checkout has changed.").into());
        }
        check_local_files(path, from, to)?;
        if forward {
            git(path, &["merge", "--quiet", "--ff-only", "--no-autostash", "--no-overwrite-ignore", to]).map_err(git_refusal)?;
        } else {
            // The two-tree update preserves local files. The ref move compares the
            // old value so a concurrent commit cannot be overwritten.
            git(path, &["read-tree", "-m", "-u", from, to]).map_err(git_refusal)?;
            git(path, &["update-ref", "refs/heads/main", to, from]).map_err(git_refusal)?;
        }
    } else {
        git(&top, &["update-ref", "refs/heads/main", to, from]).map_err(git_refusal)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::{def, run::Event};
    use serde_json::json;

    fn start() -> (tempfile::TempDir, PathBuf, Run, String, String) {
        let temp = tempfile::tempdir().unwrap();
        let top = temp.path().canonicalize().unwrap().join("project");
        std::fs::create_dir(&top).unwrap();
        git(&top, &["init", "-b", "main"]).unwrap();
        git(&top, &["config", "user.name", "Desk Test"]).unwrap();
        git(&top, &["config", "user.email", "desk@example.test"]).unwrap();
        git(&top, &["config", "commit.gpgsign", "false"]).unwrap();
        // Git for Windows would write the file back with other ends of lines.
        git(&top, &["config", "core.autocrlf", "false"]).unwrap();
        std::fs::write(top.join("file"), "first\n").unwrap();
        git(&top, &["add", "file"]).unwrap();
        git(&top, &["commit", "-m", "start"]).unwrap();
        let before = at(&top, "HEAD").unwrap();
        let def = def::parse(&json!({"name":"Rój","roles":[{"id":"a","name":"A","task":"Check","agent":"claude"}]})).unwrap();
        let copy = make(&top, "roj-1", "wspolna").unwrap();
        std::fs::write(copy.dir.join("file"), "finished\n").unwrap();
        let source = commit(&top, &copy.dir, &copy.branch, "done").unwrap().unwrap();
        let mut run = Run::new("roj-1".into(), top.to_string_lossy().into(), def, String::new(), 0, None, true);
        run.state = crate::flow::run::RunState::Done;
        run.on(Event::Summed { files: vec![], revision: Ok((before.clone(), source.clone())) }, 1).unwrap();
        run.main.as_mut().unwrap().tested = Some(source.clone());
        (temp, top, run, before, source)
    }

    #[test]
    fn fast_forward_and_undo_preserve_dirty_files_and_refuse_a_new_commit() {
        let (_temp, top, run, before, source) = start();
        assert_eq!(approach(&run), Ok(Way::Free { before: before.clone(), tip: source.clone() }));
        std::fs::write(top.join("file"), "owner edit").unwrap();
        let refusal = move_main(&top, &before, &source, true).unwrap_err();
        assert!(refusal.contains("kopii main") && refusal.contains("file") && refusal.contains("spróbuj ponownie"), "{refusal}");
        assert!(!refusal.contains("would be overwritten"));
        assert_eq!(at(&top, "HEAD"), Some(before.clone()));
        assert_eq!(std::fs::read_to_string(top.join("file")).unwrap(), "owner edit");
        git(&top, &["restore", "file"]).unwrap();
        // The workflow card may have left an untracked definition in the owner's checkout.
        let draft = top.join(".desk/workflows/run.json");
        std::fs::create_dir_all(draft.parent().unwrap()).unwrap();
        std::fs::write(&draft, "{}").unwrap();
        move_main(&top, &before, &source, true).unwrap();
        move_main(&top, &before, &source, true).unwrap();
        std::fs::write(top.join("file"), "owner edit after merge").unwrap();
        assert!(move_main(&top, &source, &before, false).is_err());
        assert_eq!(at(&top, "HEAD"), Some(source.clone()));
        git(&top, &["restore", "file"]).unwrap();
        move_main(&top, &source, &before, false).unwrap();
        assert_eq!(std::fs::read_to_string(draft).unwrap(), "{}");
        assert_eq!(std::fs::read_to_string(top.join("file")).unwrap(), "first\n");
        move_main(&top, &before, &source, true).unwrap();
        git(&top, &["commit", "--allow-empty", "-m", "new"]).unwrap();
        let new = at(&top, "HEAD");
        assert!(move_main(&top, &source, &before, false).is_err());
        assert_eq!(at(&top, "HEAD"), new);
    }

    #[test]
    fn a_conflicting_main_names_the_file_without_exposing_git_output() {
        let (_temp, top, run, _, _) = start();
        std::fs::write(top.join("file"), "in main").unwrap();
        git(&top, &["commit", "-am", "main work"]).unwrap();
        let head = at(&top, "HEAD");
        let reason = approach(&run).unwrap_err();
        assert!(reason.contains("koliduje z main") && reason.contains("file"), "{reason}");
        assert_eq!(at(&top, "HEAD"), head);
    }

    #[test]
    fn a_moved_main_is_combined_off_branch_and_only_the_proven_tip_goes_home() {
        let (_temp, top, mut run, _, source) = start();
        std::fs::write(top.join("other"), "new").unwrap();
        git(&top, &["add", "other"]).unwrap();
        git(&top, &["commit", "-m", "new main"]).unwrap();
        let before = at(&top, "HEAD").unwrap();
        let Way::Untested { tip, dir, .. } = approach(&run).unwrap() else { panic!("requires new tests") };
        assert_eq!(at(&top, "HEAD").as_deref(), Some(before.as_str()));
        assert_eq!(std::fs::read_to_string(Path::new(&dir).join("other")).unwrap(), "new");
        assert_eq!(at(&top, &format!("{tip}^2")).as_deref(), Some(source.as_str()));
        run.main.as_mut().unwrap().tested = Some(tip.clone());
        assert_eq!(approach(&run), Ok(Way::Free { before, tip }));
        assert!(diff(&run, Some("file")).unwrap().contains("+finished"));
    }
}
