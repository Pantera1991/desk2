# Desk 2

Desk 2 is a desktop workspace for working with multiple AI agents in `tmux` terminals: Claude Code, Codex, and Gemini.

## Main screens

### Sessions
![Sessions](docs/screenshots/sessions.png)

### Start
![Start](docs/screenshots/start.png)

### Accounts
![Accounts](docs/screenshots/accounts.png)

### Automations
![Automations](docs/screenshots/automations.png)

### Skills
![Skills](docs/screenshots/skills.png)

### Settings
![Settings](docs/screenshots/settings.png)

## Installation

Download the latest release from GitHub Releases. The macOS app is signed and notarized. The Windows installer is not signed, so Windows may ask you to confirm before it starts.

## Build from source

Install `pnpm`, Rust, and Tauri, then run:

```sh
pnpm install
pnpm build
```

## Development mode

Use a separate development instance instead of the stable version. It uses the `desk-dev` tmux socket.

```sh
pnpm dev
```

Browser preview of the UI (no Tauri, sample data): `pnpm dev:web`.

## Local voices

- **ZONOS3-Mini (default on macOS, Windows, and Linux):** default Polish voice **Piotr** (plus **Marek**, **Anna**, **Kasia**). Native helper code is **MIT**, weights and synthetic voice profiles are **Apache-2.0** — safe to use at work and for clients. Model weights (~1.1 GB) are downloaded only after you click Download.
- **Reverb-TTS (optional on macOS Apple Silicon) — Non-commercial use only:** Do not use this voice at work or for clients. For work, choose ZONOS3-Mini. Weights are licensed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) (downloaded separately, never bundled).

## License

MIT. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled helpers and optional model notices.
