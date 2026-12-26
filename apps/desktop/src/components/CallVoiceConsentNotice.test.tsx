// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CallVoiceStatus, Layout } from "@desk2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { CallVoiceConsentNotice } from "./CallVoiceConsentNotice";

const desk = vi.hoisted(() => ({
  layout: null as unknown as Layout,
  updateLayout: vi.fn(async (_patch: object) => {}),
}));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ ...desk }),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

let root: Root;
let host: HTMLDivElement;
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

async function show(locked = false) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CallVoiceConsentNotice locked={locked} />
      </QueryClientProvider>,
    ),
  );
  await wait();
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  desk.updateLayout.mockReset().mockResolvedValue(undefined);
  desk.layout = { ...(await api.bootstrap()).layout, callVoice: "auto", callVoiceConsent: "" };
  setPrefs({ lang: "pl" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const needsConsentStatus: CallVoiceStatus = {
  choice: "auto",
  consent: "",
  effective: "local",
  reason: "waiting_consent",
  needsConsent: true,
  codexReady: true,
};

describe("CallVoiceConsentNotice", () => {
  it("asks once before sending call audio to OpenAI and remembers 'Rozmawiaj przez ChatGPT'", async () => {
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue(needsConsentStatus);
    await show();
    const card = host.querySelector('[data-kind="call-voice-consent"]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("OpenAI");
    const buttons = [...card!.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Rozmawiaj przez ChatGPT",
      "Zostań przy głosie na komputerze",
    ]);
    await act(async () => buttons[0].click());
    expect(desk.updateLayout).toHaveBeenCalledWith({ callVoiceConsent: "allow" });
  });

  it("remembers 'Zostań przy głosie na komputerze' and switches to local", async () => {
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue(needsConsentStatus);
    await show();
    const buttons = [...host.querySelectorAll("button")];
    await act(async () => buttons[1].click());
    expect(desk.updateLayout).toHaveBeenCalledWith({ callVoice: "local", callVoiceConsent: "deny" });
  });

  it("stays hidden when already answered, local, locked, or Codex is not ready", async () => {
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue(needsConsentStatus);
    await show(true);
    expect(host.querySelector('[data-kind="call-voice-consent"]')).toBeNull();

    desk.layout = { ...desk.layout, callVoiceConsent: "allow" };
    await show(false);
    expect(host.querySelector('[data-kind="call-voice-consent"]')).toBeNull();

    desk.layout = { ...desk.layout, callVoice: "local", callVoiceConsent: "" };
    await show(false);
    expect(host.querySelector('[data-kind="call-voice-consent"]')).toBeNull();

    desk.layout = { ...desk.layout, callVoice: "auto", callVoiceConsent: "" };
    vi.spyOn(api, "callVoiceStatus").mockResolvedValue({
      ...needsConsentStatus,
      reason: "codex_missing",
      needsConsent: false,
      codexReady: false,
    });
    await show(false);
    expect(host.querySelector('[data-kind="call-voice-consent"]')).toBeNull();
  });
});
