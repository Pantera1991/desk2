// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChange, ProofView } from "@desk2/protocol";
import { answerParts } from "@/lib/answerParts";
import { api } from "@/lib/api";
import type { Block, ToolBlock } from "@/lib/chatModel";
import { registerVisibleChat } from "@/lib/visibleChats";
import { setPrefs } from "@/state/prefs";
import { ProofCard } from "@/components/ProofCard";
import { AnswerParts } from "./AnswerParts";
import { Counts } from "./DiffLines";
import { advanceStreamSplit, EMPTY_STREAM_STATE, RichMarkdown, streamTextLength } from "./RichMarkdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let reducedMotion = false;
let chatCounter = 0;

function mockMatchMedia() {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  reducedMotion = false;
  mockMatchMedia();
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const tr = (s: string) => s;

const makeEdit = (path: string, lineCount: number, status: ToolBlock["status"] = "ok"): ToolBlock => {
  const lines = Array.from({ length: lineCount }, (_, i) => `+line ${i + 1}`);
  const change: FileChange = { path, kind: "update", added: lineCount, removed: 0, hunks: [{ old: 1, new: 1, lines }] };
  return { kind: "tool", id: path, name: "Edit", input: JSON.stringify({ file_path: path }), status, changes: [change] };
};

/** A proof that passed so many milliseconds ago. */
const passedProof = (agoMs: number): ProofView => {
  const codeState = { head: "abc", dirty: false, fingerprint: "abc", label: "main" };
  return {
    projectRoot: "/p",
    cwd: "/p",
    codeState,
    discovered: [],
    confirmed: [],
    scriptChanges: {},
    needsConfirmation: false,
    overall: "passed",
    stale: false,
    run: {
      runId: "r1",
      projectRoot: "/p",
      cwd: "/p",
      codeState,
      startedAtMs: Date.now() - agoMs - 5_000,
      finishedAtMs: Date.now() - agoMs,
      checks: [],
    },
    testAudit: { baseRef: null, warnings: [] },
  };
};

describe("streaming text split and cleanup", () => {
  it("marks initial mounted text as settled and animates only newly arrived waves", () => {
    const s0 = advanceStreamSplit(EMPTY_STREAM_STATE, 0, 12, 1000);
    expect(s0).toEqual({ blockIndex: 0, settled: 12, length: 12, wave: 0, waveStartMs: 1000 });

    const s1 = advanceStreamSplit(s0, 0, 18, 1030);
    expect(s1).toEqual({ blockIndex: 0, settled: 12, length: 18, wave: 1, waveStartMs: 1030 });

    // Within the 140ms fade window, new words join the same single tail wave without restarting it.
    const s2 = advanceStreamSplit(s1, 0, 24, 1060);
    expect(s2).toEqual({ blockIndex: 0, settled: 12, length: 24, wave: 1, waveStartMs: 1030 });

    // Once the wave has finished fading in, prior words settle into plain text and a fresh wave starts.
    const s3 = advanceStreamSplit(s2, 0, 30, 1200);
    expect(s3).toEqual({ blockIndex: 0, settled: 24, length: 30, wave: 2, waveStartMs: 1200 });

    // Starting a new paragraph resets settled to 0 for that new block.
    const s4 = advanceStreamSplit(s3, 1, 7, 1250);
    expect(s4).toEqual({ blockIndex: 1, settled: 0, length: 7, wave: 3, waveStartMs: 1250 });

    expect(streamTextLength("Zobacz **nowe** ceny")).toBe("Zobacz nowe ceny".length);
  });

  it("wraps only fresh prose words while streaming, leaves code/tables untouched, and cleans up spans on finish", async () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);

    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie" streaming />));
    // Initial text on mount is already settled: no animation spans.
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);

    now = 1040;
    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa" streaming />));
    const fresh1 = [...host.querySelectorAll(".rm-fresh")];
    expect(fresh1.map((el) => el.textContent)).toEqual([" i kolejne słowa"]);
    expect(fresh1[0]?.classList.contains("rm-fresh-b")).toBe(true);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa");

    // Once the 140ms wave finishes, previously shown text settles into plain text and only new words animate.
    now = 1220;
    await act(async () => root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa oraz koniec." streaming />));
    const fresh2 = [...host.querySelectorAll(".rm-fresh")];
    expect(fresh2).toHaveLength(1);
    expect(fresh2.map((el) => el.textContent)).toEqual([" oraz koniec."]);
    expect(fresh2[0]?.classList.contains("rm-fresh-a")).toBe(true);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa oraz koniec.");

    // Code blocks and tables never receive .rm-fresh wrappers inside them.
    await act(async () =>
      root.render(
        <RichMarkdown
          text={"Pierwsze zdanie i kolejne słowa oraz koniec.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```"}
          streaming
        />,
      ),
    );
    expect(host.querySelectorAll("table .rm-fresh, pre .rm-fresh, code .rm-fresh")).toHaveLength(0);

    // Once streaming stops, all helper spans are removed so long conversations stay lean.
    await act(async () =>
      root.render(<RichMarkdown text="Pierwsze zdanie i kolejne słowa oraz koniec." streaming={false} />),
    );
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);
    expect(host.textContent).toBe("Pierwsze zdanie i kolejne słowa oraz koniec.");
  });
});

describe("stable step keys when grouping", () => {
  it("keeps the quiet group key and individual step keys stable as more steps arrive", () => {
    const r1: Block = { kind: "tool", id: "t1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" };
    const r2: Block = { kind: "tool", id: "t2", name: "Read", input: '{"file_path":"/p/b.ts"}', status: "running" };
    const s1: Block = { kind: "tool", id: "t3", name: "Grep", input: '{"pattern":"cena"}', status: "ok" };

    const p1 = answerParts([r1], { view: "normal", root: "/p", running: true, tr });
    const p2 = answerParts([{ ...r1, status: "ok" }, r2], { view: "normal", root: "/p", running: true, tr });
    const p3 = answerParts([{ ...r1, status: "ok" }, { ...r2, status: "ok" }, s1, { kind: "text", text: "Gotowe." }], {
      view: "normal",
      root: "/p",
      running: false,
      tr,
    });

    expect(p1[0]?.kind).toBe("quiet");
    expect(p2[0]?.key).toBe(p1[0]?.key);
    expect(p3[0]?.key).toBe(p1[0]?.key);
    if (p2[0]?.kind === "quiet" && p3[0]?.kind === "quiet") {
      expect(p3[0].steps[0]?.key).toBe(p2[0].steps[0]?.key);
      expect(p3[0].steps[1]?.key).toBe(p2[0].steps[1]?.key);
    }
  });
});

describe("old conversations, reduced motion, hidden tiles, and single active shimmer", () => {
  const draw = (blocks: Block[], more: Partial<ComponentProps<typeof AnswerParts>> = {}) =>
    act(async () =>
      root.render(
        <AnswerParts
          chatId={`chat-${++chatCounter}`}
          turnId="t1"
          blocks={blocks}
          view="normal"
          root="/p"
          running={false}
          {...more}
        />,
      ),
    );

  it("plays zero animations when mounting an old finished conversation", async () => {
    await draw([
      { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" },
      makeEdit("/p/a.ts", 3),
      { kind: "text", text: "Stara odpowiedź z historii." },
    ]);
    expect(host.querySelectorAll(".cx-part-enter")).toHaveLength(0);
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);
    expect(host.querySelectorAll('[data-shimmer="active"]')).toHaveLength(0);
  });

  it("keeps at most one active shimmer in a live turn and extinguishes it when finished", async () => {
    const cid = `chat-shimmer-${++chatCounter}`;
    const blocks: Block[] = [
      { kind: "thinking", text: "Sprawdzam", from: 1000 },
      { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" },
      { kind: "tool", id: "c1", name: "Bash", input: '{"command":"pnpm test"}', status: "running" },
    ];
    await draw(blocks, { chatId: cid, view: "thinking", running: true });
    expect(host.querySelectorAll('[data-shimmer="active"]')).toHaveLength(1);

    // When the turn completes, all shimmers turn off.
    const doneBlocks: Block[] = [
      { kind: "thinking", text: "Sprawdzam", from: 1000, to: 3000 },
      { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" },
      { kind: "tool", id: "c1", name: "Bash", input: '{"command":"pnpm test"}', status: "ok", ms: 1200 },
    ];
    await draw(doneBlocks, { chatId: cid, view: "thinking", running: false });
    expect(host.querySelectorAll('[data-shimmer="active"]')).toHaveLength(0);
  });

  it("disables all motion under prefers-reduced-motion and in hidden tiles", async () => {
    reducedMotion = true;
    mockMatchMedia();
    const cid = `chat-rm-${++chatCounter}`;
    await draw([{ kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "running" }], {
      chatId: cid,
      running: true,
    });
    await draw(
      [
        { kind: "tool", id: "r1", name: "Read", input: '{"file_path":"/p/a.ts"}', status: "ok" },
        { kind: "text", text: "Nowe słowa" },
      ],
      { chatId: cid, running: true },
    );
    expect(host.querySelectorAll(".cx-part-enter")).toHaveLength(0);
    expect(host.querySelectorAll(".rm-fresh")).toHaveLength(0);
    expect(host.querySelectorAll('[data-shimmer="active"]')).toHaveLength(0);

    // Hidden tile check: when another chat is registered visible, this offscreen chat suppresses motion.
    reducedMotion = false;
    mockMatchMedia();
    let stopVisible = () => {};
    await act(async () => {
      stopVisible = registerVisibleChat("other-visible-chat");
    });
    try {
      await draw([{ kind: "tool", id: "r2", name: "Read", input: '{"file_path":"/p/b.ts"}', status: "running" }], {
        chatId: "hidden-tile-chat",
        running: true,
      });
      expect(host.querySelectorAll('[data-shimmer="active"]')).toHaveLength(0);
    } finally {
      await act(async () => {
        stopVisible();
      });
    }
  });

  it("marks huge diffs (>24 rows) instant and unmounts folded content after collapse transition", async () => {
    await draw([makeEdit("/p/huge.ts", 30)], { view: "full", running: false });
    const fold = host.querySelector(".cx-fold");
    expect(fold?.getAttribute("data-instant")).toBe("true");

    // Small diff with active CSS transition stays mounted with inert while closing, then unmounts on transitionend.
    const spy = vi.spyOn(window, "getComputedStyle").mockReturnValue({ transitionDuration: "0.24s" } as CSSStyleDeclaration);
    await draw([makeEdit("/p/small.ts", 3)], { running: false });
    const headBtn = host.querySelector<HTMLButtonElement>(".cx-head")!;
    await act(async () => headBtn.click());
    const closingFold = host.querySelector(".cx-fold");
    expect(closingFold?.getAttribute("data-open")).toBe("false");
    expect(closingFold?.getAttribute("aria-hidden")).toBe("true");
    const ev = new Event("transitionend", { bubbles: true }) as TransitionEvent;
    Object.defineProperty(ev, "propertyName", { value: "grid-template-rows" });
    await act(async () => closingFold!.dispatchEvent(ev));
    expect(host.querySelector(".cx-fold")).toBeNull();
    spy.mockRestore();
  });

  it("jumps diff counts immediately under reduced motion and skips entrance on old ProofCard", async () => {
    reducedMotion = true;
    mockMatchMedia();
    await act(async () => root.render(<Counts added={2} removed={1} animate />));
    await act(async () => root.render(<Counts added={9} removed={3} animate />));
    expect(host.textContent).toBe("+9−3");

    reducedMotion = false;
    mockMatchMedia();
    await act(async () => root.render(<ProofCard cwd="/p" inChat initialView={passedProof(55_000)} />));
    expect(host.querySelector(".dw")?.classList.contains("dw-enter")).toBe(false);
  });

  it("keeps the proof card standing when its answer comes after the first render", async () => {
    let answer: (view: ProofView) => void = () => {};
    vi.spyOn(api, "proofView").mockImplementation(() => new Promise((done) => { answer = done; }));
    vi.spyOn(api, "onProofChanged").mockResolvedValue(() => {});
    await act(async () => root.render(<ProofCard cwd="/p" inChat />));
    expect(host.querySelector(".dw")).toBeNull();
    await act(async () => answer(passedProof(1_000)));
    expect(host.querySelector(".dw")?.classList.contains("dw-enter")).toBe(true);
  });

  it("never remounts a loaded image or an expanded card across tile hide, window minimize, and response end", async () => {
    const cid = `chat-stable-${++chatCounter}`;
    const cmdRunning: ToolBlock = {
      kind: "tool",
      id: "cmd-stable",
      name: "Bash",
      input: '{"command":"pnpm test"}',
      status: "running",
      output: "wszystkie testy działają",
    };
    const imgText = "Zobacz wynik ![wykres](https://example.com/chart.png)";
    await draw([cmdRunning, { kind: "text", text: "Zobacz wynik" }], { chatId: cid, view: "normal", running: true });
    await draw([cmdRunning, { kind: "text", text: imgText }], { chatId: cid, view: "normal", running: true });

    // User opens the remote image and expands the command card.
    const showImgBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Pokaż obraz"));
    expect(showImgBtn).toBeTruthy();
    await act(async () => showImgBtn!.click());
    const imgEl = host.querySelector("img");
    expect(imgEl).toBeTruthy();

    const cardBtn = host.querySelector("button.cx-head") as HTMLButtonElement;
    expect(cardBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => cardBtn.click());
    expect(cardBtn.getAttribute("aria-expanded")).toBe("true");
    const outEl = host.querySelector(".cx-out");
    const cardEl = host.querySelector(".cx-card");
    expect(outEl).toBeTruthy();
    expect(cardEl).toBeTruthy();

    // Hide tile (another chat becomes the only visible one), then minimize and restore window, then return to tile.
    let stopOther = () => {};
    await act(async () => { stopOther = registerVisibleChat("other-visible-pane"); });
    const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

    // While hidden, DOM nodes remain mounted and expanded.
    expect(host.querySelector("img")).toBe(imgEl);
    expect(host.querySelector(".cx-out")).toBe(outEl);
    expect(host.querySelector(".cx-card")).toBe(cardEl);

    // Restore window and tile, then finish the response.
    if (hiddenDesc) Object.defineProperty(document, "hidden", hiddenDesc);
    else Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { stopOther(); });

    const cmdDone: ToolBlock = { ...cmdRunning, status: "ok", ms: 900 };
    await draw([cmdDone, { kind: "text", text: imgText }], { chatId: cid, view: "normal", running: false });

    // Exact same DOM elements: nothing remounted, image stays loaded, card stays expanded.
    expect(host.querySelector("img")).toBe(imgEl);
    expect(host.querySelector(".cx-out")).toBe(outEl);
    expect(host.querySelector(".cx-card")).toBe(cardEl);
    expect(host.querySelector("button.cx-head")?.getAttribute("aria-expanded")).toBe("true");
  });
});
