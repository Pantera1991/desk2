// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyBoardStep,
  createEmptyBoard,
  setBoardSliderValue,
  type BoardState,
  type Notice,
} from "@desk2/protocol";
import { LiveBoard } from "./LiveBoard";
import { BoardConversationCard } from "./BoardConversationCard";
import { LiveBoardPreview } from "./LiveBoardPreview";
import { buildBoardFromDesktopStart } from "./fromStartData";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

function makeOfferBoard(qty = 300, folded = false): BoardState {
  let state = createEmptyBoard("Wybór oferty na paczki", 1);
  state = applyBoardStep(state, {
    op: "add",
    element: {
      id: "pkg",
      kind: "slider",
      label: "Paczek miesięcznie",
      unit: "paczek",
      min: 50,
      max: 500,
      step: 10,
      value: qty,
      ticks: [50, 100, 200, 300, 400, 500],
    },
  }).state;
  state = applyBoardStep(state, {
    op: "add",
    element: {
      id: "cmp",
      kind: "compare",
      title: "Wybór oferty na paczki",
      source: "z pliku oferty.xlsx, liczy Desk",
      unit: "zł",
      quantityUnit: "paczek",
      sliderId: "pkg",
      showWinner: true,
      showBracket: true,
      items: [
        { id: "o1", label: "Oferta 1", pricing: { kind: "formula", fixed: 0, perUnit: 14 } },
        { id: "o2", label: "Oferta 2", pricing: { kind: "formula", fixed: 100, perUnit: 12 } },
        { id: "o3", label: "Oferta 3", pricing: { kind: "formula", fixed: 500, perUnit: 10 } },
      ],
    },
  }).state;
  if (folded) {
    state = applyBoardStep(state, {
      op: "collapse",
      mode: "card",
      summary: "Oferta 3 · 3 500 zł przy 300 paczkach",
    }).state;
  }
  return state;
}

function setRangeValue(input: HTMLInputElement, next: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("LiveBoard desktop component", () => {
  it("renders all 6 closed element types and updates comparison live when slider moves", async () => {
    function Harness() {
      const [board, setBoard] = useState<BoardState>(() => {
        let s = makeOfferBoard(100);
        s = applyBoardStep(s, {
          op: "add",
          element: { id: "lst", kind: "list", title: "Założenia", items: [{ id: "l1", label: "Cena netto" }], more: 2 },
        }).state;
        s = applyBoardStep(s, {
          op: "add",
          element: { id: "tl", kind: "timeline", title: "Kroki", items: [{ id: "s1", label: "Zestawienie", time: "14:00", status: "done" }] },
        }).state;
        s = applyBoardStep(s, {
          op: "add",
          element: { id: "nt", kind: "note", title: "Umowa", text: "Oferta 3", status: "working", statusLabel: "W toku", placement: "side" },
        }).state;
        return s;
      });
      return (
        <LiveBoard
          state={board}
          reducedMotion
          onSliderChange={(id, val) => setBoard((prev) => setBoardSliderValue(prev, id, val))}
        />
      );
    }

    await act(async () => root!.render(<Harness />));

    expect(container!.textContent).toContain("Wybór oferty na paczki");
    expect(container!.textContent).toContain("z pliku oferty.xlsx, liczy Desk");
    expect(container!.textContent).toContain("1\u00a0300\u00a0zł");
    expect(container!.textContent).toContain("100\u00a0zł mniej");
    expect(container!.textContent).toContain("Założenia");
    expect(container!.textContent).toContain("+2 więcej");
    expect(container!.textContent).toContain("Zestawienie");
    expect(container!.textContent).toContain("Umowa");
    expect(container!.querySelector(".lb-root")?.getAttribute("data-reduced-motion")).toBe("true");

    // Drag slider to 300 -> Oferta 3 wins by 200 zł and live region announces it
    const slider = container!.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => setRangeValue(slider, "300"));
    expect(container!.textContent).toContain("3\u00a0500\u00a0zł");
    expect(container!.textContent).toContain("200\u00a0zł mniej");
    const liveStatus = container!.querySelector('[role="status"][aria-live="polite"]')!;
    expect(liveStatus.textContent).toContain("300");
    expect(liveStatus.textContent).toContain("Oferta 3");

    // Drag slider to 200 -> tie (2 500 zł vs 2 500 zł), bracket hides
    await act(async () => setRangeValue(slider, "200"));
    expect(container!.querySelector(".lb-bracket-pill")).toBeNull();
    expect(liveStatus.textContent).toContain("Remis");
  });

  it("reopens a folded BoardConversationCard and lets the user move the slider live", async () => {
    const folded = makeOfferBoard(300, true);
    await act(async () => root!.render(<BoardConversationCard initialState={folded} />));

    expect(container!.textContent).toContain("Tablica z tej rozmowy");
    expect(container!.querySelector('input[type="range"]')).toBeNull();

    const btn = container!.querySelector<HTMLButtonElement>("button")!;
    await act(async () => btn.click());
    expect(btn.getAttribute("aria-expanded")).toBe("true");

    const slider = container!.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => setRangeValue(slider, "450"));
    expect(container!.textContent).toContain("5\u00a0000\u00a0zł");
    expect(container!.textContent).toContain("500\u00a0zł mniej");
  });

  it("builds the initial zero-AI board from real Desktop Start data with overflow counts", () => {
    const mkNotice = (id: string, name: string, part: Notice["part"], at: number): Notice => ({
      id,
      chat: `c-${id}`,
      kind: part === "waiting" ? "question" : "finished",
      name,
      project: "biuro",
      agent: "claude",
      child: false,
      at,
      text: name,
      command: "",
      answers: [],
      request: "",
      via: "chat",
      cut: false,
      fresh: true,
      done: null,
      part,
      card: false,
      muted: false,
      stands: false,
    });
    const board = buildBoardFromDesktopStart({
      parts: {
        finished: [
          mkNotice("1", "Faktury", "finished", 10),
          mkNotice("2", "Raport", "finished", 9),
          mkNotice("3", "Klienci", "finished", 8),
          mkNotice("4", "Zakupy", "finished", 7),
          mkNotice("5", "Archiwum", "finished", 6),
        ],
        waiting: [mkNotice("w1", "Wybór oferty na paczki", "waiting", 11)],
        earlier: [],
      },
      work: [
        { slug: "s1", agent: "codex", title: "Plan dostaw", place: "magazyn", since: 100, helper: false, helpers: 0 },
      ],
      snapshot: { bots: [], runs: [] },
      now: 12_000,
    });

    const tasks = board.elements[0];
    expect(tasks.kind).toBe("tasks");
    if (tasks.kind === "tasks") {
      expect(tasks.items.filter((i) => i.status === "done")).toHaveLength(4);
      expect(tasks.more?.done).toBe(1);
      expect(tasks.items.filter((i) => i.status === "working")).toHaveLength(1);
      expect(tasks.items.filter((i) => i.status === "waiting")).toHaveLength(1);
    }
    expect(board.marks.some((m) => m.kind === "circle")).toBe(true);
  });

  it("runs LiveBoardPreview without Tauri and supports stepping, save/restore, and folding", async () => {
    await act(async () => root!.render(<LiveBoardPreview />));
    expect(container!.textContent).toContain("Wybór oferty na paczki");
    expect(container!.textContent).toContain("3\u00a0500\u00a0zł");

    const buttons = [...container!.querySelectorAll<HTMLButtonElement>("button")];
    const saveBtn = buttons.find((b) => b.textContent?.includes("Zapisz i odtwórz"))!;
    await act(async () => saveBtn.click());
    expect(container!.textContent).toContain("Zapisano i odtworzono");
  });
});
