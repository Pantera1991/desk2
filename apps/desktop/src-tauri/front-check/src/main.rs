use front_check::discover::discover_fronts;
use front_check::map::{MapOptions, map_project};
use front_check::resources::CancelToken;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help") {
        print_help();
        return ExitCode::SUCCESS;
    }

    let cancel = CancelToken::new();
    let cancel_sig = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            cancel_sig.cancel();
        }
    });

    match args[0].as_str() {
        "discover" => {
            let dir = args
                .get(1)
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            match discover_fronts(&dir) {
                Ok(fronts) => {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&fronts).unwrap_or_default()
                    );
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("front-check discover failed: {e}");
                    ExitCode::from(2)
                }
            }
        }
        "map" => run_map_cmd(&args[1..], cancel).await,
        other => {
            eprintln!("Unknown command `{other}`. Run `front-check --help`.");
            ExitCode::from(2)
        }
    }
}

async fn run_map_cmd(args: &[String], cancel: CancelToken) -> ExitCode {
    let mut dir = PathBuf::from(".");
    let mut out_path: Option<PathBuf> = None;
    let mut opts = MapOptions {
        cancel,
        ..MapOptions::default()
    };

    let mut i = 0;
    let mut got_dir = false;
    while i < args.len() {
        match args[i].as_str() {
            "--dir" | "--front" if i + 1 < args.len() => {
                opts.front_dir = Some(args[i + 1].clone());
                i += 2;
            }
            "--out" if i + 1 < args.len() => {
                out_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--max-states" if i + 1 < args.len() => {
                if let Ok(n) = args[i + 1].parse() {
                    opts.max_states = n;
                }
                i += 2;
            }
            "--max-depth" if i + 1 < args.len() => {
                if let Ok(n) = args[i + 1].parse() {
                    opts.max_depth = n;
                }
                i += 2;
            }
            "--timeout" if i + 1 < args.len() => {
                if let Ok(s) = args[i + 1].parse::<u64>() {
                    opts.timeout = Duration::from_secs(s);
                }
                i += 2;
            }
            "--probe" if i + 1 < args.len() => {
                opts.probe.bundle_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            arg if !arg.starts_with('-') && !got_dir => {
                dir = PathBuf::from(arg);
                got_dir = true;
                i += 1;
            }
            other => {
                eprintln!("Unknown option: {other}");
                return ExitCode::from(2);
            }
        }
    }

    match map_project(&dir, opts, None).await {
        Ok(outcome) => {
            let map_file = out_path.unwrap_or_else(|| dir.join(".front-check/map.json"));
            if let Some(parent) = map_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string_pretty(&outcome.map) {
                if let Err(e) = std::fs::write(&map_file, json) {
                    eprintln!("Warning: failed to write {}: {e}", map_file.display());
                }
            }
            let t = &outcome.map.timing_ms;
            println!(
                "Mapped {} ({}) -> {} states, {} problems, {} skipped in {} ms (discover {}ms, copy {}ms, server {}ms, chrome {}ms, crawl {}ms, cov {}ms [cdp={}ms sm={}ms], snap {}ms, probe {}ms)",
                outcome.map.project.label,
                if outcome.map.project.dir.is_empty() { "." } else { &outcome.map.project.dir },
                outcome.map.states.len(),
                outcome.problems.len(),
                outcome.map.skipped.len(),
                t.total_ms,
                t.discover_ms,
                t.copy_ms,
                t.server_start_ms,
                t.browser_start_ms,
                t.crawl_ms,
                t.coverage_ms,
                outcome.coverage_bench.cdp_coverage_ms,
                outcome.coverage_bench.sourcemap_ms,
                t.snapshot_ms,
                t.probe_ms,
            );
            println!("Map saved to {}", map_file.display());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("front-check map failed: {e}");
            ExitCode::from(2)
        }
    }
}

fn print_help() {
    println!(
        "front-check — automatic frontend state mapper and incremental checker\n\
         \n\
         Usage:\n\
         \x20 front-check discover <dir>\n\
         \x20 front-check map <dir> [--front <subdir>] [--out <map.json>] [--max-states N] [--max-depth N] [--timeout S] [--probe <js>]\n\
         \x20 front-check check <dir> [options]"
    );
}
