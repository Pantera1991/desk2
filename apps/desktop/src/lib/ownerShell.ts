import type { ChatState, ShellTurn, Turn } from "./chatModel";

/** Parsed state of raw (untrimmed) composer text for the "!" owner shell shortcut. */
export type OwnerShellInput =
  | { kind: "shell"; command: string }
  | { kind: "escaped"; text: string }
  | { kind: "normal" };

/**
 * Recognizes the owner shell prefix on raw, untrimmed composer text:
 * - Starts with "!" (no leading whitespace): shell mode; empty command when nothing follows "!".
 * - Starts with "\\!": escaped plain message (strip the single leading backslash).
 * - Anything else (including " !cmd" with leading space): normal message.
 */
export function parseOwnerShell(rawDraft: string): OwnerShellInput {
  if (rawDraft.startsWith("!")) {
    return { kind: "shell", command: rawDraft.slice(1).trim() };
  }
  if (rawDraft.startsWith("\\!")) {
    return { kind: "escaped", text: rawDraft.slice(1) };
  }
  return { kind: "normal" };
}

/** True when any owner shell command in this conversation is still running. */
export function hasRunningShell(chat: Pick<ChatState, "turns"> | null | undefined): boolean {
  return Boolean(chat?.turns.some((t) => t.role === "shell" && t.status === "running"));
}

/** Finished owner shell commands whose result has not yet been handed to the agent. */
export function undeliveredShells(turns: readonly Turn[]): ShellTurn[] {
  return turns.filter((t): t is ShellTurn => t.role === "shell" && t.status !== "running" && !t.delivered);
}

/**
 * Formats finished owner shell command results as a clearly attributed context block
 * attached to the owner's next message to the agent.
 */
export function formatOwnerShellNote(shells: readonly ShellTurn[]): string {
  if (!shells.length) return "";
  return shells
    .map((s) => {
      const status = s.stopped
        ? "zatrzymano przez właściciela / stopped by owner"
        : s.exitCode !== null
          ? String(s.exitCode)
          : "błąd uruchomienia / launch failed";
      const out = s.output.trimEnd();
      const lines = [
        "[Polecenie uruchomił właściciel / Command run by the owner]",
        `Katalog / Directory: ${s.cwd}`,
        `Polecenie / Command: ${s.command}`,
        `Kod wyjścia / Exit code: ${status}`,
        "Wynik / Output:",
        out || "(brak wyniku / no output)",
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}
