//! Random reports, answers, crashes and clicks. Whatever happens, sessions never
//! mix their changes and the run never stands still without a reason.
use super::leading::{led, led_back, task};
use super::swarm::swarm;
use super::tests::{MIN, Sim, bugs, fan, two_devs, with};
use super::trouble::{crossed, two_checkers};
use super::trying::{checked_tries, tries};
use super::*;
use serde_json::json;

/// A tiny generator, so every failure can be repeated from its seed.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % n as u64) as usize
    }
}

fn check(s: &Sim, seed: u64) {
    let r = &s.run;
    let busy: Vec<_> = r.roles.iter().filter(|(_, x)| x.job.is_some()).collect();
    assert!(busy.len() <= usize::from(r.def.max_sessions), "seed {seed}: too many sessions");
    // One that the owner has just taken out of the workflow finishes what it had begun.
    let writes = |id: &str| r.def.role(id).is_some_and(|d| d.access == Access::Zmienia);
    for (i, (id, a)) in busy.iter().enumerate() {
        let job = r.jobs.iter().find(|j| Some(j.id) == a.job).unwrap();
        for (other, _) in busy[..i].iter().filter(|(_, b)| b.copy == a.copy) {
            // Several may read one part at once.
            assert!(r.part_of(job.id).is_some() && !writes(id) && !writes(other), "seed {seed}: two sessions in one copy");
        }
        if let Some(p) = r.part_of(job.id) {
            assert_eq!((&p.copy, crate::flow::def::part_no(id)), (&a.copy, Some(p.no)), "seed {seed}: a part in a strange copy");
        }
        assert!(!r.testing(&a.copy), "seed {seed}: works in a copy that is being tested");
        assert_eq!(job.state, JobState::Active, "seed {seed}");
        let held = r.copies[&a.copy].held_by;
        assert!(held.is_none_or(|h| h == r.case_of(job.id)), "seed {seed}: works among someone else's changes");
    }
    for (name, c) in &r.copies {
        if let Some(h) = c.held_by {
            let j = r.jobs.iter().find(|j| j.id == h).unwrap();
            let joins = j.state == JobState::Merging;
            assert!((joins || j.copies.contains(name)) && j.parent.is_none(), "seed {seed}: a copy without an owner");
        }
        // Nothing goes away before it is joined.
        let joined = r.jobs.iter().filter(|j| j.part.as_ref().is_some_and(|p| p.copy == *name)).all(|j| j.state == JobState::Done);
        assert!(!c.over || joined, "seed {seed}: the copy of an open part is over");
    }
    if r.state == RunState::Done && r.unproven().is_some() {
        assert!(r.reason.contains("test") || r.reason.contains("Test"), "seed {seed}: unproven work passes as ready: {}", r.reason);
    }
    for j in r.jobs.iter().filter(|j| j.state == JobState::Active && r.active()) {
        assert!(r.roles.values().any(|x| x.job == Some(j.id)), "seed {seed}: a case nobody has");
    }
    assert!(r.tasks().count() <= r.def.max_tasks as usize, "seed {seed}: more tasks than the card allows");
    for j in r.jobs.iter().filter(|j| j.state == JobState::Waiting) {
        assert!(j.rested.is_some() || !j.after.is_empty() || j.awaits_choice(), "seed {seed}: waits for nothing: {j:?}");
        assert!(r.roles.values().all(|x| x.job != Some(j.id)), "seed {seed}: waits and holds a session");
        let deaf = r.state != RunState::Running || r.closing.is_some() || r.unread(&r.worker(j)).next().is_none();
        assert!(j.rested.is_none() || deaf, "seed {seed}: sleeps although somebody has written to it: {j:?}");
    }
    // Of several versions one goes on, and nobody joins two.
    for set in r.jobs.iter().filter_map(|j| Some(j.version.as_ref()?.set)).collect::<BTreeSet<_>>() {
        let count = |state| r.versions(set).filter(|j| j.version.as_ref().unwrap().state == state).count();
        let chosen = count(VersionState::Chosen);
        assert!(chosen <= 1 && (chosen == 0 || count(VersionState::Ready) + count(VersionState::Open) == 0), "seed {seed}: more than one version goes on");
        let joined = r.versions(set).filter(|j| j.part.as_ref().is_some_and(|p| p.commit.is_some())).count();
        assert!(joined <= chosen, "seed {seed}: a version nobody chose was joined");
        assert!(r.jobs.iter().filter(|j| j.chooses == Some(set) && j.open()).count() <= 1, "seed {seed}: two choices at once");
    }
    if r.state == RunState::Done && r.reason.starts_with("Zrobione") {
        let left: Vec<_> = r.jobs.iter().filter(|j| j.open()).collect();
        assert!(left.is_empty(), "seed {seed}: the end leaves work behind: {left:#?}");
    }
    for (id, x) in &r.roles {
        assert!(!x.stopped || x.job.is_none() && x.wake_ms.is_none(), "seed {seed}: works although it was stopped");
        assert!(!x.parked.contains_key(&x.seat), "seed {seed}: two sessions on one account");
        assert!(x.wake_ms.is_none() || x.job.is_none(), "seed {seed}: works in its sleep");
        let waits = r.jobs.iter().any(|j| j.state == JobState::Queued && r.worker(j) == *id);
        assert!(x.wake_ms.is_none() || waits || r.state != RunState::Running || r.closing.is_some(), "seed {seed}: sleeps without a case");
    }
    for q in r.questions.iter().filter(|q| q.answer.is_none() && r.active()) {
        if q.job == 0 {
            assert!(r.asks_to_run(Some(q.id)).is_some(), "seed {seed}: a question about tests nobody runs");
            continue;
        }
        let j = r.jobs.iter().find(|j| j.id == q.job).unwrap();
        assert!(j.asked.contains(&q.id), "seed {seed}: a question nobody waits with");
    }
}

fn act(s: &mut Sim, dice: &mut Dice) {
    let working: Vec<String> = s.run.roles.iter().filter(|(_, r)| r.phase == Phase::Working).map(|(id, _)| id.clone()).collect();
    let one = (!working.is_empty()).then(|| working[dice.roll(working.len())].clone());
    match (dice.roll(38), one) {
        (0..=12, Some(role)) if s.run.def.role(&role).is_some_and(|r| r.leader) && dice.roll(2) == 0 => {
            let (had, files) = (s.run.tasks().count(), ["a", "a/b", "c", "d"]);
            let one = |n: usize, dice: &mut Dice| {
                let after = (0..dice.roll(3)).map(|_| 1 + dice.roll(had + n + 1) as u32).filter(|a| *a as usize <= had + n).collect::<Vec<_>>();
                task(&format!("Zadanie {}", dice.roll(60)), &files[dice.roll(4)..][..1], &after)
            };
            let tasks = (0..=dice.roll(3)).map(|n| one(n, dice)).collect();
            let _ = s.ev(Event::Tasks { role: role.clone(), tasks });
            if dice.roll(4) > 0 {
                let slug = s.slug(&role);
                s.turn(&slug, TurnState::Idle);
            }
        }
        (0..=12, Some(role)) => {
            let results = s.run.def.results(&role);
            let result = results[dice.roll(results.len())].clone();
            let items = (dice.roll(3) == 0).then(|| {
                (0..dice.roll(4)).map(|_| ReportItem { title: format!("Sprawa {}", dice.roll(40)), ..ReportItem::default() }).collect()
            });
            let question = (dice.roll(8) == 0).then(|| Ask { text: "Co dalej?".into(), options: vec![] });
            let slug = s.slug(&role);
            let pick = (dice.roll(8) > 0).then(|| 1 + dice.roll(3) as u8);
            let _ = s.ev(Event::Reported { role, report: Report { result, summary: "x".into(), items, question, pick } });
            if dice.roll(6) > 0 {
                s.turn(&slug, TurnState::Idle);
            }
        }
        (13, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Gone);
        }
        (14, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Idle);
        }
        (15..=17, _) => {
            let open: Vec<u32> = s.run.questions.iter().filter(|q| q.answer.is_none()).map(|q| q.id).collect();
            if !open.is_empty() {
                let _ = s.ev(Event::Answer { question: open[dice.roll(open.len())], text: "Tak".into() });
            }
        }
        (18, _) => drop(s.ev(Event::Pause)),
        (19, _) => s.unsaved = if s.unsaved.is_some() || dice.roll(3) > 0 { None } else { Some("pełny dysk".into()) },
        (20, _) => s.broken = if s.broken.is_some() || dice.roll(3) > 0 { None } else { Some("brak konta".into()) },
        (21, _) => s.now += 16 * MIN,
        (22, _) => {
            // The owner changes the workflow in the middle of the work.
            let mut def = s.run.def.clone();
            match dice.roll(3) {
                0 if def.links.len() > 1 => drop(def.links.pop()),
                1 => {
                    let one = dice.roll(def.roles.len());
                    if !def.start.contains(&def.roles[one].id) {
                        let gone = def.roles.remove(one).id;
                        def.links.retain(|l| l.from != gone && l.to != gone);
                    }
                }
                _ => {
                    let one = dice.roll(def.roles.len());
                    def.roles[one].agent = "gemini".into();
                }
            }
            // Desk takes no workflow whose versions meet nobody who chooses.
            let tries = def.roles.iter().any(|r| r.versions.is_some() || r.pick);
            if !tries || crate::flow::def::parse(&serde_json::to_value(&def).unwrap()).is_ok() {
                let _ = s.ev(Event::Apply { def: Box::new(def), end_at_ms: s.run.end_at_ms });
            }
        }
        (23, None) => drop(s.ev(Event::Say { role: None, text: "Hej".into() })),
        (24 | 25, _) => {
            let keys: Vec<String> = s.run.def.roles.iter().flat_map(Role::seats).map(|seat| seat.key()).collect();
            let limits = keys.into_iter().map(|k| (k, Limit { used: [5.0, 92.0, 98.0][dice.roll(3)], resets_ms: s.now + dice.roll(90) as i64 * MIN }));
            let _ = s.ev(Event::Limits(limits.collect()));
        }
        (26, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Limit);
        }
        (27, _) => {
            let writing = s.run.roles.iter().find(|(_, r)| r.phase == Phase::Handing && r.slug.is_some()).map(|(id, _)| id.clone());
            if let Some(role) = writing {
                let slug = s.slug(&role);
                let _ = s.ev(Event::HandedOff { role, text: "Zostało pół.".into() });
                s.turn(&slug, TurnState::Idle);
            }
        }
        (28, _) => {
            let parked: Vec<String> = s.run.roles.values().flat_map(|r| r.parked.values().map(|p| p.slug.clone())).collect();
            for slug in parked {
                s.turn(&slug, TurnState::Woke);
            }
        }
        (29, _) => s.clashes = vec![vec!["a.ts".into()]; dice.roll(3)],
        (30, _) => {
            s.tests = vec![[TestState::Failed, TestState::Failed, TestState::Missing][dice.roll(3)]; dice.roll(4)];
            s.slow_tests = dice.roll(3) == 0;
            s.script = (dice.roll(3) == 0).then(|| dice.roll(3).to_string());
        }
        (31..=33, Some(role)) => {
            let known: Vec<&String> = s.run.roles.keys().collect();
            let whom = if dice.roll(4) == 0 { "wszyscy".into() } else { handle(known[dice.roll(known.len())]) };
            let text = (dice.roll(4) > 0).then(|| format!("@{whom} co dalej?"));
            let read = if dice.roll(2) == 0 { s.run.msgs } else { 0 };
            let _ = s.ev(Event::Board { role: role.clone(), text, wait: dice.roll(2) == 0, read });
            if dice.roll(4) > 0 {
                let slug = s.slug(&role);
                s.turn(&slug, TurnState::Idle);
            }
        }
        (34, _) => {
            let copies: Vec<String> = s.run.copies.iter().filter(|(_, c)| c.into.is_some()).map(|(name, _)| name.clone()).collect();
            let files = |dice: &mut Dice| ["a", "a/b", "c", "d", "e"].iter().filter(|_| dice.roll(3) == 0).map(|f| (*f).to_string()).collect();
            let all = copies.into_iter().map(|copy| (copy, files(dice))).collect();
            s.ev(Event::Touched(all)).unwrap();
        }
        (35..=37, _) => {
            let known: Vec<String> = s.run.roles.keys().cloned().collect();
            let role = known[dice.roll(known.len())].clone();
            let _ = s.ev(if dice.roll(2) == 0 { Event::StopRole { role } } else { Event::ResumeRole { role } });
        }
        _ => drop(s.ev(Event::Resume)),
    }
}

/// Desk starts again with what it wrote down, sometimes together with the computer.
fn restart(s: &mut Sim, dice: &mut Dice) {
    s.run = serde_json::from_str(&serde_json::to_string(&s.run).unwrap()).unwrap();
    let boot = if dice.roll(3) == 0 { format!("start {}", dice.roll(1000)) } else { s.run.boot.clone() };
    if boot != s.run.boot {
        for slug in s.turns.keys().cloned().collect::<Vec<_>>() {
            s.turn(&slug, TurnState::Gone);
        }
    }
    s.run.reattach(&boot, s.now);
}

/// Every session goes along from now on; the run must reach its end.
fn calm_down(s: &mut Sim, seed: u64) {
    // Two sessions that change something in every round would rightly go on for ever.
    (s.unsaved, s.broken, s.nothing_changed) = (None, None, true);
    (s.clashes, s.tests, s.slow_tests) = (vec![], vec![], false);
    let _ = s.ev(Event::Resume);
    for _ in 0..600 {
        if s.run.roles.values().any(|r| r.wake_ms.is_some()) {
            s.now += MIN;
        }
        s.tick();
        check(s, seed);
        if !s.run.active() {
            return;
        }
        let _ = s.ev(Event::Resume);
        for role in s.run.roles.iter().filter(|(_, r)| r.stopped).map(|(id, _)| id.clone()).collect::<Vec<_>>() {
            let _ = s.ev(Event::ResumeRole { role });
        }
        for q in s.run.questions.clone().iter().filter(|q| q.answer.is_none()) {
            s.ev(Event::Answer { question: q.id, text: "Tak".into() }).unwrap();
        }
        let working: Vec<String> = s.run.roles.iter().filter(|(_, r)| r.phase != Phase::Idle && r.slug.is_some()).map(|(id, _)| id.clone()).collect();
        for role in working {
            let slug = s.slug(&role);
            if s.turns[&slug].state == TurnState::Working {
                let items = s.run.def.start.contains(&role).then(Vec::new);
                let result = s.run.roles[&role].results.last().cloned().unwrap_or_default();
                let pick = s.run.choice(&role).and_then(|v| Some(v.first()?.version.as_ref()?.no));
                let _ = s.ev(Event::Reported { role, report: Report { result, items, pick, ..Report::default() } });
                s.turn(&slug, TurnState::Idle);
            }
        }
    }
    panic!("seed {seed}: never ends: {:?} round {} jobs {:#?}", s.run.state, s.run.round, s.run.jobs.iter().filter(|j| j.open()).collect::<Vec<_>>());
}

/// Round after round, with two who check every part.
fn looping_swarm() -> serde_json::Value {
    let mut v = two_checkers();
    v["roles"][1]["forEach"] = json!(true);
    v
}

/// `FLOW_SEEDS=5000 cargo test chaos` for a longer look, `FLOW_SEEDS=2500..5000` for a part of it.
fn seeds(usual: u64) -> std::ops::Range<u64> {
    let given = std::env::var("FLOW_SEEDS").unwrap_or_default();
    let (from, to) = given.split_once("..").unwrap_or(("0", &given));
    from.parse().unwrap_or(0)..to.parse().unwrap_or(usual)
}

/// Every session has two more accounts behind it.
fn with_relay(mut def: serde_json::Value) -> serde_json::Value {
    for role in def["roles"].as_array_mut().unwrap() {
        role["relay"] = json!([{ "account": "firma2" }, { "agent": "codex", "account": "k3" }]);
    }
    def
}

#[test]
fn nothing_random_breaks_a_run() {
    for seed in seeds(120) {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        for _ in 0..8 {
            dice.roll(2);
        }
        let def = match dice.roll(14) {
            12 => tries(),
            13 => with(checked_tries(), "maxSessions", json!(1 + dice.roll(4))),
            9 => with(led(), "maxTasks", json!(1 + dice.roll(20))),
            10 => with(led(), "tasks", json!([{"title": "A", "files": ["a"]}, {"title": "B", "files": ["a/b"]}, {"title": "C", "files": ["c"], "after": [2]}])),
            11 => with(with(led_back(), "maxSessions", json!(1 + dice.roll(2))), "maxTasks", json!(6)),
            6 => swarm(),
            7 => with(swarm(), "maxSessions", json!(1)),
            8 => looping_swarm(),
            0 => bugs(),
            1 => two_checkers(),
            2 => with(two_checkers(), "maxSessions", json!(1)),
            3 => two_devs(),
            4 => fan(3, dice.roll(2) == 0, 2),
            _ => crossed(),
        };
        let def = if dice.roll(2) == 0 { with_relay(def) } else { def };
        let def = with(def, "maxTries", json!(1 + dice.roll(3)));
        let def = with(def, "stuck", json!(["odloz", "zapytaj", "zdecyduj"][dice.roll(3)]));
        let mut s = Sim::unstarted(def, None);
        s.run.boot = "start".into();
        for _ in 0..120 {
            if !s.run.active() {
                break;
            }
            act(&mut s, &mut dice);
            check(&s, seed);
            if dice.roll(12) == 0 {
                restart(&mut s, &mut dice);
                check(&s, seed);
            }
            s.tick();
            check(&s, seed);
        }
        if s.run.active() {
            calm_down(&mut s, seed);
        }
    }
}

#[test]
fn a_random_run_always_ends_at_its_hour() {
    for seed in seeds(80) {
        let mut dice = Dice(seed.wrapping_mul(0xD1B5_4A32_D192_ED03));
        let def = match dice.roll(5) {
            0 => two_checkers(),
            4 => checked_tries(),
            1 => with_relay(looping_swarm()),
            3 => with_relay(led()),
            _ => with_relay(crossed()),
        };
        let mut s = Sim::until(def, Some(120 * MIN));
        for _ in 0..40 {
            act(&mut s, &mut dice);
            s.tick();
            check(&s, seed);
        }
        s.now = s.now.max(120 * MIN);
        // The last turns, and then the tests of what is joined.
        s.wait(if s.slow_tests { 45 * MIN } else { 11 * MIN });
        let left = || s.run.jobs.iter().filter(|j| j.open()).map(|j| (j.id, j.state, &j.part, &j.copies)).collect::<Vec<_>>();
        assert!(!s.run.active(), "seed {seed}: {:?}, jobs {:?}, copies {:?}, saving {:?}", s.run.state, left(), s.run.copies, s.run.saving);
    }
}
