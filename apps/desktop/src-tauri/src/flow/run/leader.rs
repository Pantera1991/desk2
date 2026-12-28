//! Tasks: pieces of the work with a place in a list, handed out before the start or by one
//! session (the *leader*) as the work goes on. The leader does not watch them: it ends its
//! turn, takes nobody's place and uses no tokens until Desk wakes it with the results.
//! Work on the same files, or on tasks named in `after`, goes one after another.
use super::*;
use crate::flow::def::{TASK, Task, overlap, same_title};

impl Job {
    /// Somebody has had it. Versions of one case begin together: one that waited for others
    /// would hold back the choice, for which the finished ones wait.
    fn begun(&self) -> bool {
        !self.visited.is_empty() || self.part.is_some() || self.version.is_some()
    }
}

impl Run {
    /// Tasks in the order of their numbers. Of a task that went several ways this is the first way.
    pub fn tasks(&self) -> impl Iterator<Item = &Job> {
        self.jobs.iter().filter(|j| j.task.is_some())
    }

    /// What the leader of this case waits for: its tasks, and repairs after the tests.
    pub fn handed_out(&self, case: u32) -> impl Iterator<Item = &Job> {
        self.jobs.iter().filter(move |j| j.boss == Some(case))
    }

    /// The case of the leader while it is still its own.
    pub(super) fn led_case(&self) -> Option<u32> {
        self.jobs.iter().find(|j| self.leads(j) && j.state != JobState::Done).map(|j| j.id)
    }

    /// The work as a whole is in the hands of the leader here. A single task may come to it
    /// too, when the workflow has changed: that one it does or hands in, and gives nothing away.
    pub fn leads(&self, job: &Job) -> bool {
        job.item.is_none() && job.part.is_none() && self.def.role(&job.role).is_some_and(|r| r.leader)
    }

    /// The case this session leads right now.
    pub fn leading(&self, id: &str) -> Option<u32> {
        let job = self.roles.get(id)?.job?;
        self.jobs.iter().find(|j| j.id == job && self.leads(j)).map(|j| j.id)
    }

    /// Every way the task went: several sessions may have it, each as a case of its own.
    fn ways<'a>(&'a self, task: &'a Job) -> impl Iterator<Item = &'a Job> {
        self.jobs.iter().filter(move |j| j.id == task.id || task.item.is_some() && j.item == task.item && j.parent.is_none())
    }

    pub fn is_done(&self, task: &Job) -> bool {
        self.ways(task).all(|j| j.state == JobState::Done)
    }

    /// It cannot go on without the owner: set aside, or waiting for a task that is.
    pub fn stands_still(&self, task: &Job) -> bool {
        let standing = self.standing();
        self.ways(task).any(|j| standing.contains(&j.id))
    }

    /// All cases that stand still. A hundred tasks may each wait for all the ones before, so
    /// this goes over the list and not along every way through it.
    fn standing(&self) -> BTreeSet<u32> {
        let mut out: BTreeSet<u32> = self.jobs.iter().filter(|j| j.state == JobState::Aside).map(|j| j.id).collect();
        loop {
            let items: BTreeSet<u32> = self.jobs.iter().filter(|j| j.parent.is_none() && out.contains(&j.id)).filter_map(|j| j.item).collect();
            let stand: BTreeSet<u32> = self.jobs.iter().filter(|j| out.contains(&j.id) || j.item.is_some_and(|i| items.contains(&i))).map(|j| j.id).collect();
            let held = |j: &&Job| j.state == JobState::Waiting && !out.contains(&j.id) && j.needs.iter().any(|n| stand.contains(n));
            let more: Vec<u32> = self.jobs.iter().filter(held).map(|j| j.id).collect();
            if more.is_empty() {
                return out;
            }
            out.extend(more);
        }
    }

    /// How it ended for now; `None`: it still goes on or will.
    fn settled(&self, task: &Job) -> Option<JobState> {
        if self.is_done(task) { Some(JobState::Done) } else { self.stands_still(task).then_some(JobState::Aside) }
    }

    /// The leader has not heard yet how it ended.
    pub fn is_news(&self, task: &Job) -> bool {
        self.settled(task).is_some_and(|s| task.told != Some(s))
    }

    /// What its sessions said about it: who did the work, and then who had it last.
    pub fn came_to(&self, task: &Job) -> String {
        let mut out: Vec<&str> = vec![];
        let lost = |j: &&Job| j.version.as_ref().is_some_and(|v| v.state == VersionState::Lost);
        for text in self.ways(task).filter(|j| !lost(j)).flat_map(|j| [j.work.as_str(), j.outcome.as_str()]).filter(|t| !t.is_empty()) {
            if !out.contains(&text) {
                out.push(text);
            }
        }
        out.join("\n")
    }

    /// Something goes on here, or can, without the owner and without the leader.
    pub(super) fn moves(&self) -> bool {
        // A case shared by several sessions moves as long as one of them does.
        let stood = self.behind_stopped();
        self.jobs.iter().any(|j| j.open() && !matches!(j.state, JobState::Waiting | JobState::Split) && !stood.contains(&j.id))
    }

    // ── Handing out ─────────────────────────────────────────────────────────

    fn titles(&self) -> Vec<&str> {
        self.tasks().filter_map(|j| self.item(j.item)).map(|i| i.title.as_str()).collect()
    }

    /// All of these have been handed out: the same answer was read once more.
    pub fn has_tasks(&self, given: &[Task]) -> bool {
        let known: Vec<String> = self.titles().into_iter().map(same_title).collect();
        !given.is_empty() && given.iter().all(|t| known.contains(&same_title(&t.title)))
    }

    /// The leader gives work away. All of the list or nothing of it.
    pub(super) fn add_tasks(&mut self, id: &str, given: Vec<Task>, now: i64) -> Result<(), String> {
        self.still_active()?;
        if self.closing.is_some() {
            return Err(tr!("Ten workflow właśnie się kończy.", "This workflow is just ending.").into());
        }
        let boss = self.leading(id).filter(|_| self.roles[id].heard() && self.roles[id].report.is_none());
        let boss = boss.ok_or_else(|| {
            tr!(
                "Zadania może rozdawać tylko sesja, której ten workflow to zlecił, i tylko w swojej turze.",
                "Only the session this workflow has asked to do it can hand out tasks, and only in its own turn."
            )
            .to_string()
        })?;
        if given.is_empty() {
            return Err(tr!("Lista zadań (tasks) jest pusta.", "The list of tasks is empty.").into());
        }
        let tasks = self.def.check_tasks(given, &self.titles()).map_err(|e| e.join("\n"))?;
        self.hand_out(Some(boss), id, tasks, now);
        if let Some(r) = self.roles.get_mut(id) {
            // Calling a tool means the turn goes on.
            (r.turn, r.refused) = (TurnState::Working, None);
            (r.watch.busy, r.watch.idle_since, r.watch.reminders) = (true, None, 0);
        }
        Ok(())
    }

    /// What a session wrote down was not taken: the reminder says why.
    pub(super) fn refuse(&mut self, id: &str, why: &str) {
        if let Some(r) = self.roles.get_mut(id).filter(|r| r.job.is_some()) {
            r.refused = Some(clip(why, 2_000));
        }
    }

    pub(super) fn hand_out(&mut self, boss: Option<u32>, from: &str, tasks: Vec<Task>, now: i64) {
        let mut told: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for t in tasks {
            let no = self.tasks().count() as u32 + 1;
            let needs: Vec<u32> = self.tasks().filter(|j| j.task.is_some_and(|n| t.after.contains(&n))).map(|j| j.id).collect();
            self.ids += 1;
            let (item, title) = (self.ids, clip(&t.title, 200));
            told.entry(t.to.clone()).or_default().push(title.clone());
            self.items.push(Item { id: item, owner: false, title, detail: clip(&t.detail, MAX_TEXT), state: ItemState::New, round: self.round, commit: None });
            let j = self.add_job(&t.to, Some(item), vec![]);
            (j.boss, j.task, j.files, j.needs) = (boss, Some(no), t.files, needs);
        }
        for (to, titles) in told {
            let m = self.say(now, BusKind::Handover, (!from.is_empty()).then_some(from), Some(&to), String::new());
            (m.result, m.items) = (Some(TASK.into()), titles);
        }
    }

    // ── Order ───────────────────────────────────────────────────────────────

    /// Holds back work nobody has begun while something before it is not finished.
    pub(super) fn line_up(&mut self) {
        let fresh = |j: &&Job| matches!(j.state, JobState::Queued | JobState::Waiting) && j.rested.is_none() && !j.begun() && !(j.needs.is_empty() && j.files.is_empty());
        let fresh: Vec<u32> = self.jobs.iter().filter(fresh).map(|j| j.id).collect();
        let standing = if fresh.is_empty() { BTreeSet::new() } else { self.standing() };
        for id in fresh {
            let after = self.before(id, &standing);
            let results = if after.is_empty() { self.results_for(id) } else { vec![] };
            let Some(j) = self.job_mut(id) else { continue };
            if after.is_empty() && j.from.is_empty() {
                j.from = results;
            }
            j.state = if after.is_empty() { JobState::Queued } else { JobState::Waiting };
            j.after = after;
        }
    }

    /// The cases this one waits for. No two can wait for each other: what nobody has begun
    /// waits only for older cases and for those already at work, and what is begun for none.
    fn before(&self, id: u32, standing: &BTreeSet<u32>) -> Vec<u32> {
        let Some(own) = self.jobs.iter().find(|j| j.id == id) else { return vec![] };
        let changes = |j: &Job| self.def.role(&j.role).is_some_and(|r| r.access == Access::Zmienia) || j.part.is_some();
        let shares = |j: &&Job| changes(j) && changes(own) && Self::area(j).any(|a| Self::area(own).any(|b| overlap(a, b)));
        let earlier = |j: &&Job| j.item != own.item && j.parent.is_none() && j.open() && (j.begun() || j.id < id);
        let needed = self.jobs.iter().filter(|j| own.needs.contains(&j.id) && !self.is_done(j));
        // What waits for the owner holds back only those who asked for it by its number.
        let in_the_way = self.jobs.iter().filter(earlier).filter(shares).filter(|j| !standing.contains(&j.id));
        let out: BTreeSet<u32> = needed.chain(in_the_way).map(|j| j.id).collect();
        out.into_iter().collect()
    }

    /// What the tasks it waited for came to.
    fn results_for(&self, id: u32) -> Vec<Handover> {
        let Some(own) = self.jobs.iter().find(|j| j.id == id) else { return vec![] };
        let of = |j: &Job| Handover {
            role: j.role.clone(),
            result: "ok".into(),
            text: self.came_to(j),
            items: self.item(j.item).map(|i| ReportItem { title: i.title.clone(), ..ReportItem::default() }).into_iter().collect(),
        };
        self.jobs.iter().filter(|j| own.needs.contains(&j.id)).map(of).collect()
    }

    // ── Rest ────────────────────────────────────────────────────────────────

    /// The leader ended its turn without a result: that is right while there is something
    /// to wait for. It gives its place to somebody else and nobody reminds it of anything.
    pub(super) fn rest(&mut self, id: &str, now: i64) -> bool {
        let Some(r) = self.roles.get(id).filter(|r| r.refused.is_none()) else { return false };
        let (Some(job), slug) = (self.leading(id), r.slug.clone().unwrap_or_default()) else { return false };
        let waits = |j: &Job| !self.is_done(j) || self.is_news(j);
        if !self.handed_out(job).any(waits) {
            return false;
        }
        if let Some(r) = self.roles.get_mut(id) {
            r.leave(now);
        }
        if let Some(j) = self.job_mut(job) {
            (j.state, j.rested, j.brief, j.reopened) = (JobState::Waiting, Some(slug), None, 0);
            j.asked.clear();
        }
        true
    }

    /// Its session is gone while the tasks go on: a new one is opened once they are done.
    pub(super) fn rest_closed(&mut self, id: &str, now: i64) -> bool {
        let goes_on = |job: u32| self.handed_out(job).any(|j| self.settled(j).is_none());
        if !self.leading(id).is_some_and(goes_on) || !self.rest(id, now) {
            return false;
        }
        if let Some(r) = self.roles.get_mut(id) {
            r.forget_session();
        }
        let who = self.role_name(id);
        self.note(now, tr!(
            format!("Sesja „{who}” została zamknięta. Desk otworzy nową, gdy skończą się jej zadania."),
            format!("The session \"{who}\" was closed. Desk opens a new one when its tasks are done.")
        ));
        true
    }

    /// Nothing goes on by itself any more. Has the leader something to hear, it gets a turn.
    pub(super) fn wake_leader(&mut self) -> bool {
        let hears = |case: u32| self.handed_out(case).any(|j| self.is_news(j)) || self.handed_out(case).all(|j| self.is_done(j));
        let woken: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Waiting && j.rested.is_some() && self.leads(j) && hears(j.id)).map(|j| j.id).collect();
        for id in &woken {
            if let Some(j) = self.job_mut(*id) {
                j.state = JobState::Queued;
            }
        }
        !woken.is_empty()
    }

    /// The prompt with these results is on its way to the leader...
    pub(super) fn telling(&mut self, case: u32) {
        let states: Vec<(u32, Option<JobState>)> = self.handed_out(case).map(|j| (j.id, self.settled(j))).collect();
        for (id, state) in states {
            if let Some(j) = self.job_mut(id) {
                j.telling = state;
            }
        }
    }

    /// ...and it has them.
    pub(super) fn told(&mut self, case: u32) {
        for j in self.jobs.iter_mut().filter(|j| j.boss == Some(case)) {
            j.told = j.telling.take().or(j.told);
        }
    }

    /// Why the leader cannot end the work now.
    pub(super) fn still_out(&self, id: &str) -> Option<String> {
        let case = self.leading(id)?;
        let open: Vec<String> = self.handed_out(case).filter(|j| self.settled(j).is_none() || self.is_news(j)).map(|j| self.part_title(j.id)).collect();
        (!open.is_empty()).then(|| {
            let list = clip(&open.join(", "), 500);
            tr!(
                format!("Te zadania jeszcze trwają albo nie znasz ich wyniku: {list}. Zakończ turę bez oddawania wyniku. Desk obudzi Cię, gdy się skończą."),
                format!("These tasks still go on, or you do not know their results: {list}. End your turn without handing in a result. Desk wakes you when they are done.")
            )
        })
    }
}
