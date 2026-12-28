export function isMac(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /mac|iphone|ipad/i.test(platform);
}

/**
 * The mockup writes shortcuts with ⌘. On Windows and Linux the same chord is Ctrl+Shift (plain Ctrl
 * belongs to the terminal), so "⌘P" becomes "Ctrl+Shift+P".
 */
export function fmtKey(chord: string, mac: boolean = isMac()): string {
  return fmtHint(chord, mac);
}

/** Replaces every ⌘ in a free-form hint, e.g. the palette footer. */
export function fmtHint(text: string, mac: boolean = isMac()): string {
  if (mac) return text;
  return text
    .replace(/⌘`/g, "Ctrl+`")
    .replace(/⌘⇧T/g, "Ctrl+Shift+Alt+T")
    .replace(/⌘⇧Q/g, "Ctrl+Shift+Backspace")
    // Undo and redo belong to the text field, not to Desk, so they are the ones of the system.
    .replace(/⇧⌘Z|⌘⇧Z/g, "Ctrl+Shift+Z")
    .replace(/⌘Z/g, "Ctrl+Z")
    .replace(/⌘⇧?/g, "Ctrl+Shift+")
    .replace(/⌥/g, "Alt+");
}

/** True when the keyboard event is the Desk modifier: ⌘ on macOS, Ctrl+Shift elsewhere. */
export function hasDeskModifier(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey">, mac: boolean = isMac()): boolean {
  return mac ? e.metaKey : e.ctrlKey && e.shiftKey;
}

type AltGrEvent = Partial<Pick<KeyboardEvent, "ctrlKey" | "altKey" | "target" | "getModifierState">>;

/** The left Alt is held. With the AltGr key itself only the right one is. */
let leftAlt = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => { if (e.code === "AltLeft") leftAlt = true; }, true);
  window.addEventListener("keyup", (e) => { if (e.code === "AltLeft") leftAlt = false; }, true);
  window.addEventListener("blur", () => { leftAlt = false; });
}

const typing = (el: EventTarget | null | undefined) =>
  typeof HTMLElement !== "undefined" && el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * Ctrl+Alt that Windows reports as AltGr. When a key gives a character with AltGr (on the Polish keyboard L, E, U and
 * others), the web view says AltGraph instead of Ctrl and Alt, also when Ctrl and the left Alt are held (W-22). In a
 * field the right Alt writes a letter, so there only the left one counts.
 */
export function isAltGrChord(e: AltGrEvent, windows: boolean = isWindows()): boolean {
  return windows && !e.ctrlKey && !e.altKey && !!e.getModifierState?.("AltGraph") && (leftAlt || !typing(e.target));
}

/** Linux has no system face check: Desk unlocks there with the account password only. */
export function isLinux(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /linux/i.test(platform);
}

export function isWindows(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /^win/i.test(platform);
}
