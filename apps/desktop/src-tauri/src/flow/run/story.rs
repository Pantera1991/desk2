//! What the owner sees of a run beside its state: the sessions and what they have used, who
//! did what and when, what went wrong with a case, and what came out in the end.
use super::*;

/// The oldest entries of the log go first.
const MAX_LOG: usize = 2_000;

/// One session the run has worked with, also when it is closed by now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    pub role: String,
    pub agent: String,
    pub model: Option<String>,
    /// As [`Seat::key`] names it.
    pub account: String,
    /// `None`: its agent does not say.
    pub tokens: Option<u64>,
    /// How much of the limit of its account it took. Nothing here can tell.
    pub limit_percent: Option<f64>,
    pub opened_ms: i64,
    pub closed_ms: Option<i64>,
    /// What the owner's own session had used before it got any work here.
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Tone {
    Work,
    /// It corrects what somebody sent back.
    Repair,
    Check,
    /// It waits for the owner.
    Question,
    /// The tests, or a repair of what they found.
    Test,
    Limit,
    Merge,
    Wait,
    Stopped,
    Done,
}

/// From this moment on a session does this, until its next entry. No role: Desk itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub at: i64,
    pub role: Option<String>,
    pub tone: Tone,
    pub job: Option<u32>,
    pub part: Option<u32>,
    pub agent: Option<String>,
    pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl Mark {
    fn same(&self, other: &Self) -> bool {
        (self.tone, self.job, &self.account) == (other.tone, other.job, &other.account)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TroubleKind {
    Test,
    Check,
    Conflict,
}

/// Why a case went back to work; gone once the repair is handed in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trouble {
    pub kind: TroubleKind,
    pub text: String,
    pub r#try: u8,
    pub max: u8,
}

/// Who checked the work, and how many times it went back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub role: String,
    pub agent: String,
    pub found: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

/// What came out of a swarm.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub summary: String,
    pub done: Vec<String>,
    pub checks: Vec<Check>,
    pub files: Vec<FileChange>,
}

/// The line of a test output that says what is wrong, for a look at a glance.
fn gist(output: &str) -> String {
    let words = ["✗", "✕", "×", "fail", "error", "panicked", "assert"];
    let says = |l: &&str| words.iter().any(|w| l.to_lowercase().contains(w));
    let lines = || output.lines().map(str::trim).filter(|l| !l.is_empty());
    clip(lines().find(says).or(lines().last()).unwrap_or_default(), 200)
}

impl Trouble {
    pub(super) fn tests(output: &str, no: u8, max: u8) -> Self {
        Self { kind: TroubleKind::Test, text: gist(output), r#try: no, max }
    }
}

impl Run {
    // ── Sessions ────────────────────────────────────────────────────────────

    pub(super) fn session_opened(&mut self, id: &str, slug: &str, now: i64) {
        let Some(seat) = self.to_open(id).map(|role| role.seats()[0].clone()) else { return };
        let s = self.sessions.entry(slug.into()).or_insert(Session { opened_ms: now, ..Session::default() });
        (s.role, s.account, s.closed_ms) = (id.into(), seat.key(), None);
        (s.agent, s.model) = (seat.agent, seat.model);
    }

    pub(super) fn session_closed(&mut self, slug: &str, now: i64) {
        if let Some(s) = self.sessions.get_mut(slug) {
            s.closed_ms.get_or_insert(now);
        }
    }

    /// The conversation may go on in a new file after a restart of Desk: never less than before.
    pub(super) fn used(&mut self, all: BTreeMap<String, u64>) {
        for (slug, tokens) in all {
            let own = self.borrowed.contains(&slug);
            let Some(s) = self.sessions.get_mut(&slug) else { continue };
            let before = if own { *s.before.get_or_insert(tokens) } else { 0 };
            s.tokens = s.tokens.max(Some(tokens.saturating_sub(before)));
        }
    }

    // ── Checks and trouble ──────────────────────────────────────────────────

    /// `id` hands on what it thinks of a part or the joined whole.
    pub(super) fn count_check(&mut self, job: u32, id: &str, back: bool) {
        let chooses = self.jobs.iter().any(|j| j.id == job && j.chooses.is_some());
        let whole = self.jobs.iter().any(|j| j.id == job && j.whole_copy.is_some());
        let Some(role) = self.to_open(id).filter(|r| r.access == Access::Czyta && !r.leader) else { return };
        if !chooses && !whole && self.part_of(job).is_none() {
            return;
        }
        let name = base(id);
        let at = self.checks.iter().position(|c| c.role == name && c.agent == role.agent).unwrap_or_else(|| {
            self.checks.push(Check { role: name.into(), agent: role.agent, found: 0 });
            self.checks.len() - 1
        });
        self.checks[at].found += u32::from(back);
    }

    /// The case goes back to somebody who has worked on it, because of what a reader found.
    pub(super) fn sent_back(&mut self, case: u32, to: &str, from: &[Handover]) {
        let writes = |id: &str| self.def.role(id).is_some_and(|r| r.access == Access::Zmienia);
        let found: Vec<&str> = from.iter().filter(|h| !writes(&h.role)).map(|h| h.text.as_str()).collect();
        if found.is_empty() || !writes(to) {
            return;
        }
        let (text, max) = (clip(&found.join("\n"), 500), self.def.max_tries);
        if let Some(j) = self.job_mut(case)
            && let Some(no) = j.tries.get(to).copied()
        {
            j.trouble = Some(Trouble { kind: TroubleKind::Check, text, r#try: no, max });
        }
    }

    // ── The log ─────────────────────────────────────────────────────────────

    /// Writes down whoever does something else than before.
    pub(super) fn write_log(&mut self, now: i64, fx: &[Effect]) {
        if !self.def.is_swarm() {
            return;
        }
        let mut last: BTreeMap<Option<&str>, &Mark> = BTreeMap::new();
        for m in &self.log {
            last.insert(m.role.as_deref(), m);
        }
        let mut new: Vec<Mark> = vec![];
        for id in self.roles.keys() {
            let before = last.get(&Some(id.as_str())).copied();
            new.extend(self.doing_now(id, before, now).filter(|m| before.is_none_or(|b| !b.same(m))));
        }
        // The part is over and its session closed.
        let gone = last.iter().filter(|(id, m)| id.is_some_and(|id| !self.roles.contains_key(id)) && m.tone != Tone::Done);
        new.extend(gone.map(|(_, m)| Mark { at: now, tone: Tone::Done, text: None, ..(*m).clone() }));
        let before = last.get(&None).copied();
        new.extend(self.desk_does(before, now, fx).filter(|m| before.is_none_or(|b| !b.same(m))));
        self.log.extend(new);
        let over = self.log.len().saturating_sub(MAX_LOG);
        self.log.drain(..over);
    }

    fn doing_now(&self, id: &str, before: Option<&Mark>, now: i64) -> Option<Mark> {
        let r = &self.roles[id];
        // The name all sessions of a kind share has no session of its own.
        if before.is_none() && r.job.is_none() {
            return None;
        }
        let waits = || self.jobs.iter().find(|j| matches!(j.state, JobState::Queued | JobState::Waiting | JobState::Aside) && self.worker(j) == id);
        let job = r.job.and_then(|n| self.jobs.iter().find(|j| j.id == n)).or_else(waits);
        let asked = self.questions.iter().find(|q| q.answer.is_none() && q.role == id && q.job != 0);
        let (tone, text) = if !self.active() {
            (Tone::Done, None)
        } else if r.turn == TurnState::Approval && r.phase == Phase::Opening {
            (Tone::Question, None)
        } else if r.job.is_some() {
            match r.phase {
                Phase::Approval => (Tone::Question, None),
                Phase::Handing => (Tone::Limit, None),
                _ => job.map_or((Tone::Work, None), |j| self.works_as(id, j)),
            }
        } else if r.stopped || self.state == RunState::Paused && job.is_some() {
            (Tone::Stopped, None)
        } else if let Some(q) = asked {
            (Tone::Question, Some(clip(&q.text, 200)))
        } else if r.wake_ms.is_some() || job.is_some_and(|j| j.state == JobState::Queued && j.brief.is_some() && j.rested.is_none()) {
            (Tone::Limit, None)
        } else {
            (if job.is_some() { Tone::Wait } else { Tone::Done }, None)
        };
        let case = job.map(|j| self.case_of(j.id)).or(before.and_then(|b| b.job));
        let part = part_no(id).or_else(|| case.and_then(|j| self.part_of(j)).map(|p| p.no));
        let agent = self.to_open(id).map(|role| role.agent);
        Some(Mark { at: now, role: Some(id.into()), tone, job: case, part, agent, account: Some(r.account.clone()).filter(|a| !a.is_empty()), text })
    }

    fn works_as(&self, id: &str, job: &Job) -> (Tone, Option<String>) {
        let role = self.def.role(id);
        let case = self.case_of(job.id);
        if role.is_some_and(|r| r.access == Access::Zmienia) {
            let trouble = self.jobs.iter().find(|j| j.id == case).and_then(|j| j.trouble.as_ref());
            let Some(t) = trouble else { return (Tone::Work, None) };
            let tone = match t.kind {
                TroubleKind::Test => Tone::Test,
                TroubleKind::Check => Tone::Repair,
                TroubleKind::Conflict => Tone::Merge,
            };
            return (tone, Some(clip(&t.text, 200)));
        }
        let checks = job.chooses.is_some() || job.whole_copy.is_some() || self.part_of(job.id).is_some();
        (if checks { Tone::Check } else { Tone::Work }, None)
    }

    fn desk_does(&self, before: Option<&Mark>, now: i64, fx: &[Effect]) -> Option<Mark> {
        let mark = |tone, job: Option<u32>| {
            let part = job.and_then(|j| self.part_of(j)).map(|p| p.no);
            Some(Mark { at: now, role: None, tone, job, part, agent: None, account: None, text: None })
        };
        let joins = self.saving.iter().find_map(|e| if let Effect::Merge { job, .. } = e { Some(*job) } else { None });
        if let Some(job) = joins {
            return mark(Tone::Merge, Some(job));
        }
        if fx.iter().any(|e| matches!(e, Effect::Approach | Effect::Forward { .. })) {
            return mark(Tone::Merge, None);
        }
        if self.proving_main().is_some() || self.copies.keys().any(|c| self.testing(c)) {
            return mark(Tone::Test, None);
        }
        let before = before?;
        match before.tone {
            Tone::Merge if before.job.and_then(|j| self.part_of(j)).is_some_and(|p| p.commit.is_some()) => mark(Tone::Done, before.job),
            // It clashed: nothing was joined.
            Tone::Merge => mark(Tone::Wait, None),
            Tone::Test => mark(Tone::Done, None),
            _ => None,
        }
    }

    // ── The end ─────────────────────────────────────────────────────────────

    /// The copy all parts are joined into, once something is in it.
    pub fn result_copy(&self) -> Option<&str> {
        if let Some(name) = &self.result_name {
            return self.copies.get(name).filter(|c| c.commits > 0).map(|_| name.as_str());
        }
        let into = self.jobs.iter().filter_map(|j| j.part.as_ref()).map(|p| p.into.as_str());
        let own = self.copies.iter().filter(|(_, c)| c.into.is_none()).map(|(name, _)| name.as_str());
        into.chain(own).find(|name| self.copies.get(*name).is_some_and(|c| c.commits > 0))
    }

    pub(super) fn outcome_of(&self, files: Vec<FileChange>) -> Outcome {
        let done: Vec<String> = self.jobs.iter().filter(|j| !j.abandoned).filter_map(|j| {
            let part = j.part.as_ref()?;
            let commit = part.commit.as_ref()?;
            let sha = clip(commit, 8);
            let n = part.no;
            Some(tr!(format!("Część {n} · {sha}"), format!("Part {n} · {sha}")))
        }).collect();
        let n = done.len();
        let f = files.len();
        let summary = tr!(format!("Złączone części: {n}. Zmienione pliki: {f}."), format!("Parts joined: {n}. Files changed: {f}."));
        Outcome { summary, done, checks: self.checks.clone(), files }
    }
}
