import { describe, expect, it } from "vitest";
import {
  BOARD_LIMITS,
  BOARD_LINE_PREFIX,
  DEMO_SCENE_CUES,
  EXAMPLE_AGENT_WIRE_REPLY,
  applyBoardStep,
  buildTodayBoard,
  computeSliderTickRatio,
  createBoardSession,
  createBoardStream,
  createEmptyBoard,
  describeBoard,
  describeBoardChange,
  enqueueBoardSteps,
  evaluateComparison,
  feedBoardStream,
  finishBoardTurn,
  flushBoardStream,
  formatBoardAmount,
  getSlidersMap,
  interruptBoard,
  measureBoardWireChars,
  parseBoardReply,
  pluralPl,
  restoreBoard,
  revealBoardSentence,
  sanitizeStep,
  serializeBoard,
  setBoardFolded,
  setBoardSliderValue,
  setSessionSliderValue,
  startBoardTurn,
  winnerBadgeLabel,
  type BoardCompareElement,
  type BoardSliderElement,
  type BoardTasksElement,
} from "@desk2/protocol";

const OFFERS_CMP: BoardCompareElement = {
  id: "offers-cmp",
  kind: "compare",
  title: "Wybór oferty na paczki",
  source: "z pliku oferty.xlsx, liczy Desk",
  unit: "zł",
  quantityUnit: "paczek",
  sliderId: "pkg-slider",
  showWinner: true,
  showBracket: true,
  items: [
    { id: "o1", label: "Oferta 1", pricing: { kind: "formula", fixed: 0, perUnit: 14 } },
    { id: "o2", label: "Oferta 2", pricing: { kind: "formula", fixed: 100, perUnit: 12 } },
    { id: "o3", label: "Oferta 3", pricing: { kind: "formula", fixed: 500, perUnit: 10 } },
  ],
};

function makeSlider(value: number): BoardSliderElement {
  return { id: "pkg-slider", kind: "slider", label: "Paczek miesięcznie", unit: "paczek", min: 50, max: 500, step: 10, value };
}

describe("liveBoard formula calculation (zero code eval)", () => {
  it("computes exact totals, winner, and savings at 100, 200 (tie), 300, and 450 packages", () => {
    const at100 = evaluateComparison(OFFERS_CMP, new Map([["pkg-slider", makeSlider(100)]]));
    expect(at100.items.map((i) => i.value)).toEqual([1400, 1300, 1500]);
    expect(at100.winnerId).toBe("o2");
    expect(at100.runnerUpId).toBe("o1");
    expect(at100.savings).toBe(100);
    expect(at100.isTie).toBe(false);

    const at200 = evaluateComparison(OFFERS_CMP, new Map([["pkg-slider", makeSlider(200)]]));
    expect(at200.items.map((i) => i.value)).toEqual([2800, 2500, 2500]);
    expect(at200.isTie).toBe(true);
    expect(at200.winnerId).toBeNull();
    expect(at200.savings).toBe(0);

    const at300 = evaluateComparison(OFFERS_CMP, new Map([["pkg-slider", makeSlider(300)]]));
    expect(at300.items.map((i) => i.value)).toEqual([4200, 3700, 3500]);
    expect(at300.winnerId).toBe("o3");
    expect(at300.runnerUpId).toBe("o2");
    expect(at300.savings).toBe(200);
    expect(at300.isTie).toBe(false);

    const at450 = evaluateComparison(OFFERS_CMP, new Map([["pkg-slider", makeSlider(450)]]));
    expect(at450.items.map((i) => i.value)).toEqual([6300, 5500, 5000]);
    expect(at450.winnerId).toBe("o3");
    expect(at450.runnerUpId).toBe("o2");
    expect(at450.savings).toBe(500);
    expect(formatBoardAmount(at450.savings, "zł")).toBe("500\u00a0zł");
  });

  it("supports static numeric values without a slider", () => {
    const cmp: BoardCompareElement = {
      id: "static-cmp",
      kind: "compare",
      title: "Porównanie",
      source: "z tabeli",
      items: [
        { id: "a", label: "Wariant A", pricing: { kind: "value", value: 900 } },
        { id: "b", label: "Wariant B", pricing: { kind: "value", value: 750 } },
      ],
    };
    const ev = evaluateComparison(cmp, new Map());
    expect(ev.winnerId).toBe("b");
    expect(ev.savings).toBe(150);
  });

  it("snaps live slider changes and recalculates automatically", () => {
    let state = createEmptyBoard("Oferty", 10);
    state = applyBoardStep(state, { op: "add", element: makeSlider(100) }).state;
    state = applyBoardStep(state, { op: "add", element: OFFERS_CMP }).state;
    const updated = setBoardSliderValue(state, "pkg-slider", 304, 20);
    const ev = evaluateComparison(
      updated.elements.find((e): e is BoardCompareElement => e.kind === "compare")!,
      getSlidersMap(updated),
    );
    expect(ev.quantity).toBe(300);
    expect(ev.winnerId).toBe("o3");
    expect(ev.savings).toBe(200);
  });

  it("rejects formula comparisons without slider or quantity, and evaluates explicit fixed quantity", () => {
    const missingQty = {
      op: "add",
      element: {
        id: "bad-cmp",
        kind: "compare",
        title: "Bez ilości",
        items: [{ id: "o1", label: "Oferta 1", pricing: { kind: "formula", fixed: 100, perUnit: 12 } }],
      },
    };
    expect(sanitizeStep(missingQty)).toBeNull();

    // Missing linked slider on the board is also skipped by applyBoardStep
    const missingSlider = applyBoardStep(createEmptyBoard(), {
      op: "add",
      element: {
        ...OFFERS_CMP,
        sliderId: "non-existent-slider",
      },
    });
    expect(missingSlider.state.elements).toHaveLength(0);

    // Explicit quantity without slider works cleanly
    const fixedQtyCmp: BoardCompareElement = {
      id: "fixed-qty",
      kind: "compare",
      title: "Wycena",
      unit: "zł",
      quantity: 300,
      quantityUnit: "paczek",
      items: OFFERS_CMP.items,
    };
    const added = applyBoardStep(createEmptyBoard(), { op: "add", element: fixedQtyCmp }).state;
    expect(added.elements).toHaveLength(1);
    const ev = evaluateComparison(fixedQtyCmp, new Map());
    expect(ev.quantity).toBe(300);
    expect(ev.items.map((i) => i.value)).toEqual([4200, 3700, 3500]);
    expect(ev.winnerId).toBe("o3");
    expect(ev.savings).toBe(200);
  });

  it("supports better: lower, higher, and none with unit-aware winner labels", () => {
    const scoreCmp: BoardCompareElement = {
      id: "score-cmp",
      kind: "compare",
      title: "Wynik",
      unit: "pkt",
      better: "higher",
      items: [
        { id: "a", label: "Model A", pricing: { kind: "value", value: 78 } },
        { id: "b", label: "Model B", pricing: { kind: "value", value: 92 } },
      ],
    };
    const evHigh = evaluateComparison(scoreCmp, new Map());
    expect(evHigh.winnerId).toBe("b");
    expect(evHigh.runnerUpId).toBe("a");
    expect(evHigh.savings).toBe(14);
    expect(winnerBadgeLabel("higher", "pkt", "pl")).toBe("Najwięcej");
    expect(winnerBadgeLabel("lower", "s", "pl")).toBe("Najmniej");
    expect(winnerBadgeLabel("lower", "zł", "pl")).toBe("Najtańsza");
    expect(winnerBadgeLabel("none", "zł", "pl")).toBe("");

    const neutralCmp: BoardCompareElement = { ...scoreCmp, better: "none" };
    const evNone = evaluateComparison(neutralCmp, new Map());
    expect(evNone.winnerId).toBeNull();
    expect(evNone.savings).toBe(0);

    expect(computeSliderTickRatio(50, 50, 500)).toBe(0);
    expect(computeSliderTickRatio(300, 50, 500)).toBeCloseTo(250 / 450, 6);
    expect(computeSliderTickRatio(500, 50, 500)).toBe(1);
  });
});

describe("liveBoard streaming parser & malformed input resilience", () => {
  it("parses @@board steps cleanly across arbitrary 3-char chunks and strips them from spoken text", () => {
    let stream = createBoardStream();
    let spoken = "";
    const steps = [];
    for (let i = 0; i < EXAMPLE_AGENT_WIRE_REPLY.length; i += 3) {
      const res = feedBoardStream(stream, EXAMPLE_AGENT_WIRE_REPLY.slice(i, i + 3));
      stream = res.state;
      spoken += res.spokenDelta;
      steps.push(...res.steps);
    }
    const tail = flushBoardStream(stream);
    spoken += tail.spokenDelta;
    steps.push(...tail.steps);

    expect(spoken).not.toContain("@@board");
    expect(spoken).toContain("Są trzy oferty na wysyłkę paczek.");
    expect(spoken).toContain("Przy stu paczkach miesięcznie najtańsza jest druga.");
    expect(steps).toHaveLength(4);
    expect(steps.map((s) => s.at)).toEqual([0, 0, 1, 1]);
    expect(tail.state.skippedLines).toBe(0);

    const stats = measureBoardWireChars(EXAMPLE_AGENT_WIRE_REPLY);
    expect(stats.lineCount).toBe(4);
    expect(stats.boardChars).toBeGreaterThan(200);
  });

  it("ignores broken, truncated, oversized, and unknown steps without crashing or corrupting prose", () => {
    const broken = [
      "Pierwsze zdanie.",
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"n1","kind":"note","title":"OK","text":"Działa"}}`,
      `${BOARD_LINE_PREFIX}{"op":"eval","code":"alert(1)"}`,
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"x","kind":"script","html":"<b>no</b>"}}`,
      `${BOARD_LINE_PREFIX}{"op":"mark","mark":{"id":"m1","kind":"confetti","targetId":"n1"}}`,
      `${BOARD_LINE_PREFIX}{not valid json at all`,
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"huge","kind":"note","title":"${"A".repeat(BOARD_LIMITS.maxLineBytes)}"}}`,
      "Drugie zdanie.",
      `${BOARD_LINE_PREFIX}{"op":"update","id":"n1","patch":{"text":"ucięty na końcu`,
    ].join("\n");

    const parsed = parseBoardReply(broken);
    expect(parsed.spoken).toBe("Pierwsze zdanie.\nDrugie zdanie.");
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.steps[0].op).toBe("add");
    expect(parsed.skipped).toBe(6);
  });

  it("streams prose immediately without waiting for newline and never leaks any split @@board prefix", () => {
    const paragraph =
      "To jest długi akapit bez żadnego znaku nowej linii, który powinien płynąć do mowy na bieżąco po każdym znaku.";
    let stream = createBoardStream();
    let emittedChunks = 0;
    let combined = "";
    for (const ch of paragraph) {
      const res = feedBoardStream(stream, ch);
      stream = res.state;
      if (res.spokenDelta) {
        emittedChunks += 1;
        combined += res.spokenDelta;
      }
    }
    expect(emittedChunks).toBeGreaterThan(50);
    expect(combined).toBe(paragraph);

    // Split "@@board " at every possible cut point — none of its prefix may ever leak into spokenDelta
    const boardLine = `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"n1","kind":"note","title":"A","text":"B"}}`;
    for (let cut = 1; cut < boardLine.length; cut++) {
      let s = createBoardStream();
      const r1 = feedBoardStream(s, boardLine.slice(0, cut));
      const r2 = feedBoardStream(r1.state, boardLine.slice(cut) + "\n");
      const r3 = flushBoardStream(r2.state);
      expect(r1.spokenDelta).toBe("");
      expect(r2.spokenDelta).toBe("");
      expect(r3.spokenDelta).toBe("");
      expect([...r1.steps, ...r2.steps, ...r3.steps]).toHaveLength(1);
    }

    // Truncated prefix right before EOF must not leak into speech either
    for (let len = 1; len <= BOARD_LINE_PREFIX.length; len++) {
      const r1 = feedBoardStream(createBoardStream(), BOARD_LINE_PREFIX.slice(0, len));
      const r2 = flushBoardStream(r1.state);
      expect(r1.spokenDelta + r2.spokenDelta).toBe("");
    }
  });

  it("binds steps without explicit `at` to the preceding sentence (or sentence 0 at reply start)", () => {
    const reply = [
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"n0","kind":"note","title":"Start","text":"Od razu"}}`,
      "Pierwsze zdanie.",
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"n1","kind":"note","title":"Po 1","text":"A"}}`,
      "Drugie zdanie.",
      `${BOARD_LINE_PREFIX}{"op":"add","element":{"id":"n2","kind":"note","title":"Po 2","text":"B"}}`,
    ].join("\n");
    const parsed = parseBoardReply(reply);
    expect(parsed.steps.map((s) => s.at)).toEqual([0, 0, 1]);
  });
});

describe("liveBoard sentence sync & interruption rollback", () => {
  it("rolls back started motion and drops unspoken steps on barge-in", () => {
    const initial = buildTodayBoard([
      { id: "t1", title: "Faktury", status: "done", atMs: 3 },
      { id: "t2", title: "Oferta na paczki", status: "waiting", atMs: 2 },
    ]);
    let session = createBoardSession(initial);
    session = enqueueBoardSteps(session, [
      { op: "update", at: 0, id: "today-tasks", patch: { startingId: "t1" } },
      { op: "mark", at: 0, mark: { id: "ul-1", kind: "underline", targetId: "t1", tone: "accent" } },
      // Sentence 1 has NOT been spoken yet when user barges in!
      { op: "add", at: 1, element: { id: "never-shown", kind: "note", title: "Za wcześnie", text: "Nie padło" } },
    ]);

    // Sentence 0 starts -> Desk nudges t1 forward and underlines it
    session = revealBoardSentence(session, 0, 100);
    const tasks0 = session.state.elements.find((e): e is BoardTasksElement => e.kind === "tasks")!;
    expect(tasks0.startingId).toBe("t1");
    expect(session.state.marks.some((m) => m.id === "ul-1")).toBe(true);
    expect(session.pending).toHaveLength(1);

    // Human barges in mid-sentence!
    const beforeInterrupt = session.state;
    session = interruptBoard(session, 200);
    const tasksAfter = session.state.elements.find((e): e is BoardTasksElement => e.kind === "tasks")!;
    expect(session.state.interrupted).toBe(true);
    expect(tasksAfter.startingId).toBeUndefined();
    expect(tasksAfter.recoiledId).toBe("t1");
    expect(session.state.marks.some((m) => m.id === "ul-1")).toBe(false);
    expect(session.pending).toHaveLength(0);
    expect(session.state.elements.some((e) => e.id === "never-shown")).toBe(false);

    // Screen reader announces the interruption
    expect(describeBoardChange(beforeInterrupt, session.state, "pl")).toContain("Przerwano");
  });

  it("applies late steps immediately for an active sentence and flushes remaining steps on finishBoardTurn (unless interrupted)", () => {
    let session = createBoardSession(createEmptyBoard("Test"));
    session = startBoardTurn(session);
    // Speech starts sentence 0 before its steps have arrived from the stream
    session = revealBoardSentence(session, 0, 100);
    // Late step for sentence 0 arrives while sentence 0 is already speaking -> applies immediately!
    session = enqueueBoardSteps(
      session,
      [
        { op: "add", at: 0, element: { id: "late-0", kind: "note", title: "Spóźniony", text: "Od razu" } },
        { op: "add", at: 2, element: { id: "tail-2", kind: "note", title: "Koniec", text: "Po ostatnim zdaniu" } },
      ],
      120,
    );
    expect(session.state.elements.some((e) => e.id === "late-0")).toBe(true);
    expect(session.state.elements.some((e) => e.id === "tail-2")).toBe(false);
    expect(session.pending).toHaveLength(1);

    // End of turn without interruption -> remaining steps appear
    const finished = finishBoardTurn(session, 150);
    expect(finished.state.elements.some((e) => e.id === "tail-2")).toBe(true);
    expect(finished.pending).toHaveLength(0);

    // End of turn AFTER interruption -> remaining steps must NOT appear
    const interrupted = interruptBoard(session, 150);
    const afterInterruptFinish = finishBoardTurn(interrupted, 160);
    expect(afterInterruptFinish.state.elements.some((e) => e.id === "tail-2")).toBe(false);
    expect(afterInterruptFinish.pending).toHaveLength(0);
  });

  it("preserves human slider moves across barge-in interruption and undo", () => {
    let session = createBoardSession(createEmptyBoard("Oferty"));
    session = enqueueBoardSteps(session, [
      { op: "add", at: 0, element: makeSlider(100) },
      { op: "add", at: 0, element: OFFERS_CMP },
    ]);
    session = revealBoardSentence(session, 0, 10);

    // Sentence 1 starts speaking and Desk draws a mark
    session = enqueueBoardSteps(session, [
      { op: "mark", at: 1, mark: { id: "m-temp", kind: "arrow", targetId: "o2", tone: "accent" } },
      { op: "add", at: 2, element: { id: "unspoken", kind: "note", title: "Nie padło", text: "…" } },
    ]);
    session = revealBoardSentence(session, 1, 20);

    // Human moves slider to 300 mid-sentence, then interrupts Desk
    session = setSessionSliderValue(session, "pkg-slider", 300, 25);
    session = interruptBoard(session, 30);

    const sliderAfterInterrupt = session.state.elements.find(
      (e): e is BoardSliderElement => e.kind === "slider",
    )!;
    expect(sliderAfterInterrupt.value).toBe(300);
    expect(session.state.marks.some((m) => m.id === "m-temp")).toBe(false);
    expect(session.state.elements.some((e) => e.id === "unspoken")).toBe(false);

    // Undo also preserves the human slider value (300)
    const undone = applyBoardStep(session.state, { op: "undo", steps: 1 }, session.history, 40).state;
    const sliderAfterUndo = undone.elements.find((e): e is BoardSliderElement => e.kind === "slider");
    if (sliderAfterUndo) {
      expect(sliderAfterUndo.value).toBe(300);
    }
  });

  it("replays the entire mockup demo scene from BoardSteps and folds into a reopenable card", () => {
    let session = createBoardSession();
    for (const cue of DEMO_SCENE_CUES) {
      if (cue.interrupt) {
        session = interruptBoard(session);
        continue;
      }
      if (cue.steps) {
        session = enqueueBoardSteps(session, cue.steps.map((s) => ({ ...s, at: 0 })));
        session = revealBoardSentence(session, 0);
        session = { ...session, revealedSentence: -1 };
      }
    }
    expect(session.state.folded).toBe(true);
    expect(session.state.foldedSummary).toContain("Oferta 3");
    expect(session.state.strip?.working).toBe(3);

    // Reopen folded card and move slider manually -> still alive!
    const reopened = setBoardFolded(session.state, false);
    expect(reopened.folded).toBe(false);
    const moved = setBoardSliderValue(reopened, "pkg-slider", 100);
    const cmp = moved.elements.find((e): e is BoardCompareElement => e.kind === "compare")!;
    const ev = evaluateComparison(cmp, getSlidersMap(moved));
    expect(ev.winnerId).toBe("o2");
    expect(ev.savings).toBe(100);
  });
});

describe("liveBoard limits, Start-data summary, and serialization", () => {
  it("enforces element, mark, and text length limits", () => {
    let state = createEmptyBoard("X".repeat(300), 1);
    expect(state.title.length).toBeLessThanOrEqual(BOARD_LIMITS.maxTitleLen);

    for (let i = 0; i < BOARD_LIMITS.maxElements + 5; i++) {
      state = applyBoardStep(state, {
        op: "add",
        element: { id: `n-${i}`, kind: "note", title: "T".repeat(200), text: "B".repeat(500) },
      }).state;
    }
    expect(state.elements).toHaveLength(BOARD_LIMITS.maxElements);
    const first = state.elements[0];
    if (first.kind === "note") {
      expect(first.title.length).toBeLessThanOrEqual(BOARD_LIMITS.maxTitleLen);
      expect(first.text.length).toBeLessThanOrEqual(BOARD_LIMITS.maxTextLen);
    }

    for (let i = 0; i < BOARD_LIMITS.maxMarks + 4; i++) {
      state = applyBoardStep(state, {
        op: "mark",
        mark: { id: `m-${i}`, kind: "check", targetId: "n-0" },
      }).state;
    }
    expect(state.marks).toHaveLength(BOARD_LIMITS.maxMarks);

    expect(sanitizeStep({ op: "add", element: { id: "bad id with spaces", kind: "note", title: "a", text: "b" } })).toBeNull();
  });

  it("summarizes many Start tasks calmly with overflow counts", () => {
    const many = [
      ...Array.from({ length: 7 }, (_, i) => ({ id: `d-${i}`, title: `Skończone ${i}`, status: "done" as const, atMs: i })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `w-${i}`, title: `W toku ${i}`, status: "working" as const, atMs: i })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `q-${i}`, title: `Czeka ${i}`, status: "waiting" as const, atMs: i })),
    ];
    const board = buildTodayBoard(many);
    const tasks = board.elements[0] as BoardTasksElement;
    expect(tasks.items.filter((i) => i.status === "done")).toHaveLength(BOARD_LIMITS.maxVisibleDone);
    expect(tasks.items.filter((i) => i.status === "working")).toHaveLength(BOARD_LIMITS.maxVisibleWorking);
    expect(tasks.items.filter((i) => i.status === "waiting")).toHaveLength(BOARD_LIMITS.maxVisibleWaiting);
    expect(tasks.more).toEqual({ done: 3, working: 2, waiting: 1 });
    expect(describeBoard(board, "pl")).toContain("7 skończonych, 4 w toku, 3 czekają na decyzję");
  });

  it("uses proper Polish plurals, 'dla 300 paczek', and zero Polish defaults in English", () => {
    expect(pluralPl(1, "sprawa", "sprawy", "spraw")).toBe("sprawa");
    expect(pluralPl(4, "sprawa", "sprawy", "spraw")).toBe("sprawy");
    expect(pluralPl(5, "sprawa", "sprawy", "spraw")).toBe("spraw");
    expect(pluralPl(1, "czeka", "czekają", "czeka")).toBe("czeka");
    expect(pluralPl(2, "czeka", "czekają", "czeka")).toBe("czekają");
    expect(pluralPl(5, "czeka", "czekają", "czeka")).toBe("czeka");

    let cmpBoard = createEmptyBoard("", 1);
    cmpBoard = applyBoardStep(cmpBoard, { op: "add", element: makeSlider(300) }).state;
    cmpBoard = applyBoardStep(cmpBoard, { op: "add", element: OFFERS_CMP }).state;
    expect(describeBoard(cmpBoard, "pl")).toContain("dla 300 paczek");
    expect(describeBoard(cmpBoard, "pl")).not.toContain("przy 300 paczek");

    let enBoard = createEmptyBoard("", 1);
    enBoard = applyBoardStep(enBoard, {
      op: "add",
      element: { id: "n1", kind: "note", title: "", text: "Ready." },
    }).state;
    const enDesc = describeBoard(enBoard, "en");
    expect(enDesc).toContain("Live Board");
    expect(enDesc).toContain("Note: Ready.");
    expect(enDesc).not.toContain("Żywa tablica");
    expect(enDesc).not.toContain("Notatka");

    const enToday = buildTodayBoard([], { locale: "en" });
    expect(enToday.title).toBe("What agents did today");
  });

  it("serializes and restores board snapshots cleanly and rejects corrupt data", () => {
    let state = createEmptyBoard("Rozmowa o paczkach", 42);
    state = applyBoardStep(state, { op: "add", element: makeSlider(300) }, [], 42).state;
    state = applyBoardStep(state, { op: "add", element: OFFERS_CMP }, [], 42).state;
    state = applyBoardStep(state, { op: "collapse", mode: "card", summary: "Oferta 3 · 3 500 zł" }, [], 42).state;

    const json = serializeBoard(state);
    const restored = restoreBoard(json);
    expect(restored).not.toBeNull();
    expect(restored!.folded).toBe(true);
    expect(restored!.foldedSummary).toBe("Oferta 3 · 3 500 zł");
    expect(restored!.elements).toHaveLength(2);

    expect(restoreBoard("not json")).toBeNull();
    expect(restoreBoard(JSON.stringify({ version: 99, elements: [] }))).toBeNull();
  });
});
