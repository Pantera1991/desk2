import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauriRuntime } from "@/lib/api";
import { isDropPathSupported, routeNativeDrop } from "@/lib/dropPath";

/**
 * Files dropped from Finder on Desk's own page. Listen on the webview, not on the window: Desk builds
 * Tauri with `unstable`, where the page is a child webview, and Tauri then sends its drops to the
 * webview only. A listener on `getCurrentWindow()` never hears them.
 */
export function startFileDrops(): void {
  if (!isTauriRuntime() || !isDropPathSupported()) return;
  const page = getCurrentWebview();
  if (page.label !== "main") return;
  void page.onDragDropEvent(({ payload }) => {
    if (payload.type === "drop") routeNativeDrop(payload.position, payload.paths);
  });
}
