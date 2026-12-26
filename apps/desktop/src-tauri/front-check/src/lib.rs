//! `front-check`: standalone Rust engine for discovering, isolating, mapping,
//! and incrementally checking web frontends.

pub mod cdp;
pub mod chrome;
pub mod discover;
pub mod launch;
pub mod resources;
pub mod types;

pub use discover::discover_fronts;
pub use types::*;
