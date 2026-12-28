//! `front-check`: standalone Rust engine for discovering, isolating, mapping,
//! and incrementally checking web frontends.

pub mod background;
pub mod cdp;
pub mod check;
pub mod chrome;
pub mod config;
pub mod coverage;
pub mod discover;
pub mod events;
pub mod fuzz;
pub mod launch;
pub mod map;
pub mod outside;
pub mod probe;
pub mod resources;
pub mod sandbox;
pub mod scripts;
pub mod snapshot;
pub mod sync;
pub mod types;
pub mod variants;

pub use check::{CheckOptions, CheckOutcome, WarmSession, check_project, select_affected_states};
pub use config::FrontConfig;
pub use discover::discover_fronts;
pub use fuzz::{FuzzConfig, FuzzFailure, FuzzReport, FuzzRng, plan_fuzz_stub, shrink_steps};
pub use map::{MapOptions, MapOutcome, map_project};
pub use outside::{from_dead_click, from_error, from_request};
pub use resources::{ProcessObserver, set_process_observer, set_temp_base_override};
pub use sandbox::{SandboxKind, SandboxStatus, detect_sandbox_status};
pub use sync::{SyncDiff, sync_and_diff_copy};
pub use types::*;
pub use variants::{VariantPreset, build_variants};
