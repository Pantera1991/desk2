// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_CARD_KINDS, type ChatCardState } from "@desk2/protocol";
import { RichMarkdown } from "./RichMarkdown";
import { ChatCard, ChatCardProvider, resetAllCardDrafts, type ChatCardEnv } from "./cards";
import { SAMPLE_CARDS } from "@/lib/chatCards.test";

vi.mock("@/dc/useTr", () => ({ useTr: () => (s: string) => s }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }) }));
const copyMock = vi.fn<(t: string) => Promise<void>>(async () => {});
vi.mock("@/lib/clipboard", () => ({ copyText: (t: string) => copyMock(t) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetAllCardDrafts();
  copyMock.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const STATES: ChatCardState[] = ["gotowe", "rysuje", "brak", "bledne", "stare"];

function envOf(overrides: Partial<ChatCardEnv> = {}): ChatCardEnv {
  return {
    threadId: "t1",
    turnId: "a1",
    root: "/project",
    stale: false,
    streaming: false,
    animate: false,
    busy: false,
    sendMessage: vi.fn(),
    ...overrides,
  };
}

describe("ChatCard component matrix & behavior", () => {
  it("renders every card kind in every one of the 5 states without throwing", () => {
    for (const kind of CHAT_CARD_KINDS) {
      const raw = JSON.stringify(SAMPLE_CARDS[kind]);
      for (const state of STATES) {
        act(() => {
          root.render(
            <ChatCardProvider value={envOf({ stale: state === "stare" })}>
              <ChatCard raw={raw} stateOverride={state} cardKeyOverride={`${kind}:${state}`} />
            </ChatCardProvider>,
          );
        });
        expect(host.textContent?.length ?? 0, `${kind} in ${state}`).toBeGreaterThan(0);
        if (state === "rysuje") {
          expect(host.querySelector('[role="status"]')).not.toBeNull();
        } else if (state === "bledne") {
          expect(host.textContent).toContain("błędne dane");
        } else if (state === "brak") {
          expect(host.querySelector(".gbr")).not.toBeNull();
        } else {
          expect(host.querySelector(`section[data-k="${kind}"]`)).not.toBeNull();
        }
      }
    }
  });

  it("delays the streaming skeleton by ~300ms to avoid flicker", () => {
    vi.useFakeTimers();
    const partial = '{"karta":"prace","tytul":"Stan prac","pozycje":[';
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ streaming: true })}>
          <ChatCard raw={partial} streaming />
        </ChatCardProvider>,
      );
    });
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(host.querySelector('[role="status"]')).not.toBeNull();
  });

  it("handles two cards in one reply with independent keys and state", () => {
    const md = [
      "Oto dwie karty.",
      "",
      "```desk-karta",
      JSON.stringify(SAMPLE_CARDS.sprawy),
      "```",
      "",
      "```desk-karta",
      JSON.stringify(SAMPLE_CARDS.prace),
      "```",
    ].join("\n");
    act(() => {
      root.render(
        <ChatCardProvider value={envOf()}>
          <RichMarkdown text={md} />
        </ChatCardProvider>,
      );
    });
    expect(host.querySelectorAll("section.gk")).toHaveLength(2);
    expect(host.querySelector('section[data-k="sprawy"]')).not.toBeNull();
    expect(host.querySelector('section[data-k="prace"]')).not.toBeNull();
    expect(host.textContent).toContain("2 gotowe, 2 w toku, 1 stoi");
  });

  it("sends decision message exactly once despite rapid double-click and supports partial/busy queue", () => {
    const sendMessage = vi.fn();
    const raw = JSON.stringify(SAMPLE_CARDS.sprawy);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ busy: true, sendMessage })}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    // Pick only 1 of 3 items -> partial selection must still work and show unanswered count.
    const takBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Tak")!;
    act(() => {
      takBtn.click();
    });
    expect(host.textContent).toContain("Do kolejki");
    expect(host.textContent).toContain("Bez odpowiedzi: 2");
    expect(host.textContent).toContain("Filtr w archiwum: tak");

    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Wyślij odpowiedź")!;
    // Rapid double click inside one synchronous turn.
    act(() => {
      sendBtn.click();
      sendBtn.click();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith("Filtr w archiwum: tak");
    expect(host.textContent).toContain("Wysłane");
  });

  it("persists decision choices across unmount and remount (session switch / tile collapse)", () => {
    const raw = JSON.stringify(SAMPLE_CARDS.sprawy);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ threadId: "persist-thread", turnId: "t1" })}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    const dabBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Dąb")!;
    act(() => {
      dabBtn.click();
    });
    expect(dabBtn.getAttribute("aria-pressed")).toBe("true");

    // Simulate closing/switching away and coming back.
    act(() => root.unmount());
    root = createRoot(host);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ threadId: "persist-thread", turnId: "t1" })}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    const dabAfter = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Dąb")!;
    expect(dabAfter.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("Blat na zdjęciu: dąb");
  });

  it("disables decisions and sketch editing in older (stale) cards while keeping copy/text view active", () => {
    const raw = JSON.stringify(SAMPLE_CARDS.sprawy);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ stale: true })}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    const takBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Tak")!;
    expect(takBtn.disabled).toBe(true);
    expect(host.querySelector('button[aria-label="Kopiuj jako tekst"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Pokaż jako tekst"]')).not.toBeNull();
  });

  it("copies chart as a table and supports keyboard arrow navigation on chart slider", async () => {
    const raw = JSON.stringify(SAMPLE_CARDS.wykres);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf()}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    const slider = host.querySelector('[role="slider"]') as HTMLDivElement;
    expect(slider).not.toBeNull();
    act(() => {
      slider.focus();
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(slider.getAttribute("aria-valuenow")).toBe("1");
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(slider.getAttribute("aria-valuenow")).toBe("2");

    const copyBtn = host.querySelector('button[aria-label="Kopiuj jako tekst"]') as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(copyMock).toHaveBeenCalledTimes(1);
    expect(copyMock.mock.calls[0]?.[0]).toContain("Dzień\tBudowanie, min\tTesty, min");
  });

  it("renders drawing card without animation when historical and supports comment sending", async () => {
    const sendMessage = vi.fn();
    const raw = JSON.stringify(SAMPLE_CARDS.rysunek);
    act(() => {
      root.render(
        <ChatCardProvider value={envOf({ animate: false, sendMessage })}>
          <ChatCard raw={raw} />
        </ChatCardProvider>,
      );
    });
    expect(host.querySelector("svg.gry.rusza")).toBeNull();
    const openBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Dorysuj na szkicu"))!;
    act(() => {
      openBtn.click();
    });
    const input = host.querySelector('input[aria-label="Komentarz do szkicu"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "Powiększ szufladę");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Odeślij szkic")!;
    await act(async () => {
      sendBtn.click();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[0]).toBe("Powiększ szufladę");
  });

  it("renders a long conversation with 50 cards smoothly", () => {
    const cards = Array.from({ length: 50 }, (_, i) => {
      const kind = CHAT_CARD_KINDS[i % CHAT_CARD_KINDS.length]!;
      return SAMPLE_CARDS[kind];
    });
    const start = performance.now();
    act(() => {
      root.render(
        <ChatCardProvider value={envOf()}>
          <div>
            {cards.map((c, i) => (
              <ChatCard key={i} raw={JSON.stringify(c)} cardKeyOverride={`bench-${i}`} />
            ))}
          </div>
        </ChatCardProvider>,
      );
    });
    const elapsedMs = performance.now() - start;
    expect(host.querySelectorAll("section.gk")).toHaveLength(50);
    // Keep a generous CI threshold while asserting no pathological O(N^2) slowdown.
    expect(elapsedMs).toBeLessThan(2000);
    console.info(`[chatCards benchmark] 50 cards rendered in ${elapsedMs.toFixed(1)} ms`);
  });
});
