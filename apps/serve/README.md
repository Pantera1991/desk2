# desk-serve

Small per-user session server that "Dodaj serwer" (Zdalnie) installs on `user@host`
over the owner's own SSH, into `~/.desk-serve`, without sudo.

- Sessions are tmux sessions on the private socket `desk-serve`: they survive dropped
  connections and any number of clients can attach at once.
- Mac: Desk lists them over SSH and opens `ssh -t host tmux -L desk-serve attach-session -t =NAME`.
- Phone and browser: a WebSocket on `127.0.0.1` only (page at `/`, protocol at `/ws`,
  first frame `{"t":"auth","token":...}`), reached through an SSH tunnel so SSH supplies
  the encryption and the pinned host key. The token goes in the URL fragment, never in logs.
- Host key: read once, shown to the owner, pinned in Desk's own known_hosts and enforced
  with `StrictHostKeyChecking=yes`; a changed key blocks with `HOST_KEY_CHANGED`.

Desk carries the server inside itself for Linux and macOS, x86_64 and aarch64. On a Mac this builds
all four into `apps/desktop/src-tauri/binaries/serve`, and `build.rs` of Desk embeds them:

    node apps/desktop/scripts/serve-helper.mjs

`release-mac.mjs` runs it. `release.yml` builds them in its own job on Linux, the macOS ones with
cargo-zigbuild. The Linux files are
static (musl) and need no C tools, so keep C dependencies out of this crate.

A file `desk-serve-<os>-<arch>` in `$DESK_SERVE_ARTIFACTS` or `<support dir>/serve/artifacts` goes before
the embedded one. The host needs tmux. Tests: `cargo test` here (real tmux, loopback) and
`cargo test serve::` in `apps/desktop/src-tauri` (fake transport and a throwaway sshd on a high port).
