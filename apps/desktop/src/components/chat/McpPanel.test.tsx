// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { McpOperation, McpServer } from "@/lib/chatMcp";
import { McpPanel } from "./McpPanel";

vi.mock("@/dc/useTr", () => ({ useTr: () => (s: string) => s }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

type Props = ComponentProps<typeof McpPanel>;
const show = (props: Partial<Props>) => act(async () => {
  root.render(<McpPanel configured={[]} disabled={[]} manage close={() => {}} request={{}} {...props} />);
});
const names = () => [...host.querySelectorAll(".cx-mcp-server strong")].map((row) => row.textContent);
const row = (name: string) => [...host.querySelectorAll(".cx-mcp-server")].find((el) => el.querySelector("strong")?.textContent === name)!;
const button = (name: string, label: string) => [...row(name).querySelectorAll("button")].find((b) => b.textContent === label);

const SERVERS: McpServer[] = [
  { name: "on", status: "connected" },
  { name: "off", status: "disabled" },
  { name: "broken", status: "failed", reason: "missing" },
  { name: "starting", status: "pending" },
  { name: "login", status: "auth" },
];

it("puts the servers that need the person first and names the reason of a failure", async () => {
  await show({ load: async () => SERVERS });
  expect(names()).toEqual(["login", "broken", "starting", "on", "off"]);
  expect(row("broken").textContent).toContain("Nie znaleziono programu serwera.");
  expect(button("login", "Zaloguj")).toBeDefined();
  expect(button("on", "Zaloguj")).toBeUndefined();
  expect(button("off", "Włącz")).toBeDefined();
});

it("signs in and follows the state until the server is connected", async () => {
  let status: McpServer["status"] = "auth";
  const load = vi.fn(async (_operation?: McpOperation): Promise<McpServer[]> => [{ name: "login", status }]);
  await show({ load });
  await act(async () => button("login", "Zaloguj")!.click());
  expect(load).toHaveBeenLastCalledWith({ action: "authenticate", name: "login" });
  expect(host.textContent).toContain("Dokończ logowanie w przeglądarce.");

  status = "connected";
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(row("login").textContent).toContain("Połączony");
  expect(host.textContent).not.toContain("Dokończ logowanie");
  const calls = load.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(9000));
  expect(load).toHaveBeenCalledTimes(calls);
});

it("keeps the buttons usable during a background refresh and runs what was clicked then", async () => {
  let finish = () => {};
  const load = vi.fn((_operation?: McpOperation) => Promise.resolve([{ name: "slow", status: "pending" }] as McpServer[]));
  await show({ load });
  load.mockImplementationOnce(() => new Promise((done) => { finish = () => done([{ name: "slow", status: "pending" }]); }));
  await act(() => vi.advanceTimersByTimeAsync(3000));

  const reconnect = button("slow", "Połącz ponownie")!;
  expect(reconnect.disabled).toBe(false);
  await act(async () => reconnect.click());
  expect(load).not.toHaveBeenCalledWith({ action: "reconnect", name: "slow" });
  await act(async () => finish());
  expect(load).toHaveBeenCalledWith({ action: "reconnect", name: "slow" });
});

it("shows only the configuration, and says so, when the agent does not report connections", async () => {
  await show({ configured: ["docs"], disabled: [] });
  expect(host.textContent).toContain("Desk pokazuje znaną konfigurację.");
  expect(row("docs").textContent).toContain("Stan połączenia nieznany");
  expect(row("docs").querySelector("button")).toBeNull();
});

it("shows Wymaga logowania without an error after enabling/reconnecting, and keeps real refusals visible (N-2)", async () => {
  let state: McpServer[] = [
    { name: "claude.ai Asana", status: "disabled" },
    { name: "broken", status: "failed", reason: "connection" },
  ];
  const load = vi.fn(async (operation?: McpOperation): Promise<McpServer[]> => {
    if (operation?.name === "claude.ai Asana" && (operation.action === "enable" || operation.action === "reconnect")) {
      state = [{ name: "claude.ai Asana", status: "auth" }, state[1]];
      return state;
    }
    if (operation?.name === "broken" && operation.action === "reconnect") {
      throw "Claude odrzucił tę operację. Sprawdź serwer poleceniem /mcp w terminalu Claude.";
    }
    return state;
  });

  await show({ load });
  await act(async () => button("claude.ai Asana", "Włącz")!.click());
  expect(row("claude.ai Asana").textContent).toContain("Wymaga logowania");
  expect(host.textContent).not.toContain("Claude odrzucił tę operację");

  await act(async () => button("claude.ai Asana", "Połącz ponownie")!.click());
  expect(row("claude.ai Asana").textContent).toContain("Wymaga logowania");
  expect(host.textContent).not.toContain("Claude odrzucił tę operację");

  await act(async () => button("broken", "Połącz ponownie")!.click());
  expect(host.textContent).toContain("Claude odrzucił tę operację");
});
