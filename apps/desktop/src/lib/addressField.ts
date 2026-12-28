import { useMemo, useRef } from "react";

/**
 * The press that brings the keyboard to an address selects all of it; the next one puts the cursor in the text.
 * For every address field beside a native page. When such a page takes the keyboard, the field stays the active element
 * of Desk's own page: WebKit sends it `blur` without `focusout`, which is all React listens to, and on the way back the
 * press comes before the focus. So the hook listens to the field itself and never asks the clock (M-11).
 *
 * `enter` and `leave`: the field has the keyboard, or has lost it. A text typed in it does not leave with the keyboard,
 * only when another field takes the focus.
 */
export function useAddressSelect(on: { enter: () => void; leave: () => void }) {
  const latest = useRef(on);
  latest.current = on;
  return useMemo(() => {
    let forget: (() => void) | undefined;
    /** The keyboard is here since a press, a key or a focus that Desk gave. */
    let owns = false;
    /** The window or the native page beside took the keyboard, not another field. */
    let away = false;
    let typed = false;
    return (el: HTMLInputElement | null) => {
      forget?.();
      forget = undefined;
      if (!el) return;
      const listeners = {
        focus: () => latest.current.enter(),
        focusin: () => {
          if (!away) {
            owns = true;
            el.select();
          }
          away = false;
        },
        blur: () => {
          owns = false;
          away = document.activeElement === el;
          if (!typed) latest.current.leave();
        },
        focusout: () => {
          if (document.activeElement === el) return;
          typed = false;
          latest.current.leave();
        },
        keydown: () => { owns = true; },
        input: () => { typed = true; },
        mousedown: (e: Event) => {
          if ((e as MouseEvent).button !== 0 || owns) return;
          // WebKit drops a selection made on focus when the button goes up, so this press only selects.
          e.preventDefault();
          el.focus();
          el.select();
          owns = true;
        },
      };
      for (const [type, listener] of Object.entries(listeners)) el.addEventListener(type, listener);
      forget = () => { for (const [type, listener] of Object.entries(listeners)) el.removeEventListener(type, listener); };
    };
  }, []);
}
