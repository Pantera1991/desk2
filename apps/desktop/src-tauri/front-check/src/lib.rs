//! `front-check`: standalone Rust engine for discovering, isolating, mapping,
//! and incrementally checking web frontends.

pub mod cdp;
pub mod check;
pub mod chrome;
pub mod coverage;
pub mod discover;
pub mod fuzz;
pub mod launch;
pub mod map;
pub mod probe;
pub mod resources;
pub mod sandbox;
pub mod scripts;
pub mod snapshot;
pub mod types;
pub mod variants;

pub use check::{CheckOptions, CheckOutcome, WarmSession, check_project, select_affected_states};
pub use discover::discover_fronts;
pub use fuzz::{FuzzConfig, FuzzFailure, FuzzReport, FuzzRng, plan_fuzz_stub, shrink_steps};
pub use map::{MapOptions, MapOutcome, map_project};
pub use types::*;
pub use variants::{VariantPreset, build_variants};
