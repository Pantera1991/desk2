// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { registerFileDrop } from "./dropPath";

vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true }));
vi.mock("./platform", async (load) => ({ ...(await load<object>()), isMac: () => true }));

afterEach(() => { clearMocks(); vi.restoreAllMocks(); });

it("hears a Finder drop, which Tauri sends to the webview and not to the window", async () => {
  type Listen = { event: string; target: { kind: string; label?: string }; handler: number };
  const heard: Listen[] = [];
  mockWindows("main");
  mockIPC((cmd, args) => {
    if (cmd === "plugin:event|listen") heard.push(args as Listen);
    return heard.length;
  });
  const { startFileDrops } = await import("./fileDrops");
  startFileDrops();
  await vi.waitFor(() => expect(heard.map((l) => l.event)).toContain("tauri://drag-drop"));

  const tile = document.createElement("div");
  const received = vi.fn();
  registerFileDrop(tile, received);
  document.elementFromPoint = () => tile;
  // What tauri 2.12 does with `unstable`: `emit_to_webview`, so targets of the kind Window get nothing.
  const internals = (window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, e: unknown) => void } }).__TAURI_INTERNALS__;
  for (const l of heard) {
    if (l.event !== "tauri://drag-drop" || !["Webview", "WebviewWindow"].includes(l.target.kind) || l.target.label !== "main") continue;
    internals.runCallback(l.handler, { event: l.event, id: 1, payload: { paths: ["/tmp/a b.txt"], position: { x: 5, y: 6 } } });
  }
  expect(received).toHaveBeenCalledWith(["/tmp/a b.txt"]);
});
