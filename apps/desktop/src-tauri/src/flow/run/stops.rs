//! The owner stops one session, or all of a swarm at once, and lets them go on later. A
//! stopped turn is broken off, its case waits with its changes in the copy, and the place
//! goes to somebody else. The same session then goes on from where it stood.
use super::*;

/// Escapes for a turn that does not stop at the first one.
const HALTS: u8 = 2;

impl Run {
    pub(super) fn stop_session(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) -> Result<(), String> {
        let going: Vec<String> = self.meant(id)?.into_iter().filter(|k| !self.roles[k].stopped).collect();
        for one in &going {
            if let Some(r) = self.roles.get_mut(one) {
                (r.stopped, r.wake_ms) = (true, None);
            }
            self.halt(one, self.state == RunState::Paused, now, fx);
        }
        if !going.is_empty() {
            let who = self.role_name(id);
            self.note(now, tr!(format!("„{who}” stoi. Praca czeka na „Wznów”."), format!("\"{who}\" stands still. The work waits for \"Resume\".")));
        }
        Ok(())
    }

    pub(super) fn resume_session(&mut self, id: &str, now: i64) -> Result<(), String> {
        let stood: Vec<String> = self.meant(id)?.into_iter().filter(|k| self.roles[k].stopped).collect();
        for one in &stood {
            if let Some(r) = self.roles.get_mut(one) {
                (r.stopped, r.since_ms) = (false, now);
            }
        }
        if !stood.is_empty() {
            let who = self.role_name(id);
            self.note(now, tr!(format!("„{who}” pracuje dalej."), format!("\"{who}\" goes on.")));
            self.wait_anew(now);
            self.wake();
        }
        Ok(())
    }

    /// One session, or all with the same name when the owner points at the name.
    fn meant(&self, id: &str) -> Result<Vec<String>, String> {
        self.still_active()?;
        if self.closing.is_some() {
            return Err(tr!("Ten workflow właśnie się kończy.", "This workflow is just ending.").into());
        }
        if !self.roles.contains_key(id) {
            return Err(tr!("Nie ma takiej sesji w tym workflow.", "There is no such session in this workflow.").into());
        }
        Ok(self.roles.keys().filter(|k| *k == id || base(k) == id).cloned().collect())
    }

    /// Every turn of a swarm breaks off; nobody is marked as stopped.
    pub(super) fn halt_all(&mut self, was_paused: bool, now: i64, fx: &mut Vec<Effect>) {
        let at_work: Vec<String> = self.roles.iter().filter(|(_, r)| r.job.is_some()).map(|(id, _)| id.clone()).collect();
        for id in at_work {
            self.halt(&id, was_paused, now, fx);
        }
    }

    /// Breaks the turn off. What has been handed in already counts. `paused`: in a paused run
    /// nobody writes down since when a session rests.
    fn halt(&mut self, id: &str, paused: bool, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        let Some(job) = r.job else { return };
        // On its way in or not yet: `sent` breaks off what still gets there.
        if matches!(r.phase, Phase::Idle | Phase::Opening) || r.phase == Phase::Sending && r.watch.reminders == 0 && r.handing.is_none() {
            return self.take_back(id);
        }
        // Escape in a session at rest means something else, and so does a second one.
        let ended = r.turn == TurnState::Idle && (r.watch.idle_since.is_some() || paused && r.watch.busy);
        let stopping = r.phase == Phase::Sending || matches!(r.handing, Some(Handing::Stopping(_) | Handing::Collecting));
        if r.turn != TurnState::Gone && !ended && !stopping {
            (r.watch.halts, r.woke_ms) = (HALTS, now);
            fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
        }
        let slug = r.slug.clone();
        if let Some(report) = r.report.take() {
            return self.finish(id, report, now, fx);
        }
        let text = r.handoff.take().unwrap_or_default();
        self.relieve(id, text, now);
        if let Some(j) = self.job_mut(job) {
            // The same session still knows what it is about.
            (j.rested, j.woken) = (slug, Some(Woken::Resumed));
        }
    }

    /// The owner lets nothing begin in it now.
    pub(super) fn stands_by(&self, id: &str) -> bool {
        self.state == RunState::Paused && self.def.is_swarm() || self.roles.get(id).is_some_and(|r| r.stopped)
    }

    /// A prompt that was on its way got in after the session had been stopped.
    pub(super) fn halt_late(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        if !self.stands_by(id) {
            return;
        }
        if let Some(r) = self.roles.get_mut(id).filter(|r| r.job.is_none()) {
            (r.watch.halts, r.woke_ms) = (HALTS, now);
            fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
        }
    }

    /// Its session was stopped: the case waits until the owner lets it go on.
    pub(super) fn is_stopped(&self, job: &Job) -> bool {
        let stopped = |id: &str| self.roles.get(id).or_else(|| self.roles.get(base(id))).is_some_and(|r| r.stopped);
        job.state == JobState::Queued && stopped(&self.worker(job))
    }

    /// These and all that wait for a copy which one of them holds.
    pub(super) fn behind_stopped(&self) -> BTreeSet<u32> {
        let mut out: BTreeSet<u32> = self.jobs.iter().filter(|j| self.is_stopped(j)).map(|j| j.id).collect();
        while !out.is_empty() {
            let cases: BTreeSet<u32> = out.iter().map(|id| self.case_of(*id)).collect();
            let holder = |j: &Job| match j.state {
                JobState::Queued => self.held_by(j.id),
                JobState::Merging => j.part.as_ref().and_then(|p| self.copies.get(&p.into)).and_then(|c| c.held_by).filter(|h| *h != j.id),
                _ => None,
            };
            let more: Vec<u32> = self.jobs.iter().filter(|j| !out.contains(&j.id) && holder(j).is_some_and(|h| cases.contains(&h))).map(|j| j.id).collect();
            if more.is_empty() {
                break;
            }
            out.extend(more);
        }
        out
    }

    /// Nothing goes on, and a stopped session is the reason.
    pub(super) fn waits_for_stopped(&mut self, now: i64) -> bool {
        if !self.jobs.iter().any(|j| self.is_stopped(j)) {
            return false;
        }
        self.state = RunState::Waiting;
        self.reason = tr!("Czeka, aż wznowisz zatrzymane sesje.", "Waiting for you to resume the stopped sessions.").into();
        self.note(now, self.reason.clone());
        true
    }
}
