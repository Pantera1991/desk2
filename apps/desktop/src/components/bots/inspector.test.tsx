// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot } from "@desk2/protocol";
import { draftFromSpec, specFromDraft } from "@/routes/automationsModel";
import { BotInspector, type BotInspectorProps } from "./BotInspector";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

const bot = (id: string): Bot => ({
  ...specFromDraft({ ...draftFromSpec(""), name: id, prompt: "Pomagaj", kind: "manual" }), id, createdMs: 1, avatar: "bot-fix", triggers: [{ kind: "manual" }],
});
const update = vi.fn(async () => {});
const saveMemory = vi.fn(async () => {});
const toast = vi.fn();
let host: HTMLDivElement;
let root: Root;

const show = (over: Partial<BotInspectorProps> = {}) => act(async () => root.render(
  <QueryClientProvider client={new QueryClient()}>
    <BotInspector bot={bot("bot-1")} runs={[]} memory="- stary fakt" memoryLoading={false} workspaceDir="" turns={[]} accounts={[]} runningBot={false} smtpReady={false}
      tab="overview" onTabChange={() => {}} onClose={() => {}} onEdit={() => {}} onUpdateSpec={update} onAddSchedule={async () => {}} onRemoveSchedule={async () => {}}
      onTogglePaused={async () => {}} onRunNow={async () => {}} onSaveMemory={saveMemory} onOpenBrowser={() => {}} onOpenWorkspace={() => {}} onCopyWebhook={async () => {}}
      onOpenRun={() => {}} askRoutine={null} onAskedRoutine={() => {}} onSample={() => {}} tr={(s) => s} toast={toast} {...over} />
  </QueryClientProvider>,
));
const click = (text: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!.click());
const write = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const raw = () => host.querySelector<HTMLTextAreaElement>(".bots-mem-raw");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("says where to set up the mail when there is nothing to send it with, and asks for an address only beside its field", async () => {
  await show({ tab: "routines" });
  await click("E-mail");
  expect(toast).toHaveBeenCalledWith("Najpierw ustaw wysyłanie poczty: Automatyzacje → Kanały automatyzacji. Potem włącz tu „E-mail”.");
  expect(update).not.toHaveBeenCalled();
  await show({ tab: "routines", smtpReady: true });
  await click("E-mail");
  expect(toast).toHaveBeenLastCalledWith("Wpisz adres e-mail odbiorcy poniżej, a potem włącz kanał.");
  await write(host.querySelector<HTMLInputElement>('input[placeholder^="E-mail odbiorcy"]')!, "raporty@example.test");
  await click("E-mail");
  expect(update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ emailTo: "raporty@example.test" }));
});

it("keeps an unsaved MEMORY.md through another bot and another screen, until it is saved or undone", async () => {
  await show({ tab: "memory" });
  await click("Markdown");
  await write(raw()!, "- nowy fakt");
  // Another bot has its own file.
  await show({ tab: "memory", bot: bot("bot-2"), memory: "- drugi" });
  expect(raw()).toBeNull();
  // Another screen and back.
  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ tab: "memory" });
  expect(raw()!.value).toBe("- nowy fakt");
  expect(host.textContent).toContain("Niezapisane zmiany");
  // The bot has written to the file meanwhile.
  await show({ tab: "memory", memory: "- stary fakt\n- od bota" });
  expect(raw()!.value).toBe("- nowy fakt");
  expect(host.textContent).toContain("Plik zmienił się w międzyczasie.");
  await click("Cofnij");
  expect(raw()!.value).toBe("- stary fakt\n- od bota");
  await write(raw()!, "- wersja do zapisu");
  await click("Zapisz");
  expect(saveMemory).toHaveBeenCalledWith(expect.anything(), "- wersja do zapisu");
  await show({ tab: "memory", memory: "- wersja do zapisu" });
  expect(host.textContent).not.toContain("Niezapisane zmiany");
});
