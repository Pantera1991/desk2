// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StatusBar } from "./StatusBar";
import { api } from "@/lib/api";
import { routingApi } from "@/lib/routing";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ layout: { statusBar: true }, states: [], sessions: [] }) }));
vi.mock("@/state/wake", () => ({ WakeChip: () => null }));
vi.mock("./thermalStatus", () => ({ useThermal: () => ({ data: null }), useThermalNews: () => {} }));
vi.mock("./workStatus", () => ({ useWork: () => ({ data: null }) }));
vi.mock("./BackgroundPanel", () => ({ BackgroundChip: () => null }));
vi.mock("@/lib/api", async (orig) => {
  const mod = await orig<typeof import("@/lib/api")>();
  return { ...mod, isTauriRuntime: () => true };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(routingApi, "status").mockResolvedValue({ ports: [], downloaded: null, activeBackground: 0 });
  vi.spyOn(api, "serversLoad").mockResolvedValue({ hosts: [] } as never);
  vi.spyOn(api, "dockerSnapshot").mockResolvedValue({ groups: [] } as never);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("shows labeled windows for every agent and forces a fresh read on refresh click", async () => {
  const usage = vi.spyOn(api, "usage").mockResolvedValue([
    { agent: "claude", windows: [{ label: "5h", usedPercent: 4, resetsAt: 0 }, { label: "7d", usedPercent: 45, resetsAt: 0 }] },
    { agent: "codex", windows: [{ label: "5h", usedPercent: 12, resetsAt: 0 }, { label: "7d", usedPercent: 2, resetsAt: 0 }] },
    { agent: "agy", windows: [{ label: "7d", usedPercent: 100, resetsAt: 0 }] },
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><StatusBar coffee="off" locked={false} /></QueryClientProvider>));
  await act(() => vi.waitFor(() => expect(host.textContent).toContain("5h 4% · 7d 45%")));
  expect(host.textContent).toContain("5h 12% · 7d 2%");
  expect(host.textContent).toContain("7d 100%");
  expect(host.textContent).not.toContain("5h 0%");

  expect(usage.mock.calls[0]?.[0]).not.toContain("gemini");
  expect(usage.mock.calls[0]?.[0]).toContain("agy");
  expect(usage.mock.calls[0]?.[1]).toBe(false);
  const refresh = host.querySelector<HTMLButtonElement>('[aria-label="Odśwież limity"]')!;
  await act(async () => refresh.click());
  await act(() => vi.waitFor(() => expect(usage.mock.calls.some((call) => call[1] === true)).toBe(true)));
});
