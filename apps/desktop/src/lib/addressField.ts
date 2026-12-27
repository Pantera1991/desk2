import { useMemo, type FocusEvent, type MouseEvent } from "react";

/**
 * The press that brings the cursor to an address selects all of it; the next one puts the cursor in the text.
 * For every address field: WebKit sends mousedown before focus, and when the button goes up it drops a selection made
 * on focus. So that press only selects. Coming back from a web page the focus can also arrive just before the press.
 */
export function useAddressSelect() {
  return useMemo(() => {
    let since: number | null = null;
    return {
      onFocus: (e: FocusEvent<HTMLInputElement>) => {
        since = performance.now();
        e.currentTarget.select();
      },
      onBlur: () => { since = null; },
      onMouseDown: (e: MouseEvent<HTMLInputElement>) => {
        if (e.button !== 0) return;
        if (since !== null && performance.now() - since > 100) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.select();
      },
    };
  }, []);
}
