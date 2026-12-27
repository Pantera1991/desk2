import { isMac } from "./platform";

/** How to get tmux, in one command to paste into a terminal. Desk looks for it when it starts. */
export const tmuxCommand = (mac = isMac()): string => (mac ? "brew install tmux" : "sudo apt install tmux");

/** What does not work without tmux, and what to do about it. */
export function tmuxText(what: "flow" | "call", tr: (text: string) => string, mac = isMac()): string {
  return [
    what === "flow"
      ? tr("Workflow potrzebuje programu tmux, a na tym komputerze go nie ma.")
      : tr("Połączenia z sesją potrzebują programu tmux, a na tym komputerze go nie ma."),
    mac
      ? tr("Wklej to polecenie w Terminalu (potrzebny jest Homebrew), a potem uruchom Desk ponownie.")
      : tr("Wklej to polecenie w terminalu (w innej dystrybucji użyj jej menedżera pakietów), a potem uruchom Desk ponownie."),
  ].join(" ");
}
