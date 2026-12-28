//! Stopping one session or all of them: the rest goes on, no change is lost, and whoever
//! goes on does it from where it stood.
use super::leading::{led, task};
use super::swarm::swarm;
use super::tests::{MIN, Sim, bugs, with};
use super::*;
use serde_json::json;

fn stop(s: &mut Sim, role: &str) {
    s.ev(Event::StopRole { role: role.into() }).unwrap();
}

fn resume(s: &mut Sim, role: &str) {
    s.ev(Event::ResumeRole { role: role.into() }).unwrap();
}

fn two(parts: &[&str]) -> Sim {
    let mut s = Sim::new(with(swarm(), "maxSessions", json!(2)));
    s.found("dzieli", parts);
    s
}

fn case<'a>(s: &'a Sim, title: &str) -> &'a Job {
    s.run.jobs.iter().find(|j| s.run.item(j.item).is_some_and(|i| i.title == title)).unwrap()
}

#[test]
fn a_stopped_session_gives_its_place_away_and_keeps_its_work() {
    let mut s = two(&["A", "B", "C"]);
    let slug = s.slug("robi~1");
    stop(&mut s, "robi~1");
    s.settle();
    assert_eq!((s.interrupted.clone(), s.working()), (vec![slug.clone()], vec!["robi~2", "robi~3"]));
    let own = case(&s, "A").clone();
    assert_eq!((own.state, own.copies, s.run.copies["robi--1"].held_by), (JobState::Queued, vec!["robi--1".to_string()], Some(own.id)));
    s.wait(30 * MIN);
    assert_eq!((s.interrupted.len(), s.run.questions.len()), (1, 0), "it stands, and nobody is asked why");
    for no in [2, 3] {
        s.report(&format!("robi~{no}"), "ok");
        s.report(&format!("sprawdza~{no}"), "ok");
    }
    // What is left waits for the owner, and the tests for all of the work.
    assert_eq!((s.run.state, s.run.reason.as_str(), s.tested), (RunState::Waiting, "Czeka, aż wznowisz zatrzymane sesje.", 0));
    resume(&mut s, "robi~1");
    s.settle();
    assert_eq!((s.run.state, s.working(), s.slug("robi~1")), (RunState::Running, vec!["robi~1"], slug));
    let told = s.last("robi~1");
    assert!(told.contains("Właściciel zatrzymał Cię w trakcie") && !told.contains("## Zadanie") && told.contains("workflow_report"), "{told}");
    s.report("robi~1", "ok");
    s.report("sprawdza~1", "ok");
    s.settle();
    assert_eq!((s.run.state, s.tested, s.joined.len()), (RunState::Done, 1, 3));
    assert!(s.run.roles.values().all(|r| !r.stopped));
}

/// Its name alone means all sessions of that kind, also the ones to come.
#[test]
fn a_name_stops_all_sessions_of_its_kind() {
    let mut s = two(&["A", "B"]);
    stop(&mut s, "sprawdza");
    s.report("robi~1", "ok");
    s.report("robi~2", "ok");
    assert_eq!((s.working().len(), s.run.state), (0, RunState::Waiting));
    resume(&mut s, "sprawdza");
    s.settle();
    assert_eq!(s.working(), ["sprawdza~1", "sprawdza~2"]);
    // No new part begins either.
    let mut s = two(&["A", "B", "C"]);
    stop(&mut s, "robi");
    s.settle();
    assert_eq!((s.interrupted.len(), s.working().len(), s.run.copies.keys().filter(|c| c.starts_with("robi--")).count()), (2, 0, 2));
    // One of them alone goes on.
    resume(&mut s, "robi~2");
    s.settle();
    assert_eq!(s.working(), ["robi~2"]);
}

#[test]
fn a_prompt_on_its_way_is_broken_off_when_it_gets_in() {
    let mut s = two(&["A"]);
    s.report("robi~1", "ok");
    // Pasted, and Desk has not heard of it yet.
    let slug = s.slug("sprawdza~1");
    s.run.roles.get_mut("sprawdza~1").unwrap().phase = Phase::Sending;
    s.run.on(Event::StopRole { role: "sprawdza~1".into() }, s.now).unwrap();
    assert_eq!((s.interrupted.len(), case(&s, "A").state), (0, JobState::Queued));
    s.ev(Event::Sent { role: "sprawdza~1".into() }).unwrap();
    assert_eq!(s.interrupted, [slug]);
    resume(&mut s, "sprawdza~1");
    s.settle();
    assert!(s.last("sprawdza~1").contains("## Zadanie"), "nobody knows whether it has read the first one");
}

#[test]
fn what_was_handed_in_before_the_stop_counts() {
    let mut s = two(&["A"]);
    let report = Report { result: "ok".into(), summary: "Zrobione".into(), ..Report::default() };
    s.ev(Event::Reported { role: "robi~1".into(), report }).unwrap();
    stop(&mut s, "robi~1");
    s.settle();
    assert_eq!(s.working(), ["sprawdza~1"], "the next one goes on with it");
    // And a question is one for the owner, although the session was to decide by itself.
    let mut s = Sim::new(with(with(swarm(), "stuck", json!("zdecyduj")), "maxSessions", json!(1)));
    s.found("dzieli", &["A"]);
    let ask = Some(Ask { text: "Który VAT?".into(), options: vec![] });
    s.ev(Event::Reported { role: "robi~1".into(), report: Report { question: ask, ..Report::default() } }).unwrap();
    let slug = s.slug("robi~1");
    s.turn(&slug, TurnState::Idle);
    s.run.on(Event::StopRole { role: "robi~1".into() }, s.now).unwrap();
    s.settle();
    assert_eq!((s.working().len(), s.run.questions.len()), (0, 1));
}

/// The first Escape may only close a list on its screen.
#[test]
fn a_session_that_works_on_is_stopped_again_but_not_for_ever() {
    let mut s = two(&["A", "B"]);
    stop(&mut s, "robi~1");
    let slug = s.slug("robi~1");
    for n in 1..=5 {
        s.turn(&slug, TurnState::Working);
        s.wait(MIN);
        assert_eq!(s.interrupted.len(), (n + 1).min(3));
    }
    // The owner writes in a session that stands: that is their turn.
    s.turn(&slug, TurnState::Idle);
    s.tick();
    s.turn(&slug, TurnState::Working);
    s.wait(5 * MIN);
    assert_eq!(s.interrupted.len(), 3);
}

#[test]
fn a_paused_swarm_stops_at_once_and_goes_on_from_there() {
    let mut s = two(&["A", "B", "C"]);
    stop(&mut s, "robi~1");
    s.settle();
    assert_eq!(s.working(), ["robi~2", "robi~3"]);
    s.ev(Event::Pause).unwrap();
    s.settle();
    assert_eq!((s.interrupted.len(), s.working().len(), s.run.state), (3, 0, RunState::Paused));
    s.wait(30 * MIN);
    assert!(s.working().is_empty() && s.interrupted.len() == 3);
    s.ev(Event::Resume).unwrap();
    s.settle();
    assert_eq!(s.working(), ["robi~2", "robi~3"], "the one stopped before still stands");
    assert!(s.last("robi~2").contains("Właściciel zatrzymał Cię w trakcie"));
    // One case after another: there open turns finish, as before.
    let mut s = Sim::new(bugs());
    s.ev(Event::Pause).unwrap();
    assert_eq!((s.interrupted.len(), s.working()), (0, vec!["szuka"]));
}

#[test]
fn a_stop_outlives_a_restart() {
    for boot in ["", "po restarcie Maca"] {
        let mut s = two(&["A", "B"]);
        stop(&mut s, "robi~1");
        s.settle();
        s.run = serde_json::from_str(&serde_json::to_string(&s.run).unwrap()).unwrap();
        s.run.boot = "przed".into();
        if !boot.is_empty() {
            s.turns.values_mut().for_each(|t| t.state = TurnState::Gone);
        }
        s.run.reattach(boot, s.now);
        let _ = s.ev(Event::Resume);
        s.settle();
        assert_eq!(s.working(), ["robi~2"], "{boot}");
        resume(&mut s, "robi~1");
        s.settle();
        assert_eq!(s.working(), ["robi~1", "robi~2"]);
        // A new session knows nothing of it yet.
        assert_eq!(s.last("robi~1").contains("## Zadanie"), !boot.is_empty());
        assert!(s.last("robi~1").contains("git status"));
    }
}

/// At the hour its changes go to a branch of their own, like all that is not finished.
#[test]
fn the_end_of_the_run_keeps_what_a_stopped_session_has_changed() {
    let mut s = Sim::until(with(swarm(), "maxSessions", json!(2)), Some(60 * MIN));
    s.found("dzieli", &["A", "B"]);
    stop(&mut s, "robi~1");
    s.report("robi~2", "ok");
    s.report("sprawdza~2", "ok");
    assert_eq!(s.run.state, RunState::Waiting);
    s.wait(61 * MIN);
    assert_eq!((s.run.state, s.aside.len(), s.joined.len()), (RunState::Done, 1, 1), "{}", s.run.reason);
    assert!(s.ev(Event::ResumeRole { role: "robi".into() }).is_err());
}

#[test]
fn whoever_needs_the_copy_of_a_stopped_session_waits_with_it() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    stop(&mut s, "sprawdza");
    s.settle();
    // B needs the copy with the changes of A, and those wait to be checked.
    assert_eq!((s.working().len(), s.run.state), (0, RunState::Waiting));
    resume(&mut s, "sprawdza");
    s.settle();
    assert_eq!(s.working(), ["sprawdza"]);
}

#[test]
fn a_stopped_leader_still_knows_its_tasks() {
    let mut s = Sim::new(led());
    s.ev(Event::Tasks { role: "dzieli".into(), tasks: vec![task("A", &["a"], &[])] }).unwrap();
    stop(&mut s, "dzieli");
    s.settle();
    assert_eq!(s.working(), ["robi~1"]);
    resume(&mut s, "dzieli");
    s.settle();
    let told = s.last("dzieli");
    assert!(told.contains("Właściciel zatrzymał Cię w trakcie") && told.contains("[trwa] A") && !told.contains("ktoś napisał"), "{told}");
    assert_eq!(s.run.tasks().count(), 1);
}

#[test]
fn only_a_session_of_the_run_can_be_stopped() {
    let mut s = Sim::new(swarm());
    assert!(s.ev(Event::StopRole { role: "nikt".into() }).unwrap_err().contains("Nie ma takiej sesji"));
    // Twice says nothing new.
    stop(&mut s, "dzieli");
    let notes = s.run.bus.len();
    stop(&mut s, "dzieli");
    assert_eq!(s.run.bus.len(), notes);
}
