use front_check::discover::discover_fronts;
use std::path::PathBuf;
use std::process::ExitCode;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help") {
        print_help();
        return ExitCode::SUCCESS;
    }

    match args[0].as_str() {
        "discover" => {
            let dir = args.get(1).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
            match discover_fronts(&dir) {
                Ok(fronts) => {
                    println!("{}", serde_json::to_string_pretty(&fronts).unwrap_or_default());
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("front-check discover failed: {e}");
                    ExitCode::from(2)
                }
            }
        }
        other => {
            eprintln!("Unknown command `{other}`. Run `front-check --help`.");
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
         \x20 front-check map <dir> [options]\n\
         \x20 front-check check <dir> [options]"
    );
}
