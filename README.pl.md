# Desk 2

Desk 2 to pulpit do pracy z wieloma agentami AI w terminalach `tmux`: Claude Code, Codex i Gemini.

## Główne ekrany

### Sesje
![Sesje](docs/screenshots/sessions.png)

### Start
![Start](docs/screenshots/start.png)

### Konta
![Konta](docs/screenshots/accounts.png)

### Automatyzacje
![Automatyzacje](docs/screenshots/automations.png)

### Skille
![Skille](docs/screenshots/skills.png)

### Ustawienia
![Ustawienia](docs/screenshots/settings.png)

## Instalacja

Pobierz wersję alfa z GitHub Releases. Wersja alfa nie jest podpisana. Na macOS kliknij prawym przyciskiem myszy i wybierz **Otwórz**, albo uruchom:

```sh
xattr -dr com.apple.quarantine "/Applications/Desk 2.app"
```

## Budowanie ze źródeł

Zainstaluj `pnpm`, Rust i Tauri, a następnie uruchom:

```sh
pnpm install
pnpm build
```

## Tryb deweloperski

Używaj osobnej wersji deweloperskiej zamiast stabilnej. Korzysta ona z gniazda `tmux` `desk-dev`.

```sh
pnpm dev
```

Podgląd interfejsu w przeglądarce (bez Tauri, przykładowe dane): `pnpm dev:web`.

## Głosy lokalne

- **ZONOS3-Mini (domyślny na macOS, Windows i Linux):** domyślny polski głos **Piotr** (do wyboru także **Marek**, **Anna**, **Kasia**). Kod pomocnika jest na licencji **MIT**, a wagi i syntetyczne profile głosów na **Apache-2.0** — wolno używać w pracy i dla klientów. Wagi modelu (ok. 1,1 GB) pobierają się dopiero po kliknięciu przycisku.
- **Reverb-TTS (opcjonalny na macOS Apple Silicon) — Tylko do użytku niekomercyjnego:** Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini. Wagi podlegają licencji [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) (pobierane osobno, nie są dołączane do paczki).

## Licencja

MIT. Szczegóły dołączonych pomocników i opcjonalnych modeli w [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
