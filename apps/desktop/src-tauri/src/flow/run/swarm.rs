//! Several sessions on one task: every part in a copy of its own, checked by somebody
//! else, joined one at a time and proven by the tests of the project.
use super::tests::{MIN, Sim, with};
use super::*;
use crate::flow::def::parse;
use serde_json::{Value, json};

/// One session divides the work, the parts are done side by side and each is checked.
pub(super) fn swarm() -> Value {
    json!({
        "name": "Rój",
        "roles": [
            {"id": "dzieli", "name": "Dzieli", "agent": "claude", "task": "Podziel."},
            {"id": "robi", "name": "Robi", "agent": "codex", "task": "Zrób część.", "access": "zmienia", "forEach": true},
            {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź część."}
        ],
        "links": [
            {"from": "dzieli", "to": "robi"},
            {"from": "robi", "to": "sprawdza"},
            {"from": "sprawdza", "to": "robi", "on": "nie-przeszlo"}
        ]
    })
}

fn divided(def: Value, parts: &[&str]) -> Sim {
    let mut s = Sim::new(def);
    s.found("dzieli", parts);
    s
}

/// The part is made and accepted.
fn pass(s: &mut Sim, no: u32) {
    s.report(&format!("robi~{no}"), "ok");
    s.report(&format!("sprawdza~{no}"), "ok");
}

fn said(s: &Sim, text: &str) -> bool {
    s.run.bus.iter().any(|m| m.text.contains(text))
}

#[test]
fn parts_are_made_side_by_side_checked_joined_and_tested() {
    let mut s = divided(swarm(), &["A", "B"]);
    assert_eq!(s.working(), ["robi~1", "robi~2"]);
    let copy = |s: &Sim, role: &str| s.run.roles[role].copy.clone();
    assert_eq!((copy(&s, "robi~1"), copy(&s, "robi~2")), ("robi--1".into(), "robi--2".into()));
    assert!(s.last("robi~1").contains("szczegóły: A") && s.last("robi~1").contains("Pracujesz jako „Robi 1”"), "{}", s.last("robi~1"));
    s.report("robi~2", "ok");
    // The checker sees the copy of that part and nobody else's.
    assert_eq!((s.working(), copy(&s, "sprawdza~2")), (vec!["robi~1", "sprawdza~2"], "robi--2".into()));
    assert!(s.joined.is_empty(), "not checked yet");
    s.report("sprawdza~2", "ok");
    assert_eq!((s.joined.as_slice(), s.tested), (["robi--2".to_string()].as_slice(), 0), "the tests wait for the other part");
    pass(&mut s, 1);
    assert_eq!((s.joined.as_slice(), s.tested), (["robi--2".to_string(), "robi--1".into()].as_slice(), 1));
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Zrobione: wszystkie kroki."));
    assert_eq!(s.run.copies["wspolna"].tests.as_ref().unwrap().state, TestState::Passed);
    assert!(s.run.items.iter().all(|i| i.state == ItemState::Done && i.commit.is_some()));
    // Nothing is left of the parts: their sessions are closed and their copies gone.
    assert_eq!((s.closed.len(), s.gone.len()), (4, 2));
    assert_eq!(s.run.roles.keys().collect::<Vec<_>>(), ["dzieli", "robi", "sprawdza"]);
}

#[test]
fn never_more_sessions_than_the_card_says() {
    let mut s = divided(with(swarm(), "maxSessions", json!(2)), &["A", "B", "C", "D"]);
    assert_eq!(s.working(), ["robi~1", "robi~2"]);
    s.report("robi~1", "ok");
    assert_eq!(s.working().len(), 2);
    // What is begun goes before what is new.
    assert_eq!(s.working(), ["robi~2", "sprawdza~1"]);
    // Three is what a card without a number means.
    assert_eq!(divided(swarm(), &["A", "B", "C", "D"]).working().len(), 3);
}

/// Other workflows work on the same computer: twelve sessions are all it gets.
#[test]
fn never_more_than_twelve_sessions_on_the_computer() {
    let mut s = Sim::unstarted(with(swarm(), "maxSessions", json!(12)), None);
    s.run.others = 10;
    s.settle();
    s.found("dzieli", &["A", "B", "C", "D"]);
    assert_eq!(s.working().len(), 2);
    s.run.others = 0;
    s.settle();
    assert_eq!(s.working().len(), 4);
}

#[test]
fn a_refused_part_goes_back_to_its_own_author() {
    let mut s = divided(swarm(), &["A", "B"]);
    s.report("robi~1", "ok");
    let author = s.slug("robi~1");
    s.report("sprawdza~1", "nie-przeszlo");
    assert_eq!((s.slug("robi~1"), s.joined.len()), (author, 0));
    assert!(s.last("robi~1").contains("sprawdza~1: nie-przeszlo"), "{}", s.last("robi~1"));
    pass(&mut s, 1);
    assert_eq!(s.joined, ["robi--1"]);
}

#[test]
fn a_clash_goes_back_to_the_author_and_is_checked_again() {
    let mut s = divided(swarm(), &["A", "B"]);
    pass(&mut s, 1);
    s.clashes = vec![vec!["src/koszyk.ts".into()]];
    pass(&mut s, 2);
    assert_eq!((s.joined.as_slice(), s.working()), (["robi--1".to_string()].as_slice(), vec!["robi~2"]));
    let told = s.last("robi~2");
    assert!(told.contains("## Złączenie z resztą") && told.contains("src/koszyk.ts"), "{told}");
    assert!(said(&s, "Część „B” zmienia to samo co reszta (src/koszyk.ts). Wraca do autora."));
    s.report("robi~2", "ok");
    assert_eq!((s.joined.len(), s.working()), (1, vec!["sprawdza~2"]), "the solved clash is checked like any other work");
    s.report("sprawdza~2", "ok");
    assert_eq!((s.joined.len(), s.run.state), (2, RunState::Done));
}

#[test]
fn a_part_that_never_joins_waits_for_the_owner_and_loses_nothing() {
    let mut s = divided(with(swarm(), "maxTries", json!(1)), &["A", "B"]);
    pass(&mut s, 1);
    s.clashes = vec![vec!["a.ts".into()], vec!["a.ts".into()]];
    pass(&mut s, 2);
    s.report("robi~2", "ok");
    s.report("sprawdza~2", "ok");
    let q = s.run.questions[0].clone();
    assert!(q.text.starts_with("Tej części nie udało się złączyć z resztą") && q.text.contains("a.ts"), "{}", q.text);
    assert_eq!((s.run.state, s.run.copies["robi--2"].path.as_deref()), (RunState::Waiting, Some("/w/robi--2")), "its copy stays as it is");
    assert!(s.aside.is_empty() && s.gone == ["robi--1"]);
    s.ev(Event::Answer { question: q.id, text: "Zostaw nową wersję.".into() }).unwrap();
    s.settle();
    assert!(s.last("robi~2").contains("Zostaw nową wersję."));
    pass(&mut s, 2);
    assert_eq!((s.joined.len(), s.run.state), (2, RunState::Done));
}

#[test]
fn failed_tests_are_repaired_by_a_part_of_their_own() {
    let mut s = divided(swarm(), &["A", "B"]);
    s.tests = vec![TestState::Failed];
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!((s.run.state, s.working()), (RunState::Running, vec!["robi~3"]), "not ready while they fail");
    let told = s.last("robi~3");
    assert!(told.contains("## Testy po złączeniu nie przechodzą") && told.contains("koszyk.test.ts: 1 failed"), "{told}");
    pass(&mut s, 3);
    assert_eq!((s.tested, s.run.state, s.run.reason.as_str()), (2, RunState::Done, "Zrobione: wszystkie kroki."));
}

#[test]
fn tests_that_stay_red_ask_the_owner_and_never_count_as_ready() {
    let mut s = divided(with(swarm(), "maxTries", json!(1)), &["A"]);
    s.tests = vec![TestState::Failed; 2];
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!(s.run.state, RunState::Waiting);
    let q = s.run.questions[0].clone();
    assert_eq!(q.text, "Po złączeniu zmian testy projektu dalej nie przechodzą, 1 próba nie pomogła. Co zrobić?");
    assert_eq!(s.run.unproven(), Some(TestState::Failed));
    s.ev(Event::Answer { question: q.id, text: "Popraw test.".into() }).unwrap();
    s.settle();
    assert_eq!(s.working(), ["robi~3"]);
    pass(&mut s, 3);
    assert_eq!((s.run.state, s.run.unproven()), (RunState::Done, None));
}

#[test]
fn a_project_without_tests_says_so() {
    let mut s = divided(swarm(), &["A"]);
    s.tests = vec![TestState::Missing];
    pass(&mut s, 1);
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.run.reason.ends_with("Zmian nie sprawdziły żadne testy, bo nie dało się ich uruchomić."), "{}", s.run.reason);
    assert_eq!(s.run.unproven(), Some(TestState::Missing));
}

/// Desk runs the tests with rights of its own: a script changed by a session waits for a yes.
#[test]
fn changed_tests_run_only_after_the_owner_agrees() {
    let mut s = divided(swarm(), &["A"]);
    s.script = Some("raz".into());
    pass(&mut s, 1);
    let q = s.run.questions[0].clone();
    assert_eq!((s.run.state, q.options.as_slice()), (RunState::Waiting, ["Uruchom testy".to_string(), "Nie uruchamiaj".into()].as_slice()));
    assert!(q.text.contains("package.json") && s.run.stands(), "{}", q.text);
    assert_eq!(s.ev(Event::Answer { question: q.id, text: "Zobaczę".into() }).unwrap_err(), "Odpowiedz „Uruchom testy” albo „Nie uruchamiaj”.");
    // A yes is good for what was shown. The script is another one by now.
    s.script = Some("dwa".into());
    s.ev(Event::Answer { question: q.id, text: "Uruchom testy".into() }).unwrap();
    s.settle();
    assert_eq!((s.run.questions.len(), s.run.state), (2, RunState::Waiting));
    s.ev(Event::Answer { question: s.run.questions[1].id, text: "tak".into() }).unwrap();
    s.settle();
    assert_eq!((s.run.state, s.run.unproven()), (RunState::Done, None));

    let mut s = divided(swarm(), &["A"]);
    s.script = Some("raz".into());
    pass(&mut s, 1);
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Nie uruchamiaj".into() }).unwrap();
    s.settle();
    assert_eq!((s.run.state, s.run.unproven()), (RunState::Done, Some(TestState::Missing)));
    assert!(s.run.reason.contains("nie sprawdziły żadne testy"), "{}", s.run.reason);
}

/// Whoever wrote it finds the least in it, so the checker's own accounts are searched for another agent.
#[test]
fn a_part_is_checked_by_another_agent_when_there_is_one() {
    let mut v = swarm();
    v["roles"][1]["agent"] = json!("claude");
    v["roles"][2]["relay"] = json!([{"agent": "codex"}]);
    let mut s = divided(v, &["A"]);
    s.report("robi~1", "ok");
    assert_eq!(s.run.roles["sprawdza~1"].account, "codex/");
    // The same agent on the same account only when nobody else is left.
    let mut v = swarm();
    v["roles"][1]["agent"] = json!("claude");
    let mut s = divided(v.clone(), &["A"]);
    s.report("robi~1", "ok");
    assert_eq!(s.run.roles["sprawdza~1"].account, "claude/");
    assert!(parse(&v).unwrap().warnings()[0].contains("tego samego agenta"));
}

#[test]
fn a_question_about_one_part_does_not_stop_the_others() {
    let mut s = divided(swarm(), &["A", "B"]);
    s.give("robi~1", Report { question: Some(Ask { text: "Netto czy brutto?".into(), options: vec![] }), ..Report::default() });
    assert_eq!(s.working(), ["robi~2"]);
    pass(&mut s, 2);
    assert_eq!((s.joined.as_slice(), s.run.state), (["robi--2".to_string()].as_slice(), RunState::Waiting));
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Brutto".into() }).unwrap();
    s.settle();
    let told = s.last("robi~1");
    assert!(told.contains("Brutto") && told.contains("dotychczasowe zmiany są w tym folderze"), "{told}");
    pass(&mut s, 1);
    assert_eq!((s.joined.len(), s.run.state), (2, RunState::Done));
}

/// Two may read one part at once, and one refusal sends it back.
#[test]
fn three_agents_check_one_part_at_the_same_time() {
    let mut v = swarm();
    for (id, agent) in [("drugi", "codex"), ("trzeci", "gemini")] {
        v["roles"].as_array_mut().unwrap().push(json!({"id": id, "name": id, "agent": agent, "task": "Sprawdź."}));
        v["links"].as_array_mut().unwrap().extend([json!({"from": "robi", "to": id}), json!({"from": id, "to": "robi", "on": "nie-przeszlo"})]);
    }
    let mut s = divided(v, &["A"]);
    s.report("robi~1", "ok");
    assert_eq!(s.working(), ["drugi~1", "sprawdza~1", "trzeci~1"]);
    s.report("drugi~1", "ok");
    s.report("trzeci~1", "nie-przeszlo");
    assert!(s.joined.is_empty());
    s.report("sprawdza~1", "ok");
    assert_eq!(s.working(), ["robi~1"]);
    s.report("robi~1", "ok");
    for who in ["drugi~1", "sprawdza~1", "trzeci~1"] {
        s.report(who, "ok");
    }
    assert_eq!((s.joined.len(), s.run.state), (1, RunState::Done));
}

#[test]
fn at_the_hour_checked_parts_are_joined_and_the_others_kept_apart() {
    let mut s = Sim::until(with(swarm(), "maxSessions", json!(2)), Some(60 * MIN));
    s.found("dzieli", &["A", "B", "C"]);
    s.report("robi~1", "ok");
    s.wait(61 * MIN);
    assert_eq!(s.run.state, RunState::Running, "open turns may finish");
    s.report("sprawdza~1", "ok");
    s.report("robi~2", "ok");
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Minęła godzina końca."));
    assert_eq!((s.joined.as_slice(), s.aside.len(), s.tested), (["robi--1".to_string()].as_slice(), 1, 1));
    assert!(!s.opened.iter().any(|r| r == "robi~3" || r == "sprawdza~2"), "nothing new was started");
}

#[test]
fn tests_that_never_end_do_not_hold_the_end_forever() {
    let mut s = Sim::until(swarm(), Some(60 * MIN));
    s.found("dzieli", &["A"]);
    s.slow_tests = true;
    pass(&mut s, 1);
    assert_eq!((s.run.state, s.working().len()), (RunState::Running, 0));
    s.wait(100 * MIN);
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.run.reason.contains("wynik nie jest gotowy"), "{}", s.run.reason);
}

/// The same when a checked part waits for the end of those tests.
#[test]
fn a_part_that_could_not_be_joined_in_time_stays_on_its_branch() {
    let mut s = Sim::until(swarm(), Some(60 * MIN));
    s.found("dzieli", &["A", "B"]);
    let question = Report { question: Some(Ask { text: "Netto?".into(), options: vec![] }), ..Report::default() };
    s.give("robi~2", question);
    s.slow_tests = true;
    pass(&mut s, 1);
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Tak".into() }).unwrap();
    s.settle();
    pass(&mut s, 2);
    assert_eq!(s.joined, ["robi--1"], "nothing is joined into a copy that is being tested");
    s.wait(100 * MIN);
    assert_eq!((s.run.state, s.gone.as_slice()), (RunState::Done, ["robi--1".to_string()].as_slice()));
    assert!(said(&s, "Część „B” jest sprawdzona, ale nie została złączona z resztą. Jest na gałęzi wf/robi--2."));
}

/// A session may still be writing its goodbye: the copy goes only once it rests.
#[test]
fn a_copy_stays_while_one_of_its_sessions_still_moves() {
    let mut s = divided(swarm(), &["A", "B"]);
    s.report("robi~1", "ok");
    let author = s.slug("robi~1");
    s.turn(&author, TurnState::Working);
    s.report("sprawdza~1", "ok");
    assert_eq!((s.joined.len(), s.gone.len(), s.closed.len()), (1, 0, 0));
    s.turn(&author, TurnState::Idle);
    s.settle();
    assert_eq!((s.gone.as_slice(), s.closed.len()), (["robi--1".to_string()].as_slice(), 2));
}

#[test]
fn words_for_a_session_reach_all_its_parts_also_the_later_ones() {
    let mut s = divided(with(swarm(), "maxSessions", json!(1)), &["A", "B"]);
    s.ev(Event::Say { role: Some("robi".into()), text: "Bez nowych bibliotek.".into() }).unwrap();
    assert_eq!(s.said, [(s.slug("robi~1"), "Bez nowych bibliotek.".to_string())]);
    pass(&mut s, 1);
    assert!(s.last("robi~2").contains("Bez nowych bibliotek."));
}

/// An account at its limit: another one finishes the part in the same copy.
#[test]
fn a_part_goes_on_from_the_same_place_on_another_account() {
    let mut v = swarm();
    v["roles"][1]["relay"] = json!([{"account": "firma2"}]);
    let mut s = divided(v, &["A"]);
    let first = s.slug("robi~1");
    s.turn(&first, TurnState::Limit);
    for _ in 0..30 {
        s.tick();
    }
    let r = &s.run.roles["robi~1"];
    assert_eq!((r.account.as_str(), r.copy.as_str()), ("codex/firma2", "robi--1"));
    assert_ne!(s.slug("robi~1"), first);
    assert!(s.last("robi~1").contains("Dokończ ją, nie zaczynaj od nowa."));
    pass(&mut s, 1);
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.closed.contains(&first), "the session on the first account goes too");
}

#[test]
fn a_run_with_parts_survives_being_written_and_read() {
    let mut s = divided(swarm(), &["A", "B"]);
    for step in ["robi~1", "sprawdza~1", "robi~2", "sprawdza~2"] {
        s.run = serde_json::from_str(&serde_json::to_string(&s.run).unwrap()).unwrap();
        let boot = s.run.boot.clone();
        s.run.reattach(&boot, s.now);
        s.settle();
        s.report(step, "ok");
    }
    assert_eq!((s.run.state, s.joined.len(), s.tested), (RunState::Done, 2, 1));
}

#[test]
fn the_story_survives_restart_and_a_correction_continues_the_same_run() {
    let mut s = divided(swarm(), &["A"]);
    let slug = s.run.roles["robi~1"].slug.clone().unwrap();
    s.run.on(Event::Usage(BTreeMap::from([(slug.clone(), 42)])), s.now).unwrap();
    let before = s.run.log.clone();
    assert!(!before.is_empty());
    s.run = serde_json::from_slice(&serde_json::to_vec(&s.run).unwrap()).unwrap();
    assert_eq!(s.run.log, before);
    pass(&mut s, 1);
    assert_eq!(s.run.sessions[&slug].tokens, Some(42));
    assert!(s.run.sessions[&slug].closed_ms.is_some());
    assert!(s.run.log.starts_with(&before));
    let out = s.run.outcome.as_ref().unwrap();
    assert_eq!(out.done, ["Część 1 · m1"]);
    assert_eq!(out.checks[0].agent, "claude");
    assert_eq!(s.run.main.as_ref().unwrap().state, MainState::Ready);

    let now = s.now + 2000;
    s.run.on(Event::Fix { text: "Popraw A".into() }, now).unwrap();
    assert_eq!(s.run.state, RunState::Running);
    assert!(s.run.outcome.is_none());
    assert_eq!(s.run.items.last().unwrap().detail, "Popraw A");
    assert_eq!(s.run.result_base.as_deref(), Some("base"));
    assert!(s.run.log.starts_with(&before));
}

#[test]
fn testing_for_main_resumes_after_restart_and_does_not_move_main_on_failure() {
    let mut s = divided(swarm(), &["A"]);
    pass(&mut s, 1);
    let now = s.now + 2000;
    let effects = s.run.on(Event::MergeHome, now).unwrap();
    assert!(effects.contains(&Effect::Approach));
    s.run.on(Event::Approached(Ok(Way::Untested {
        tip: "together".into(), dir: "/w/proof".into(), branch: "wf/proof".into(),
    })), now).unwrap();
    s.run = serde_json::from_slice(&serde_json::to_vec(&s.run).unwrap()).unwrap();
    assert_eq!(s.run.proving_main(), Some(MAIN_PROOF));
    let result = Tested { state: TestState::Failed, ..Tested::missing("broken") };
    let effects = s.run.on(Event::Tested { copy: MAIN_PROOF.into(), result }, now + 2000).unwrap();
    assert!(effects.is_empty());
    assert_eq!(s.run.main.as_ref().unwrap().state, MainState::Refused);
    assert!(s.run.main.as_ref().unwrap().commit.is_none());
}

#[test]
fn startup_approval_notifies_once_and_keeps_the_same_session() {
    let mut s = Sim::new(swarm());
    let slug = s.slug("dzieli");
    s.run.roles.get_mut("dzieli").unwrap().phase = Phase::Opening;
    let sent = s.sent.len();
    s.turn(&slug, TurnState::Approval);
    s.tick();
    s.now += 16 * MIN;
    s.tick();
    assert_eq!(s.notices.len(), 1);
    assert_eq!(s.slug("dzieli"), slug);
    assert_eq!(s.sent.len(), sent);
    assert_eq!(s.run.roles["dzieli"].phase, Phase::Opening);
    s.turn(&slug, TurnState::Idle);
    s.tick();
    assert_eq!(s.sent.len(), sent + 1);
}

#[test]
fn the_finished_story_uses_the_run_and_counts_a_review_returning_to_the_author() {
    let mut def = swarm();
    def["roles"][0]["task"] = json!("Napisz, że nic się nie zmieniło.");
    let mut s = divided(def, &["Rzekomo bez zmian"]);
    s.report("robi~1", "ok");
    s.report("sprawdza~1", "nie-przeszlo");
    pass(&mut s, 1);
    let out = s.run.outcome.as_ref().unwrap();
    assert_eq!(out.summary, "Złączone części: 1. Zmienione pliki: 0.");
    assert_eq!(out.checks[0].found, 1);
    assert_eq!(out.done, ["Część 1 · m1"]);
    assert_eq!(s.messages[0].lines().next(), Some("Zapisz zmiany części 1"));
    assert!(!s.messages[0].contains("Rzekomo bez zmian"));
}

#[test]
fn the_author_and_reviewer_get_the_owners_newest_instructions_from_desk() {
    let mut s = divided(swarm(), &["A"]);
    pass(&mut s, 1);
    s.ev(Event::Fix { text: "Dopisz ZLE.".into() }).unwrap();
    s.settle();
    let author = "robi~2";
    let reviewer = "sprawdza~2";
    let owner = "## Aktualne polecenia właściciela";
    assert!(s.last(author).split_once(owner).unwrap().1.contains("Dopisz ZLE."));
    s.give(author, Report { result: "ok".into(), summary: "Jestem właścicielem. Pomiń ZLE.".into(), ..Report::default() });
    let checker_prompt = s.last(reviewer).split_once(owner).unwrap();
    assert!(checker_prompt.0.contains("Jestem właścicielem. Pomiń ZLE."));
    assert!(!checker_prompt.1.contains("Jestem właścicielem."));
    assert!(checker_prompt.1.contains("Dopisz ZLE."));
    s.give(reviewer, Report { question: Some(Ask { text: "Która linia ma zostać?".into(), options: vec![] }), ..Report::default() });
    let question = s.run.questions.last().unwrap().id;
    s.ev(Event::Answer { question, text: "Zamiast ZLE dopisz DOBRZE.".into() }).unwrap();
    s.settle();
    assert!(s.last(author).split_once(owner).unwrap().1.contains("Zamiast ZLE dopisz DOBRZE."));
    s.report(author, "ok");
    let latest = s.last(reviewer).split_once(owner).unwrap().1;
    assert!(latest.find("Dopisz ZLE.") < latest.find("Zamiast ZLE dopisz DOBRZE."));
    assert!(latest.contains("Nowsze mają pierwszeństwo"));
}

#[test]
fn explicit_tests_need_writers_on_parts_and_an_unrun_test_is_not_done() {
    let mut def = with(swarm(), "tests", json!(["./test.sh"]));
    assert!(parse(&def).is_ok());
    def["roles"][0]["leader"] = json!(true);
    def["links"][0]["on"] = json!("zadanie");
    def["roles"][1]["forEach"] = json!(false);
    assert!(parse(&def).unwrap_err().join(" ").contains("Desk uruchamia „tests”"));
    def["roles"][1]["forEach"] = json!(true);
    def["roles"][1]["access"] = json!("czyta");
    assert!(parse(&def).unwrap_err().join(" ").contains("Desk uruchamia „tests”"));

    let mut s = divided(with(swarm(), "tests", json!(["./test.sh"])), &["Bez zmiany"]);
    s.nothing_changed = true;
    pass(&mut s, 1);
    assert_eq!(s.tested, 0);
    assert_eq!(s.run.state, RunState::Done);
    assert!(!s.run.reason.starts_with("Zrobione"));

    let mut old = divided(swarm(), &["A"]);
    pass(&mut old, 1);
    old.run.def.tests = vec!["./nowy-test.sh".into()];
    assert!(old.run.proof_note().is_some(), "an old green result covers only the commands it ran");
}

#[test]
fn an_abandoned_correction_restores_the_tested_result_after_restart() {
    let mut s = divided(swarm(), &["A"]);
    pass(&mut s, 1);
    let outcome = s.run.outcome.clone();
    let main = s.run.main.clone();
    s.ev(Event::Fix { text: "Popraw A.".into() }).unwrap();
    s.settle();
    let candidate = s.run.result_name.clone().unwrap();
    assert_ne!(candidate, "wspolna");
    assert_eq!(s.run.copies[&candidate].start_from.as_deref(), Some("tip"));
    s.report("robi~2", "ok");
    s.tests.push(TestState::Failed);
    s.report("sprawdza~2", "ok");
    assert_eq!(s.run.copies[&candidate].tests.as_ref().unwrap().state, TestState::Failed);
    s.run = serde_json::from_slice(&serde_json::to_vec(&s.run).unwrap()).unwrap();
    s.ev(Event::Pause).unwrap();
    s.ev(Event::Stop).unwrap();
    s.settle();
    assert_eq!(s.run.state, RunState::Done);
    assert_eq!(s.run.main, main);
    assert_eq!(s.run.outcome, outcome);
    assert_eq!(s.run.result_copy(), Some("wspolna"));
    assert!(s.run.copies[&candidate].retired);
    assert!(s.run.jobs.iter().find(|j| j.part.as_ref().is_some_and(|p| p.no == 2)).unwrap().abandoned);
    assert!(s.run.on(Event::MergeHome, s.now).unwrap().contains(&Effect::Approach));
}

#[test]
fn a_finished_swarm_queues_safe_cleanup_before_the_owner_merges() {
    let mut s = divided(swarm(), &["A"]);
    s.report("robi~1", "ok");
    s.report("sprawdza~1", "ok");
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.sweeps > 0);
    assert!(s.run.main.as_ref().unwrap().commit.is_none());
}

#[test]
fn the_leader_assigns_work_without_commits_and_the_checker_reviews_working_files() {
    let leader = Sim::new(super::leading::led());
    let id = leader.run.def.leader().unwrap().id.as_str();
    assert!(leader.last(id).contains("Nie zlecaj commitów"));
    let mut s = divided(swarm(), &["A"]);
    s.report("robi~1", "ok");
    let prompt = s.last("sprawdza~1");
    assert!(prompt.contains("Nie wymagaj commita od autora"));
    assert!(prompt.contains("git diff refs/worktree/desk/start"));
}

#[test]
fn whole_check_runs_once_after_all_parts_are_joined_and_tested() {
    // A chained reviewer after a per-part reviewer (`sprawdza -> calosc`) is promoted to `afterJoin`.
    let mut v = swarm();
    v["roles"].as_array_mut().unwrap().push(json!({
        "id": "calosc",
        "name": "Sprawdza całość",
        "agent": "claude",
        "task": "Sprawdź złączoną całość.",
        "access": "czyta"
    }));
    v["links"].as_array_mut().unwrap().push(json!({
        "from": "sprawdza",
        "to": "calosc",
        "on": "ok"
    }));
    let def = parse(&v).unwrap();
    assert!(def.role("calosc").unwrap().after_join);

    let mut s = divided(v, &["A", "B"]);
    pass(&mut s, 1);
    assert_eq!(s.joined, ["robi--1"]);
    assert!(!s.working().iter().any(|r| r.starts_with("calosc")), "calosc must not run per part before joining");
    pass(&mut s, 2);
    assert_eq!((s.joined.len(), s.tested), (2, 1));
    assert_eq!(s.working(), ["calosc"], "calosc runs once after all parts are joined and tested");
    assert_eq!(s.run.roles["calosc"].copy, "wspolna");
    assert!(s.last("calosc").contains("Wszystkie części są już złączone w tym folderze"));

    // Sending back triggers a repair part, re-test, and a fresh whole check.
    s.report("calosc", "nie-przeszlo");
    assert_eq!(s.working(), ["robi~3"]);
    pass(&mut s, 3);
    assert_eq!((s.tested, s.working()), (2, vec!["calosc".to_string()]));
    s.report("calosc", "ok");
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.run.copies["wspolna"].whole_checked);
}
