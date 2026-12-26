import { isMac } from "@/lib/platform";

const NON_TEXT = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

/** The macOS menu has no Select All (it would act on the page instead of the terminal), so ⌘A of text fields is handled here. */
export function startSelectAll(mac: boolean = isMac()): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!mac || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || e.key.toLowerCase() !== "a") return;
    const el = e.target;
    const textInput = el instanceof HTMLInputElement && !NON_TEXT.has((el.type || "text").toLowerCase());
    if (!(el instanceof HTMLTextAreaElement || textInput) || el.closest(".xterm, .cx-talk")) return;
    e.preventDefault();
    el.select();
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
