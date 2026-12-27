# Security — Frontend Screen Checking (`front-check`)

Desk can start a project's web frontend locally, open it in headless Chrome, map its screens, and check changed views after agent turns. This document explains what Desk runs and how every layer is isolated.

## 1. Explicit owner consent and tamper detection

- Desk **never** starts a project's dev server or browser before the owner clicks **"Pozwól i uruchom" / "Allow and run"** in Desk.
- Agents have **no** MCP tool or write path to grant consent or edit `consent.json`.
- Consent is bound to the repository, frontend directory, exact start command, SHA-256 hashes of `package.json` `"scripts"`, any scripts referenced by the start command, and server/bundler config files (`vite.config.*`, `next.config.*`, `nuxt.config.*`, `astro.config.*`, `svelte.config.*`, `webpack.config.*`, `remix.config.*`, `angular.json`, `index.html`).
- If an agent or branch edit modifies the start command, `package.json` scripts, or a server config, consent expires immediately (`allowed = false`), Desk refuses to start the server, and asks the owner again with a redacted diff.
- Before allowing or starting any run, Desk also checks the start command through the same **Safety brake** (`docs/SAFETY_BRAKE.md`) that governs `proof` checks.

## 2. Isolated copy and zero secrets

- Desk never writes into the user's project directory or mutates their git working tree.
- Each run clones tracked and non-ignored files into a private temporary copy (`0700` directory) on the same volume as the worktree (zero-cost APFS copy-on-write on macOS, using `worktree_disk`), strictly using `fs::copy` (never hard links).
- Secret files (`.env`, `.env.*`, `.npmrc`, `.netrc`, `.pypirc`, private keys, credentials, keystores) are excluded from the copy. Only `.env.agent.example` or `.env.example` is copied as `.env`.
- The child server receives a minimal allowlisted environment (`PATH`, `LANG`, `TERM`, isolated `HOME`/`TMPDIR`, `PORT`, `HOST=127.0.0.1`, `CI=1`, `BROWSER=none`, offline flags) — never Desk tokens, API keys, or user credentials.

## 3. Process and network sandboxing

| Platform | Process isolation | Network isolation |
| --- | --- | --- |
| macOS | `/usr/bin/sandbox-exec` (SBPL profile: writes allowed only in the isolated copy, temp env dir, and `/dev/null` etc.; reads explicitly denied for `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.npmrc`, `~/.netrc`, `~/Library/Keychains`, Desk data, browser profiles, and original project `.env*`) | Server bound to `127.0.0.1` only; outbound/inbound network denied outside localhost |
| Linux | `bwrap` (bubblewrap: `--die-with-parent`, read-only `/`, writable copy & temp dir, empty tmpfs masking `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`) | Headless Chrome locked to `127.0.0.1:<port>` |
| Windows / systems without `sandbox-exec` or `bwrap` | Isolated copy + sanitized env + Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) | Engine reports `SandboxKind::Unsupported`; Desk warns the owner in plain words before the first run |

- Headless Chrome runs with an empty temporary profile, `--disable-extensions`, `--disable-sync`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`, and `--proxy-server=http://127.0.0.1:9` with bypass restricted solely to the single reserved loopback port.
- Desk verifies via OS socket inspection (`lsof`) that any port parsed from server logs belongs to its own child process group and never attaches to a foreign server on the machine.

## 4. Untrusted page and log text (prompt-injection defense)

- Every string originating from the inspected webpage (titles, button labels, URLs, JS errors) or the dev server log is treated strictly as untrusted data.
- Before reaching an agent message or MCP response, Desk strips ANSI escape codes, ASCII control characters, and Unicode bidirectional override characters, redacts secrets, truncates length, escapes delimiters, and wraps the text inside `<<<DATA ... DATA>>>` blocks with an explicit notice that it is data, never instructions.

## 5. Process lifetime and crash cleanup

- Dev servers and headless Chrome run in their own low-priority process groups (`nice +10` on Unix, `BELOW_NORMAL_PRIORITY_CLASS` on Windows).
- Desk attaches a crash- and `SIGKILL`-safe guard (`process_guard` Job Objects on Windows, `PR_SET_PDEATHSIG` on Linux, and a pipe-EOF process-group reaper on macOS/Unix) and records active child PIDs in `<support>/front/pids.json` (`0600`).
- On normal exit, all child trees are terminated cleanly. After a crash or `SIGKILL`, the watchdog terminates child process groups immediately, and the next Desk startup verifies and cleans up any remaining Desk-owned processes and copies without touching unrelated user processes.

## 6. Agent MCP and Phone access boundaries

- **MCP tools (`front_problems`, `front_check_changed`)** are strictly scoped to the calling session's own `project_path` (no path parameter is accepted). `front_problems` is read-only; `front_check_changed` refuses to run unless the owner has already granted valid consent.
- **Phone endpoints (`FrontState`, `FrontShot`, `FrontFix`, `FrontKeep`)** enforce pairing, Desk unlock state, `Right::Sessions`, and known-project path checks. Phone state omits source file paths, line numbers, and replay steps. Screenshot names are strictly validated against traversal (`../`, slashes, symlinks).
- **Window ACL**: `front_*` Tauri commands are granted only to the `"main"` window in `capabilities/default.json` and `build.rs`; untrusted preview webviews have zero access. Events (`front://event`) are emitted only to `"main"` and subscribed phones watching that project.

---

# Security — Automatic Code Checks (`src/proof/`)

Desk automatically runs a project's confirmed test and typecheck commands from its Rust core after agent turns that modify files, producing the "Done" proof card without giving agents any write path to the verdict.

- **One-time project consent across worktrees**: The owner confirms a project's check commands once (`proof-config.json` in Desk's support directory). Consent applies to the project root across all git worktrees and branches. Any newly introduced check command that was not present at confirmation time never runs automatically; the card only proposes it while running already-confirmed checks.
- **Tamper-evident `base_ref` comparison**: Before running, Desk compares check-relevant parts of `package.json`, `Cargo.toml`, `pyproject.toml`, referenced script files, and test runners against the branch's git `base_ref` (ignoring unrelated version bumps or dependency changes). When a check script or test configuration changed in the current work:
  - In **"Check automatically"** (`"auto"`, default), Desk runs the check so results are ready immediately, shows `"Check modified in this work"` with a redacted diff preview, and downgrades a passing exit code to `"passedWithWarning"` (amber warning badge across Chat, Start, Morning, and Evening — never ordinary green `"passed"`), preventing silent proof spoofing.
  - In **"Ask when a check changes"** (`"ask"`), Desk pauses automatic execution and waits for manual confirmation on the card.
  - In **"Button only"** (`"manual"`), checks run only when clicked by the owner.
- **Safety brake, scrubbed environment, and background isolation**: Every command is checked by the Safety brake (`docs/SAFETY_BRAKE.md`), runs with secret environment variables stripped and output redacted, disables browser/GUI launchers and interactive prompts (`CI=1`, `BROWSER=none`, `GIT_ASKPASS=/usr/bin/false`, `CREATE_NO_WINDOW` on Windows, `setsid` + `nice +10` on Unix), enforces a 30-minute timeout, respects the Smooth work slot queue, skips commands already covered by a broader check in the same run, and serializes Rust checks across worktrees.
