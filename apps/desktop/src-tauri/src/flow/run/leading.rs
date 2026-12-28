//! Tasks handed out while the workflow runs: within the card, in the right order, and with
//! a leader that sleeps until it has something to hear.
use super::swarm::swarm;
use super::tests::{MIN, Sim, with};
use super::*;
use serde_json::{Value, json};

/// One session hands the work out, the tasks are done side by side and each is checked.
pub(super) fn led() -> Value {
    let mut v = swarm();
    v["roles"][0]["leader"] = json!(true);
    v["links"][0]["on"] = json!("zadanie");
    v
}

pub(super) fn led_back() -> Value {
    let mut v = led();
    v["links"].as_array_mut().unwrap().push(json!({"from": "sprawdza", "to": "dzieli"}));
    v
}

pub(super) fn task(title: &str, files: &[&str], after: &[u32]) -> Task {
    Task {
        title: title.into(),
        detail: format!("szczegóły: {title}"),
        files: files.iter().map(|f| (*f).to_string()).collect(),
        after: after.to_vec(),
        ..Task::default()
    }
}

/// Tasks on files of their own.
fn apart(titles: &[&str]) -> Vec<Task> {
    titles.iter().map(|t| task(t, &[t], &[])).collect()
}

/// The turn ends, and after a while Desk believes it.
fn ends_turn(s: &mut Sim, role: &str) {
    let slug = s.slug(role);
    s.turn(&slug, TurnState::Idle);
    for _ in 0..8 {
        s.tick();
    }
    s.settle();
}

fn hand(s: &mut Sim, tasks: Vec<Task>) {
    s.ev(Event::Tasks { role: "dzieli".into(), tasks }).unwrap();
    ends_turn(s, "dzieli");
}

fn handed(def: Value, tasks: Vec<Task>) -> Sim {
    let mut s = Sim::new(def);
    hand(&mut s, tasks);
    s
}

fn pass(s: &mut Sim, no: u32) {
    s.report(&format!("robi~{no}"), "ok");
    s.report(&format!("sprawdza~{no}"), "ok");
}

fn refused(s: &mut Sim, role: &str, tasks: Vec<Task>) -> String {
    let had = s.run.jobs.len();
    let why = s.ev(Event::Tasks { role: role.into(), tasks }).unwrap_err();
    assert_eq!(s.run.jobs.len(), had, "all of the list or nothing");
    why
}

fn times(s: &Sim, role: &str) -> usize {
    s.order().iter().filter(|r| **r == role).count()
}

#[test]
fn the_leader_sleeps_until_its_tasks_are_done() {
    let mut s = handed(with(led(), "maxSessions", json!(2)), apart(&["A", "B"]));
    // It takes nobody's place and nobody reminds it.
    assert_eq!(s.working(), ["robi~1", "robi~2"]);
    s.wait(120 * MIN);
    assert_eq!((times(&s, "dzieli"), s.run.state), (1, RunState::Running));
    pass(&mut s, 1);
    assert_eq!(times(&s, "dzieli"), 1, "one of two is no reason to wake it");
    pass(&mut s, 2);
    assert_eq!((s.working(), s.tested), (vec!["dzieli"], 1));
    let told = s.last("dzieli");
    assert!(told.contains("1. [zrobione] A") && told.contains("robi~1: ok") && told.contains("testy projektu przechodzą"), "{told}");
    assert!(!told.contains("## Rozdawanie zadań"), "it still knows the rest: {told}");
    // It may go on with more, and only its word ends the work.
    hand(&mut s, apart(&["C"]));
    pass(&mut s, 3);
    assert_eq!((s.working(), s.run.state), (vec!["dzieli"], RunState::Running));
    let told = s.last("dzieli");
    assert!(told.contains("3. [zrobione] C") && told.contains("robi~3: ok") && !told.contains("robi~1: ok"), "only what is new: {told}");
    s.report("dzieli", "ok");
    assert_eq!((s.run.state, s.run.reason.as_str(), s.run.round), (RunState::Done, "Zrobione: wszystkie kroki.", 1));
    assert_eq!((s.opened.iter().filter(|r| *r == "dzieli").count(), s.joined.len()), (1, 3));
}

#[test]
fn nobody_else_hands_out_tasks() {
    let mut s = handed(led(), apart(&["A"]));
    let not_you = "Zadania może rozdawać tylko sesja, której ten workflow to zlecił, i tylko w swojej turze.";
    assert_eq!(refused(&mut s, "robi~1", apart(&["B"])), not_you);
    assert_eq!(refused(&mut s, "dzieli", apart(&["B"])), not_you, "it sleeps");
    pass(&mut s, 1);
    s.report("dzieli", "ok");
    assert!(!refused(&mut s, "dzieli", apart(&["B"])).is_empty(), "the work is over");
    // Nor does a session of a workflow where nobody leads.
    let mut s = Sim::new(swarm());
    assert_eq!(refused(&mut s, "dzieli", apart(&["B"])), not_you);
}

#[test]
fn the_leader_stays_within_the_card() {
    let mut s = Sim::new(with(led(), "maxTasks", json!(2)));
    let why = refused(&mut s, "dzieli", apart(&["A", "B", "C"]));
    assert_eq!(why, "Zadań może być najwyżej 2, a jest ich już 0. Możesz dodać 2, nie 3.");
    let to = |to: &str| Task { to: to.into(), ..task("A", &["a"], &[]) };
    assert!(refused(&mut s, "dzieli", vec![to("sprawdza")]).contains("Do wyboru: robi."));
    assert!(refused(&mut s, "dzieli", vec![to("obca")]).contains("Do wyboru: robi."));
    assert!(refused(&mut s, "dzieli", vec![task("A", &[], &[])]).contains("zmienia kod"));
    assert!(refused(&mut s, "dzieli", vec![task("A", &["../obce"], &[])]).contains("nie jest ścieżką"));
    assert!(refused(&mut s, "dzieli", vec![]).contains("pusta"));
    hand(&mut s, apart(&["A", "B"]));
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert!(refused(&mut s, "dzieli", apart(&["C"])).contains("jest ich już 2"));
    // Nor does it get more sessions at once than anybody else.
    let s = handed(led(), apart(&["A", "B", "C", "D", "E"]));
    assert_eq!(s.working().len(), 3);
}

#[test]
fn a_task_waits_for_the_ones_it_names_and_gets_their_results() {
    let mut s = handed(led(), vec![task("A", &["a"], &[]), task("B", &["b"], &[1])]);
    assert_eq!(s.working(), ["robi~1"]);
    let (a, b) = (s.run.tasks().next().unwrap(), s.run.tasks().nth(1).unwrap());
    assert_eq!((b.state, b.after.as_slice()), (JobState::Waiting, [a.id].as_slice()));
    s.report("robi~1", "ok");
    assert_eq!(s.working(), ["sprawdza~1"], "made is not yet done");
    s.report("sprawdza~1", "ok");
    assert_eq!((s.working(), s.joined.len()), (vec!["robi~2"], 1), "it starts from the joined work");
    let told = s.last("robi~2");
    assert!(told.contains("robi~1: ok") && told.contains("szczegóły: B") && told.contains("## Pliki tej sprawy"), "{told}");
}

#[test]
fn tasks_on_the_same_files_go_one_after_another() {
    let tasks = vec![task("A", &["src/kasa"], &[]), task("B", &["src/kasa/vat.ts"], &[]), task("C", &["docs"], &[]), task("D", &["src/kasa-2"], &[])];
    let mut s = handed(with(led(), "maxSessions", json!(6)), tasks);
    let title = |s: &Sim, role: &str| s.run.item(s.run.jobs.iter().find(|j| Some(j.id) == s.run.roles[role].job).unwrap().item).unwrap().title.clone();
    let now: Vec<String> = s.working().into_iter().map(|r| title(&s, r)).collect();
    assert_eq!(now, ["A", "C", "D"]);
    pass(&mut s, 1);
    assert!(s.working().iter().any(|r| title(&s, r) == "B"), "{:?}", s.working());
}

#[test]
fn the_work_is_not_ready_while_a_task_goes_on() {
    let mut s = Sim::new(led());
    s.ev(Event::Tasks { role: "dzieli".into(), tasks: apart(&["A"]) }).unwrap();
    let ok = |question| Report { result: "ok".into(), summary: "Gotowe.".into(), question, ..Report::default() };
    let why = s.ev(Event::Reported { role: "dzieli".into(), report: ok(None) }).unwrap_err();
    assert!(why.contains("jeszcze trwają") && why.contains('A'), "{why}");
    // A question to the owner is no result.
    s.give("dzieli", ok(Some(Ask { text: "Netto?".into(), options: vec![] })));
    assert_eq!(s.run.questions.len(), 1);
    pass(&mut s, 1);
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Brutto".into() }).unwrap();
    s.settle();
    let told = s.last("dzieli");
    assert!(told.contains("Brutto") && told.contains("1. [zrobione] A"), "{told}");
    s.report("dzieli", "ok");
    assert_eq!(s.run.state, RunState::Done);
}

/// One task waits for the owner: the leader hears so and may divide the rest anew.
#[test]
fn a_task_that_stands_does_not_keep_the_leader_asleep() {
    let mut s = handed(led(), vec![task("A", &["a"], &[]), task("B", &["b"], &[1])]);
    s.give("robi~1", Report { question: Some(Ask { text: "Netto?".into(), options: vec![] }), ..Report::default() });
    assert_eq!(s.working(), ["dzieli"]);
    let told = s.last("dzieli");
    assert!(told.contains("1. [czeka na decyzję właściciela] A") && told.contains("2. [czeka na decyzję właściciela] B"), "{told}");
    // The same again is no news.
    ends_turn(&mut s, "dzieli");
    assert_eq!((times(&s, "dzieli"), s.run.state), (2, RunState::Waiting));
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Brutto".into() }).unwrap();
    s.settle();
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!((times(&s, "dzieli"), s.working()), (3, vec!["dzieli"]));
    s.report("dzieli", "ok");
    assert_eq!(s.run.state, RunState::Done);
}

#[test]
fn a_leader_closed_in_its_sleep_comes_back_for_the_results() {
    let mut s = handed(led(), apart(&["A"]));
    let first = s.slug("dzieli");
    s.turn(&first, TurnState::Gone);
    s.wait(MIN);
    assert_eq!(s.opened.iter().filter(|r| *r == "dzieli").count(), 1, "nothing to do for it yet");
    pass(&mut s, 1);
    assert_ne!(s.slug("dzieli"), first);
    let told = s.last("dzieli");
    assert!(told.contains("## Rozdawanie zadań") && told.contains("1. [zrobione] A") && told.contains("robi~1: ok"), "a new one knows nothing: {told}");
}

/// Closed right after it gave the work away: the tasks do not stop for that.
#[test]
fn a_leader_closed_before_its_turn_ended_is_not_opened_in_vain() {
    let mut s = Sim::new(led());
    s.ev(Event::Tasks { role: "dzieli".into(), tasks: apart(&["A"]) }).unwrap();
    let slug = s.slug("dzieli");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!((s.working(), s.opened.iter().filter(|r| *r == "dzieli").count()), (vec!["robi~1"], 1));
    pass(&mut s, 1);
    assert_eq!(s.working(), ["dzieli"]);
}

#[test]
fn tasks_from_the_card_go_first_and_the_leader_gets_their_results() {
    let tasks = json!([{"title": "A", "detail": "a", "files": ["a"]}, {"title": "B", "detail": "b", "files": ["b"], "after": [1]}]);
    let mut s = Sim::new(with(led(), "tasks", tasks.clone()));
    assert_eq!(s.working(), ["robi~1"]);
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!(s.order().iter().filter(|r| **r == "dzieli").count(), 1);
    assert!(s.last("dzieli").contains("2. [zrobione] B") && s.last("dzieli").contains("## Rozdawanie zadań"));
    s.report("dzieli", "ok");
    assert_eq!(s.run.state, RunState::Done);
    // The same without anybody who leads.
    let mut v = with(swarm(), "tasks", tasks);
    v["roles"].as_array_mut().unwrap().remove(0);
    v["links"].as_array_mut().unwrap().remove(0);
    let mut s = Sim::new(v);
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!((s.run.state, s.joined.len(), s.run.round), (RunState::Done, 2, 1));
}

#[test]
fn the_leader_wakes_only_once_failing_tests_are_repaired() {
    let mut s = handed(led(), apart(&["A"]));
    s.tests = vec![TestState::Failed];
    pass(&mut s, 1);
    assert_eq!((s.working(), times(&s, "dzieli")), (vec!["robi~2"], 1), "Desk has it repaired by itself");
    pass(&mut s, 2);
    assert_eq!((s.working(), s.tested), (vec!["dzieli"], 2));
    assert!(s.last("dzieli").contains("testy projektu przechodzą"), "{}", s.last("dzieli"));
    s.report("dzieli", "ok");
    assert_eq!((s.run.state, s.run.unproven()), (RunState::Done, None));
}

/// Every task waits for all the ones before: many ways through the list, one look at it.
#[test]
fn a_long_chain_of_tasks_is_no_work_for_desk() {
    let tasks: Vec<Task> = (0..100u32).map(|n| task(&format!("Z{n}"), &["a"], &(1..=n).collect::<Vec<_>>())).collect();
    let mut s = handed(with(led(), "maxTasks", json!(100)), tasks);
    let ask = Some(Ask { text: "Netto?".into(), options: vec![] });
    s.give("robi~1", Report { question: ask, ..Report::default() });
    assert!(s.run.tasks().all(|t| s.run.stands_still(t)));
    assert_eq!(s.working(), ["dzieli"]);
}

/// The way back to the leader is there without a link; one that is drawn starts no new round.
#[test]
fn a_link_back_to_the_leader_changes_nothing() {
    let mut s = handed(led_back(), apart(&["A", "B"]));
    pass(&mut s, 1);
    pass(&mut s, 2);
    assert_eq!((s.working(), s.run.round, times(&s, "dzieli")), (vec!["dzieli"], 1, 2));
    assert!(s.last("dzieli").contains("robi~1: ok"), "{}", s.last("dzieli"));
    s.report("dzieli", "ok");
    assert_eq!((s.run.state, s.run.round), (RunState::Done, 1));
}

/// A session without tools writes its tasks down, and Desk could not take them.
#[test]
fn a_list_that_was_refused_comes_back_with_the_reason() {
    let mut s = Sim::new(led());
    s.ev(Event::Refused { role: "dzieli".into(), why: prompt::no_tasks("Zadanie nr 1 nie ma nazwy (title).") }).unwrap();
    ends_turn(&mut s, "dzieli");
    let told = s.last("dzieli");
    assert!(told.contains("Desk nie dodał żadnego z tych zadań:\nZadanie nr 1 nie ma nazwy (title)."), "{told}");
    hand(&mut s, apart(&["A"]));
    assert_eq!(s.working(), ["robi~1"]);
}

#[test]
fn an_unfinished_turn_of_the_leader_is_not_a_rest() {
    let mut s = Sim::new(led());
    ends_turn(&mut s, "dzieli");
    assert!(s.last("dzieli").contains("Desk czeka na zadania albo na wynik całości."), "{}", s.last("dzieli"));
}

/// Desk, and with it the computer, may start again at any moment.
#[test]
fn a_restart_loses_no_task() {
    for reboot in [false, true] {
        let mut s = Sim::new(led());
        s.run.boot = "start".into();
        let again = |s: &mut Sim| {
            s.run = serde_json::from_str(&serde_json::to_string(&s.run).unwrap()).unwrap();
            let boot = if reboot { format!("{}+", s.run.boot) } else { s.run.boot.clone() };
            if reboot {
                for slug in s.turns.keys().cloned().collect::<Vec<_>>() {
                    s.turn(&slug, TurnState::Gone);
                }
            }
            s.run.reattach(&boot, s.now);
            if reboot {
                s.ev(Event::Resume).unwrap();
            }
            s.settle();
        };
        again(&mut s);
        s.ev(Event::Tasks { role: "dzieli".into(), tasks: vec![task("A", &["a"], &[]), task("B", &["b"], &[1])] }).unwrap();
        again(&mut s);
        ends_turn(&mut s, "dzieli");
        for step in ["robi~1", "sprawdza~1", "robi~2", "sprawdza~2", "dzieli"] {
            assert!(s.working().contains(&step), "{reboot}: {step} is not among {:?}", s.working());
            again(&mut s);
            s.report(step, "ok");
        }
        assert_eq!((s.run.state, s.joined.len(), s.run.tasks().count()), (RunState::Done, 2, 2), "{reboot}");
    }
}

#[test]
fn at_the_hour_the_sleeping_leader_does_not_hold_the_end() {
    let mut s = Sim::until(led(), Some(60 * MIN));
    hand(&mut s, vec![task("A", &["a"], &[]), task("B", &["b"], &[1])]);
    s.wait(61 * MIN);
    s.report("robi~1", "ok");
    s.wait(5 * MIN);
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Minęła godzina końca."));
    assert!(!s.opened.contains(&"robi~2".to_string()));
}
