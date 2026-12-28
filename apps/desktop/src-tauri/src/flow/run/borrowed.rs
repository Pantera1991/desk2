//! A session the owner has open already does a part of the work.
use super::tests::{MIN, Sim, bugs};
use super::*;
use serde_json::{Value, json};

fn own() -> Value {
    let mut v = bugs();
    v["roles"][2]["session"] = json!("sklep-2");
    v
}

/// The first case has got to the owner's session.
fn at_the_owners() -> Sim {
    let mut s = Sim::new(own());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    assert_eq!((s.working(), s.slug("sprawdza").as_str()), (vec!["sprawdza"], "sklep-2"));
    s
}

#[test]
fn it_gets_the_work_and_the_folder_and_writes_its_result_down() {
    let mut s = at_the_owners();
    let told = s.last("sprawdza");
    assert!(told.contains("w folderze `/w/wspolna`") && told.contains("```workflow_report"), "{told}");
    s.report("sprawdza", "ok");
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.commits.len(), 2);
    s.ev(Event::Stop).unwrap();
    assert!(s.closed.is_empty() && s.interrupted.is_empty(), "it stays as it is");
}

#[test]
fn desk_waits_while_the_owner_writes_there() {
    let mut s = Sim::new(own());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    s.turn("sklep-2", TurnState::Working);
    let sent = s.sent.len();
    s.report("naprawia", "ok");
    assert_eq!(s.sent.len(), sent, "nothing is pasted into it");
    s.wait(20 * MIN);
    assert!(s.interrupted.is_empty() && s.sent.len() == sent, "however long it takes");
    s.turn("sklep-2", TurnState::Idle);
    s.settle();
    assert_eq!(s.sent.len(), sent + 1);
}

/// Claude goes on by itself after a limit. In the owner's session that is their business.
#[test]
fn it_is_never_interrupted_unless_the_owner_stops_it() {
    let mut s = Sim::new(own());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    s.turn("sklep-2", TurnState::Woke);
    s.wait(3 * MIN);
    assert!(s.interrupted.is_empty(), "{:?}", s.interrupted);

    let mut s = at_the_owners();
    s.ev(Event::StopRole { role: "sprawdza".into() }).unwrap();
    assert_eq!(s.interrupted, ["sklep-2"]);
}

#[test]
fn a_session_that_was_closed_waits_for_the_owner() {
    let mut s = at_the_owners();
    s.broken = Some("sesja nie jest otwarta".into());
    s.turn("sklep-2", TurnState::Gone);
    s.wait(5 * MIN);
    assert!(s.run.questions[0].text.contains("sesja nie jest otwarta"), "{:?}", s.run.questions);
    s.broken = None;
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Otwarta".into() }).unwrap();
    s.settle();
    // The next case has begun in the meantime, and its fix comes to the session again.
    s.report("naprawia", "ok");
    assert_eq!((s.working(), s.slug("sprawdza").as_str()), (vec!["sprawdza"], "sklep-2"));
}

#[test]
fn a_new_version_may_let_it_go() {
    let mut s = at_the_owners();
    s.report("sprawdza", "ok");
    let mut def = s.run.def.clone();
    def.roles[2].session = None;
    s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap();
    s.report("naprawia", "ok");
    assert_ne!(s.slug("sprawdza"), "sklep-2");
    s.turn("sklep-2", TurnState::Woke);
    s.wait(3 * MIN);
    assert!(s.interrupted.is_empty() && !s.closed.contains(&"sklep-2".to_string()));
}
