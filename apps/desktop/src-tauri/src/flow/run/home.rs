//! The way of a finished change home, to main: only on the owner’s
//! click, only what has passed its tests together with everything that branch has by then,
//! and only on this computer. Until it moves on, the owner can take the change back. Or they
//! ask for a correction, and the finished run goes on with one more part.
use super::*;

pub const MAIN_PROOF: &str = "odlozone-main-proof";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MainState {
    Ready,
    /// Asked for: being brought together with the branch and tested.
    Testing,
    Merged,
    Undone,
    /// `reason` says why, and nothing has changed.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Main {
    pub state: MainState,
    pub reason: String,
    /// The branch it goes to.
    pub branch: String,
    /// The commit that is on it now.
    pub commit: Option<String>,
    pub since_ms: i64,
    /// The last commit of the finished work.
    #[serde(default)]
    pub tip: String,
    pub source: String,
    pub base: String,
    /// The one that has passed the tests.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tested: Option<String>,
    /// Where the branch was before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    /// The tests of `tip` run right now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    proving: bool,
}

/// What stands between the finished work and the branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Way {
    /// The branch has moved on. Both are together in `tip`, which nobody has tested yet.
    Untested { tip: String, dir: String, branch: String },
    /// The branch only has to move forward, from `before`.
    Free { before: String, tip: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Correction {
    previous: Main,
    outcome: Outcome,
    copy: String,
    first_item: u32,
    pub(super) cancelled: bool,
}

fn no_change() -> String {
    tr!("Nie ma tu gotowej zmiany.", "There is no finished change here.").into()
}

impl Run {
    /// The run has ended: what is in it goes to the owner.
    pub(super) fn sum_up(&mut self, now: i64, fx: &mut Vec<Effect>) {
        if self.correction.is_some() && !self.active() {
            let passed = self.result_copy().and_then(|copy| self.copies.get(copy)).and_then(|c| c.tests.as_ref())
                .is_some_and(|t| self.passed_declared_tests(t));
            if self.state != RunState::Done || !passed {
                self.restore_finished(now);
            }
        }
        let queued = self.pending.iter().any(|e| matches!(e, Effect::Sum { .. }));
        if self.state == RunState::Done && self.outcome.is_none() && self.git && self.def.is_swarm() && !queued {
            match self.result_copy() {
                Some(copy) => fx.push(Effect::Sum { copy: copy.into() }),
                None => self.outcome = Some(self.outcome_of(vec![])),
            }
        }
    }

    fn restore_finished(&mut self, now: i64) {
        let Some(old) = self.correction.take() else { return };
        if let Some(c) = self.result_name.as_ref().and_then(|name| self.copies.get_mut(name)) {
            c.retired = true;
        }
        if let Some(c) = self.copies.get_mut(&old.copy) {
            c.retired = false;
        }
        for j in &mut self.jobs {
            if j.id >= old.first_item {
                j.abandoned = true;
            }
        }
        self.result_name = Some(old.copy);
        (self.state, self.outcome, self.main) = (RunState::Done, Some(old.outcome), Some(old.previous));
        self.reason = tr!(
            "Poprawka się nie udała. Przywrócono poprzedni sprawdzony wynik.",
            "The correction did not finish successfully. The previous tested result is available again."
        ).into();
        self.note(now, self.reason.clone());
    }

    pub(super) fn summed(&mut self, files: Vec<FileChange>, revision: Result<(String, String), String>, now: i64) {
        if self.state != RunState::Done {
            return;
        }
        if revision.is_err() && self.correction.is_some() {
            self.restore_finished(now);
            return;
        }
        self.correction = None;
        self.outcome = Some(self.outcome_of(files));
        let passed = self.result_copy().and_then(|copy| self.copies.get(copy)).and_then(|c| c.tests.as_ref())
            .is_some_and(|t| self.passed_declared_tests(t));
        let reason = revision.as_ref().err().cloned().or_else(|| self.proof_note().map(str::to_string))
            .or_else(|| (!passed).then(|| tr!("Ta zmiana nie przeszła jeszcze testów.", "This change has not passed tests yet.").into()))
            .unwrap_or_default();
        let state = if reason.is_empty() { MainState::Ready } else { MainState::Refused };
        let (base, source) = revision.unwrap_or_default();
        if !base.is_empty() {
            self.result_base = Some(base.clone());
        }
        let tested = (state == MainState::Ready).then(|| source.clone());
        self.main = Some(Main {
            state, reason, branch: "main".into(), commit: None, since_ms: now, tip: source.clone(),
            source, base, tested, before: None, proving: false,
        });
    }

    pub fn proving_main(&self) -> Option<&str> {
        self.main.as_ref().filter(|m| m.proving && m.state == MainState::Testing).map(|_| MAIN_PROOF)
    }

    fn finished(&mut self) -> Result<&mut Main, String> {
        let done = self.state == RunState::Done && self.outcome.is_some();
        let main = self.main.as_mut().filter(|_| done).ok_or_else(no_change)?;
        if main.state == MainState::Testing {
            return Err(tr!("Ta zmiana jest właśnie scalana.", "This change is being merged right now.").into());
        }
        Ok(main)
    }

    /// The owner's click on "merge".
    pub(super) fn merge_home(&mut self, now: i64, fx: &mut Vec<Effect>) -> Result<(), String> {
        let main = self.finished()?;
        if main.state == MainState::Merged {
            return Err(tr!("Ta zmiana jest już scalona.", "This change is merged already.").into());
        }
        if main.source.is_empty() {
            return Err(main.reason.clone());
        }
        (main.state, main.since_ms, main.before, main.proving) = (MainState::Testing, now, None, false);
        main.reason.clear();
        fx.push(Effect::Approach);
        Ok(())
    }

    fn stay_away(&mut self, reason: String, now: i64) {
        if let Some(m) = &mut self.main {
            (m.state, m.since_ms, m.proving, m.before) = (MainState::Refused, now, false, None);
            m.reason.clone_from(&reason);
        }
        self.note(now, tr!(format!("Nie scalono: {reason}"), format!("Not merged: {reason}")));
    }

    pub(super) fn approached(&mut self, way: Result<Way, String>, now: i64, fx: &mut Vec<Effect>) {
        let Some(main) = self.main.as_mut().filter(|m| m.state == MainState::Testing) else { return };
        match way {
            Err(why) => self.stay_away(why, now),
            Ok(Way::Untested { tip, dir, branch }) => {
                // The time tells these tests from the ones before.
                (main.tip, main.tested, main.proving, main.since_ms) = (tip, None, true, now.max(main.since_ms + 1));
                let proof = self.copies.entry(MAIN_PROOF.into()).or_default();
                proof.path = Some(dir);
                proof.branch = Some(branch);
                proof.tests = Some(Tests {
                    state: TestState::Running, since_ms: main.since_ms, ended_ms: None,
                    steps: vec![], output: String::new(), repairs: 0, passed: None,
                    total: None, changed: None, question: None, allowed: None,
                });
            }
            Ok(Way::Free { before, tip }) => {
                // Written down first: without it nobody could take the change back.
                (main.tip, main.before) = (tip.clone(), Some(before.clone()));
                fx.push(Effect::Forward { before, tip });
            }
        }
    }

    /// The tests before the merge have ended. False: these were others.
    pub(super) fn proven_home(&mut self, copy: &str, result: &Tested, now: i64, fx: &mut Vec<Effect>) -> bool {
        if self.proving_main() != Some(copy) {
            return false;
        }
        let since_ms = self.main.as_ref().map_or(now, |m| m.since_ms);
        if let Some(c) = self.copies.get_mut(copy) {
            let allowed = c.tests.take().and_then(|t| t.allowed);
            c.untested = false;
            c.tests = Some(Tests {
                state: result.state,
                since_ms,
                ended_ms: Some(now),
                steps: result.steps.clone(),
                output: clip(&result.output, 6_000),
                repairs: 0,
                passed: result.passed,
                total: result.total,
                changed: result.changed.clone(),
                question: None,
                allowed,
            });
        }
        if let Some(changed) = &result.changed {
            let files = clip(&changed.files.join(", "), 500);
            self.stay_away(tr!(
                format!("praca zmieniła pliki, które decydują, co uruchamiają testy ({files}), a na ich uruchomienie nie ma Twojej zgody. Zleć poprawkę, a Desk zapyta o nią po złączeniu."),
                format!("the work changed files that decide what the tests run ({files}), and you have not agreed to run them. Ask for a correction, and Desk asks you once it is joined.")
            ), now);
            return true;
        }
        match result.state {
            TestState::Passed => {
                if let Some(m) = &mut self.main {
                    (m.proving, m.tested) = (false, Some(m.tip.clone()));
                }
                fx.push(Effect::Approach);
            }
            TestState::Failed => {
                let commands = result.steps.join(", ");
                self.stay_away(tr!(
                    format!("razem z tym, co jest na tej gałęzi, testy nie przechodzą: {commands}."),
                    format!("together with what is on that branch the tests fail: {commands}.")
                ), now);
            }
            _ if result.output.is_empty() => {
                self.stay_away(tr!(
                    "Desk nie znalazł testów, które umie uruchomić, a bez nich nie scala.",
                    "Desk found no tests that it can run, and without them it does not merge."
                ).into(), now);
            }
            _ => {
                let why = clip(&result.output, 500);
                self.stay_away(tr!(format!("testów nie udało się uruchomić: {why}"), format!("the tests could not be run: {why}")), now);
            }
        }
        true
    }

    pub(super) fn moved_forward(&mut self, result: Result<(), String>, now: i64, fx: &mut Vec<Effect>) {
        let Some(main) = self.main.as_mut().filter(|m| m.state == MainState::Testing) else { return };
        match result {
            Err(why) => self.stay_away(why, now),
            Ok(()) => {
                (main.state, main.since_ms, main.commit) = (MainState::Merged, now, Some(main.tip.clone()));
                fx.push(Effect::Sweep);
                let branch = main.branch.clone();
                self.note(now, tr!(format!("Zmiana jest scalona do {branch}, na tym komputerze."), format!("The change is merged into {branch}, on this computer.")));
            }
        }
    }

    /// The owner's click on "take back".
    pub(super) fn take_home_back(&mut self, fx: &mut Vec<Effect>) -> Result<(), String> {
        let main = self.finished()?;
        let (Some(before), Some(tip), MainState::Merged) = (main.before.clone(), main.commit.clone(), main.state) else {
            return Err(tr!("Ta zmiana nie jest scalona.", "This change is not merged.").into());
        };
        main.reason.clear();
        main.state = MainState::Testing;
        fx.push(Effect::Back { before, tip });
        Ok(())
    }

    pub(super) fn moved_back(&mut self, result: Result<(), String>, now: i64) {
        let Some(main) = self.main.as_mut().filter(|m| m.state == MainState::Testing) else { return };
        let text = match result {
            Err(why) => {
                main.state = MainState::Merged;
                main.reason.clone_from(&why);
                tr!(format!("Nie cofnięto: {why}"), format!("Not taken back: {why}"))
            }
            Ok(()) => {
                (main.state, main.since_ms, main.commit, main.before) = (MainState::Undone, now, None, None);
                let branch = main.branch.clone();
                tr!(format!("Cofnięte. {branch} jest tam, gdzie przed scaleniem."), format!("Taken back. {branch} is where it was before the merge."))
            }
        };
        self.note(now, text);
    }

    /// The finished run goes on with one more part: what the owner wants corrected.
    pub(super) fn fix(&mut self, text: &str, end_at_ms: Option<i64>, now: i64) -> Result<(), String> {
        let text = clip(text, MAX_TEXT);
        if text.is_empty() {
            return Err(tr!("Poprawka jest pusta.", "The correction is empty.").into());
        }
        if self.finished()?.state == MainState::Merged {
            return Err(tr!("Najpierw cofnij scalenie.", "Take back the merge first.").into());
        }
        let maker = self.def.roles.iter().find(|r| r.for_each && r.access == Access::Zmienia).map(|r| r.id.clone());
        let maker = maker.ok_or_else(|| tr!("W tym workflow nikt nie zmienia plików.", "Nobody changes files in this workflow.").to_string())?;
        // What was left over ended with the run: only the correction is new.
        let left: Vec<(u32, Vec<String>)> = self.jobs.iter().filter(|j| j.state != JobState::Done).map(|j| (j.id, j.copies.clone())).collect();
        for (job, copies) in left {
            for copy in copies {
                self.release(job, &copy);
            }
            if let Some(j) = self.job_mut(job) {
                j.state = JobState::Done;
            }
        }
        for c in self.copies.values_mut() {
            c.held_by = None;
        }
        for q in self.questions.iter_mut().filter(|q| q.answer.is_none()) {
            q.answer = Some(tr!("Nieaktualne: przebieg się skończył.", "Out of date: the run had ended.").into());
        }
        if let Some(copy) = self.result_copy().map(str::to_string)
            && let Some(previous) = self.main.as_ref().filter(|m| m.tested.is_some()).cloned()
            && let Some(outcome) = self.outcome.clone()
        {
            let first_item = self.ids + 1;
            let name = format!("{ASIDE}poprawka-{first_item}");
            self.copies.insert(name.clone(), CopyRun { start_from: Some(previous.source.clone()), ..CopyRun::default() });
            if let Some(c) = self.copies.get_mut(&copy) {
                c.retired = true;
            }
            self.correction = Some(Correction { previous, outcome, copy, first_item, cancelled: false });
            self.result_name = Some(name);
        }
        (self.state, self.ended_ms, self.closing, self.end_at_ms) = (RunState::Running, None, None, end_at_ms);
        (self.outcome, self.main, self.stuck_rounds) = (None, None, 0);
        self.copies.remove(MAIN_PROOF);
        (self.returned, self.nothing_new) = (false, false);
        self.returns.clear();
        self.reason.clear();
        for r in self.roles.values_mut() {
            r.since_ms = now;
            r.watch = Watch { alive_ms: now, ..Watch::default() };
        }
        self.say(now, BusKind::Owner, None, Some(&maker), text.clone());
        self.ids += 1;
        let (item, title) = (self.ids, clip(text.lines().next().unwrap_or_default(), 80));
        self.items.push(Item { id: item, owner: true, title, detail: text, state: ItemState::New, round: self.round, commit: None });
        self.add_job(&maker, Some(item), vec![]);
        Ok(())
    }
}
