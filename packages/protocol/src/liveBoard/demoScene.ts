/**
 * Complete mockup scene expressed purely as protocol BoardSteps + sentence cues,
 * shared by Desktop preview, Mobile preview, and tests.
 * Also provides the concise agent prompt instructions and wire-cost measurement.
 */
import { BOARD_LINE_PREFIX } from "./stream";
import type { BoardState, BoardStep } from "./types";
import { buildTodayBoard, type TodayTaskInput } from "./fromStart";

export interface DemoSceneCue {
  id: string;
  atSec: number;
  speaker: "user" | "desk";
  bargeIn?: boolean;
  caption: string;
  steps?: BoardStep[];
  interrupt?: boolean;
}

export const DEMO_TODAY_TASKS: TodayTaskInput[] = [
  { id: "t-done-1", title: "Faktury z tego tygodnia", subtitle: "Sprawdzone i opisane", status: "done", atMs: 400 },
  { id: "t-done-2", title: "Raport sprzedaży", subtitle: "Gotowy do wysłania", status: "done", atMs: 300 },
  { id: "t-done-3", title: "Odpowiedzi do klientów", subtitle: "12 wiadomości wysłanych", status: "done", atMs: 200 },
  { id: "t-done-4", title: "Lista zakupów do biura", subtitle: "Zamówienie potwierdzone", status: "done", atMs: 100 },
  { id: "t-work-1", title: "Plan dostaw na poniedziałek", status: "working", atMs: 250 },
  { id: "t-work-2", title: "Przegląd cennika", status: "working", atMs: 150 },
  { id: "t-wait-1", title: "Wybór oferty na paczki", subtitle: "3 oferty z pliku oferty.xlsx · gotowe do porównania", status: "waiting", atMs: 500 },
];

/** Initial zero-AI board for the mockup preview. */
export function createDemoInitialBoard(): BoardState {
  return buildTodayBoard(DEMO_TODAY_TASKS, { title: "Co dziś zrobili agenci", now: 0 });
}

/** Exact mockup scene replayed purely from BoardSteps (no hardcoded animation states). */
export const DEMO_SCENE_CUES: DemoSceneCue[] = [
  {
    id: "ja-1",
    atSec: 0,
    speaker: "user",
    caption: "Co dziś zrobili agenci?",
    steps: [
      {
        op: "add",
        element: {
          id: "today-tasks",
          kind: "tasks",
          title: "Co dziś zrobili agenci",
          items: DEMO_TODAY_TASKS.slice(0, 4).map(({ id, title, subtitle, status }) => ({ id, title, subtitle, status })),
        },
      },
    ],
  },
  {
    id: "desk-1-a",
    atSec: 1.8,
    speaker: "desk",
    caption: "Dziś agenci skończyli cztery sprawy.",
    steps: [
      { op: "mark", mark: { id: "chk-1", kind: "check", targetId: "t-done-1", tone: "done" } },
      { op: "mark", mark: { id: "chk-2", kind: "check", targetId: "t-done-2", tone: "done" } },
      { op: "mark", mark: { id: "chk-3", kind: "check", targetId: "t-done-3", tone: "done" } },
      { op: "mark", mark: { id: "chk-4", kind: "check", targetId: "t-done-4", tone: "done" } },
    ],
  },
  {
    id: "desk-1-b",
    atSec: 3.9,
    speaker: "desk",
    caption: "Dwie jeszcze robią, a jedna czeka na twoją decyzję.",
    steps: [
      { op: "update", id: "today-tasks", patch: { addTask: { id: "t-work-1", title: "Plan dostaw na poniedziałek", status: "working" } } },
      { op: "update", id: "today-tasks", patch: { addTask: { id: "t-work-2", title: "Przegląd cennika", status: "working" } } },
      {
        op: "update",
        id: "today-tasks",
        patch: { addTask: { id: "t-wait-1", title: "Wybór oferty na paczki", subtitle: "3 oferty z pliku oferty.xlsx", status: "waiting" } },
      },
      { op: "mark", mark: { id: "m-circle-wait", kind: "circle", targetId: "t-wait-1", tone: "waiting" } },
    ],
  },
  {
    id: "desk-1-c",
    atSec: 6.9,
    speaker: "desk",
    caption: "Zacznę od tej, któ—",
    steps: [
      { op: "update", id: "today-tasks", patch: { startingId: "t-done-1" } },
      { op: "mark", mark: { id: "m-start-ul", kind: "underline", targetId: "t-done-1", tone: "accent" } },
    ],
  },
  {
    id: "ja-2-barge",
    atSec: 7.8,
    speaker: "user",
    bargeIn: true,
    caption: "Czekaj, pokaż mi tę jedną.",
    interrupt: true,
  },
  {
    id: "ja-2-zoom",
    atSec: 8.8,
    speaker: "user",
    caption: "Czekaj, pokaż mi tę jedną.",
    steps: [
      { op: "collapse", mode: "strip", strip: { done: 4, working: 2, waiting: 1 } },
      {
        op: "add",
        element: {
          id: "pkg-slider",
          kind: "slider",
          label: "Paczek miesięcznie",
          unit: "paczek",
          min: 50,
          max: 500,
          step: 10,
          value: 100,
          ticks: [50, 100, 200, 300, 400, 500],
        },
      },
      {
        op: "add",
        element: {
          id: "offers-cmp",
          kind: "compare",
          title: "Wybór oferty na paczki",
          source: "z pliku oferty.xlsx, liczy Desk",
          unit: "zł",
          quantityUnit: "paczek",
          sliderId: "pkg-slider",
          showWinner: false,
          showBracket: false,
          items: [
            { id: "o1", label: "Oferta 1", pricing: { kind: "formula", fixed: 0, perUnit: 14 } },
            { id: "o2", label: "Oferta 2", pricing: { kind: "formula", fixed: 100, perUnit: 12 } },
            { id: "o3", label: "Oferta 3", pricing: { kind: "formula", fixed: 500, perUnit: 10 } },
          ],
        },
      },
    ],
  },
  {
    id: "desk-2",
    atSec: 12.1,
    speaker: "desk",
    caption: "Przy stu paczkach miesięcznie najtańsza jest druga.",
    steps: [
      { op: "update", id: "offers-cmp", patch: { showWinner: true } },
      { op: "mark", mark: { id: "m-win", kind: "arrow", targetId: "o2", tone: "accent" } },
    ],
  },
  {
    id: "ja-3",
    atSec: 15.1,
    speaker: "user",
    caption: "A przy trzystu?",
    steps: [
      { op: "update", id: "pkg-slider", patch: { value: 300 } },
    ],
  },
  {
    id: "desk-3",
    atSec: 16.5,
    speaker: "desk",
    caption: "Przy trzystu wygrywa trzecia. Zapłacisz dwieście złotych mniej niż w drugiej.",
    steps: [
      { op: "update", id: "offers-cmp", patch: { showWinner: true, showBracket: true } },
      { op: "mark", mark: { id: "m-win", kind: "arrow", targetId: "o3", tone: "accent" } },
      { op: "mark", mark: { id: "m-diff", kind: "bracket", targetId: "o2", toId: "o3", tone: "waiting" } },
    ],
  },
  {
    id: "ja-4",
    atSec: 20.8,
    speaker: "user",
    caption: "Dobra, bierzemy trzecią. Przygotuj umowę.",
    steps: [
      { op: "update", id: "offers-cmp", patch: { chosenId: "o3" } },
      { op: "mark", mark: { id: "m-chosen", kind: "check", targetId: "o3", tone: "done" } },
      {
        op: "add",
        element: {
          id: "note-umowa",
          kind: "note",
          title: "Umowa",
          text: "Oferta 3 · 3 500 zł mies. przy 300 paczkach.",
          status: "idle",
          statusLabel: "Nowe zadanie",
          placement: "side",
        },
      },
    ],
  },
  {
    id: "desk-4-a",
    atSec: 24.4,
    speaker: "desk",
    caption: "Dobrze, już się za to biorę.",
    steps: [
      { op: "update", id: "note-umowa", patch: { status: "working", statusLabel: "Przygotowuję umowę…" } },
      {
        op: "update",
        id: "offers-cmp",
        patch: { strip: { done: 4, working: 3, waiting: 0, highlight: "Umowa · Oferta 3 w toku" } },
      },
    ],
  },
  {
    id: "desk-4-b",
    atSec: 27.2,
    speaker: "desk",
    caption: "Dam znać, kiedy umowa będzie gotowa.",
    steps: [
      { op: "update", id: "offers-cmp", patch: { removeId: "note-umowa" } },
      {
        op: "collapse",
        mode: "card",
        summary: "Wybór oferty na paczki · Oferta 3 (3 500 zł przy 300 paczkach) · Umowa w toku",
      },
    ],
  },
];

/** Typical agent reply showing the compact @@board JSONL wire format without manual `at` indices. */
export const EXAMPLE_AGENT_WIRE_REPLY = [
  "Są trzy oferty na wysyłkę paczek.",
  `${BOARD_LINE_PREFIX}${JSON.stringify({ op: "add", element: { id: "s1", kind: "slider", label: "Paczek miesięcznie", unit: "paczek", min: 50, max: 500, step: 10, value: 100 } })}`,
  `${BOARD_LINE_PREFIX}${JSON.stringify({ op: "add", element: { id: "c1", kind: "compare", title: "Wybór oferty na paczki", source: "z pliku oferty.xlsx, liczy Desk", unit: "zł", sliderId: "s1", items: [{ id: "o1", label: "Oferta 1", pricing: { kind: "formula", fixed: 0, perUnit: 14 } }, { id: "o2", label: "Oferta 2", pricing: { kind: "formula", fixed: 100, perUnit: 12 } }, { id: "o3", label: "Oferta 3", pricing: { kind: "formula", fixed: 500, perUnit: 10 } }] } })}`,
  "Przy stu paczkach miesięcznie najtańsza jest druga.",
  `${BOARD_LINE_PREFIX}${JSON.stringify({ op: "update", id: "c1", patch: { showWinner: true } })}`,
  `${BOARD_LINE_PREFIX}${JSON.stringify({ op: "mark", mark: { id: "m1", kind: "arrow", targetId: "o2", tone: "accent" } })}`,
].join("\n");

export function measureBoardWireChars(reply: string): { totalChars: number; boardChars: number; spokenChars: number; lineCount: number } {
  const lines = reply.split(/\r?\n/);
  let boardChars = 0;
  let spokenChars = 0;
  let lineCount = 0;
  for (const line of lines) {
    if (line.trimStart().startsWith(BOARD_LINE_PREFIX)) {
      boardChars += line.length;
      lineCount += 1;
    } else {
      spokenChars += line.length;
    }
  }
  return { totalChars: reply.length, boardChars, spokenChars, lineCount };
}

/** Concise system-prompt instructions telling any connected agent how to drive the Live Board. */
export const LIVE_BOARD_AGENT_GUIDE = `Gdy odpowiadasz w rozmowie z Żywą tablicą, dodawaj osobne linie zaczynające się od "@@board " z małym JSON-em. Desk nie czyta tych linii na głos.
Zawsze pisz najpierw zdanie, a dopiero po nim jego linie "@@board " — wtedy mowa rusza od razu, bez czekania na JSON. Nie musisz liczyć zdań ani wpisywać pola "at": krok bez "at" przypina się do zdania stojącego tuż przed nim (na samym początku odpowiedzi: do pierwszego).
Dozwolone kroki (op): "add" (element: tasks | compare | slider | list | timeline | note), "update" (id, patch), "mark" (kind: circle | arrow | bracket | check | underline), "collapse" (mode: strip | card | open), "undo".
W porównaniach (compare) podawaj wzór {"kind":"formula","fixed":100,"perUnit":12} (z "sliderId" albo stałym "quantity") albo gotową liczbę {"kind":"value","value":1300}, pole "source" (skąd są dane) oraz opcjonalnie "better": "lower" | "higher" | "none" — liczby i różnice policzy Desk. Nie pisz kodu ani długich opisów; jedna myśl na tablicy naraz.`;
