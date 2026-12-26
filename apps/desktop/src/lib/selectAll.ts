import { isMac } from "@/lib/platform";

/** The macOS menu has no Select All (it would act on the page instead of the terminal), so ⌘A of text fields is handled here. */
export function startSelectAll(mac: boolean = isMac()): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!mac || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || e.key.toLowerCase() !== "a") return;
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el.closest(".xterm, .cx-talk")) return;
    e.preventDefault();
    el.select();
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
