//! Rebuilds `assets/front-check.js` from `../../../../packages/front-check/build.mjs`
//! automatically when the `packages/front-check` workspace package is present in the repo;
//! otherwise compiles cleanly using the vendored `assets/front-check.js` bundle.

use std::path::PathBuf;
use std::process::Command;

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let pkg_dir = manifest_dir.join("../../../../packages/front-check");
    let build_mjs = pkg_dir.join("build.mjs");
    let vendored = manifest_dir.join("assets/front-check.js");

    println!("cargo:rerun-if-changed=assets/front-check.js");
    if build_mjs.is_file() {
        println!("cargo:rerun-if-changed={}", build_mjs.display());
        println!("cargo:rerun-if-changed={}", pkg_dir.join("src").display());
        if let Ok(status) = Command::new("node")
            .arg(&build_mjs)
            .current_dir(&pkg_dir)
            .status()
            && status.success()
        {
            let built = pkg_dir.join("dist/front-check.js");
            if built.is_file() {
                let _ = std::fs::copy(&built, &vendored);
            }
        }
    }
}
