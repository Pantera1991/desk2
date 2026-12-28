/**
 * Made-up swarms for the previews, the demo of the phone and the tests: one script, looked at in different minutes.
 * No real project, account or person is in here.
 */
import type { FlowBusMsg, FlowDef, FlowJob, FlowMark, FlowRole, FlowRoleRun, FlowRun, FlowSession, FlowView } from "./index";

export type SwarmDemoSize = "small" | "large" | "twelve";
export type SwarmDemoMoment = "plan" | "work" | "trouble" | "done";

type Tone = "work" | "repair" | "question" | "test" | "limit";
/** Minutes from the start, what goes on and what it says. */
type Span = [number, number, Tone, string];
interface Part {
  name: string;
  agent: string;
  account: string;
  model?: string;
  /** Percent of the limit all its work takes; null: the account does not say. */
  limit: number | null;
  files: string[];
  detail: string;
  spans: Span[];
  /** Another account takes over at this minute. */
  next?: { at: number; agent: string; account: string; limit: number };
}
interface Script {
  id: string;
  name: string;
  goal: string;
  ends: number;
  minutes: Record<Exclude<SwarmDemoMoment, "plan">, number>;
  atOnce: number;
  /** Numbers of parts; those in one lane change the same files. */
  lanes: number[][];
  lead: { ends: number; limit: number; account: string; task: string };
  parts: Part[];
  check: { agent: string; account: string; limit: number | null; task: string; spans: [number, number, number | null, boolean][] };
  posts: [number, string | number, string | number, string, FlowBusMsg["kind"]?][];
  question: { part: number; from: number; to: number; text: string; why: string; options: string[] };
  trouble: { part: number; text: string; try: number; max: number } | null;
  outcome: { summary: string; done: string[]; files: [string, number, number][]; tests: number; found: number };
}

const USED: Record<string, number | null> = { "Claude 1": 34, "Claude 2": 71, "Claude 3": 12, Codex: 22, Gemini: null, Vibe: 8, Grok: 41 };

const LARGE: Script = {
  id: "zwroty-biletow",
  name: "Zwroty biletów",
  goal: "Klient sam oddaje bilet w aplikacji, a kasa widzi każdy zwrot",
  ends: 93,
  minutes: { work: 48, trouble: 57, done: 93 },
  atOnce: 5,
  lanes: [[1, 2], [3, 4], [5], [6, 7], [8]],
  lead: { ends: 6, limit: 4, account: "Claude 1", task: "Dzieli zadanie na części i pilnuje, żeby nikt nie wchodził nikomu w drogę." },
  parts: [
    { name: "Zasady zwrotu", agent: "claude", model: "Opus 5.6", account: "Claude 2", limit: 9, files: ["zamowienia/"], detail: "Kiedy bilet można oddać i ile pieniędzy wraca do klienta.", spans: [[6, 27, "work", "Zapisuje, do kiedy można oddać bilet"]] },
    { name: "Zwrot wpłaty", agent: "codex", account: "Codex", limit: 11, files: ["zamowienia/"], detail: "Oddaje pieniądze na kartę, którą klient zapłacił, i zapisuje to w zamówieniu.", spans: [[27, 55, "work", "Łączy zwrot z płatnością kartą"], [55, 61, "question", ""], [61, 68, "work", "Dolicza opłatę serwisową do zwrotu"]] },
    { name: "Przycisk zwrotu", agent: "codex", account: "Codex", limit: 6, files: ["ekran-biletu/"], detail: "Przycisk „Oddaj bilet” na ekranie biletu, wyszarzony po terminie.", spans: [[6, 31, "work", "Dodaje przycisk na ekranie biletu"]] },
    { name: "Potwierdzenie", agent: "claude", model: "Sonnet 5.6", account: "Claude 3", limit: 8, files: ["ekran-biletu/"], detail: "Okno, które przed zwrotem pokazuje kwotę i pyta, czy na pewno.", spans: [[31, 53, "work", "Pokazuje kwotę przed zwrotem"], [53, 62, "test", "Okno nie zamyka się po zwrocie"]] },
    { name: "Mail do klienta", agent: "gemini", account: "Gemini", limit: null, files: ["maile/"], detail: "Wiadomość, że bilet przyjęto i kiedy wrócą pieniądze.", spans: [[6, 38, "work", "Pisze wiadomość o zwrocie"], [44, 50, "repair", "Dopisuje numer biletu"]] },
    { name: "Lista zwrotów", agent: "claude", model: "Opus 5.6", account: "Claude 2", limit: 20, files: ["panel-kasy/"], detail: "Lista oddanych biletów w panelu kasy, z filtrem po dniu.", next: { at: 54, agent: "codex", account: "Codex", limit: 4 }, spans: [[6, 54, "work", "Buduje listę z filtrem po dniu"], [54, 58, "limit", "Codex czyta zapis i przejmuje pracę"], [58, 66, "work", "Kończy filtr po dniu"]] },
    { name: "Eksport listy", agent: "mistral-vibe", account: "Vibe", limit: 5, files: ["panel-kasy/"], detail: "Pobranie listy zwrotów do arkusza.", spans: [[66, 80, "work", "Dodaje pobieranie do arkusza"]] },
    { name: "Opis w pomocy", agent: "mistral-vibe", account: "Vibe", limit: 3, files: ["pomoc/"], detail: "Krótka instrukcja oddania biletu dla klienta.", spans: [[6, 22, "work", "Pisze instrukcję dla klienta"]] },
  ],
  check: {
    agent: "grok",
    account: "Grok",
    limit: 7,
    task: "Sprawdza każdą część osobno, a na końcu całość. Nie pisał żadnej z nich.",
    spans: [[22, 27, 8, true], [27, 38, 1, true], [38, 44, 5, false], [44, 52, 3, true], [52, 55, 5, true], [62, 66, 4, true], [66, 70, 6, true], [70, 76, 2, true], [80, 84, 7, true], [84, 91, null, false]],
  },
  posts: [
    [0, "you", "lead", "Dodaj zwroty biletów. Klient ma sam oddać bilet w aplikacji, a kasa ma to widzieć i móc pobrać listę.", "owner"],
    [6, "lead", "all", "Osiem części, pięć naraz. Kto zmienia te same pliki, ten czeka na swoją kolej.", "post"],
    [6, "desk", "all", "Zwrot wpłaty, Potwierdzenie i Eksport listy ruszą, gdy zwolnią się ich pliki."],
    [14, 1, 3, "Bilet można oddać do 2 godzin przed seansem. Potem przycisk ma być wyszarzony.", "post"],
    [22, 8, "check", "Opis w pomocy gotowy.", "handover"],
    [27, 1, 2, "Zasady gotowe, pliki są wolne. Twoja kolej.", "handover"],
    [31, 3, 4, "Przycisk gotowy. Otwieraj okno z niego.", "handover"],
    [38, 5, "check", "Mail do klienta gotowy.", "handover"],
    [44, "check", 5, "W mailu brakuje numeru biletu. Do poprawy.", "post"],
    [50, 5, "check", "Numer dodany w temacie i w treści.", "handover"],
    [53, "desk", 4, "Test nie przeszedł: okno nie zamyka się po zwrocie. Poprawiasz, próba 2 z 3.", "error"],
    [54, "desk", "all", "Konto Claude 2 doszło do limitu. Listę zwrotów przejmuje Codex, praca jest zapisana."],
    [55, 2, "you", "Czy przy zwrocie oddajemy też opłatę serwisową? Regulamin o tym nie mówi, więc nie zgaduję.", "question"],
    [61, "you", 2, "Tak, oddajemy.", "answer"],
    [62, 4, "check", "Okno zamyka się po zwrocie, test przechodzi.", "handover"],
    [66, 6, 7, "Lista gotowa, pliki są wolne. Twoja kolej.", "handover"],
    [68, 2, "check", "Zwrot wpłaty gotowy, razem z opłatą serwisową.", "handover"],
    [80, 7, "check", "Eksport gotowy.", "handover"],
    [84, "desk", "all", "Osiem części pasuje do siebie. Uruchamiam wszystkie testy."],
    [91, "desk", "all", "Przeszło 214 z 214 testów."],
    [93, "desk", "you", "Jedna zmiana jest gotowa. W main nic się jeszcze nie zmieniło."],
  ],
  question: { part: 2, from: 55, to: 61, text: "Czy przy zwrocie oddajemy też opłatę serwisową?", why: "Regulamin o tym nie mówi, więc agent nie zgaduje.", options: ["Tak, oddajemy", "Nie, zostaje u nas"] },
  trouble: { part: 4, text: "Okno nie zamyka się po zwrocie", try: 2, max: 3 },
  outcome: {
    summary: "Klient sam oddaje bilet w aplikacji, a kasa widzi każdy zwrot",
    done: ["Przycisk „Oddaj bilet” działa do 2 godzin przed seansem.", "Przed zwrotem klient widzi kwotę i potwierdza.", "Pieniądze wracają na kartę razem z opłatą serwisową.", "Klient dostaje mail z numerem biletu.", "Kasa ma listę zwrotów i pobiera ją do arkusza.", "W pomocy jest instrukcja oddania biletu."],
    files: [["zamowienia/zasady-zwrotu.ts", 96, 4], ["zamowienia/zwrot-wplaty.ts", 184, 22], ["ekran-biletu/Bilet.tsx", 41, 9], ["ekran-biletu/OknoZwrotu.tsx", 138, 0], ["maile/zwrot-biletu.html", 72, 0], ["panel-kasy/Zwroty.tsx", 163, 31], ["panel-kasy/eksport.ts", 58, 0], ["pomoc/jak-oddac-bilet.md", 34, 0]],
    tests: 214,
    found: 2,
  },
};

const SMALL: Script = {
  id: "ciemny-motyw",
  name: "Ciemny motyw",
  goal: "Aplikacja klienta ma ciemny motyw i włącza go razem z telefonem",
  ends: 41,
  minutes: { work: 18, trouble: 26, done: 41 },
  atOnce: 1,
  lanes: [[1]],
  lead: { ends: 3, limit: 2, account: "Claude 1", task: "Opisuje zadanie i oddaje je wykonawcy." },
  parts: [{ name: "Ciemne kolory", agent: "codex", account: "Codex", limit: 9, files: ["wyglad/"], detail: "Ciemne kolory na wszystkich ekranach i przełącznik w ustawieniach.", spans: [[3, 24, "work", "Zmienia kolory ekranów"], [24, 29, "question", ""], [29, 33, "work", "Dodaje przełącznik"]] }],
  check: { agent: "gemini", account: "Gemini", limit: null, task: "Sprawdza czytelność i testy. Nie pisał tej zmiany.", spans: [[33, 40, 1, true]] },
  posts: [
    [0, "you", "lead", "Dodaj ciemny motyw w aplikacji klienta.", "owner"],
    [3, "lead", 1, "Wszystkie ekrany i przełącznik w ustawieniach.", "handover"],
    [24, 1, "you", "Czy aplikacja ma sama przechodzić na ciemny motyw razem z telefonem?", "question"],
    [29, "you", 1, "Tak, razem z telefonem.", "answer"],
    [33, 1, "check", "Ciemne kolory gotowe.", "handover"],
    [40, "check", "all", "Przeszło 198 z 198 testów, teksty są czytelne.", "handover"],
    [41, "desk", "you", "Jedna zmiana jest gotowa. W main nic się jeszcze nie zmieniło."],
  ],
  question: { part: 1, from: 24, to: 29, text: "Czy ciemny motyw ma się włączać razem z telefonem?", why: "Da się zrobić na oba sposoby, więc agent nie zgaduje.", options: ["Tak, razem z telefonem", "Nie, tylko ręcznie"] },
  trouble: null,
  outcome: { summary: "Aplikacja klienta ma ciemny motyw i włącza go razem z telefonem", done: ["Wszystkie ekrany mają ciemne kolory.", "Przełącznik jest w ustawieniach."], files: [["wyglad/kolory.css", 88, 12], ["ustawienia/Motyw.tsx", 47, 0]], tests: 198, found: 0 },
};

/** The most agents Desk lets work on one computer, none of them waiting for another. */
const TWELVE: Script = {
  ...LARGE,
  id: "zwroty-biletow-12",
  atOnce: 12,
  lanes: [[1], [2], [3], [4], [5], [6], [7], [8], [9], [10]],
  parts: [
    ...LARGE.parts.map((p, i) => ({ ...p, files: [`czesc-${i + 1}/`] })),
    { name: "Powiadomienie w telefonie", agent: "codex", account: "Codex", limit: 2, files: ["powiadomienia/"], detail: "Krótkie powiadomienie, gdy pieniądze wrócą.", spans: [[6, 60, "work", "Dodaje powiadomienie o zwrocie"]] },
    { name: "Raport dzienny", agent: "claude", model: "Opus 5.6", account: "Claude 1", limit: 3, files: ["raporty/"], detail: "Suma zwrotów w raporcie na koniec dnia.", spans: [[6, 61, "work", "Dolicza zwroty do raportu"]] },
  ],
  check: { ...LARGE.check, spans: [...LARGE.check.spans.slice(0, 8), [76, 78, 9, true], [78, 80, 10, true], ...LARGE.check.spans.slice(8)] },
};
const SCRIPTS: Record<SwarmDemoSize, Script> = { small: SMALL, large: LARGE, twelve: TWELVE };

const PROJECT = "/Users/demo/projects/kino-bilety";
/** How a run names an account. */
const keyOf = (agent: string, account: string) => `${agent}/${account}`;
const AGENT: Record<string, string> = { Codex: "codex", Gemini: "gemini", Vibe: "mistral-vibe", Grok: "grok" };
const slugOf = (key: string) => `kino-bilety-${key.replace("~", "-")}`;
const makerOf = (p: Part) => `robi-${p.account.toLowerCase().replace(/\W+/g, "-")}`;

function defOf(s: Script): FlowDef {
  const makers = new Map<string, FlowRole>();
  for (const p of s.parts) {
    const id = makerOf(p);
    const own = makers.get(id) ?? { id, name: `Robi ${p.account}`, agent: p.agent, model: p.model, account: p.account, task: "Robi jedną część i dopisuje do niej test.", access: "zmienia" as const, copy: "calosc", forEach: true };
    if (p.next) own.relay = [{ agent: p.next.agent, account: p.next.account }];
    makers.set(id, own);
  }
  const reads = { access: "czyta" as const, copy: "calosc" };
  const ids = [...makers.keys()];
  return {
    version: 1,
    id: s.id,
    name: s.name,
    goal: s.goal,
    start: ["lider"],
    roles: [
      { id: "lider", name: "Lider", agent: "claude", model: "Opus 5.6", account: s.lead.account, task: s.lead.task, leader: true, ...reads },
      ...makers.values(),
      { id: "sprawdza", name: "Sprawdza", agent: s.check.agent, account: s.check.account, task: s.check.task, ...reads },
    ],
    links: [
      ...ids.map((to) => ({ from: "lider", to, on: "zadanie", label: "część", split: true })),
      ...ids.map((from) => ({ from, to: "sprawdza", on: "ok", label: "do sprawdzenia", split: false })),
      ...ids.map((to) => ({ from: "sprawdza", to, on: "nie-przeszlo", label: "do poprawy", split: false })),
    ],
    end: { at: "18:00" },
    stuck: "zapytaj",
    main: "czeka-na-wlasciciela",
    maxSessions: s.atOnce,
    maxTries: 3,
    assumptions: [],
    tasks: s.parts.map((p, i) => {
      const lane = s.lanes.find((l) => l.includes(i + 1))!;
      const before = lane[lane.indexOf(i + 1) - 1];
      return { title: p.name, detail: p.detail, to: makerOf(p), files: p.files, ...(before ? { after: [before] } : {}) };
    }),
  };
}

export function swarmDemoView(size: SwarmDemoSize, now: number): FlowView {
  const s = SCRIPTS[size];
  return { project: PROJECT, projectName: "kino-bilety", id: s.id, def: defOf(s), hash: "h1", author: "kino-bilety-claude", updatedMs: now - 60_000, git: true, warnings: [], error: null, run: null, plan: null };
}

/** The swarm in one of the moments of the mockup, or in any minute of it. */
export function swarmDemoRun(size: SwarmDemoSize, moment: Exclude<SwarmDemoMoment, "plan"> | number, now: number): FlowRun {
  const s = SCRIPTS[size];
  const m = typeof moment === "number" ? moment : s.minutes[moment];
  const over = m >= s.ends;
  const started = now - m * 60_000;
  const at = (minute: number) => started + minute * 60_000;
  const def = defOf(s);
  const partJob = (no: number) => 10 + no;
  const accepted = (no: number) => s.check.spans.find((c) => c[2] === no && c[3] && c[1] <= m)?.[1];
  const share = (spans: Span[], total: number | null, until: number, from = 0) => {
    if (total == null) return null;
    const cut = (o: Span, end: number) => (o[2] === "limit" ? 0 : Math.max(0, Math.min(o[1], end) - Math.max(o[0], from)));
    const all = spans.reduce((n, o) => n + cut(o, 1e9), 0);
    return all ? Math.round((total * spans.reduce((n, o) => n + cut(o, until), 0)) / all) : 0;
  };

  const roles: Record<string, FlowRoleRun> = {};
  const sessions: Record<string, FlowSession> = {};
  const log: FlowMark[] = [];
  const jobs: FlowJob[] = [];
  const role = (more: Partial<FlowRoleRun>): FlowRoleRun => ({ slug: null, copy: "calosc", phase: "idle", turn: "idle", seat: 0, account: "", wakeMs: null, job: null, sinceMs: started, done: 0, notes: [], ...more });
  const session = (key: string, agent: string, account: string, model: string | null, opened: number, closed: number | null, limit: number | null, slug = slugOf(key)) => {
    sessions[slug] = { role: key, agent, model, account: keyOf(agent, account), tokens: limit == null ? null : Math.round(limit * 41_000), limitPercent: limit, openedMs: at(opened), closedMs: closed == null ? null : at(closed) };
  };
  const mark = (minute: number, key: string | null, tone: FlowMark["tone"], more: Partial<FlowMark> = {}) => {
    if (minute <= m) log.push({ at: at(minute), role: key, tone, job: null, part: null, agent: null, account: null, ...more });
  };

  // The leader.
  const leads = m < s.lead.ends;
  roles.lider = role({ slug: slugOf("lider"), phase: leads ? "working" : "idle", turn: leads ? "working" : "idle", job: 1, done: leads ? 0 : 1, account: keyOf("claude", s.lead.account) });
  session("lider", "claude", s.lead.account, "Opus 5.6", 0, over ? s.ends : null, Math.round((s.lead.limit * Math.min(m, s.lead.ends)) / s.lead.ends));
  mark(0, "lider", "work", { job: 1, text: "Dzieli zadanie na części", agent: "claude", account: keyOf("claude", s.lead.account) });
  mark(s.lead.ends, "lider", "wait", { job: 1 });
  jobs.push({ id: 1, role: "lider", state: over ? "done" : leads ? "active" : "waiting", round: 1, item: null, parent: null, from: [], branches: [] });

  // The parts.
  s.parts.forEach((p, i) => {
    const no = i + 1;
    const maker = makerOf(p);
    const key = `${maker}~${no}`;
    const lane = s.lanes.find((l) => l.includes(no))!;
    const before = lane[lane.indexOf(no) - 1];
    const now_ = p.spans.find((o) => m >= o[0] && m < o[1]);
    const first = p.spans[0][0];
    const last = p.spans[p.spans.length - 1][1];
    const done = accepted(no);
    const moved = p.next && m >= p.next.at ? p.next : null;
    const checked = s.check.spans.find((c) => c[2] === no && m >= c[0] && m < c[1]);
    for (const [k, o] of p.spans.entries()) {
      const later = p.next && o[0] >= p.next.at;
      mark(o[0], key, o[2], {
        job: partJob(no), part: no, text: o[3], agent: later ? p.next!.agent : p.agent, account: later ? keyOf(p.next!.agent, p.next!.account) : keyOf(p.agent, p.account),
        limitPercent: later ? share(p.spans, p.next!.limit, o[0], p.next!.at) : share(p.spans.filter((x) => !p.next || x[0] < p.next.at), p.limit, o[0]),
      });
      if (p.spans[k + 1]?.[0] !== o[1]) mark(o[1], key, o[1] === last ? "done" : "wait", { job: partJob(no), part: no, agent: later ? p.next!.agent : p.agent, account: later ? keyOf(p.next!.agent, p.next!.account) : keyOf(p.agent, p.account), limitPercent: share(p.spans, later ? p.next!.limit : p.limit, o[1], later ? p.next!.at : 0) });
    }
    const own = share(p.spans.filter((o) => !p.next || o[0] < p.next.at), p.limit, m);
    if (m >= first) {
      session(key, p.agent, p.account, p.model ?? null, first, moved ? moved.at : (done ?? null), own);
      if (moved) session(key, moved.agent, moved.account, null, moved.at, done ?? null, share(p.spans, moved.limit, m, moved.at), `${slugOf(key)}-b`);
      if (done == null) {
        const busy = Boolean(now_ && now_[2] !== "question");
        roles[key] = role({
          slug: moved ? `${slugOf(key)}-b` : slugOf(key), copy: `calosc--${no}`, phase: busy ? "working" : "idle", turn: busy ? "working" : "idle", job: busy ? partJob(no) : null,
          sinceMs: at(now_?.[0] ?? last), seat: moved ? 1 : 0, account: moved ? keyOf(moved.agent, moved.account) : keyOf(p.agent, p.account), done: now_ ? 0 : 1,
        });
      }
    }
    const trouble = s.trouble?.part === no && now_?.[2] === "test" ? { kind: "test" as const, text: s.trouble.text, try: s.trouble.try, max: s.trouble.max } : now_?.[2] === "repair" ? { kind: "check" as const, text: now_[3], try: 1, max: 3 } : null;
    const free = before == null || accepted(before) != null || m >= s.parts[before - 1].spans.at(-1)![1];
    jobs.push({
      id: partJob(no), role: m >= first && !now_ ? "sprawdza" : maker, round: 1, item: no, parent: null, from: [], branches: [], files: p.files, after: before ? [partJob(before)] : [], trouble,
      state: done != null ? "done" : now_?.[2] === "question" ? "aside" : now_ || checked ? "active" : m < first ? (free ? "queued" : "waiting") : "queued",
      part: { no, role: maker, copy: `calosc--${no}`, into: "calosc", author: maker, agent: moved?.agent ?? p.agent, commit: done != null ? `c${no}` : null },
    });
  });

  // The one that checks, and Desk that joins and runs the tests.
  const allChecks = s.check.spans.filter((c) => c[0] <= m);
  const whole = s.check.spans.reduce((n, c) => n + c[1] - c[0], 0);
  const shareOf = (from: number, to: number) => (s.check.limit == null ? null : (s.check.limit * (to - from)) / whole);
  // A part checked again is a new session.
  const checkSlug = (no: number | null, from: number) => {
    const slug = slugOf(no == null ? "sprawdza" : `sprawdza~${no}`);
    return s.check.spans.some((c) => c[2] === no && c[0] < from) ? `${slug}-b` : slug;
  };
  s.check.spans.forEach(([from, to, no, ok]) => {
    const key = no == null ? "sprawdza" : `sprawdza~${no}`;
    const each = shareOf(from, to);
    mark(from, key, "check", { job: no && partJob(no), part: no, agent: s.check.agent, account: keyOf(s.check.agent, s.check.account), limitPercent: each && 0 });
    mark(to, key, "done", { job: no && partJob(no), part: no, agent: s.check.agent, account: keyOf(s.check.agent, s.check.account), limitPercent: each });
    if (ok && no) mark(to, null, "merge", { job: partJob(no), part: no });
    if (no == null) {
      mark(from, null, "test", { text: "Wszystkie testy" });
      mark(to, null, "done");
    }
    if (m < from) return;
    const busy = m < to;
    if (busy) roles[key] = role({ slug: checkSlug(no, from), phase: "working", turn: "working", job: no ? partJob(no) : null, sinceMs: at(from), account: keyOf(s.check.agent, s.check.account) });
  });
  allChecks.forEach(([from, to, no]) => session(no == null ? "sprawdza" : `sprawdza~${no}`, s.check.agent, s.check.account, null, from, m >= to ? to : null, shareOf(from, Math.min(m, to)), checkSlug(no, from)));

  // What was written on the board.
  const side = (x: string | number) => (typeof x === "number" ? `${makerOf(s.parts[x - 1])}~${x}` : x === "lead" ? "lider" : x === "check" ? "sprawdza" : null);
  const bus: FlowBusMsg[] = s.posts
    .filter((p) => p[0] <= m)
    .map(([minute, from, to, text, kind = "note"], i) => ({ seq: i + 1, at: at(minute), kind, from: side(from), to: side(to), text, result: kind === "handover" ? "ok" : null, items: [], question: kind === "question" || kind === "answer" ? 1 : null }));
  const q = s.question;
  const answer = s.posts.find((p) => p[4] === "answer" && p[0] <= m)?.[3];
  const used = (key: string) => Object.values(sessions).filter((x) => x.account === key).reduce((n, x) => n + (x.limitPercent ?? 0), 0);
  const testing = s.check.spans.find((c) => c[2] == null) ?? [s.ends - 2, s.ends, null, false];
  const testsOver = m >= testing[1];
  const asks = m >= q.from && m < q.to;
  return {
    id: `run-${s.id}`,
    flowId: s.id,
    name: s.name,
    project: PROJECT,
    hash: "h1",
    def,
    state: over ? "done" : "running",
    reason: "",
    startedMs: started,
    endedMs: over ? at(s.ends) : null,
    endAtMs: at(235),
    round: 1,
    emptyRounds: 0,
    roles,
    jobs,
    items: s.parts.map((p, i) => ({ id: i + 1, title: p.name, detail: p.detail, state: accepted(i + 1) != null ? "done" : "new", round: 1, commit: accepted(i + 1) != null ? `c${i + 1}` : null })),
    copies: {
      calosc: {
        path: `${PROJECT}-worktrees/${s.id}-calosc`, branch: `wf/${s.id}/calosc`, heldBy: null, commits: s.parts.filter((_, i) => accepted(i + 1) != null).length, untested: !testsOver,
        tests: m >= testing[0] ? { state: testsOver ? "passed" : "running", sinceMs: at(testing[0]), endedMs: testsOver ? at(testing[1]) : null, steps: ["pnpm test"], output: "", repairs: 0, passed: testsOver ? s.outcome.tests : null, total: testsOver ? s.outcome.tests : null } : null,
      },
    },
    bus,
    questions: m >= q.from ? [{ id: 1, job: partJob(q.part), role: `${makerOf(s.parts[q.part - 1])}~${q.part}`, slug: slugOf(`${makerOf(s.parts[q.part - 1])}~${q.part}`), text: q.text, why: q.why, options: q.options, askedMs: at(q.from), answer: asks ? null : (answer ?? null) }] : [],
    accounts: Object.fromEntries(Object.entries(USED).map(([name, base]) => [keyOf(AGENT[name] ?? "claude", name), { ...(base == null ? {} : { limit: { used: Math.min(100, base + used(keyOf(AGENT[name] ?? "claude", name))), resetsMs: now + 3 * 3_600_000 } }), outUntilMs: 0 }])),
    seq: 100 + m,
    git: true,
    sessions,
    log: log.sort((a, b) => a.at - b.at),
    outcome: over ? { summary: s.outcome.summary, done: s.outcome.done, checks: [{ role: "sprawdza", agent: s.check.agent, found: s.outcome.found }], files: s.outcome.files.map(([path, added, removed]) => ({ path, added, removed })) } : null,
    main: over ? { state: "ready", reason: "", branch: "main", commit: null, sinceMs: at(s.ends) } : null,
  };
}

/** The end of the terminal of a made-up session. */
export function swarmDemoPeek(run: FlowRun, key: string): string {
  const part = run.jobs.find((j) => key.endsWith(`~${j.part?.no}`));
  if (key === "lider") return "Czytam ekran biletu, zamówienia i panel kasy\nTrzy pary części zmieniają te same pliki\nPlan gotowy: 8 części, 5 naraz";
  const files = part?.files?.[0]?.replace(/\/$/, "") ?? "";
  if (part?.trouble?.kind === "test") return `$ pnpm test ${files}\n 9 z 10 przechodzi\n nie przeszedł: okno zamyka się po zwrocie`;
  return key.startsWith("sprawdza") ? `$ pnpm test ${files}\n 12 z 12 przechodzi\nPrzycisk po terminie: wyszarzony, z powodem` : `$ pnpm test ${files}\n 7 z 7 przechodzi\nZostał ostatni przypadek`;
}
