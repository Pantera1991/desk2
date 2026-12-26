//! `front-check`: standalone Rust engine for discovering, isolating, mapping,
//! and incrementally checking web frontends.

pub mod cdp;
pub mod check;
pub mod chrome;
pub mod coverage;
pub mod discover;
pub mod launch;
pub mod map;
pub mod probe;
pub mod resources;
pub mod scripts;
pub mod snapshot;
pub mod types;

pub use check::{CheckOptions, CheckOutcome, WarmSession, check_project, select_affected_states};
pub use discover::discover_fronts;
pub use map::{MapOptions, MapOutcome, map_project};
pub use types::*;
