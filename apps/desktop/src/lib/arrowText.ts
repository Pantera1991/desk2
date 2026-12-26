/** Function keys as AppKit writes them (NSEvent.h). The Apple logo, U+F8FF, is a character of the person. */
const FUNCTION_KEYS = /^[\uf700-\uf7ff]+$/;
const ARROWS: Record<string, [direction: string, by: string]> = {
  "\uf700": ["backward", "line"],
  "\uf701": ["forward", "line"],
  "\uf702": ["backward", "character"],
  "\uf703": ["forward", "character"],
};

/**
 * macOS sometimes hands an arrow over as text instead of a move, and WebKit writes it into the field as an empty box.
 * Here the character is stopped and the cursor moves as the key asked. A terminal has its own keys.
 */
export function startArrowText(): () => void {
  let last: KeyboardEvent | null = null;
  const onKey = (e: KeyboardEvent) => { last = e; };
  const onInput = (e: InputEvent) => {
    if (e.inputType !== "insertText" || !e.data || !FUNCTION_KEYS.test(e.data)) return;
    if (e.target instanceof Element && e.target.closest(".xterm")) return;
    e.preventDefault();
    const move = ARROWS[e.data];
    // The app has used the key itself, for a list or for an earlier message.
    if (!move || last?.defaultPrevented) return;
    window.getSelection()?.modify(last?.shiftKey ? "extend" : "move", ...move);
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("beforeinput", onInput, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("beforeinput", onInput, true);
  };
}
