//! Prepared placeholder for the seeded UI fuzzer (future stage).
//!
//! Design reference: deterministic seeded exploration + delta-debugging step minimization
//! (similar to `bark/docs/fuzzing.md`):
//! - Runs for a bounded duration with a fixed `seed`
//! - Randomly clicks visible controls and types weird edge-case text from `WEIRD_INPUTS`
//! - Whenever an invariant breaks (JS exception, 500 error, layout crash), shrinks the
//!   recorded `FrontStep` trace down to the minimal reproducing sequence using `shrink_steps`.

use crate::types::FrontStep;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Deterministic edge-case text corpus for future fuzzing runs.
pub const WEIRD_INPUTS: &[&str] = &[
    "",
    "   ",
    "0",
    "-999999999",
    "99999999999999999999",
    "BardzoDługieSłowoBezSpacjiKtóreMożeRozwalićUkładKartyLubTabeliNaTelefonie1234567890",
    "<script>alert(1)</script>",
    "'; DROP TABLE items; --",
    "Zażółć gęślą jaźń 🚀🔥🧪",
    "\u{202E}rtl-override-text",
    "line1\nline2\nline3",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzConfig {
    pub seed: u64,
    pub duration_secs: u64,
    pub max_steps: usize,
    pub shrink: bool,
}

impl Default for FuzzConfig {
    fn default() -> Self {
        Self {
            seed: 0x5EED_CAFE_1234,
            duration_secs: 60,
            max_steps: 200,
            shrink: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzFailure {
    pub seed: u64,
    pub reason: String,
    pub original_steps: Vec<FrontStep>,
    pub minimal_steps: Vec<FrontStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzReport {
    pub seed: u64,
    pub executed_steps: usize,
    pub elapsed_ms: u64,
    pub failures: Vec<FuzzFailure>,
    pub implemented: bool,
    pub note: String,
}

/// Deterministic SplitMix64 PRNG so every fuzz run is 100% reproducible from its `seed`.
#[derive(Debug, Clone)]
pub struct FuzzRng {
    state: u64,
}

impl FuzzRng {
    pub fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn pick_index(&mut self, len: usize) -> usize {
        if len == 0 {
            0
        } else {
            (self.next_u64() as usize) % len
        }
    }

    pub fn pick_weird_input(&mut self) -> &'static str {
        WEIRD_INPUTS[self.pick_index(WEIRD_INPUTS.len())]
    }
}

/// Delta-debugging step reducer: given a failing step sequence (where index 0 is the
/// initial `Open` step), greedily removes subsets of intermediate steps while preserving
/// the failure predicate `reproduces`, yielding a minimal counterexample.
pub fn shrink_steps<F>(steps: &[FrontStep], mut reproduces: F) -> Vec<FrontStep>
where
    F: FnMut(&[FrontStep]) -> bool,
{
    if steps.len() <= 2 {
        return steps.to_vec();
    }
    let mut best = steps.to_vec();
    // Phase 1: Coarse chunk removal (halving) keeping step 0 (`Open`).
    let mut chunk = (best.len() - 1) / 2;
    while chunk >= 1 {
        let mut i = 1;
        let mut shrunk = false;
        while i + chunk <= best.len() {
            let mut candidate = Vec::with_capacity(best.len() - chunk);
            candidate.extend_from_slice(&best[..i]);
            candidate.extend_from_slice(&best[i + chunk..]);
            if reproduces(&candidate) {
                best = candidate;
                shrunk = true;
            } else {
                i += chunk;
            }
        }
        if !shrunk {
            chunk /= 2;
        }
    }
    best
}

/// Placeholder entry point for future seeded browser fuzzing.
pub fn plan_fuzz_stub(config: &FuzzConfig) -> FuzzReport {
    let mut rng = FuzzRng::new(config.seed);
    let sample = rng.pick_weird_input();
    FuzzReport {
        seed: config.seed,
        executed_steps: 0,
        elapsed_ms: 0,
        failures: Vec::new(),
        implemented: false,
        note: format!(
            "Fuzzer slot ready (seed={}, budget={}s, max_steps={}, shrink={}, sample_input={:?}). Execution loop deferred to next stage.",
            config.seed,
            Duration::from_secs(config.duration_secs).as_secs(),
            config.max_steps,
            config.shrink,
            sample,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::FrontStepAct;

    fn step(label: &str) -> FrontStep {
        FrontStep {
            act: FrontStepAct::Click,
            target: label.into(),
            value: None,
        }
    }

    #[test]
    fn rng_is_deterministic_for_same_seed() {
        let mut a = FuzzRng::new(42);
        let mut b = FuzzRng::new(42);
        for _ in 0..16 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
    }

    #[test]
    fn shrink_steps_reduces_trace_to_minimal_reproducer() {
        let trace = vec![
            FrontStep { act: FrontStepAct::Open, target: "/".into(), value: None },
            step("noise-1"),
            step("open-cart"),
            step("noise-2"),
            step("noise-3"),
            step("pay-crash"),
            step("noise-4"),
        ];
        // Bug triggers iff trace contains both "open-cart" and "pay-crash" in order.
        let minimal = shrink_steps(&trace, |seq| {
            let p1 = seq.iter().position(|s| s.target == "open-cart");
            let p2 = seq.iter().position(|s| s.target == "pay-crash");
            matches!((p1, p2), (Some(a), Some(b)) if a < b)
        });
        let names: Vec<&str> = minimal.iter().map(|s| s.target.as_str()).collect();
        assert_eq!(names, vec!["/", "open-cart", "pay-crash"]);
    }
}
