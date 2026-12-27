# Privacy — What Stays on Your Computer

Desk keeps frontend screen-checking data strictly local to your computer inside Desk's private application support directory (`<support>/front/`), with owner-only filesystem permissions (`0700` for directories, `0600` for files on Unix). Desk never writes front-check files into your project folders.

## Stored files

| Location | Contents | Retention |
| --- | --- | --- |
| `<support>/front/consent.json` | Which projects you allowed, start-command & config SHA-256 hashes, and per-project auto-fix preference | Kept until you revoke or remove Desk data |
| `<support>/front/workspaces/<hash>/map.json` | Discovered state graph (stable IDs, relative project file paths, view statuses, open/fixed/kept problems) | Updated atomically; deleted when a worktree is removed or evicted by disk budget |
| `<support>/front/workspaces/<hash>/meta.json` | Last viewed timestamp, repo root mapping, and last auto-fix summary | Updated atomically; deleted with the workspace |
| `<support>/front/workspaces/<hash>/shots/` | Full-page WebP screenshots and small `.thumb.webp` thumbnails (~66 KB per view; a 300-view project takes ~19 MB for the newest shots or ~38 MB when every view also holds a previous `before` shot) | Per view: only the newest shot and previous `before` shot are kept. Across all projects: bounded to **2 GB** by default (oldest-viewed projects are evicted first). Deleted immediately when a worktree is removed |
| `<support>/front/mocks/<repo-hash>.json` | Optional synthetic HTTP mock definitions prepared on click (strictly synthetic data; real credentials/PII prohibited) | Kept per repository; validated before use |
| `<support>/front/pids.json` | Temporary list of active Desk-owned server/Chrome PIDs during a run | Cleared as each process exits and on Desk startup |
| `<support>/front/copies/` or `<worktree-disk>/.desk-front-copies/` | Ephemeral isolated project copies without `.env*` secrets | Deleted automatically when each run ends and swept on Desk startup |

## Network and telemetry

- Frontend checking runs **100% locally** without AI calls, cloud uploads, or telemetry.
- Headless Chrome is locked to `127.0.0.1` on the single reserved port of the local dev server; all external DNS and network requests are blocked.
- When you pair a phone over Desk's encrypted peer-to-peer connection, only the project you open on the phone receives stripped summaries (without file paths, line numbers, or replay steps) and small resized thumbnails or cropped problem images on demand.
- Screenshots and problem details are shared with an AI agent only when you click **"Napraw" / "Fix"**, when auto-fix before "gotowe" is enabled for new changed-view defects (can be disabled per project), or when the agent explicitly inspects its own folder's problems via MCP.
