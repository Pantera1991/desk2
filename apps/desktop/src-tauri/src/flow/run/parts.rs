//! Work side by side: a case that comes to a session with `forEach` becomes a *part*
//! with a code copy of its own. Every session the case meets from then on is opened for
//! that part alone (`naprawia~2`). A checked part is joined into the shared copy, one at
//! a time. Once everything is joined, the tests of the project say whether it is good.
use super::*;
use crate::flow::def::{base, on_part, same_title};
use crate::flow::scripts::Changed;

/// Longest end of the test output that is kept and shown to whoever repairs it.
const MAX_OUTPUT: usize = 6_000;

/// A piece of the work with a code copy of its own.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Part {
    pub no: u32,
    /// The session that got it first.
    pub role: String,
    pub copy: String,
    /// The copy it is joined into.
    pub into: String,
    /// The last session that changed its files, and its agent: another one should check it.
    pub author: Option<String>,
    pub agent: Option<String>,
    /// Files in which it clashed with the joined work; its author has them now.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflict: Vec<String>,
    pub conflicts: u8,
    /// Files it has changed outside of its own.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub strayed: Vec<String>,
    /// The parts it was told about, because both change the same files.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warned: Vec<u32>,
    /// The commit that joined it.
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TestState {
    Running,
    Passed,
    Failed,
    /// Nothing in the project that Desk knows how to run.
    Missing,
}

/// The tests of the joined work in one copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tests {
    pub state: TestState,
    pub since_ms: i64,
    pub ended_ms: Option<i64>,
    /// The commands, in order.
    pub steps: Vec<String>,
    /// The end of what the failed one wrote.
    pub output: String,
    /// Repairs in a row that did not help.
    pub repairs: u8,
    /// How many passed out of how many, where the output says it.
    #[serde(default)]
    pub passed: Option<u32>,
    #[serde(default)]
    pub total: Option<u32>,
    /// The work changed what they would run...
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<Changed>,
    /// ...this question asks the owner about it...
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<u32>,
    /// ...and this is the last change that got a yes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed: Option<String>,
}

/// What the tests came back with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tested {
    pub state: TestState,
    pub steps: Vec<String>,
    /// Of the command that failed, or why there were no tests.
    pub output: String,
    pub passed: Option<u32>,
    pub total: Option<u32>,
    /// They did not start: the work changed these files, which decide what they run.
    pub changed: Option<Changed>,
}

impl Tested {
    /// They could not be run.
    pub fn missing(why: &str) -> Self {
        Self { state: TestState::Missing, steps: vec![], output: why.into(), passed: None, total: None, changed: None }
    }
}

/// The answers to the question whether changed tests may run, in both languages.
const RUN_THEM: (&str, &str) = ("Uruchom testy", "Run the tests");
const LEAVE_THEM: (&str, &str) = ("Nie uruchamiaj", "Do not run them");

/// `None`: neither a yes nor a no, and nobody guesses about a consent.
fn agrees(answer: &str) -> Option<bool> {
    let said = same_title(answer);
    let one = |(pl, en): (&str, &str), short: [&str; 2]| said == same_title(pl) || said == same_title(en) || short.contains(&said.as_str());
    if one(RUN_THEM, ["tak", "yes"]) { Some(true) } else { one(LEAVE_THEM, ["nie", "no"]).then_some(false) }
}

/// The same end of a text, with a sign where it was cut.
fn last(text: &str, max: usize) -> String {
    let text = text.trim();
    let skip = text.chars().count().saturating_sub(max);
    if skip == 0 { text.to_string() } else { format!("…{}", text.chars().skip(skip).collect::<String>()) }
}

impl Run {
    /// The part a job belongs to.
    pub fn part_of(&self, job: u32) -> Option<&Part> {
        let case = self.case_of(job);
        self.jobs.iter().find(|j| j.id == case)?.part.as_ref()
    }

    pub(super) fn part_mut(&mut self, job: u32) -> Option<&mut Part> {
        let case = self.case_of(job);
        self.job_mut(case)?.part.as_mut()
    }

    /// The session that has the job or gets it next.
    pub(super) fn worker(&self, job: &Job) -> String {
        match self.part_of(job.id) {
            Some(p) => on_part(base(&job.role), p.no),
            None => job.role.clone(),
        }
    }

    /// The case still has to become a part before anybody works on it.
    pub(super) fn becomes_part(&self, job: u32) -> bool {
        let role = self.jobs.iter().find(|j| j.id == job).and_then(|j| self.def.role(&j.role));
        self.git && role.is_some_and(|r| r.for_each) && self.part_of(job).is_none()
    }

    /// Gives the case a number and a copy, which starts from the joined work so far.
    pub(super) fn begin_part(&mut self, job: u32) {
        let case = self.case_of(job);
        let Some(role) = self.jobs.iter().find(|j| j.id == job).and_then(|j| self.def.role(&j.role)).cloned() else { return };
        self.parts += 1;
        let no = self.parts;
        // `slug` never writes two hyphens, so no copy of the definition has such a name.
        let name: String = role.id.chars().take(50).collect();
        let copy = format!("{}--{no}", name.trim_end_matches(['-', '_']));
        let into = self.result_name.clone().unwrap_or(role.copy);
        self.copies.insert(copy.clone(), CopyRun { into: Some(into.clone()), ..CopyRun::default() });
        self.copies.entry(into.clone()).or_default();
        if let Some(j) = self.job_mut(case) {
            j.part = Some(Part { no, role: role.id, copy, into, ..Part::default() });
        }
    }

    /// The session for one part, with what the owner told all sessions of its kind.
    pub(super) fn seat_on_part(&mut self, worker: &str, job: u32) {
        let Some(copy) = self.part_of(job).map(|p| p.copy.clone()) else { return };
        if !self.roles.contains_key(worker) {
            let notes = self.roles.get(base(worker)).map(|r| r.notes.clone()).unwrap_or_default();
            self.roles.insert(worker.into(), RoleRun { notes, seat: self.first_seat(worker, job), ..RoleRun::new(&copy) });
        }
    }

    /// Whose agent the session should not have: it checks what that one did.
    pub(super) fn checks_after(&self, id: &str) -> Option<String> {
        let reads = self.def.role(id).is_some_and(|r| r.access == Access::Czyta);
        let no = crate::flow::def::part_no(id).filter(|_| reads)?;
        self.jobs.iter().filter_map(|j| j.part.as_ref()).find(|p| p.no == no)?.agent.clone()
    }

    /// Somebody has changed the files of the part.
    pub(super) fn authored(&mut self, job: u32, id: &str) {
        let agent = self.to_open(id).map(|r| r.agent);
        if let Some(p) = self.part_mut(job) {
            (p.author, p.agent) = (Some(base(id).into()), agent);
            p.conflict.clear();
        }
    }

    /// The tests of the work joined in this copy run right now.
    pub fn testing(&self, copy: &str) -> bool {
        self.copies.get(copy).and_then(|c| c.tests.as_ref()).is_some_and(|t| t.state == TestState::Running)
    }

    /// Joins the finished parts, one at a time into each copy and only while nobody works in it.
    pub(super) fn join_parts(&mut self, fx: &mut Vec<Effect>) {
        let ready: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Merging).map(|j| j.id).collect();
        for job in ready {
            let Some(j) = self.jobs.iter().find(|j| j.id == job) else { continue };
            let Some(Part { copy, into, .. }) = j.part.clone() else { continue };
            let busy = self.roles.values().any(|r| r.job.is_some() && r.copy == into) || self.testing(&into);
            let Some(c) = self.copies.get(&into).filter(|c| c.held_by.is_none() && !busy) else { continue };
            debug_assert!(!c.over);
            let message = self.swarm_commit_message(job, true);
            if let Some(c) = self.copies.get_mut(&into) {
                c.held_by = Some(job);
            }
            self.save(Effect::Merge { job, copy, into, message }, fx);
        }
    }

    fn joining_ended(&mut self, job: u32) -> Option<Part> {
        let part = self.part_of(job)?.clone();
        self.saving.retain(|e| !e.saves(job, &part.into));
        self.release(job, &part.into);
        Some(part)
    }

    pub(super) fn merged(&mut self, job: u32, commit: Option<String>, dir: String, branch: String, now: i64) {
        let Some(part) = self.joining_ended(job) else { return };
        if self.jobs.iter().any(|j| j.id == job && j.state != JobState::Merging) {
            return;
        }
        let has_whole = !self.def.whole_checks().is_empty();
        if let Some(c) = self.copies.get_mut(&part.into) {
            (c.path, c.branch) = (Some(dir), Some(branch));
            if commit.is_some() {
                c.commits += 1;
                (c.untested, c.last) = (true, Some(part.role.clone()));
                c.whole_pending = has_whole;
                c.whole_checked = false;
            }
        }
        let item = self.jobs.iter().find(|j| j.id == job).and_then(|j| j.item);
        if commit.is_some() {
            self.round_commits += 1;
            let title = self.part_title(job);
            self.note(now, tr!(format!("Część „{title}” jest złączona z resztą."), format!("The part \"{title}\" is joined with the rest.")));
        }
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
            i.commit.clone_from(&commit);
        }
        if let Some(p) = self.part_mut(job) {
            p.commit = commit;
        }
        self.done(job);
    }

    /// The joined work stays as it was; the clash waits in the copy of the part.
    pub(super) fn conflict(&mut self, job: u32, files: Vec<String>, now: i64, fx: &mut Vec<Effect>) {
        let Some(part) = self.joining_ended(job) else { return };
        if self.jobs.iter().any(|j| j.id == job && j.state != JobState::Merging) {
            return;
        }
        let (title, list) = (self.part_title(job), clip(&files.join(", "), 500));
        let author = part.author.filter(|a| self.def.role(a).is_some()).unwrap_or_else(|| part.role.clone());
        self.note(now, tr!(
            format!("Część „{title}” zmienia to samo co reszta ({list}). Wraca do autora."),
            format!("The part \"{title}\" changes the same as the rest ({list}). It goes back to its author.")
        ));
        if let Some(c) = self.copies.get_mut(&part.copy) {
            c.held_by = Some(job);
        }
        let max = self.def.max_tries;
        let Some(j) = self.job_mut(job) else { return };
        // The half-joined files are its unsaved changes.
        j.copies = vec![part.copy];
        (j.role, j.state, j.reopened, j.brief) = (author.clone(), JobState::Queued, 0, None);
        let Some(p) = &mut j.part else { return };
        (p.conflict, p.conflicts) = (files, p.conflicts + 1);
        j.trouble = Some(Trouble { kind: story::TroubleKind::Conflict, text: list.clone(), r#try: p.conflicts, max });
        if p.conflicts > max {
            p.conflicts = 0;
            let times = plural(max.into(), tr!("raz", "time"), tr!("razy", "times"), tr!("razy", "times"));
            let text = tr!(
                format!("Tej części nie udało się złączyć z resztą, choć wróciła do autora już {max} {times}: {list}. Co zrobić?"),
                format!("This part could not be joined with the rest, though it went back to its author {max} {times}: {list}. What should happen?")
            );
            let who = on_part(&author, part.no);
            let slug = self.roles.get(&who).and_then(|r| r.slug.clone());
            self.ask_owner(job, &who, slug, text, vec![], now, fx);
        }
    }

    /// Parts with saved work that is in no joined copy, also versions nobody has chosen from.
    pub(super) fn unjoined(&self) -> Vec<u32> {
        let saved = |p: &Part| p.commit.is_none() && self.copies.get(&p.copy).is_some_and(|c| c.commits > 0);
        self.jobs.iter().filter(|j| !matches!(j.state, JobState::Done | JobState::Aside) && j.part.as_ref().is_some_and(saved)).map(|j| j.id).collect()
    }

    /// The run ends before a part could be joined: it stays on its own branch.
    pub(super) fn leave_apart(&mut self, job: u32, now: i64) {
        let (title, branch) = (self.part_title(job), self.branch_of(job));
        let Some(j) = self.job_mut(job).filter(|j| !matches!(j.state, JobState::Done | JobState::Aside)) else { return };
        let checked = j.state == JobState::Merging;
        j.state = JobState::Aside;
        j.branches.extend(branch.clone());
        let item = j.item;
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
            i.state = ItemState::Aside;
        }
        if let Some(branch) = branch.as_ref().filter(|_| !checked) {
            self.note(now, tr!(
                format!("„{title}”: praca jest zapisana, ale nie trafiła do reszty. Jest na gałęzi {branch}."),
                format!("\"{title}\": the work is saved but did not get to the rest. It is on the branch {branch}.")
            ));
        } else if let Some(branch) = branch {
            self.note(now, tr!(
                format!("Część „{title}” jest sprawdzona, ale nie została złączona z resztą. Jest na gałęzi {branch}."),
                format!("The part \"{title}\" is checked but not joined with the rest. It is on the branch {branch}.")
            ));
        }
    }

    /// What the part is about, for the owner.
    pub fn part_title(&self, job: u32) -> String {
        let j = self.jobs.iter().find(|j| j.id == job);
        let no = self.part_of(job).map_or(0, |p| p.no);
        match j.and_then(|j| self.item(j.item)) {
            Some(i) => i.title.clone(),
            None if j.is_some_and(|j| j.failed.is_some()) => tr!("Naprawa po testach", "Repair after the tests").into(),
            None => tr!(format!("Część {no}"), format!("Part {no}")),
        }
    }

    /// The part is over: its sessions and its copy may go.
    pub(super) fn part_over(&mut self, job: u32) {
        let Some(copy) = self.jobs.iter().find(|j| j.id == job).and_then(|j| j.part.as_ref()).map(|p| p.copy.clone()) else { return };
        if let Some(c) = self.copies.get_mut(&copy) {
            c.over = true;
        }
    }

    /// Closes the sessions of finished parts and removes their copies, once nothing moves in them.
    pub(super) fn clear_parts(&mut self, fx: &mut Vec<Effect>) {
        let over: Vec<String> = self.copies.iter().filter(|(_, c)| c.over && !c.leaving).map(|(name, _)| name.clone()).collect();
        for copy in over {
            let own: Vec<&RoleRun> = self.roles.values().filter(|r| r.copy == copy).collect();
            let rests = |t: TurnState| matches!(t, TurnState::Idle | TurnState::Limit | TurnState::Gone);
            let quiet = |r: &&RoleRun| r.job.is_none() && (r.slug.is_none() || rests(r.turn)) && r.parked.values().all(|p| rests(p.turn));
            if !own.iter().all(quiet) {
                continue;
            }
            fx.extend(own.iter().flat_map(|r| r.sessions()).map(|slug| Effect::Close { slug: slug.clone() }));
            self.roles.retain(|_, r| r.copy != copy);
            if let Some(c) = self.copies.get_mut(&copy) {
                c.leaving = true;
                if c.path.is_some() {
                    fx.push(Effect::DropCopy { copy, keep: c.spare });
                }
            }
        }
    }

    pub(super) fn dropped(&mut self, copy: &str, kept: Option<String>, now: i64) {
        let Some(c) = self.copies.get_mut(copy) else { return };
        match kept {
            None => c.path = None,
            Some(why) => self.note(now, tr!(
                format!("Kopia kodu „{copy}” zostaje na dysku: {why}"),
                format!("The code copy \"{copy}\" stays on the disk: {why}")
            )),
        }
    }

    // ── Tests of the joined work ────────────────────────────────────────────

    /// Starts the tests that are due. True while the end has to wait for them.
    pub(super) fn prove(&mut self, now: i64) -> bool {
        let due: Vec<String> = self.copies.iter().filter(|(name, c)| !c.retired && c.untested && !self.testing(name)).map(|(name, _)| name.clone()).collect();
        for name in due {
            let Some(c) = self.copies.get_mut(&name) else { continue };
            let (repairs, question, allowed) = c.tests.take().map(|t| (t.repairs, t.question, t.allowed)).unwrap_or_default();
            c.tests = Some(Tests {
                state: TestState::Running,
                since_ms: now,
                ended_ms: None,
                steps: vec![],
                output: String::new(),
                repairs,
                passed: None,
                total: None,
                changed: None,
                question,
                allowed,
            });
            self.note(now, tr!("Wszystko złączone. Desk uruchamia testy projektu.", "Everything is joined. Desk runs the tests of the project.").into());
        }
        self.copies.iter().any(|(name, c)| !c.retired && self.testing(name))
    }

    /// Starts post-merge whole-check (`afterJoin`) roles once all parts are joined and tested.
    pub(super) fn review_whole(&mut self, now: i64) -> bool {
        let checks: Vec<String> = self.def.whole_checks().into_iter().map(|r| r.id.clone()).collect();
        if checks.is_empty() || self.closing.is_some() || self.asks_to_run(None).is_some() {
            return false;
        }
        let due = self
            .copies
            .iter()
            .find(|(name, c)| {
                !c.retired
                    && c.into.is_none()
                    && c.commits > 0
                    && c.whole_pending
                    && !c.untested
                    && !self.testing(name)
                    && c.tests.as_ref().is_none_or(|t| t.state != TestState::Failed)
            })
            .map(|(name, _)| name.clone());
        let Some(copy) = due else { return false };
        if let Some(c) = self.copies.get_mut(&copy) {
            c.whole_pending = false;
            c.whole_checked = false;
        }
        let names: Vec<String> = checks.iter().map(|id| self.role_name(id)).collect();
        self.note(
            now,
            tr!(
                format!("Wszystko złączone. „{}” sprawdza całość.", names.join(", ")),
                format!("Everything is joined. \"{}\" checks the whole.", names.join(", "))
            ),
        );
        let boss = self.led_case();
        for id in checks {
            let need_renew = self.roles.get(&id).is_some_and(|r| r.copy != copy && r.slug.is_some());
            if let Some(r) = self.roles.get_mut(&id) {
                if need_renew {
                    r.renew = true;
                } else {
                    r.copy.clone_from(&copy);
                }
            }
            let j = self.add_job(&id, None, vec![]);
            j.whole_copy = Some(copy.clone());
            j.boss = boss;
        }
        true
    }

    /// Whole-check (`afterJoin`) found issues in the joined code: queue a repair part from the joined copy.
    pub(super) fn repair_whole(&mut self, copy: &str, checker: &str, from: Handover, now: i64, fx: &mut Vec<Effect>) {
        let Some(c) = self.copies.get(copy) else { return };
        let linked = self
            .def
            .links
            .iter()
            .find(|l| l.from == base(checker) && l.on == from.result)
            .map(|l| &l.to)
            .filter(|id| self.def.role(id).is_some_and(|r| r.for_each && r.access == Access::Zmienia));
        let fits = |id: &&String| self.def.role(id).is_some_and(|r| r.for_each && r.access == Access::Zmienia);
        let other = || self.def.roles.iter().find(|r| r.for_each && r.access == Access::Zmienia).map(|r| &r.id);
        let role = linked.or_else(|| c.last.as_ref().filter(fits)).or_else(other).unwrap_or(&self.def.start[0]).clone();
        let repairs = c.whole_repairs;
        let max = self.def.max_tries;
        let given_up = repairs >= max;
        if let Some(c) = self.copies.get_mut(copy) {
            c.whole_repairs = if given_up { 0 } else { repairs + 1 };
        }
        let who = self.role_name(checker);
        self.note(
            now,
            tr!(
                format!("„{who}” odesłał całość do poprawy."),
                format!("\"{who}\" sent the joined work back for repair.")
            ),
        );
        let boss = self.led_case();
        let summary = clip(&from.text, 500);
        let job = {
            let j = self.add_job(&role, None, vec![from]);
            j.trouble = Some(Trouble { kind: story::TroubleKind::Check, text: summary.clone(), r#try: repairs.saturating_add(1), max });
            j.boss = boss;
            j.id
        };
        if given_up {
            let times = plural(repairs.into(), tr!("raz", "time"), tr!("razy", "times"), tr!("razy", "times"));
            let text = tr!(
                format!("Po złączeniu zmian „{who}” odesłał całość już {repairs} {times}: {summary}. Co zrobić?"),
                format!("After joining, \"{who}\" sent the whole back {repairs} {times}: {summary}. What should happen?")
            );
            self.ask_owner(job, &role, None, text, vec![], now, fx);
        }
    }

    /// The joined work does not pass, or nobody could say whether it does.
    pub fn unproven(&self) -> Option<TestState> {
        let states = || self.copies.values().filter(|c| !c.retired).filter_map(|c| c.tests.as_ref()).map(|t| t.state);
        states().find(|s| *s == TestState::Failed).or_else(|| states().find(|s| *s == TestState::Missing)).or_else(|| {
            // Joined, and the run ended before the tests.
            self.copies.values().filter(|c| !c.retired).any(|c| c.untested || c.tests.as_ref().is_some_and(|t| t.state == TestState::Running)).then_some(TestState::Running)

        })
    }

    pub(super) fn tested(&mut self, copy: &str, result: Tested, now: i64, fx: &mut Vec<Effect>) {
        if !self.testing(copy) {
            return;
        }
        let Some(c) = self.copies.get_mut(copy) else { return };
        c.untested = false;
        let Some(t) = &mut c.tests else { return };
        (t.state, t.ended_ms, t.steps, t.output) = (result.state, Some(now), result.steps, last(&result.output, MAX_OUTPUT));
        (t.passed, t.total) = (result.passed, result.total);
        let before = t.question.take();
        if let Some(q) = self.questions.iter_mut().find(|q| Some(q.id) == before && q.answer.is_none()) {
            q.answer = Some(tr!("Nieaktualne: praca poszła dalej.", "Out of date: the work has gone on.").into());
        }
        if let Some(changed) = result.changed {
            return self.ask_to_run(copy, changed, now, fx);
        }
        let Some(t) = self.copies.get_mut(copy).and_then(|c| c.tests.as_mut()) else { return };
        let (commands, why) = (t.steps.join(", "), clip(&t.output, 500));
        match t.state {
            TestState::Running => t.ended_ms = None,
            TestState::Passed => {
                t.repairs = 0;
                self.note(now, tr!(format!("Testy po złączeniu przechodzą: {commands}."), format!("The tests of the joined work pass: {commands}.")));
            }
            TestState::Missing if why.is_empty() => {
                self.note(now, tr!(
                    "Desk nie znalazł w tym projekcie testów, które umie uruchomić. Złączone zmiany nie są nimi sprawdzone.",
                    "Desk found no tests in this project that it can run. The joined changes are not proven by any."
                ).into());
            }
            TestState::Missing => {
                self.note(now, tr!(format!("Testów po złączeniu nie udało się uruchomić: {why}"), format!("The tests of the joined work could not be run: {why}")));
            }
            TestState::Failed => {
                self.note(now, tr!(format!("Testy po złączeniu nie przechodzą: {commands}."), format!("The tests of the joined work fail: {commands}.")));
                if self.closing.is_none() {
                    self.repair(copy, now, fx);
                }
            }
        }
    }

    /// Desk runs tests without the limits a session may have, so it does not run a script a
    /// session has written until the owner agrees.
    fn ask_to_run(&mut self, copy: &str, changed: Changed, now: i64, fx: &mut Vec<Effect>) {
        let files = clip(&changed.files.join(", "), 500);
        let text = tr!(
            format!("Ta praca zmieniła pliki, które decydują, co uruchamiają testy: {files}. Obejrzyj te zmiany. Uruchomić testy?"),
            format!("This work changed files that decide what the tests run: {files}. Look at the changes. Run the tests?")
        );
        if self.closing.is_some() {
            // The run ends before anybody could answer.
            return self.note(now, tr!(
                format!("Testy po złączeniu się nie odbyły: praca zmieniła pliki, które decydują, co one uruchamiają: {files}."),
                format!("The tests of the joined work did not run: the work changed files that decide what they run: {files}.")
            ));
        }
        let options = vec![tr!(RUN_THEM.0, RUN_THEM.1).to_string(), tr!(LEAVE_THEM.0, LEAVE_THEM.1).into()];
        let role = self.copies.get(copy).and_then(|c| c.last.clone()).unwrap_or_else(|| self.def.start[0].clone());
        // No case waits with it.
        let question = self.question(0, &role, None, text.clone(), options, now);
        if let Some(t) = self.copies.get_mut(copy).and_then(|c| c.tests.as_mut()) {
            (t.changed, t.question) = (Some(changed), Some(question));
        }
        if self.def.stuck == Stuck::Zapytaj {
            fx.push(Effect::notify(What::Question, tr!("Uruchomić testy?", "Run the tests?"), text));
        }
    }

    /// The tests in this copy wait for the owner's yes, asked for by this question.
    pub(super) fn asks_to_run(&self, question: Option<u32>) -> Option<&String> {
        let open = |id: u32| self.questions.iter().any(|q| q.id == id && q.answer.is_none());
        let waits = |c: &CopyRun| c.tests.as_ref().and_then(|t| t.question).is_some_and(|id| open(id) && question.is_none_or(|q| q == id));
        self.copies.iter().find(|(_, c)| waits(c)).map(|(name, _)| name)
    }

    /// The answer to it. False: the question is about something else.
    pub(super) fn may_run(&mut self, question: u32, answer: &str) -> Result<bool, String> {
        let Some(copy) = self.asks_to_run(Some(question)).cloned() else { return Ok(false) };
        let yes = agrees(answer).ok_or_else(|| {
            tr!(
                format!("Odpowiedz „{}” albo „{}”.", RUN_THEM.0, LEAVE_THEM.0),
                format!("Answer \"{}\" or \"{}\".", RUN_THEM.1, LEAVE_THEM.1)
            )
        })?;
        if let Some(c) = self.copies.get_mut(&copy)
            && let Some(t) = &mut c.tests
        {
            t.question = None;
            if yes {
                (t.allowed, c.untested) = (t.changed.as_ref().map(|c| c.mark.clone()), true);
            }
        }
        Ok(true)
    }

    /// A new part repairs what broke once everything was joined. When that did not help
    /// several times in a row, the owner decides.
    fn repair(&mut self, copy: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(c) = self.copies.get(copy) else { return };
        let fits = |id: &&String| self.def.role(id).is_some_and(|r| r.for_each && r.access == Access::Zmienia);
        let other = || self.def.roles.iter().find(|r| r.for_each && r.access == Access::Zmienia).map(|r| &r.id);
        let role = c.last.as_ref().filter(fits).or_else(other).unwrap_or(&self.def.start[0]).clone();
        let (repairs, output) = c.tests.as_ref().map(|t| (t.repairs, t.output.clone())).unwrap_or_default();
        let given_up = repairs >= self.def.max_tries;
        if let Some(t) = self.copies.get_mut(copy).and_then(|c| c.tests.as_mut()) {
            t.repairs = if given_up { 0 } else { repairs + 1 };
        }
        // Whoever divides the work waits for the repair like for a task.
        let boss = self.led_case();
        let max = self.def.max_tries;
        let job = {
            let j = self.add_job(&role, None, vec![]);
            j.trouble = Some(Trouble::tests(&output, repairs.saturating_add(1), max));
            (j.failed, j.boss) = (Some(output), boss);
            j.id
        };
        if given_up {
            let times = plural(repairs.into(), tr!("próba nie pomogła", "try"), tr!("próby nie pomogły", "tries"), tr!("prób nie pomogło", "tries"));
            let text = tr!(
                format!("Po złączeniu zmian testy projektu dalej nie przechodzą, {repairs} {times}. Co zrobić?"),
                format!("Once the changes are joined the tests of the project still fail, after {repairs} {times}. What should happen?")
            );
            self.ask_owner(job, &role, None, text, vec![], now, fx);
        }
    }

    pub(super) fn passed_declared_tests(&self, tests: &Tests) -> bool {
        tests.state == TestState::Passed && tests.steps.ends_with(&self.def.tests)
    }

    /// What the owner has to know next to "done".
    pub(super) fn proof_note(&self) -> Option<&'static str> {
        let state = self.unproven().or_else(|| {
            (!self.def.tests.is_empty() && !self.copies.values().filter(|c| !c.retired).any(|c| c.tests.as_ref().is_some_and(|t| self.passed_declared_tests(t))))
                .then_some(TestState::Missing)
        })?;
        Some(match state {
            TestState::Failed => tr!("Testy po złączeniu nie przechodzą, więc wynik nie jest gotowy.", "The tests of the joined work fail, so the result is not ready."),
            TestState::Missing => tr!("Zmian nie sprawdziły żadne testy, bo nie dało się ich uruchomić.", "No tests have proven the changes, because none could be run."),
            _ => tr!("Testy po złączeniu się nie odbyły, więc wynik nie jest gotowy.", "The tests of the joined work did not run, so the result is not ready."),
        })
    }
}
