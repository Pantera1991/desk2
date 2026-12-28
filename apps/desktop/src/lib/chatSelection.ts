import { invoke } from "@tauri-apps/api/core";
import { eventKey, type KeyEventLike } from "./keys";
import type { AgentTurn, Block, Turn } from "./chatModel";
import { isMac } from "./platform";
import { isTauriRuntime } from "./runtime";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const OUTSIDE_FOCUS_SELECTOR = '[role="dialog"], dialog, [aria-modal="true"], .palette, .xterm, .session-browser, iframe';

/** True for editable text inputs/textareas/contenteditable elements where typing and Ctrl+A line-start apply. */
export function isTextField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has((el.type || "text").toLowerCase());
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * Whether a keydown event is "Select All" for chat:
 * - macOS: Cmd+A everywhere; Ctrl+A only when focus is NOT in a text field (in text fields macOS keeps line-start).
 * - Windows / Linux: Ctrl+A everywhere.
 */
export function isChatSelectAllKey(e: KeyEventLike, inTextField: boolean, mac: boolean = isMac()): boolean {
  if (e.altKey || e.shiftKey) return false;
  const k = eventKey(e);
  if (k !== "a" && e.code !== "KeyA") return false;
  if (mac) {
    if (e.metaKey && !e.ctrlKey) return true;
    if (!e.metaKey && e.ctrlKey && !inTextField) return true;
    return false;
  }
  return !e.metaKey && e.ctrlKey;
}

/** True when a chat composer has text that is not yet fully selected (first press selects the draft). */
export function shouldSelectComposerFirst(field: HTMLTextAreaElement): boolean {
  if (!field.value.length) return false;
  return field.selectionStart !== 0 || field.selectionEnd !== field.value.length;
}

/**
 * True when `talkEl` (one ChatPane's `.cx-talk`) owns the current keyboard focus or click selection,
 * and focus is not inside a dialog, terminal, file editor, browser pane, or another chat tile.
 */
export function chatOwnsSelectAll(
  talkEl: Element | null,
  activeEl: Element | null = typeof document === "undefined" ? null : document.activeElement,
  sel: Selection | null = typeof window === "undefined" ? null : window.getSelection(),
): boolean {
  if (!talkEl) return false;
  if (activeEl?.closest?.(OUTSIDE_FOCUS_SELECTOR)) return false;
  if (activeEl && activeEl !== document.body && activeEl !== document.documentElement) {
    return talkEl.contains(activeEl);
  }
  const anchor = sel?.anchorNode ?? null;
  if (!anchor) return false;
  const anchorEl = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
  if (anchorEl?.closest?.(OUTSIDE_FOCUS_SELECTOR)) return false;
  return talkEl.contains(anchor);
}

/**
 * ⌘A in Desk's window on macOS. The native monitor (mac_keys.rs) takes the key itself, so the page gets this call and no
 * keydown: one press, one Select All. A focused chat or terminal answers first; behind the lock nothing else may.
 */
export function selectAllPressed(locked: boolean): void {
  if (!locked) {
    const ask = new CustomEvent("desk-shortcut", { detail: "selectAll", cancelable: true });
    window.dispatchEvent(ask);
    if (ask.defaultPrevented) return;
  }
  defaultSelectAll();
}

/** Default fallback for macOS `desk-shortcut` `"selectAll"` outside chats and terminals (inputs, editors, dialogs). */
export function defaultSelectAll(
  activeEl: Element | null = typeof document === "undefined" ? null : document.activeElement,
): void {
  if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) {
    activeEl.select();
    return;
  }
  // A mockup of an agent has no origin of its own, so only macOS can select in it.
  if (activeEl instanceof HTMLIFrameElement && isTauriRuntime()) {
    void invoke("native_select_all").catch(console.error);
    return;
  }
  if (activeEl instanceof HTMLElement && activeEl.isContentEditable) {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(activeEl);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return;
  }
  const dialog = activeEl?.closest?.('[role="dialog"], dialog, [aria-modal="true"]');
  if (dialog) {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(dialog);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return;
  }
  document.execCommand?.("selectAll");
}

function fileBase(path: string): string {
  const clean = path.split("?")[0] ?? path;
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
}

function speakerForAgent(turn: AgentTurn, fallback: string, botName?: string): string {
  if (botName?.trim()) return botName.trim();
  const agent = (turn.agent ?? "").toLowerCase();
  if (agent === "claude") return "Claude";
  if (agent === "codex") return "Codex";
  if (agent === "gemini") return turn.program === "agy" ? "Antigravity" : "Gemini";
  if (agent === "opencode") return "OpenCode";
  if (agent === "agy" || agent === "antigravity") return "Antigravity";
  return fallback.trim() || "Agent";
}

function readableBlocks(blocks: readonly Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "text") {
      const text = block.text.trim();
      if (text) parts.push(text);
    } else if (block.kind === "peer") {
      const text = block.text.trim();
      if (text) parts.push(`[${block.from}]: ${text}`);
    }
  }
  return parts.join("\n\n");
}

/**
 * Formats the entire conversation directly from thread data (including offscreen / unrendered older turns)
 * in chronological order, split cleanly by speaker ("Ty" vs agent), free of button labels, line numbers,
 * timestamps, and hidden UI elements.
 */
export function formatChatTranscript(
  turns: readonly Turn[],
  opts: { userLabel?: string; agentLabel?: string; botName?: string; threadError?: string | null } = {},
): string {
  const userLabel = opts.userLabel?.trim() || "Ty";
  const agentLabel = opts.agentLabel?.trim() || "Agent";
  const sections: string[] = [];
  let lastAgentError = "";

  for (const turn of turns) {
    if (turn.role === "shell") {
      const out = turn.output.trimEnd();
      const body = out ? `$ ${turn.command}\n${out}` : `$ ${turn.command}`;
      sections.push(`${userLabel}:\n${body}`);
      continue;
    }
    if (turn.role === "user") {
      const text = turn.text.trim();
      const body = text || (turn.attachments.length ? turn.attachments.map((p) => `[${fileBase(p)}]`).join(", ") : "");
      if (body) sections.push(`${userLabel}:\n${body}`);
      continue;
    }
    const text = readableBlocks(turn.blocks);
    const err = turn.error?.trim() ?? "";
    lastAgentError = err;
    const pieces: string[] = [];
    if (text) pieces.push(text);
    if (err && err !== text) pieces.push(err);
    const body = pieces.join("\n\n");
    if (body) {
      const speaker = speakerForAgent(turn, agentLabel, opts.botName);
      sections.push(`${speaker}:\n${body}`);
    }
  }

  const threadErr = opts.threadError?.trim() ?? "";
  if (threadErr && threadErr !== lastAgentError) {
    sections.push(`${agentLabel}:\n${threadErr}`);
  }

  return sections.join("\n\n");
}
