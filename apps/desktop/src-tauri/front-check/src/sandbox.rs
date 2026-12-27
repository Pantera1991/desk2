//! OS-level sandboxing for child dev servers (macOS `sandbox-exec`, Linux `bwrap`)
//! plus the shared helper for temporary folders.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SandboxKind {
    MacosSandboxExec,
    LinuxBwrap,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxStatus {
    pub kind: SandboxKind,
    pub detail: String,
}

/// Probe which OS process sandbox is available on this machine without spawning any process.
pub fn detect_sandbox_status() -> SandboxStatus {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sandbox-exec").is_file() {
            return SandboxStatus {
                kind: SandboxKind::MacosSandboxExec,
                detail: "macOS sandbox-exec (writes limited to copy/tmp, secrets denied, network limited to localhost)".into(),
            };
        }
    }

    #[cfg(target_os = "linux")]
    {
        if find_in_path("bwrap").is_some() {
            return SandboxStatus {
                kind: SandboxKind::LinuxBwrap,
                detail: "Linux bubblewrap (bwrap) read-only root, writable copy/tmp, masked user secrets".into(),
            };
        }
    }

    SandboxStatus {
        kind: SandboxKind::Unsupported,
        detail: "OS-level sandbox unavailable on this platform (no sandbox-exec or bwrap); running with isolated copy and sanitized env only".into(),
    }
}

/// Base directory for temporary copies, Chrome profiles, and sandbox profiles.
/// Uses Desk's explicit volume-matched override when set, otherwise `FRONT_CHECK_TMPDIR`,
/// otherwise the system temp directory.
pub fn temp_base_dir() -> PathBuf {
    if let Some(p) = crate::resources::temp_base_override() {
        let _ = fs::create_dir_all(&p);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o700));
        }
        return p;
    }
    if let Ok(explicit) = std::env::var("FRONT_CHECK_TMPDIR")
        && !explicit.trim().is_empty()
    {
        let p = PathBuf::from(explicit);
        let _ = fs::create_dir_all(&p);
        return p;
    }
    std::env::temp_dir()
}

pub fn create_temp_dir(prefix: &str) -> Result<tempfile::TempDir, String> {
    let base = temp_base_dir();
    tempfile::Builder::new()
        .prefix(prefix)
        .tempdir_in(&base)
        .map_err(|e| format!("Cannot create temp directory in {}: {e}", base.display()))
}

/// Parameters describing what a sandboxed dev server is allowed to access.
pub struct SandboxSpec<'a> {
    pub project_root: &'a Path,
    pub copy_root: &'a Path,
    pub env_dir: &'a Path,
    pub port: u16,
    /// Allow binding additional local loopback ports (needed by Next.js internal worker IPC).
    pub allow_loopback_ipc: bool,
}

/// Build the macOS SBPL (`sandbox-exec`) profile string:
/// - Writes allowed ONLY inside `copy_root`, `env_dir`, and `/dev/{null,zero,random,urandom,tty*}`.
/// - Reads explicitly DENIED for `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/.kube`,
///   `~/.docker`, `~/.npmrc`, `~/.netrc`, `~/Library/Keychains`, Desk app data, browser profiles,
///   and any real `.env*` files inside the original `project_root`. The copy and `env_dir` stay readable
///   even inside one of these folders.
/// - Outbound network DENIED except loopback on `port` (plus local unix sockets).
pub fn build_macos_sbpl(spec: &SandboxSpec<'_>) -> String {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/nonexistent"));
    build_macos_sbpl_for_home(spec, &home)
}

fn build_macos_sbpl_for_home(spec: &SandboxSpec<'_>, real_home: &Path) -> String {
    let copy_canon = spec
        .copy_root
        .canonicalize()
        .unwrap_or_else(|_| spec.copy_root.to_path_buf());
    let env_canon = spec
        .env_dir
        .canonicalize()
        .unwrap_or_else(|_| spec.env_dir.to_path_buf());
    let proj_canon = spec
        .project_root
        .canonicalize()
        .unwrap_or_else(|_| spec.project_root.to_path_buf());

    let home_canon = real_home
        .canonicalize()
        .unwrap_or_else(|_| real_home.to_path_buf());

    let mut deny_reads = Vec::new();
    for rel in [
        ".ssh",
        ".aws",
        ".config",
        ".gnupg",
        ".kube",
        ".docker",
        ".npmrc",
        ".netrc",
        "Library/Keychains",
        "Library/Application Support/Desk",
        "Library/Application Support/desk-dev",
        "Library/Application Support/com.desk2",
        "Library/Application Support/com.desk",
        "Library/Application Support/BrowserClaw",
        "Library/Application Support/BrowserOS",
        "Library/Application Support/Google/Chrome",
        "Library/Application Support/BraveSoftware",
    ] {
        let p = home_canon.join(rel);
        deny_reads.push(format!("  (subpath \"{}\")", escape_sbpl(&p.to_string_lossy())));
    }

    // Explicitly deny reading real secret `.env*` files in the original project directory.
    for env_file in collect_original_env_files(&proj_canon) {
        deny_reads.push(format!(
            "  (literal \"{}\")",
            escape_sbpl(&env_file.to_string_lossy())
        ));
    }

    // Desk keeps the copy in its own data folder, which is denied above. The last matching rule wins, so the copy
    // is opened again below. Node also asks for the kind of every folder on the way to it, not for its content.
    let parents: Vec<String> = copy_canon
        .ancestors()
        .skip(1)
        .chain(env_canon.ancestors().skip(1))
        .map(|p| format!("  (literal \"{}\")", escape_sbpl(&p.to_string_lossy())))
        .collect();

    let port = spec.port;
    let net_rules = if spec.allow_loopback_ipc {
        // Next.js dev spawns an internal render worker over an ephemeral 127.0.0.1 port.
        // We still deny all non-loopback network outbound, and allow only localhost loopback.
        format!(
            "(deny network-outbound)\n\
             (allow network-outbound (local unix-socket))\n\
             (allow network-outbound (remote ip \"localhost:*\"))\n\
             (deny network-bind)\n\
             (allow network-bind (local unix-socket))\n\
             (allow network-bind (local ip \"localhost:*\"))\n\
             (deny network-inbound)\n\
             (allow network-inbound (local ip \"localhost:*\"))\n"
        )
    } else {
        format!(
            "(deny network-outbound)\n\
             (allow network-outbound (local unix-socket))\n\
             (allow network-outbound (remote ip \"localhost:{port}\"))\n\
             (deny network-bind)\n\
             (allow network-bind (local unix-socket))\n\
             (allow network-bind (local ip \"localhost:{port}\"))\n\
             (deny network-inbound)\n\
             (allow network-inbound (local ip \"localhost:{port}\"))\n"
        )
    };

    format!(
        "(version 1)\n\
         (allow default)\n\
         (deny file-write*)\n\
         (allow file-write*\n\
           (subpath \"{copy}\")\n\
           (subpath \"{env}\")\n\
           (literal \"/dev/null\")\n\
           (literal \"/dev/zero\")\n\
           (literal \"/dev/random\")\n\
           (literal \"/dev/urandom\")\n\
           (literal \"/dev/dtracehelper\")\n\
           (regex #\"^/dev/tty\"))\n\
         (deny file-read*\n\
         {denies})\n\
         (allow file-read* (subpath \"{copy}\") (subpath \"{env}\"))\n\
         (allow file-read-metadata\n{parents})\n\
         {net_rules}",
        copy = escape_sbpl(&copy_canon.to_string_lossy()),
        env = escape_sbpl(&env_canon.to_string_lossy()),
        denies = deny_reads.join("\n"),
        parents = parents.join("\n"),
        net_rules = net_rules,
    )
}

fn collect_original_env_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    collect_env_walk(root, 0, &mut out);
    out
}

fn collect_env_walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 || out.len() >= 64 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            if !matches!(
                name.as_str(),
                "node_modules" | ".git" | "target" | "dist" | ".next"
            ) {
                collect_env_walk(&path, depth + 1, out);
            }
        } else if ft.is_file() {
            let lower = name.to_ascii_lowercase();
            let is_example = lower.ends_with(".example")
                || lower.ends_with(".sample")
                || lower.ends_with(".template");
            if (lower == ".env" || lower.starts_with(".env.")) && !is_example {
                out.push(path);
            }
        }
    }
}

fn escape_sbpl(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Wrap `program` + `args` inside the platform OS sandbox if available.
/// Returns `(Command, SandboxStatus)`. On platforms without sandbox support, returns the
/// original command and `SandboxKind::Unsupported` with a clear explanation so Desk can inform the user.
pub fn wrap_command_in_sandbox(
    program: &str,
    args: &[String],
    cwd: &Path,
    spec: &SandboxSpec<'_>,
) -> Result<(Command, SandboxStatus), String> {
    #[cfg(target_os = "macos")]
    {
        let sandbox_bin = Path::new("/usr/bin/sandbox-exec");
        if sandbox_bin.is_file() {
            let profile = build_macos_sbpl(spec);
            let profile_path = spec.env_dir.join("server.sb");
            fs::write(&profile_path, &profile)
                .map_err(|e| format!("Cannot write macOS sandbox profile: {e}"))?;
            let mut cmd = crate::background::command(sandbox_bin);
            cmd.arg("-f")
                .arg(&profile_path)
                .arg(program)
                .args(args)
                .current_dir(cwd);
            let detail = if spec.allow_loopback_ipc {
                format!(
                    "macOS sandbox-exec (writes limited to copy/tmp, secrets denied, network limited to localhost)"
                )
            } else {
                format!(
                    "macOS sandbox-exec (writes limited to copy/tmp, secrets denied, network limited to localhost:{})",
                    spec.port
                )
            };
            return Ok((
                cmd,
                SandboxStatus {
                    kind: SandboxKind::MacosSandboxExec,
                    detail,
                },
            ));
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(bwrap) = find_in_path("bwrap") {
            let copy_canon = spec
                .copy_root
                .canonicalize()
                .unwrap_or_else(|_| spec.copy_root.to_path_buf());
            let env_canon = spec
                .env_dir
                .canonicalize()
                .unwrap_or_else(|_| spec.env_dir.to_path_buf());
            let mut cmd = crate::background::command(bwrap);
            cmd.args([
                "--die-with-parent",
                "--ro-bind",
                "/",
                "/",
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
                "/tmp",
                "--bind",
            ])
            .arg(&copy_canon)
            .arg(&copy_canon)
            .arg("--bind")
            .arg(&env_canon)
            .arg(&env_canon);
            // Mask sensitive user directories with empty tmpfs mounts.
            if let Ok(home) = std::env::var("HOME") {
                for rel in [".ssh", ".aws", ".config", ".gnupg"] {
                    let p = Path::new(&home).join(rel);
                    if p.exists() {
                        cmd.arg("--tmpfs").arg(p);
                    }
                }
            }
            cmd.arg("--").arg(program).args(args).current_dir(cwd);
            return Ok((
                cmd,
                SandboxStatus {
                    kind: SandboxKind::LinuxBwrap,
                    detail: "Linux bubblewrap (bwrap) read-only root, writable copy/tmp, masked user secrets".into(),
                },
            ));
        }
    }

    let mut cmd = crate::background::command(program);
    cmd.args(args).current_dir(cwd);
    Ok((
        cmd,
        SandboxStatus {
            kind: SandboxKind::Unsupported,
            detail: "OS-level sandbox unavailable on this platform (no sandbox-exec or bwrap); running with isolated copy and sanitized env only".into(),
        },
    ))
}

#[cfg(target_os = "linux")]
fn find_in_path(bin: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "macos")]
    fn macos_sandbox_blocks_outside_writes_secrets_and_foreign_localhost_port() {
        let copy = create_temp_dir("sb-copy-").unwrap();
        let env = create_temp_dir("sb-env-").unwrap();
        let orig = create_temp_dir("sb-orig-").unwrap();
        let outside = create_temp_dir("sb-out-").unwrap();

        fs::write(orig.path().join(".env"), "TOP_SECRET=42").unwrap();
        fs::write(orig.path().join(".env.example"), "TOP_SECRET=").unwrap();

        // Bind a foreign localhost listener on another port to prove outbound network is denied.
        let foreign = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let foreign_port = foreign.local_addr().unwrap().port();
        let allowed_port = foreign_port.saturating_add(1).max(1025);

        let spec = SandboxSpec {
            project_root: orig.path(),
            copy_root: copy.path(),
            env_dir: env.path(),
            port: allowed_port,
            allow_loopback_ipc: false,
        };
        let script = format!(
            r#"
const fs = require("fs");
const net = require("net");
const out = {{}};
fs.writeFileSync({copy_ok}, "ok");
out.copyWrite = true;
try {{ fs.writeFileSync({outside_bad}, "nope"); out.outsideWriteBlocked = false; }} catch {{ out.outsideWriteBlocked = true; }}
try {{ fs.readFileSync({orig_env}, "utf8"); out.origEnvBlocked = false; }} catch {{ out.origEnvBlocked = true; }}
const sock = net.connect({foreign_port}, "127.0.0.1");
sock.on("connect", () => {{ out.foreignNetBlocked = false; sock.destroy(); console.log(JSON.stringify(out)); }});
sock.on("error", () => {{ out.foreignNetBlocked = true; console.log(JSON.stringify(out)); }});
"#,
            copy_ok = serde_json::to_string(&copy.path().join("ok.txt").to_string_lossy()).unwrap(),
            outside_bad = serde_json::to_string(&outside.path().join("escape.txt").to_string_lossy()).unwrap(),
            orig_env = serde_json::to_string(&orig.path().join(".env").to_string_lossy()).unwrap(),
            foreign_port = foreign_port,
        );
        let (mut cmd, status) =
            wrap_command_in_sandbox("node", &["-e".into(), script], copy.path(), &spec).unwrap();
        assert_eq!(status.kind, SandboxKind::MacosSandboxExec);
        let output = cmd.output().unwrap();
        assert!(
            output.status.success(),
            "sandboxed node failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let parsed: serde_json::Value =
            serde_json::from_slice(&output.stdout).expect("valid JSON from sandboxed node");
        assert_eq!(parsed["copyWrite"], true);
        assert_eq!(parsed["outsideWriteBlocked"], true);
        assert_eq!(parsed["origEnvBlocked"], true);
        assert_eq!(parsed["foreignNetBlocked"], true);
    }

    /// Desk keeps the copy in its own data folder, which the profile denies as a whole.
    #[test]
    #[cfg(target_os = "macos")]
    fn a_copy_in_the_data_folder_of_desk_is_readable_and_the_rest_of_it_is_not() {
        let home = create_temp_dir("sb-home-").unwrap();
        let home_path = home.path().canonicalize().unwrap();
        let data = home_path.join("Library/Application Support/desk");
        let copy = data.join("front/copies/front-check-copy-1/repo");
        let env = data.join("front/copies/front-check-env-1");
        fs::create_dir_all(&copy).unwrap();
        fs::create_dir_all(&env).unwrap();
        fs::write(data.join("secret.json"), "{}").unwrap();
        fs::write(data.join("front/consent.json"), "{}").unwrap();
        fs::write(
            copy.join("package.json"),
            r#"{"name":"t","version":"1.0.0","scripts":{"dev":"node dev.js"}}"#,
        )
        .unwrap();
        fs::write(
            copy.join("dev.js"),
            r#"
const fs = require("fs");
const blocked = (f) => { try { f(); return false; } catch { return true; } };
console.log("RESULT" + JSON.stringify({
  cwd: fs.realpathSync(process.cwd()) === fs.realpathSync(__dirname),
  secret: blocked(() => fs.readFileSync("../../../../secret.json")),
  consent: blocked(() => fs.readFileSync("../../../consent.json")),
  list: blocked(() => fs.readdirSync("../../../..")),
}));
"#,
        )
        .unwrap();
        let spec = SandboxSpec {
            project_root: &copy,
            copy_root: &copy,
            env_dir: &env,
            port: 43210,
            allow_loopback_ipc: false,
        };
        let profile = env.join("server.sb");
        fs::write(&profile, build_macos_sbpl_for_home(&spec, &home_path)).unwrap();
        let output = crate::background::command("/usr/bin/sandbox-exec")
            .arg("-f")
            .arg(&profile)
            .args(["npm", "run", "dev"])
            .env("HOME", &env)
            .current_dir(&copy)
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&output.stdout);
        let json = out
            .lines()
            .find_map(|l| l.strip_prefix("RESULT"))
            .unwrap_or_else(|| panic!("{out}{}", String::from_utf8_lossy(&output.stderr)));
        let seen: serde_json::Value = serde_json::from_str(json).unwrap();
        assert_eq!(
            seen,
            serde_json::json!({"cwd": true, "secret": true, "consent": true, "list": true})
        );
    }
}
