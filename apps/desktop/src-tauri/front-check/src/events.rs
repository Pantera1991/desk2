//! Live event batcher (Item 10): streams `FrontEvent::States`, `FrontEvent::Views`,
//! and `FrontEvent::Problems` in batches roughly every ~200ms while mapping or checking,
//! so Desk's wall fills continuously instead of waiting until the end of a run.

use crate::types::{FrontEvent, FrontProblem, FrontRun, FrontState, FrontView};
use std::time::{Duration, Instant};

pub const DEFAULT_BATCH_INTERVAL: Duration = Duration::from_millis(200);

pub struct EventBatcher<'a> {
    run_id: String,
    interval: Duration,
    last_flush: Instant,
    states: Vec<FrontState>,
    views: Vec<FrontView>,
    problems: Vec<FrontProblem>,
    on_event: Option<&'a mut dyn FnMut(FrontEvent)>,
}

impl<'a> EventBatcher<'a> {
    pub fn new(
        run_id: String,
        interval: Duration,
        on_event: Option<&'a mut dyn FnMut(FrontEvent)>,
    ) -> Self {
        Self {
            run_id,
            interval,
            last_flush: Instant::now(),
            states: Vec::new(),
            views: Vec::new(),
            problems: Vec::new(),
            on_event,
        }
    }

    pub fn push_state(&mut self, state: FrontState) {
        self.states.push(state);
        self.maybe_flush();
    }

    pub fn push_view(&mut self, view: FrontView) {
        self.views.push(view);
        self.maybe_flush();
    }

    pub fn push_problems(&mut self, problems: impl IntoIterator<Item = FrontProblem>) {
        for p in problems {
            if let Some(slot) = self.problems.iter_mut().find(|x| x.id == p.id) {
                *slot = p;
            } else {
                self.problems.push(p);
            }
        }
        self.maybe_flush();
    }

    pub fn emit_run(&mut self, run: FrontRun) {
        self.flush();
        if let Some(cb) = self.on_event.as_deref_mut() {
            cb(FrontEvent::Run { run });
        }
    }

    pub fn emit_gone(&mut self, states: Vec<String>, views: Vec<String>, problems: Vec<String>) {
        self.flush();
        if let Some(cb) = self.on_event.as_deref_mut() {
            cb(FrontEvent::Gone {
                run: self.run_id.clone(),
                states,
                views,
                problems,
            });
        }
    }

    pub fn maybe_flush(&mut self) {
        if self.last_flush.elapsed() >= self.interval {
            self.flush();
        }
    }

    pub fn flush(&mut self) {
        self.last_flush = Instant::now();
        let Some(cb) = self.on_event.as_deref_mut() else {
            self.states.clear();
            self.views.clear();
            self.problems.clear();
            return;
        };
        if !self.states.is_empty() {
            let states = std::mem::take(&mut self.states);
            cb(FrontEvent::States {
                run: self.run_id.clone(),
                states,
            });
        }
        if !self.views.is_empty() {
            let views = std::mem::take(&mut self.views);
            cb(FrontEvent::Views {
                run: self.run_id.clone(),
                views,
            });
        }
        if !self.problems.is_empty() {
            let problems = std::mem::take(&mut self.problems);
            cb(FrontEvent::Problems {
                run: self.run_id.clone(),
                problems,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{FrontDataMode, FrontSize, FrontViewStatus};

    #[test]
    fn batcher_flushes_periodically_and_preserves_order() {
        let received = std::cell::RefCell::new(Vec::<FrontEvent>::new());
        {
            let mut cb = |ev: FrontEvent| received.borrow_mut().push(ev);
            let mut batcher = EventBatcher::new(
                "r1".into(),
                Duration::from_millis(15),
                Some(&mut cb),
            );
            batcher.push_view(FrontView {
                id: "v1".into(),
                state: "s1".into(),
                size: FrontSize::Desktop,
                theme: "light".into(),
                language: "en".into(),
                data: FrontDataMode::Normal,
                status: FrontViewStatus::Ok,
                changed: false,
                shot: None,
                before: None,
            });
            // Not flushed yet within 15ms.
            assert!(received.borrow().is_empty());
            std::thread::sleep(Duration::from_millis(20));
            batcher.push_view(FrontView {
                id: "v2".into(),
                state: "s2".into(),
                size: FrontSize::Desktop,
                theme: "light".into(),
                language: "en".into(),
                data: FrontDataMode::Normal,
                status: FrontViewStatus::Ok,
                changed: false,
                shot: None,
                before: None,
            });
            assert_eq!(received.borrow().len(), 1);
            if let FrontEvent::Views { views, .. } = &received.borrow()[0] {
                assert_eq!(views.len(), 2);
            } else {
                panic!("expected Views event");
            }
            batcher.flush();
        }
        assert_eq!(received.borrow().len(), 1);
    }
}
