//! PATH shims that route heavy builds and full test suites of non-Claude agents (Codex, Antigravity, OpenCode,
//! Mistral Vibe) and Desk bots through the same Smooth work queue (`heavy/gate.rs`) without editing any agent
//! configuration files or requesting extra tool-hook trust.
//!
//! Only agent sessions launched by Desk while Smooth work is enabled get `<runtime>/queue-bin` on their `PATH`
//! (and a forwarding `ZDOTDIR` wrapper so login subshells such as `zsh -lc` on macOS cannot push `queue-bin` behind
//! `/usr/libexec/path_helper` or `~/.zprofile`). Plain user terminals, fallback shells after a terminal agent exits,
//! and sessions started while Smooth work is off never receive the shims.
//!
//! Windows is left unchanged: Smooth work's queue (`Gate`) is Unix-only and Windows would require a separate
//! `.exe`/`.cmd` interception mechanism.

use super::Smooth;
use std::path::{Path, PathBuf};

/// Commands wrapped inside `<runtime>/queue-bin`. Wrapping the package managers (`pnpm`, `npm`, `yarn`, `npx`)
/// intercepts both manager scripts and `node_modules/.bin` test/build invocations before they launch workers;
/// wrapping `vitest`, `jest`, and `cargo` covers direct invocations as well.
#[cfg_attr(not(unix), allow(dead_code))]
pub const COMMANDS: &[&str] = &["vitest", "jest", "cargo", "pnpm", "npm", "yarn", "npx"];

/// Directory of the active shims, passed to zsh startup wrappers and terminal subshells.
pub const BIN_ENV: &str = "DESK_QUEUE_BIN";
/// Forwarding ZDOTDIR for agent sessions so `zsh -lc` keeps `queue-bin` first on `PATH`.
pub const ZDOTDIR_ENV: &str = "DESK_QUEUE_ZDOTDIR";
/// Preserves any pre-existing user `ZDOTDIR` so Desk's forwarding wrapper sources the user's real zsh files.
pub const ORIG_ZDOTDIR_ENV: &str = "DESK_ORIG_ZDOTDIR";
/// Set before `exec` of a queued command so nested invocations (`pnpm` -> `vitest`) never queue twice.
#[cfg_attr(not(unix), allow(dead_code))]
pub const IN_ENV: &str = "DESK_QUEUE_IN";
/// Marks a CLI bot process so `automations::run_metered` registers its PID with Smooth work's root tracker.
pub const BOT_OWNER_ENV: &str = "DESK_BOT_OWNER";

/// Pure POSIX `/bin/sh` shim. Fast-path checks (light commands, `DESK_QUEUE_IN=1`, Desk off) run with zero external
/// forks before `exec "$real" "$@"`, keeping overhead well under 30 ms.
#[cfg_attr(not(unix), allow(dead_code))]
pub const SCRIPT: &str = r#"#!/bin/sh
# Written by Desk: queues heavy builds and full test suites for agents without modifying agent configs.
name="${0##*/}"
self_dir="${0%/*}"

real=
old_ifs=$IFS
IFS=:
for d in $PATH; do
  [ -z "$d" ] && d=.
  case "$d" in
    "$self_dir"|"$self_dir"/) continue ;;
  esac
  if [ -f "$d/$name" ] && [ -x "$d/$name" ]; then
    [ "$d/$name" -ef "$0" ] && continue
    real="$d/$name"
    break
  fi
done
IFS=$old_ifs

if [ -z "$real" ]; then
  printf '%s: command not found\n' "$name" >&2
  exit 127
fi

[ "${DESK_QUEUE_IN:-}" = 1 ] && exec "$real" "$@"
q="${self_dir%/*}/queue"
[ -f "$q/on" ] || exec "$real" "$@"

is_code_file() {
  w=${1%%::*}
  case "$w" in *\**) return 1 ;; esac
  while :; do
    case "$w" in
      *:[0-9]*)
        tail=${w##*:}
        case "$tail" in *[!0-9]*) break ;; esac
        w=${w%:*}
        ;;
      *) break ;;
    esac
  done
  case "$w" in
    *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.mts|*.cts|*.py|*.rb|*.php|*.vue|*.svelte) return 0 ;;
  esac
  return 1
}

# Global light flags before `--` (`-v` is verbose in cargo; `-w` is workspace root in pnpm).
for a in "$@"; do
  [ "$a" = "--" ] && break
  case "$a" in
    --help|-h|--version|-V|--list|-list|-version) exec "$real" "$@" ;;
    --watch|--watchAll|--ui) exec "$real" "$@" ;;
    -v) [ "$name" != cargo ] && exec "$real" "$@" ;;
    -w) case "$name" in vitest|jest) exec "$real" "$@" ;; esac ;;
  esac
done

script_tests_light() {
  files=0
  skip=0
  for a in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      --watch|-w|--watchAll|--ui) return 0 ;;
      -t|--testNamePattern|-k|-g|--grep|--spec|-t=*|--testNamePattern=*|-k=*|-g=*|--grep=*|--spec=*) return 0 ;;
      --config|-c|--root|--rootDir|--project|-p|--outputFile|--setupFiles) skip=1; continue ;;
      -*) continue ;;
    esac
    if is_code_file "$a"; then
      files=$((files + 1))
    fi
  done
  [ "$files" -ge 1 ] && [ "$files" -le 5 ]
}

related_tests_light() {
  skip=0
  for a in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      --watch|-w|--watchAll|--ui) return 0 ;;
      --config|-c|--root|--rootDir|--project|-p|--outputFile|--setupFiles) skip=1; continue ;;
      -*) continue ;;
    esac
    is_code_file "$a" && return 0
  done
  return 1
}

cargo_is_light() {
  skip=0
  sub=
  while [ "$#" -gt 0 ]; do
    a=$1; shift
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      --config|-Z|--color|-C) skip=1 ;;
      -*|+*) ;;
      *) sub=$a; break ;;
    esac
  done
  case "$sub" in
    build|b|check|c|clippy|doc|d|bench|rustc|install|fix|run|r) return 1 ;;
    tauri)
      for a in "$@"; do [ "$a" = build ] && return 1; done
      return 0
      ;;
    test|t|nextest|llvm-cov)
      for a in "$@"; do [ "$a" = "--no-run" ] && return 1; done
      [ "$sub" = nextest ] && [ "$#" -gt 0 ] && shift
      skip=0
      after=0
      for a in "$@"; do
        if [ "$after" = 1 ]; then
          if [ "$skip" = 1 ]; then skip=0; continue; fi
          case "$a" in
            --test-threads|--skip) skip=1 ;;
            -*) ;;
            *) return 0 ;;
          esac
          continue
        fi
        if [ "$skip" = 1 ]; then skip=0; continue; fi
        case "$a" in
          --) after=1 ;;
          --test|-E) return 0 ;;
          -p|--package|--exclude|-F|--features|-j|--jobs|--manifest-path|--target|--target-dir|--profile|--bin|--example|--bench|--color|--message-format|--config|-Z|--test-threads|--partition|--retries) skip=1 ;;
          -*|+*) ;;
          *) return 0 ;;
        esac
      done
      return 1
      ;;
    *) return 0 ;;
  esac
}

tool_is_light() {
  tool=$1; shift
  case "$tool" in
    vitest)
      case "${1:-}" in
        watch|dev|list|init|bench) return 0 ;;
        related) shift; related_tests_light "$@"; return $? ;;
      esac
      script_tests_light "$@"; return $?
      ;;
    jest)
      for a in "$@"; do
        if [ "$a" = "--findRelatedTests" ]; then
          related_tests_light "$@"; return $?
        fi
      done
      script_tests_light "$@"; return $?
      ;;
    mocha|ava|playwright|cypress)
      case "$tool:${1:-}" in
        playwright:test|cypress:run) shift; script_tests_light "$@"; return $? ;;
        playwright:*|cypress:*) return 0 ;;
      esac
      script_tests_light "$@"; return $?
      ;;
    tauri)
      for a in "$@"; do [ "$a" = build ] && return 1; done
      return 0
      ;;
    vite|next|nuxt|astro|webpack|rollup|ng)
      [ "${1:-}" = build ] && return 1
      return 0
      ;;
    turbo|nx)
      for a in "$@"; do
        case "$a" in test|test:*|*:test|build|build:*|*:build) return 1 ;; esac
      done
      return 0
      ;;
    cargo)
      cargo_is_light "$@"; return $?
      ;;
    *) return 0 ;;
  esac
}

script_name_is_light() {
  sc=$1; shift
  case "$sc" in *watch*|*dev*) return 0 ;; esac
  case "$sc" in
    test|test:*|test-*|test.*|*:test) script_tests_light "$@"; return $? ;;
    build|build:*|build-*|build.*) return 1 ;;
    *) return 0 ;;
  esac
}

pkg_is_light() {
  mgr=$1; shift
  skip=0
  sub=
  while [ "$#" -gt 0 ]; do
    a=$1; shift
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      -F|--filter|-C|--dir|--prefix|--workspace|--cwd) skip=1 ;;
      -w) [ "$mgr" = npm ] && skip=1 ;;
      -*) ;;
      *) sub=$a; break ;;
    esac
  done
  case "$sub" in
    "") return 0 ;;
    exec|dlx|x)
      skip=0
      tool=
      while [ "$#" -gt 0 ]; do
        a=$1; shift
        if [ "$skip" = 1 ]; then skip=0; continue; fi
        case "$a" in
          -p|--package) skip=1 ;;
          -*) ;;
          *) tool=$a; break ;;
        esac
      done
      [ -z "$tool" ] && return 0
      tool_is_light "$tool" "$@"; return $?
      ;;
    pnpm|npm|yarn)
      pkg_is_light "$sub" "$@"; return $?
      ;;
    run|run-script)
      skip=0
      sc=
      while [ "$#" -gt 0 ]; do
        a=$1; shift
        if [ "$skip" = 1 ]; then skip=0; continue; fi
        case "$a" in
          -F|--filter|-C|--dir|--prefix|--workspace|--cwd) skip=1 ;;
          -w) [ "$mgr" = npm ] && skip=1 ;;
          -*) ;;
          *) sc=$a; break ;;
        esac
      done
      [ -z "$sc" ] && return 0
      script_name_is_light "$sc" "$@"; return $?
      ;;
    test|t|tst)
      script_tests_light "$@"; return $?
      ;;
    *)
      [ "$mgr" = npm ] && return 0
      case "$sub" in
        test:*|test-*|test.*|*:test|build|build:*|build-*|build.*)
          script_name_is_light "$sub" "$@"; return $?
          ;;
        vitest|jest|mocha|ava|playwright|cypress|tauri|vite|next|nuxt|astro|webpack|rollup|ng|turbo|nx|cargo)
          tool_is_light "$sub" "$@"; return $?
          ;;
        *) return 0 ;;
      esac
      ;;
  esac
}

npx_is_light() {
  skip=0
  tool=
  while [ "$#" -gt 0 ]; do
    a=$1; shift
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      -p|--package) skip=1 ;;
      -*) ;;
      *) tool=$a; break ;;
    esac
  done
  [ -z "$tool" ] && return 0
  case "$tool" in
    pnpm|npm|yarn) pkg_is_light "$tool" "$@"; return $? ;;
    *) tool_is_light "$tool" "$@"; return $? ;;
  esac
}

case "$name" in
  cargo) cargo_is_light "$@" && exec "$real" "$@" ;;
  vitest|jest) tool_is_light "$name" "$@" && exec "$real" "$@" ;;
  pnpm|npm|yarn) pkg_is_light "$name" "$@" && exec "$real" "$@" ;;
  npx) npx_is_light "$@" && exec "$real" "$@" ;;
esac

# Heavy candidate: ask Desk's queue. Without a live Desk, or if Desk does not reply within 2 s, run immediately.
desk_runs() {
  [ -n "$(find "$q/on" -mmin -1 2>/dev/null)" ] || return 1
  pid=$(cat "$q/on" 2>/dev/null)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

run_real() {
  export DESK_QUEUE_IN=1
  exec "$real" "$@"
}

desk_runs || run_real "$@"

nl='
'
cr=$(printf '\r')
tab=$(printf '\t')
json_esc() {
  s=$1
  case "$s" in
    *[\\\"$nl$cr$tab]*)
      out=
      while :; do
        case "$s" in
          *\\*) out="${out}${s%%\\*}\\\\"; s="${s#*\\}" ;;
          *) s="${out}${s}"; break ;;
        esac
      done
      out=
      while :; do
        case "$s" in
          *\"*) out="${out}${s%%\"*}\\\""; s="${s#*\"}" ;;
          *) s="${out}${s}"; break ;;
        esac
      done
      s=$(printf '%s' "$s" | tr '\r\n\t' '   ')
      esc=$s
      ;;
    *) esc=$s ;;
  esac
}

json_esc "$PWD"
cwd_json=$esc
json_esc "$name"
argv_json="\"$esc\""
for a in "$@"; do
  json_esc "$a"
  argv_json="$argv_json,\"$esc\""
done

umask 077
id="$(date +%s).$$"
cleanup() {
  rm -f "$q/$id.req" "$q/$id.tmp" "$q/$id.wait" "$q/$id.go"
}
trap 'cleanup; exit 129' HUP
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

printf '%s\n{"source":"shim","cwd":"%s","argv":[%s]}\n' "$$" "$cwd_json" "$argv_json" > "$q/$id.tmp" 2>/dev/null \
  && mv -f "$q/$id.tmp" "$q/$id.req" 2>/dev/null \
  || { cleanup; trap - HUP INT TERM; run_real "$@"; }

# Phase 1: wait up to 2 s (default 20 x 0.1 s) for Desk to either release (.go) or acknowledge queuing (.wait).
ack_max=${DESK_QUEUE_ACK:-20}
i=0
acked=0
while [ "$i" -lt "$ack_max" ]; do
  if [ -f "$q/$id.go" ]; then
    acked=2
    break
  fi
  if [ -f "$q/$id.wait" ]; then
    acked=1
    break
  fi
  sleep 0.1
  i=$((i + 1))
done

if [ "$acked" = 0 ]; then
  cleanup
  trap - HUP INT TERM
  run_real "$@"
fi

if [ "$acked" = 1 ]; then
  # Print the single reason line to stderr so stdout pipes/reporters remain untouched.
  [ -s "$q/$id.wait" ] && cat "$q/$id.wait" >&2 2>/dev/null
  # Phase 2: wait in queue until Desk writes .go, Desk exits, or DESK_QUEUE_WAIT expires.
  wait_max=${DESK_QUEUE_WAIT:-3500}
  ticks=$((wait_max * 2))
  i=0
  while [ ! -f "$q/$id.go" ]; do
    [ "$i" -ge "$ticks" ] && break
    [ $((i % 10)) -eq 0 ] && { desk_runs || break; }
    sleep 0.5
    i=$((i + 1))
  done
fi

[ -s "$q/$id.go" ] && cat "$q/$id.go" >&2 2>/dev/null
cleanup
trap - HUP INT TERM
run_real "$@"
"#;

#[cfg(unix)]
const ZSH_FILES: &[&str] = &[".zshenv", ".zprofile", ".zshrc", ".zlogin"];

#[cfg(unix)]
fn zdot_script(file: &str) -> String {
    format!(
        r#"# Written by Desk: runs the user's {file} and keeps Desk's queue shims first on PATH for this agent session.
_desk_zdot="${{ZDOTDIR:-}}"
if [ -n "${{DESK_ORIG_ZDOTDIR:-}}" ]; then
  ZDOTDIR="$DESK_ORIG_ZDOTDIR"
else
  unset ZDOTDIR
fi
_desk_user_zdot="${{ZDOTDIR:-$HOME}}"
if [ "$_desk_user_zdot" != "$_desk_zdot" ] && [ -f "$_desk_user_zdot/{file}" ]; then
  . "$_desk_user_zdot/{file}"
fi
if [ -n "$_desk_zdot" ]; then
  export ZDOTDIR="$_desk_zdot"
fi
unset _desk_zdot _desk_user_zdot
if [ -n "${{DESK_QUEUE_BIN:-}}" ]; then
  case "$PATH" in
    "$DESK_QUEUE_BIN":*) ;;
    *) PATH="$DESK_QUEUE_BIN:$PATH"; export PATH ;;
  esac
fi
"#
    )
}

pub fn bin_dir(support: &Path) -> PathBuf {
    crate::env::runtime_dir(support).join("queue-bin")
}

pub fn zdotdir(support: &Path) -> PathBuf {
    crate::env::runtime_dir(support).join("queue-zdotdir")
}

/// Writes/updates `<runtime>/queue-bin/*` and `<runtime>/queue-zdotdir/*` atomically on Unix.
/// No-op on Windows.
#[cfg(unix)]
pub fn ensure(support: &Path) -> std::io::Result<PathBuf> {
    let dir = bin_dir(support);
    std::fs::create_dir_all(&dir)?;
    for name in COMMANDS {
        write_if_changed(&dir.join(name), SCRIPT, 0o755)?;
    }
    let zdir = zdotdir(support);
    std::fs::create_dir_all(&zdir)?;
    for file in ZSH_FILES {
        write_if_changed(&zdir.join(file), &zdot_script(file), 0o644)?;
    }
    Ok(dir)
}

#[cfg(not(unix))]
pub fn ensure(support: &Path) -> std::io::Result<PathBuf> {
    Ok(bin_dir(support))
}

#[cfg(unix)]
fn write_if_changed(path: &Path, content: &str, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let same = std::fs::read_to_string(path).ok().as_deref() == Some(content);
    if same {
        let perms = std::fs::metadata(path).ok().map(|m| m.permissions().mode() & 0o777);
        if perms == Some(mode) {
            return Ok(());
        }
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp, content)?;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode))?;
    std::fs::rename(&tmp, path)
}

/// Whether `agent` should receive PATH queue shims.
/// - Plain user terminals (`shell`) never get shims.
/// - Claude interactive chats and terminals already use Desk's `PreToolUse` hook (`desk-queue.sh`), so adding PATH
///   shims would double-queue; Claude bots use `claude-alone.json` without `desk-queue.sh`, so bots get shims too.
/// - Codex, Antigravity (`agy`/`antigravity`/`gemini`), OpenCode, Mistral Vibe (`mistral-vibe`/`vibe`/`acp`), and
///   any other agent always get shims.
pub fn agent_uses_shims(agent: &str, is_bot: bool) -> bool {
    match agent {
        "shell" | "" => false,
        "claude" => is_bot,
        _ => true,
    }
}

/// Environment variables that activate Desk's queue shims for an agent session.
/// Returns an empty list on Windows, when Smooth work is off, or for plain terminals / Claude interactive sessions.
///
/// For terminals (`for_terminal = true`), `PATH` and `ZDOTDIR` are NOT overwritten on the outer login shell; instead
/// `wrap_terminal_script` activates them inside a subshell around the agent command only, so the human's fallback
/// login shell (`exec $SHELL -l`) never inherits the shims.
pub fn env_for_agent<K: AsRef<str>, V: AsRef<str>>(
    support: &Path,
    smooth: &Smooth,
    agent: &str,
    is_bot: bool,
    existing: &[(K, V)],
    for_terminal: bool,
) -> Vec<(&'static str, String)> {
    if !cfg!(unix) || !smooth.on || !agent_uses_shims(agent, is_bot) {
        return Vec::new();
    }
    let _ = ensure(support);
    let bin = bin_dir(support).display().to_string();
    let zdot = zdotdir(support).display().to_string();
    let orig_zdot = existing
        .iter()
        .find_map(|(k, v)| (k.as_ref() == "ZDOTDIR" && !v.as_ref().is_empty()).then(|| v.as_ref().to_string()))
        .or_else(|| std::env::var("ZDOTDIR").ok().filter(|v| !v.is_empty()))
        .filter(|v| v != &zdot && !v.ends_with("/queue-zdotdir"));

    let mut out = Vec::new();
    out.push((BIN_ENV, bin.clone()));
    if let Some(orig) = orig_zdot {
        out.push((ORIG_ZDOTDIR_ENV, orig));
    }
    if for_terminal {
        out.push((ZDOTDIR_ENV, zdot));
        return out;
    }
    let base_path = existing
        .iter()
        .find_map(|(k, v)| (k.as_ref() == "PATH" && !v.as_ref().is_empty()).then(|| v.as_ref().to_string()))
        .or_else(|| std::env::var("PATH").ok())
        .unwrap_or_default();
    let new_path = prepend_path(&bin, &base_path);
    out.push(("PATH", new_path));
    out.push(("ZDOTDIR", zdot));
    out
}

fn prepend_path(dir: &str, path: &str) -> String {
    if path.is_empty() {
        return dir.to_string();
    }
    if path == dir || path.starts_with(&format!("{dir}:")) {
        return path.to_string();
    }
    format!("{dir}:{path}")
}

/// Applies shim environment variables directly to a chat or bot `Command`.
pub fn apply_env<K: AsRef<str>, V: AsRef<str>>(
    cmd: &mut std::process::Command,
    support: &Path,
    smooth: &Smooth,
    agent: &str,
    is_bot: bool,
    existing: &[(K, V)],
) {
    for (k, v) in env_for_agent(support, smooth, agent, is_bot, existing, false) {
        cmd.env(k, v);
    }
}

/// Scopes `PATH` and `ZDOTDIR` strictly to the agent invocation in a terminal launch script, then unsets Desk's
/// shim variables before the fallback login shell (`; exec <shell> -l`) starts for the human.
pub fn wrap_terminal_script(script: &str, env: &[(&str, String)]) -> String {
    if !cfg!(unix) || !env.iter().any(|(k, _)| *k == BIN_ENV) {
        return script.to_string();
    }
    let clean = format!("unset {BIN_ENV} {ZDOTDIR_ENV} {ORIG_ZDOTDIR_ENV}");
    if let Some(idx) = script.rfind("; exec ") {
        let (agent_cmd, fallback) = script.split_at(idx);
        format!("(export PATH=\"${BIN_ENV}:$PATH\" ZDOTDIR=\"${ZDOTDIR_ENV}\"; {agent_cmd}); {clean}{fallback}")
    } else {
        format!("(export PATH=\"${BIN_ENV}:$PATH\" ZDOTDIR=\"${ZDOTDIR_ENV}\"; {script}); {clean}")
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::heavy::gate::{Gate, Source, waiting_line};
    use crate::heavy::{Kind, Reason};
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    struct ShimBench {
        dir: tempfile::TempDir,
        shims: PathBuf,
        real_bin: PathBuf,
        gate: Gate,
    }

    fn bench() -> ShimBench {
        let dir = tempfile::tempdir().unwrap();
        let support = dir.path().join("with space");
        let shims = ensure(&support).unwrap();
        let real_bin = dir.path().join("real-bin");
        std::fs::create_dir_all(&real_bin).unwrap();
        let gate = Gate::new(&crate::env::runtime_dir(&support));
        ShimBench { dir, shims, real_bin, gate }
    }

    fn write_real(dir: &Path, name: &str, body: &str) {
        let p = dir.join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn path_with(b: &ShimBench) -> String {
        format!("{}:{}:/usr/bin:/bin", b.shims.display(), b.real_bin.display())
    }

    #[test]
    fn env_rules_respect_smooth_flag_plain_shell_and_agent_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let on = Smooth::default();
        let off = Smooth { on: false, ..Smooth::default() };
        let empty: &[(&str, &str)] = &[];

        // Off -> no shims anywhere.
        assert!(env_for_agent(dir.path(), &off, "codex", false, empty, false).is_empty());
        assert!(env_for_agent(dir.path(), &off, "codex", true, empty, false).is_empty());
        // Plain shell -> never shimmed.
        assert!(env_for_agent(dir.path(), &on, "shell", false, empty, true).is_empty());
        // Claude chat/terminal keeps PreToolUse hook; Claude bot gets shims.
        assert!(env_for_agent(dir.path(), &on, "claude", false, empty, false).is_empty());
        assert!(env_for_agent(dir.path(), &on, "claude", false, empty, true).is_empty());
        assert!(!env_for_agent(dir.path(), &on, "claude", true, empty, false).is_empty());
        // All other agents get shims across chat, terminal, and bot.
        for agent in ["codex", "agy", "antigravity", "gemini", "opencode", "mistral-vibe", "vibe", "acp"] {
            let chat_env = env_for_agent(dir.path(), &on, agent, false, empty, false);
            assert!(chat_env.iter().any(|(k, v)| *k == "PATH" && v.starts_with(&bin_dir(dir.path()).display().to_string())), "{agent}: {chat_env:?}");
            assert!(chat_env.iter().any(|(k, v)| *k == "ZDOTDIR" && v == &zdotdir(dir.path()).display().to_string()), "{agent}");
            let term_env = env_for_agent(dir.path(), &on, agent, false, empty, true);
            assert!(term_env.iter().any(|(k, _)| *k == BIN_ENV), "{agent}");
            assert!(term_env.iter().any(|(k, _)| *k == ZDOTDIR_ENV), "{agent}");
            assert!(!term_env.iter().any(|(k, _)| *k == "ZDOTDIR" || *k == "PATH"), "terminal env must not leak to outer shell: {term_env:?}");
        }
        // Terminal script wrapper keeps shims inside subshell and unsets before fallback shell.
        let term_env = env_for_agent(dir.path(), &on, "codex", false, empty, true);
        let wrapped = wrap_terminal_script("codex --full-auto; exec '/bin/zsh' -l", &term_env);
        assert!(wrapped.starts_with("(export PATH=\"$DESK_QUEUE_BIN:$PATH\" ZDOTDIR=\"$DESK_QUEUE_ZDOTDIR\"; codex --full-auto); unset "), "{wrapped}");
        assert!(wrapped.ends_with("; exec '/bin/zsh' -l"), "{wrapped}");
        assert_eq!(wrap_terminal_script("exec '/bin/zsh' -li", &[]), "exec '/bin/zsh' -li");
    }

    #[test]
    fn light_commands_and_missing_desk_pass_through_without_queuing() {
        let b = bench();
        write_real(&b.real_bin, "pnpm", "printf 'ok:%s' \"$*\"");
        write_real(&b.real_bin, "cargo", "printf 'ok:%s' \"$*\"");
        write_real(&b.real_bin, "vitest", "printf 'ok:%s' \"$*\"");
        write_real(&b.real_bin, "npx", "printf 'ok:%s' \"$*\"");
        b.gate.open();

        for (prog, args) in [
            ("cargo", &["--version"][..]),
            ("cargo", &["test", "heavy::"][..]),
            ("cargo", &["test", "--test", "api"][..]),
            ("pnpm", &["--version"][..]),
            ("pnpm", &["install"][..]),
            ("pnpm", &["test", "src/a.test.ts"][..]),
            ("pnpm", &["-F", "@desk2/desktop", "exec", "vitest", "run", "src/WorkPanel.test.tsx"][..]),
            ("vitest", &["related", "--run", "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"][..]),
            ("npx", &["tsc", "--noEmit"][..]),
        ] {
            let out = crate::background::command(b.shims.join(prog))
                .args(args)
                .env("PATH", path_with(&b))
                .env_remove(IN_ENV)
                .output()
                .unwrap();
            assert!(out.status.success(), "{prog} {args:?}: stderr={}", String::from_utf8_lossy(&out.stderr));
            assert_eq!(String::from_utf8_lossy(&out.stdout), format!("ok:{}", args.join(" ")));
            assert!(out.stderr.is_empty(), "light command printed stderr: {}", String::from_utf8_lossy(&out.stderr));
        }
        assert!(b.gate.ids().is_empty(), "light commands must never create queue files");

        // Without Desk (`on` removed), even heavy commands run immediately.
        b.gate.close();
        let out = crate::background::command(b.shims.join("pnpm"))
            .arg("test")
            .env("PATH", path_with(&b))
            .env_remove(IN_ENV)
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ok:test");
    }

    #[test]
    fn heavy_command_waits_prints_one_stderr_line_preserves_stdin_exit_code_and_avoids_nesting_loop() {
        let b = bench();
        // Real `pnpm` invokes `vitest run` (nested!), reads stdin, prints stdout, and exits 42.
        write_real(
            &b.real_bin,
            "pnpm",
            "in_val=\"${DESK_QUEUE_IN:-0}\"; line=$(cat); v=$(vitest run); printf 'in=%s|stdin=%s|nested=%s' \"$in_val\" \"$line\" \"$v\"; exit 42",
        );
        write_real(&b.real_bin, "vitest", "printf 'vitest:%s' \"$*\"");
        b.gate.open();

        let mut child = crate::background::command(b.shims.join("pnpm"))
            .arg("test")
            .current_dir(b.dir.path())
            .env("PATH", path_with(&b))
            .env_remove(IN_ENV)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(b"hello-stdin").unwrap();

        // Wait for shim to post its `.req`.
        let q = (0..100)
            .find_map(|_| {
                if let Some(id) = b.gate.ids().first() {
                    return b.gate.read(id);
                }
                std::thread::sleep(Duration::from_millis(25));
                None
            })
            .expect("shim should post request");
        assert_eq!(q.source, Source::Shim);
        assert_eq!(q.kind, Some(Kind::Test));
        assert_eq!(q.command, "pnpm test");

        // Desk acknowledges with `.wait` (one reason line), holds briefly, then releases with empty `.go`.
        b.gate.wait(&q.id, &waiting_line(Kind::Test, Reason::Project));
        std::thread::sleep(Duration::from_millis(250));
        assert!(child.try_wait().unwrap().is_none(), "shim should still be waiting for .go");
        b.gate.answer(&q.id, "");

        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(42), "exit code must be preserved");
        assert_eq!(String::from_utf8_lossy(&out.stdout), "in=1|stdin=hello-stdin|nested=vitest:run");
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(stderr.lines().count(), 1, "agent should receive exactly one reason line on stderr: {stderr:?}");
        assert!(stderr.contains("Desk:"), "{stderr}");
        // Nested `vitest run` must NOT have created a second queue request; queue dir only holds `on`.
        assert!(b.gate.ids().is_empty());
    }

    #[test]
    fn ack_timeout_releases_command_when_desk_does_not_respond() {
        let b = bench();
        write_real(&b.real_bin, "cargo", "printf 'ran:%s' \"$*\"");
        b.gate.open();
        let t0 = Instant::now();
        // Nobody answers the queue; with DESK_QUEUE_ACK=3 (~0.3 s) the shim gives up and runs cargo.
        let out = crate::background::command(b.shims.join("cargo"))
            .arg("build")
            .env("PATH", path_with(&b))
            .env("DESK_QUEUE_ACK", "3")
            .env_remove(IN_ENV)
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ran:build");
        assert!(t0.elapsed() < Duration::from_secs(3));
        assert!(b.gate.ids().is_empty(), "timed-out shim cleans up its .req");
    }

    #[test]
    fn sigterm_while_waiting_cancels_without_running_real_command() {
        let b = bench();
        let marker = b.dir.path().join("ran");
        write_real(&b.real_bin, "cargo", &format!("touch '{}'", marker.display()));
        b.gate.open();

        let mut child = crate::background::command(b.shims.join("cargo"))
            .arg("test")
            .env("PATH", path_with(&b))
            .env_remove(IN_ENV)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let q = (0..100)
            .find_map(|_| {
                if let Some(id) = b.gate.ids().first() {
                    return b.gate.read(id);
                }
                std::thread::sleep(Duration::from_millis(25));
                None
            })
            .expect("shim posted request");
        b.gate.wait(&q.id, "Desk: waiting\n");
        // SAFETY: sending SIGTERM to our own child process.
        unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM); }
        let status = child.wait().unwrap();
        assert!(!status.success());
        assert!(!marker.exists(), "cancelled shim must not exec real command");
        assert!(b.gate.ids().is_empty(), "cancelled shim cleans up .req");
    }

    #[test]
    fn zdotdir_keeps_shims_first_under_zsh_login_shell() {
        if !Path::new("/bin/zsh").is_file() {
            return;
        }
        let b = bench();
        let support = b.dir.path().join("with space");
        let out = crate::background::command("/bin/zsh")
            .args(["-lc", "printf '%s' \"$PATH\""])
            .env(BIN_ENV, &b.shims)
            .env("ZDOTDIR", zdotdir(&support))
            .env("PATH", path_with(&b))
            .output()
            .unwrap();
        assert!(out.status.success());
        let path = String::from_utf8_lossy(&out.stdout);
        let first = path.split(':').next().unwrap_or_default();
        assert_eq!(first, b.shims.display().to_string(), "PATH={path}");
    }
}
