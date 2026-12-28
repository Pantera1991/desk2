//! The same case done several times at once: each version is a part of its own, by another
//! agent where there is one. Once they are ready, one session compares them and chooses.
//! The chosen one goes on like any part. The others keep their branches.
use super::*;

/// One of several tries at the same case.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    /// From 1.
    pub no: u8,
    /// The case they all come from.
    pub set: u32,
    pub state: VersionState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum VersionState {
    /// Somebody works on it.
    Open,
    /// Saved, and waits for the choice.
    Ready,
    Chosen,
    /// Another one was better, or it was not ready in time.
    Lost,
}

impl Job {
    /// Nobody has decided about this version yet.
    pub(super) fn undecided(&self) -> bool {
        self.version.as_ref().is_some_and(|v| matches!(v.state, VersionState::Open | VersionState::Ready))
    }

    pub(super) fn awaits_choice(&self) -> bool {
        self.version.as_ref().is_some_and(|v| v.state == VersionState::Ready)
    }

    /// Both are versions of one case.
    pub(super) fn rivals(&self, other: &Self) -> bool {
        self.version.as_ref().zip(other.version.as_ref()).is_some_and(|(a, b)| a.set == b.set)
    }
}

impl Run {
    /// All versions of one case, in the order of their numbers.
    pub fn versions(&self, set: u32) -> impl Iterator<Item = &Job> {
        self.jobs.iter().filter(move |j| j.version.as_ref().is_some_and(|v| v.set == set))
    }

    /// The versions this session has to choose from now.
    pub fn choice(&self, id: &str) -> Option<Vec<&Job>> {
        let job = self.roles.get(id)?.job?;
        let set = self.jobs.iter().find(|j| j.id == job)?.chooses?;
        Some(self.versions(set).filter(|j| j.awaits_choice()).collect())
    }

    /// The case is about to become a part: with `versions` it becomes several cases first.
    pub(super) fn spread(&mut self, id: u32) {
        let Some(at) = self.jobs.iter().position(|j| j.id == id && j.version.is_none() && j.failed.is_none() && j.parent.is_none()) else { return };
        let Some(count) = self.def.role(&self.jobs[at].role).and_then(|r| r.versions) else { return };
        let first = self.jobs[at].clone();
        self.jobs[at].version = Some(Version { no: 1, set: id, state: VersionState::Open });
        for no in 2..=count {
            self.ids += 1;
            // The place in the list of tasks stays with the first one.
            let version = Some(Version { no, set: id, state: VersionState::Open });
            self.jobs.push(Job { id: self.ids, version, task: None, boss: None, ..first.clone() });
        }
    }

    /// Versions begin on different accounts, so that they come from different agents.
    pub(super) fn first_seat(&self, worker: &str, job: u32) -> usize {
        let case = self.case_of(job);
        let version = self.jobs.iter().find(|j| j.id == case).and_then(|j| j.version.as_ref());
        let role = self.def.role(worker).filter(|r| r.versions.is_some());
        version.zip(role).map_or(0, |(v, r)| (usize::from(v.no) - 1) % r.seats().len())
    }

    /// Where the version goes next, when that is the session that chooses. A way that several
    /// have opened at once ends there too, so the others go first.
    pub(super) fn meets_choice(&self, case: u32, next: &mut Vec<(String, Vec<Handover>)>) -> Option<(String, Vec<Handover>)> {
        let open = self.jobs.iter().any(|j| j.id == case && j.version.as_ref().is_some_and(|v| v.state == VersionState::Open));
        let at = next.iter().position(|(to, _)| open && self.def.role(to).is_some_and(|r| r.pick))?;
        let pick = next.remove(at);
        next.is_empty().then_some(pick)
    }

    /// This version is finished: it is saved and waits for the others.
    pub(super) fn ready(&mut self, case: u32, to: String, from: Vec<Handover>, summary: &str, fx: &mut Vec<Effect>) {
        if let Some(j) = self.job_mut(case) {
            (j.role, j.from) = (to, from);
            if let Some(v) = &mut j.version {
                v.state = VersionState::Ready;
            }
        }
        self.close(case, summary, fx);
    }

    /// With no version at work any more, the ones that are ready go to the session that chooses.
    pub(super) fn gather(&mut self, now: i64) {
        let sets: BTreeSet<u32> = self.jobs.iter().filter(|j| j.awaits_choice() && j.state == JobState::Waiting).filter_map(|j| Some(j.version.as_ref()?.set)).collect();
        for set in sets {
            // One that stands with a question holds the choice only where the owner is to be asked.
            let stands = |j: &Job| j.state == JobState::Aside && self.def.stuck != Stuck::Zapytaj;
            let late = |j: &&Job| j.undecided() && !(j.awaits_choice() && j.state == JobState::Waiting);
            let chosen_now = self.jobs.iter().any(|j| j.chooses == Some(set) && j.state != JobState::Done);
            if chosen_now || self.versions(set).filter(late).any(|j| !stands(j)) {
                continue;
            }
            let behind: Vec<u32> = self.versions(set).filter(late).map(|j| j.id).collect();
            for id in behind {
                let (title, no) = (self.part_title(id), self.version_no(id));
                self.note(now, tr!(
                    format!("Wersja {no} „{title}” stanęła, więc wybór idzie spośród gotowych. To, co w niej jest, zostaje w jej kopii."),
                    format!("Version {no} of \"{title}\" got stuck, so the choice is among the finished ones. What is in it stays in its copy.")
                ));
                self.lose(id);
            }
            let ready: Vec<&Job> = self.versions(set).filter(|j| j.awaits_choice()).collect();
            let Some((role, item)) = ready.first().map(|j| (j.role.clone(), j.item)) else { continue };
            let from = ready.iter().flat_map(|j| j.from.clone()).collect();
            self.add_job(&role, item, from).chooses = Some(set);
        }
    }

    fn version_no(&self, id: u32) -> u8 {
        self.jobs.iter().find(|j| j.id == id).and_then(|j| j.version.as_ref()).map_or(0, |v| v.no)
    }

    /// The version does not go on. What is saved of it stays on its branch.
    fn lose(&mut self, id: u32) {
        let Some(j) = self.job_mut(id) else { return };
        j.state = JobState::Done;
        if let Some(v) = &mut j.version {
            v.state = VersionState::Lost;
        }
        let copies = j.copies.clone();
        for copy in copies {
            self.release(id, &copy);
        }
        for q in self.questions.iter_mut().filter(|q| q.job == id && q.answer.is_none()) {
            q.answer = Some(tr!("Nieaktualne: wybór poszedł dalej bez tej wersji.", "Out of date: the choice went on without this version.").into());
        }
        let copy = self.part_of(id).map(|p| p.copy.clone()).unwrap_or_default();
        if let Some(c) = self.copies.get_mut(&copy) {
            (c.over, c.spare) = (true, true);
        }
    }

    /// Why this result does not say which version it is about.
    pub(super) fn wrong_pick(&self, id: &str, pick: Option<u8>) -> Option<String> {
        let numbers: Vec<u8> = self.choice(id)?.iter().filter_map(|j| Some(j.version.as_ref()?.no)).collect();
        if pick.is_some_and(|n| numbers.contains(&n)) {
            return None;
        }
        let all = numbers.iter().map(u8::to_string).collect::<Vec<_>>().join(", ");
        Some(tr!(
            format!("W polu pick podaj numer wybranej wersji: {all}. Gdy żadna nie jest dobra, wskaż najlepszą i odeślij ją do poprawy albo zapytaj właściciela (question)."),
            format!("Put the number of the chosen version in pick: {all}. If none is good, name the best one and send it back, or ask the owner (question).")
        ))
    }

    /// The choice is made: the result of `id` is from now on about the chosen version.
    /// `None`: this case is no choice.
    pub(super) fn choose(&mut self, job: u32, id: &str, pick: Option<u8>, now: i64) -> Option<u32> {
        let set = self.jobs.iter().find(|j| j.id == job)?.chooses?;
        let ready: Vec<(u32, u8)> = self.versions(set).filter(|j| j.awaits_choice()).map(|j| (j.id, self.version_no(j.id))).collect();
        let (winner, no) = *ready.iter().find(|(_, no)| pick == Some(*no)).or(ready.first())?;
        for (other, _) in ready.iter().filter(|(id, _)| *id != winner) {
            self.lose(*other);
        }
        if let Some(j) = self.job_mut(job) {
            j.state = JobState::Done;
        }
        if let Some(j) = self.job_mut(winner) {
            j.visited.push(base(id).into());
            if let Some(v) = &mut j.version {
                v.state = VersionState::Chosen;
            }
        }
        let (who, title) = (self.role_name(id), self.part_title(winner));
        let others: Vec<String> = ready.iter().filter(|(id, _)| *id != winner).filter_map(|(id, no)| Some(format!("{no}: {}", self.branch_of(*id)?))).collect();
        let kept = others.join(", ");
        self.note(now, if others.is_empty() {
            tr!(format!("„{who}” wybiera wersję {no} „{title}”."), format!("\"{who}\" chooses version {no} of \"{title}\"."))
        } else {
            tr!(
                format!("„{who}” wybiera wersję {no} „{title}”. Pozostałe zostają na gałęziach ({kept})."),
                format!("\"{who}\" chooses version {no} of \"{title}\". The others stay on their branches ({kept}).")
            )
        });
        Some(winner)
    }

    /// The branch with the work of a part.
    pub fn branch_of(&self, job: u32) -> Option<String> {
        self.part_of(job).and_then(|p| self.copies.get(&p.copy)).and_then(|c| c.branch.clone())
    }

    /// While versions are being made the way to the choice stays as it is: without it all of
    /// them would be joined.
    pub(super) fn keeps_choice(&self, def: &Definition) -> Result<(), String> {
        let shape = |d: &Definition| d.roles.iter().map(|r| (r.id.clone(), r.versions, r.pick, r.for_each, r.access == Access::Zmienia)).collect::<Vec<_>>();
        if self.jobs.iter().any(Job::undecided) && (shape(&self.def) != shape(def) || self.def.links != def.links || self.def.start != def.start) {
            return Err(tr!(
                "Teraz powstaje kilka wersji i nie wiadomo jeszcze, która pójdzie dalej. Listę sesji i połączenia zmienisz po wyborze. Resztę możesz zmienić od razu.",
                "Several versions are being made and it is not known yet which one goes on. You can change the list of sessions and the links after the choice. The rest you can change now."
            )
            .into());
        }
        Ok(())
    }
}
