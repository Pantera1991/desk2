import { isMac } from "./platform";

/** How to get tmux, in one command to paste into a terminal. Desk detects it automatically once installed. */
export const tmuxCommand = (mac = isMac()): string => (mac ? "brew install tmux" : "sudo apt install tmux");

/** What does not work without tmux, and what to do about it. */
export function tmuxText(what: "flow" | "swarm" | "call", tr: (text: string) => string, mac = isMac()): string {
  return [
    what === "swarm"
      ? tr("Rój potrzebuje programu tmux, a na tym komputerze go nie ma.")
      : what === "flow"
        ? tr("Workflow potrzebuje programu tmux, a na tym komputerze go nie ma.")
        : tr("Połączenia z sesją potrzebują programu tmux, a na tym komputerze go nie ma."),
    mac
      ? tr("Wklej to polecenie w Terminalu (potrzebny jest Homebrew) — Desk wykryje tmux automatycznie po instalacji.")
      : tr("Wklej to polecenie w terminalu (w innej dystrybucji użyj jej menedżera pakietów) — Desk wykryje tmux automatycznie po instalacji."),
  ].join(" ");
}
