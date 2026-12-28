/** Control characters without tab and the line ends, and the private codes AppKit has for keys such as End and F5. */
const STRAY = /^[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uf700-\uf7ff]+$/;

/**
 * On macOS a key without a letter (End, Home, Page Down) can reach the page only as a control character, and WebKit
 * types it as text: End is U+0004 (M-41). Here, for every field and editor of the page. Pasted text has another
 * `inputType`, and a terminal reads the keys itself.
 */
export function startStrayKeys(): () => void {
  const onInput = (e: InputEvent) => {
    if (e.inputType !== "insertText" || !e.data || !STRAY.test(e.data)) return;
    if (e.target instanceof Element && e.target.closest(".xterm")) return;
    e.preventDefault();
  };
  window.addEventListener("beforeinput", onInput, true);
  return () => window.removeEventListener("beforeinput", onInput, true);
}
