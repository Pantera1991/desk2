//! The same case in several versions: made side by side by different agents, one chosen.
use super::swarm::swarm;
use super::tests::{MIN, Sim, with};
use super::*;
use serde_json::{Value, json};

/// Three versions of every case, and one session that chooses.
pub(super) fn tries() -> Value {
    let mut v = swarm();
    v["roles"][1]["versions"] = json!(3);
    v["roles"][1]["relay"] = json!([{"agent": "claude"}, {"agent": "gemini"}]);
    v["roles"][2] = json!({"id": "wybiera", "name": "Wybiera", "agent": "claude", "task": "Wybierz.", "pick": true});
    v["links"][1]["to"] = json!("wybiera");
    v["links"][2]["from"] = json!("wybiera");
    v
}

/// The versions are checked before the choice.
pub(super) fn checked_tries() -> Value {
    let mut v = tries();
    v["roles"].as_array_mut().unwrap().push(json!({"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź."}));
    v["links"][1]["to"] = json!("sprawdza");
    let links = v["links"].as_array_mut().unwrap();
    links.push(json!({"from": "sprawdza", "to": "robi", "on": "nie-przeszlo"}));
    links.push(json!({"from": "sprawdza", "to": "wybiera"}));
    v
}

fn choose(s: &mut Sim, result: &str, pick: u8) {
    s.give("wybiera", Report { result: result.into(), summary: "Ta jest najprostsza.".into(), pick: Some(pick), ..Report::default() });
}

fn made(def: Value) -> Sim {
    let mut s = Sim::new(def);
    s.found("dzieli", &["A"]);
    for no in 1..=3 {
        s.report(&format!("robi~{no}"), "ok");
    }
    s
}

fn states(s: &Sim) -> Vec<VersionState> {
    s.run.jobs.iter().filter_map(|j| Some(j.version.as_ref()?.state)).collect()
}

fn asks() -> Report {
    Report { question: Some(Ask { text: "Netto?".into(), options: vec![] }), ..Report::default() }
}

#[test]
fn three_agents_make_a_version_each_and_one_goes_on() {
    let mut s = Sim::new(tries());
    s.found("dzieli", &["A"]);
    assert_eq!(s.working(), ["robi~1", "robi~2", "robi~3"]);
    let seats: Vec<usize> = (1..=3).map(|n| s.run.roles[&format!("robi~{n}")].seat).collect();
    assert_eq!(seats, [0, 1, 2], "each on another account");
    let told = s.last("robi~2");
    assert!(told.contains("## Wersja 2 z 3") && told.contains("szczegóły: A"), "{told}");
    s.report("robi~1", "ok");
    s.report("robi~2", "ok");
    assert_eq!(s.working(), ["robi~3"], "the choice waits for all of them");
    s.report("robi~3", "ok");
    assert_eq!((s.working(), s.joined.len()), (vec!["wybiera"], 0));
    let told = s.last("wybiera");
    for no in 1..=3 {
        assert!(told.contains(&format!("`git diff wf/wspolna...wf/robi--{no}`")), "{told}");
    }
    assert!(told.contains("- pick:"), "{told}");
    choose(&mut s, "ok", 2);
    assert_eq!((s.run.state, s.joined.as_slice(), s.tested), (RunState::Done, ["robi--2".to_string()].as_slice(), 1));
    assert_eq!(states(&s), [VersionState::Lost, VersionState::Chosen, VersionState::Lost]);
    let mut gone = s.gone.clone();
    gone.sort();
    assert_eq!(gone, ["folder robi--1", "folder robi--3", "robi--2"], "the others keep their branches");
    assert!(s.run.bus.iter().any(|m| m.text.contains("wybiera wersję 2") && m.text.contains("wf/robi--1") && m.text.contains("wf/robi--3")));
    assert!(s.run.items[0].state == ItemState::Done && s.run.items[0].commit.is_some());
}

#[test]
fn a_choice_without_a_valid_number_is_sent_back() {
    let mut s = made(tries());
    for pick in [None, Some(0), Some(4)] {
        let report = Report { result: "ok".into(), summary: "x".into(), pick, ..Report::default() };
        let why = s.ev(Event::Reported { role: "wybiera".into(), report }).unwrap_err();
        assert!(why.contains("1, 2, 3"), "{why}");
    }
    assert_eq!(states(&s), [VersionState::Ready; 3]);
    choose(&mut s, "ok", 1);
    assert_eq!(s.run.state, RunState::Done);
}

#[test]
fn the_chosen_one_may_go_back_for_a_repair() {
    let mut s = made(tries());
    choose(&mut s, "nie-przeszlo", 3);
    assert_eq!(s.working(), ["robi~3"], "to the one who made it");
    assert!(s.last("robi~3").contains("Ta jest najprostsza."), "{}", s.last("robi~3"));
    s.report("robi~3", "ok");
    assert_eq!(s.working(), ["wybiera~3"], "now it is a part like any other");
    s.report("wybiera~3", "ok");
    assert_eq!((s.run.state, s.joined.as_slice()), (RunState::Done, ["robi--3".to_string()].as_slice()));
}

#[test]
fn every_version_is_checked_before_the_choice() {
    let mut s = Sim::new(checked_tries());
    s.found("dzieli", &["A"]);
    s.report("robi~1", "ok");
    s.report("sprawdza~1", "nie-przeszlo");
    for no in [2, 3, 1] {
        s.report(&format!("robi~{no}"), "ok");
        assert!(!s.working().contains(&"wybiera"));
        s.report(&format!("sprawdza~{no}"), "ok");
    }
    assert_eq!(s.working(), ["wybiera"]);
    choose(&mut s, "ok", 1);
    assert_eq!((s.run.state, s.joined.as_slice()), (RunState::Done, ["robi--1".to_string()].as_slice()));
}

#[test]
fn a_version_that_stands_does_not_hold_the_choice() {
    let mut s = Sim::new(with(tries(), "stuck", json!("odloz")));
    s.found("dzieli", &["A"]);
    s.give("robi~1", asks());
    s.report("robi~2", "ok");
    s.report("robi~3", "ok");
    assert_eq!(s.working(), ["wybiera"]);
    assert!(s.run.questions.iter().all(|q| q.answer.is_some()), "nobody waits for that answer any more");
    choose(&mut s, "ok", 2);
    assert_eq!((s.run.state, s.joined.len()), (RunState::Done, 1));
    // Where the owner is to be asked, it does.
    let mut s = Sim::new(with(tries(), "stuck", json!("zapytaj")));
    s.found("dzieli", &["A"]);
    s.give("robi~1", asks());
    s.report("robi~2", "ok");
    s.report("robi~3", "ok");
    assert_eq!((s.working().len(), s.run.state), (0, RunState::Waiting));
    s.ev(Event::Answer { question: s.run.questions[0].id, text: "Brutto".into() }).unwrap();
    s.settle();
    s.report("robi~1", "ok");
    assert_eq!(s.working(), ["wybiera"]);
}

#[test]
fn the_hour_of_the_end_leaves_every_version_on_its_branch() {
    let mut s = Sim::until(tries(), Some(60 * MIN));
    s.found("dzieli", &["A"]);
    s.report("robi~1", "ok");
    s.wait(75 * MIN);
    assert_eq!((s.run.state, s.joined.len()), (RunState::Done, 0), "nobody has chosen");
    assert!(!s.gone.contains(&"robi--1".to_string()), "{:?}", s.gone);
}

/// Tasks from a list, two at once: each has a choice of its own, and what waits for the
/// first one waits for the chosen version.
#[test]
fn a_later_task_starts_from_the_chosen_version() {
    let tasks = json!([{"title": "A", "files": ["a"]}, {"title": "B", "files": ["a"]}]);
    let mut v = with(tries(), "tasks", tasks);
    v["roles"].as_array_mut().unwrap().remove(0);
    v["links"].as_array_mut().unwrap().remove(0);
    let mut s = Sim::new(v);
    assert_eq!(s.working().len(), 3);
    for no in 1..=3 {
        s.report(&format!("robi~{no}"), "ok");
    }
    choose(&mut s, "ok", 1);
    assert_eq!((s.joined.len(), s.working().len()), (1, 3), "{:?}", s.working());
    for no in 4..=6 {
        s.report(&format!("robi~{no}"), "ok");
    }
    choose(&mut s, "ok", 3);
    assert_eq!((s.run.state, s.joined.len()), (RunState::Done, 2));
}

#[test]
fn the_way_to_the_choice_stays_while_versions_are_made() {
    let mut s = Sim::new(tries());
    s.found("dzieli", &["A"]);
    let mut def = s.run.def.clone();
    def.links.retain(|l| l.to != "wybiera");
    let why = s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap_err();
    assert!(why.contains("kilka wersji"), "{why}");
}

#[test]
fn a_restart_keeps_the_versions() {
    for reboot in [false, true] {
        let mut s = Sim::new(tries());
        s.run.boot = "start".into();
        s.found("dzieli", &["A"]);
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
        for no in 1..=3 {
            again(&mut s);
            s.report(&format!("robi~{no}"), "ok");
        }
        again(&mut s);
        choose(&mut s, "ok", 2);
        assert_eq!((s.run.state, s.joined.as_slice()), (RunState::Done, ["robi--2".to_string()].as_slice()), "{reboot}");
    }
}
