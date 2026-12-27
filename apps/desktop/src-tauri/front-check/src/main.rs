use front_check::check::{CheckOptions, WarmSession};
use front_check::discover::discover_fronts;
use front_check::fuzz::{FuzzConfig, plan_fuzz_stub};
use front_check::map::{MapOptions, map_project};
use front_check::resources::CancelToken;
use front_check::types::{FrontMap, FrontPhase, load_snapshot};
use front_check::variants::{VariantPreset, build_variants};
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
        "check" => run_check_cmd(&args[1..], cancel).await,
        "snapshot" => {
            let map_file = args
                .get(1)
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(".front-check/map.json"));
            match load_snapshot(&map_file) {
                Ok(snap) => {
                    println!("{}", serde_json::to_string_pretty(&snap).unwrap_or_default());
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("front-check snapshot failed: {e}");
                    ExitCode::from(2)
                }
            }
        }
        "fuzz" => run_fuzz_cmd(&args[1..]),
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
            "--config" if i + 1 < args.len() => {
                opts.config_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--out" if i + 1 < args.len() => {
                out_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--shots" if i + 1 < args.len() => {
                opts.save_screenshots_dir = Some(PathBuf::from(&args[i + 1]));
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
            "--pages" if i + 1 < args.len() => {
                if let Ok(n) = args[i + 1].parse() {
                    opts.concurrency = Some(n);
                }
                i += 2;
            }
            "--resume" if i + 1 < args.len() => {
                let p = PathBuf::from(&args[i + 1]);
                match FrontMap::load(&p) {
                    Ok(prev) => {
                        opts.resume_from = Some(prev);
                        opts.checkpoint_path = Some(p);
                    }
                    Err(e) => {
                        eprintln!("Cannot resume from {}: {e}", p.display());
                        return ExitCode::from(2);
                    }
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

    if opts.checkpoint_path.is_none()
        && let Some(ref o) = out_path
    {
        opts.checkpoint_path = Some(o.clone());
    }

    match map_project(&dir, opts, None).await {
        Ok(outcome) => {
            let map_file = out_path.unwrap_or_else(|| dir.join(".front-check/map.json"));
            if let Some(parent) = map_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string_pretty(&outcome.map)
                && let Err(e) = std::fs::write(&map_file, json)
            {
                eprintln!("Warning: failed to write {}: {e}", map_file.display());
            }
            let t = &outcome.map.timing_ms;
            println!(
                "Mapped {} ({}) -> {} states, {} problems, {} review, {} skipped in {} ms (discover {}ms, copy {}ms, server {}ms, chrome {}ms, crawl {}ms, cov {}ms [cdp={}ms sm={}ms], snap {}ms, probe {}ms)",
                outcome.map.project.label,
                if outcome.map.project.dir.is_empty() { "." } else { &outcome.map.project.dir },
                outcome.map.states.len(),
                outcome.problems.len(),
                outcome.review_count,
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
            if outcome.run.phase == FrontPhase::Failed {
                ExitCode::from(2)
            } else {
                ExitCode::SUCCESS
            }
        }
        Err(e) => {
            eprintln!("front-check map failed: {e}");
            ExitCode::from(2)
        }
    }
}

async fn run_check_cmd(args: &[String], cancel: CancelToken) -> ExitCode {
    let mut dir = PathBuf::from(".");
    let mut map_path: Option<PathBuf> = None;
    let mut repeat: usize = 1;
    let mut variant_preset = VariantPreset::Single;
    let mut opts = CheckOptions {
        cancel,
        ..CheckOptions::default()
    };

    let mut i = 0;
    let mut got_dir = false;
    while i < args.len() {
        match args[i].as_str() {
            "--map" if i + 1 < args.len() => {
                map_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--config" if i + 1 < args.len() => {
                opts.config_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--changed" if i + 1 < args.len() => {
                opts.changed_files.extend(
                    args[i + 1]
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()),
                );
                i += 2;
            }
            "--all" => {
                opts.all_states = true;
                i += 1;
            }
            "--force-shots" => {
                opts.force_screenshots = true;
                i += 1;
            }
            "--probe-unchanged" => {
                opts.probe_unchanged = true;
                i += 1;
            }
            "--update-baseline" => {
                opts.update_baseline = true;
                i += 1;
            }
            "--variants" if i + 1 < args.len() => {
                match VariantPreset::parse(&args[i + 1]) {
                    Ok(p) => variant_preset = p,
                    Err(e) => {
                        eprintln!("{e}");
                        return ExitCode::from(2);
                    }
                }
                i += 2;
            }
            "--repeat" if i + 1 < args.len() => {
                if let Ok(n) = args[i + 1].parse::<usize>() {
                    repeat = n.max(1);
                }
                i += 2;
            }
            "--pages" if i + 1 < args.len() => {
                if let Ok(n) = args[i + 1].parse::<usize>() {
                    opts.concurrency = Some(n);
                }
                i += 2;
            }
            "--probe" if i + 1 < args.len() => {
                opts.probe.bundle_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--shots" if i + 1 < args.len() => {
                opts.save_screenshots_dir = Some(PathBuf::from(&args[i + 1]));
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

    let map_file = map_path.unwrap_or_else(|| dir.join(".front-check/map.json"));
    let text = match std::fs::read_to_string(&map_file) {
        Ok(t) => t,
        Err(e) => {
            eprintln!(
                "Cannot read map {}: {e} (run `front-check map` first)",
                map_file.display()
            );
            return ExitCode::from(2);
        }
    };
    let mut map: FrontMap = match serde_json::from_str(&text) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("Invalid map JSON in {}: {e}", map_file.display());
            return ExitCode::from(2);
        }
    };
    opts.variants = build_variants(&map.project, variant_preset);

    let mut session = match WarmSession::start(
        map.project.clone(),
        opts.config_path.as_deref(),
        opts.server_timeout,
        opts.concurrency,
    )
    .await
    {
        Ok(s) => s,
        Err(e) => {
            eprintln!("front-check warm session failed to start: {e}");
            return ExitCode::from(2);
        }
    };

    println!(
        "Warm session ready (copy {}ms, server {}ms, chrome {}ms, {} page(s), sandbox: {:?})",
        session.copy_ms,
        session.server_start_ms,
        session.browser_start_ms,
        session.pages.len(),
        session.server.sandbox.kind,
    );

    let mut last_changed = 0usize;
    let mut last_problems = 0usize;
    let mut last_failed = false;
    for pass in 1..=repeat {
        match session.check(&mut map, &opts, None).await {
            Ok(outcome) => {
                let t = &outcome.timing;
                last_changed = t.views_changed;
                last_problems = outcome.run.problems;
                last_failed = outcome.run.phase == FrontPhase::Failed;
                println!(
                    "Pass {pass}/{repeat}: phase={:?} reason={:?} checked {}/{} states ({} views), {} changed, {} shots, {} open problems, {} review in {} ms (impact {}ms, replay {}ms, snap {}ms, shot {}ms, probe {}ms)",
                    outcome.run.phase,
                    outcome.run.reason,
                    t.states_selected,
                    t.states_total,
                    t.views_checked,
                    t.views_changed,
                    t.screenshots_taken,
                    outcome.run.problems,
                    outcome.review_count,
                    t.total_ms,
                    t.impact_ms,
                    t.replay_ms,
                    t.snapshot_ms,
                    t.screenshot_ms,
                    t.probe_ms,
                );
                for v in outcome.views.iter().filter(|v| v.changed) {
                    println!("  [changed] {} (state={})", v.id, v.state);
                }
                for p in &outcome.problems {
                    println!(
                        "  [{:?}/{:?}] {} — {} view(s)",
                        p.status,
                        p.kind,
                        p.title.en,
                        p.places.len()
                    );
                }
            }
            Err(e) => {
                eprintln!("front-check pass {pass} failed: {e}");
                session.close().await;
                return ExitCode::from(2);
            }
        }
    }

    if let Ok(json) = serde_json::to_string_pretty(&map) {
        let _ = std::fs::write(&map_file, json);
    }

    session.close().await;
    if last_failed {
        ExitCode::from(2)
    } else if last_changed > 0 || last_problems > 0 {
        ExitCode::from(1)
    } else {
        ExitCode::SUCCESS
    }
}

fn run_fuzz_cmd(args: &[String]) -> ExitCode {
    let mut cfg = FuzzConfig::default();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--seed" if i + 1 < args.len() => {
                if let Ok(s) = args[i + 1].parse() {
                    cfg.seed = s;
                }
                i += 2;
            }
            "--duration" if i + 1 < args.len() => {
                if let Ok(s) = args[i + 1].parse() {
                    cfg.duration_secs = s;
                }
                i += 2;
            }
            _ => i += 1,
        }
    }
    let report = plan_fuzz_stub(&cfg);
    println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
    ExitCode::SUCCESS
}

fn print_help() {
    println!(
        "front-check — automatic frontend state mapper and incremental checker\n\
         \n\
         Usage:\n\
         \x20 front-check discover <dir>\n\
         \x20 front-check map <dir> [--front <subdir>] [--config <file>] [--out <map.json>] [--resume <map.json>] [--pages N] [--shots <dir>] [--max-states N] [--max-depth N] [--timeout S] [--probe <js>]\n\
         \x20 front-check check <dir> [--map <map.json>] [--config <file>] [--changed f1,f2] [--all] [--variants single|usual|full|data] [--repeat N] [--pages N] [--force-shots] [--update-baseline] [--probe <js>] [--shots <dir>]\n\
         \x20 front-check snapshot <map.json>\n\
         \x20 front-check fuzz <dir> [--seed N] [--duration S]"
    );
}
