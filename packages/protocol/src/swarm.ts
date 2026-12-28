/**
 * A swarm: a custom workflow (`FlowRun`) in which several sessions do parts of one task side by side.
 * Pure functions that turn a run into what the screen shows, now or at any moment since the start.
 * The computer and the phone draw the same swarm with them.
 */
import type { FlowDef, FlowFile, FlowJob, FlowMark, FlowQuestion, FlowRole, FlowRun, FlowSeat, FlowSession, FlowTask, FlowTests } from "./index";

/** `tr` takes a Polish literal, `agent` the id of an agent. */
export interface SwarmWords {
  tr: (text: string) => string;
  agent: (id: string) => string;
  /** The name the owner knows an account by. `account` is empty for the default one of the agent. */
  account?: (account: string, agent: string) => string;
}
/** An account in a run is `codex/firma2`, the default one `claude/`; in a definition it is the name alone. */
const accountName = (w: SwarmWords, key: string | null | undefined, agent: string): string => {
  const own = (key ?? "").replace(/^[^/]*\//, "");
  return w.account?.(own, agent) || own || w.agent(agent);
};
export type SwarmTone = "work" | "wait" | "bad" | "done" | "idle";

export interface SwarmAgent {
  /** `lead`, `check`, `job:12`; before the start `task:3`. */
  id: string;
  kind: "lead" | "part" | "check";
  name: string;
  agent: string;
  model: string | null;
  account: string;
  /** Its entry in `FlowRun.roles`; null before it starts and once its session is closed. */
  role: string | null;
  slug: string | null;
  tone: SwarmTone;
  /** How it stands, in a few words. */
  text: string;
  /** What it does, in a sentence. */
  doing: string;
  /** What it was asked to do. */
  task: string;
  files: string[];
  since: number | null;
  started: boolean;
  /** Time at work, in ms; null when nobody has written it down. */
  worked: number | null;
  /** Percent of the limit of its account that went to it. Null: not known. */
  limit: number | null;
  /** Percent of that limit gone in all. Null: not known. */
  used: number | null;
  /** The account that had the work before this one. */
  before: { agent: string; account: string; limit: number | null } | null;
  stopped: boolean;
  asks: boolean;
  /** Its part is in the joined change. */
  joined: boolean;
}

/** Parts that go one after another; `shared`: because they change the same files. */
export interface SwarmLane {
  ids: string[];
  shared: boolean;
}

export interface SwarmTrouble {
  key: string;
  kind: "question" | "approval" | "opening" | "test" | "limit";
  tone: "wait" | "bad" | "idle";
  /** Id of the agent; null when it is about the whole. */
  who: string | null;
  badge: string;
  title: string;
  text: string;
  question: FlowQuestion | null;
}

export interface Swarm {
  /** Null: the split was made in the conversation, nobody hands out tasks. */
  lead: SwarmAgent | null;
  parts: SwarmAgent[];
  check: SwarmAgent | null;
  /** All of them, in the order they are listed. */
  agents: SwarmAgent[];
  lanes: SwarmLane[];
  joined: number;
  total: number;
  /** Ids of the parts being checked now. */
  checking: string[];
  /** The joined change. */
  change: { tone: SwarmTone; text: string; testing: boolean };
  over: boolean;
  /** Everything stands because the owner stopped it. */
  stopped: boolean;
}

// ── Small things ─────────────────────────────────────────────────────────────

export const swarmFill = (text: string, n: string | number, m?: string | number): string => text.replace("{n}", () => String(n)).replace("{m}", () => String(m ?? ""));
const MINUTE = 60_000;

/** `19 s`, `48 min`, `1 godz. 33 min`. */
export function spanText(ms: number, tr: SwarmWords["tr"]): string {
  if (ms > 0 && ms < MINUTE) return swarmFill(tr("{n} s"), Math.max(1, Math.floor(ms / 1_000)));
  const all = Math.max(0, Math.floor(ms / MINUTE));
  if (all < 60) return swarmFill(tr("{n} min"), all);
  const [h, m] = [Math.floor(all / 60), all % 60];
  return m ? swarmFill(tr("{n} godz. {m} min"), h, m) : swarmFill(tr("{n} godz."), h);
}
export const clockAt = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
export const agentsText = (n: number, tr: SwarmWords["tr"]): string => swarmFill(n === 1 ? tr("{n} agent") : tr("{n} agentów"), n);
export const partsText = (n: number, tr: SwarmWords["tr"]): string => swarmFill(n === 1 ? tr("{n} część") : tr("{n} części"), n);

/** The session of the definition behind `robi~3`. */
export const baseRole = (key: string): string => key.split("~")[0];
const partNo = (key: string): number | null => (key.includes("~") ? Number(key.split("~")[1]) : null);

const clean = (path: string) => path.replace(/^\.\//, "").replace(/\/+$/, "");
/** Do two lists of files and folders have something in common? */
export const sharesFiles = (a: string[] = [], b: string[] = []): boolean =>
  a.some((x) => b.some((y) => clean(x) === clean(y) || clean(x).startsWith(`${clean(y)}/`) || clean(y).startsWith(`${clean(x)}/`)));

// ── Who is who ───────────────────────────────────────────────────────────────

/** Several sessions do parts of the task side by side. Workflows from before never do. */
export const isSwarm = (def: FlowDef | null | undefined): boolean => Boolean(def?.roles.some((r) => r.forEach));

interface Cast {
  lead: FlowRole | null;
  /** Sessions that do the parts. */
  makers: FlowRole[];
  checks: FlowRole[];
}
export function castOf(def: FlowDef): Cast {
  const each = def.roles.filter((r) => r.forEach);
  const writing = each.filter((r) => r.access === "zmienia");
  const makers = writing.length ? writing : each;
  const lead = def.roles.find((r) => r.leader) ?? def.roles.find((r) => def.start.includes(r.id) && !makers.includes(r)) ?? null;
  return { lead, makers, checks: def.roles.filter((r) => r !== lead && !makers.includes(r)) };
}

const seatAt = (role: FlowRole | undefined, seat = 0): FlowSeat => role?.relay?.[seat - 1] ?? { agent: role?.agent ?? "", model: role?.model, account: role?.account };
/** Accounts a workflow may use, its own first. */
export function seatsOf(def: FlowDef): FlowSeat[] {
  const seen = new Set<string>();
  return def.roles
    .flatMap((r) => [seatAt(r), ...(r.relay ?? [])])
    .filter((s) => {
      const key = `${s.agent}:${s.account ?? ""}`;
      return !seen.has(key) && Boolean(seen.add(key));
    });
}

// ── Lanes ────────────────────────────────────────────────────────────────────

/** Parts that wait for each other stand in one lane, in their order. */
function lanesOf(parts: { id: string; files: string[]; after: string[] }[]): SwarmLane[] {
  const lanes: { items: typeof parts; shared: boolean }[] = [];
  for (const part of parts) {
    const last = (lane: (typeof lanes)[number]) => lane.items[lane.items.length - 1];
    const lane = lanes.find((l) => sharesFiles(last(l).files, part.files)) ?? lanes.find((l) => part.after.includes(last(l).id));
    if (!lane) lanes.push({ items: [part], shared: true });
    else {
      lane.shared &&= sharesFiles(last(lane).files, part.files);
      lane.items.push(part);
    }
  }
  return lanes.map((l) => ({ ids: l.items.map((p) => p.id), shared: l.shared && l.items.length > 1 }));
}

// ── The log ──────────────────────────────────────────────────────────────────

export interface SwarmSpan {
  from: number;
  /** Null: it still goes on. */
  to: number | null;
  mark: FlowMark;
}
interface Book {
  jobs: FlowJob[];
  lead: SwarmSpan[];
  check: SwarmSpan[];
  parts: Map<number, SwarmSpan[]>;
  desk: SwarmSpan[];
}
const books = new WeakMap<FlowRun, Book>();

/** The cases that are parts, each once. */
function partJobs(run: FlowRun, cast: Cast): FlowJob[] {
  const makers = new Set(cast.makers.map((r) => r.id));
  const seen = new Set<number>();
  return run.jobs.filter((j) => {
    // Several sessions may check one part at the same time: those are cases under it.
    if (j.part ? j.parent != null && run.jobs.some((p) => p.id === j.parent && p.part?.no === j.part!.no) : !makers.has(baseRole(j.role)) || j.state === "split") return false;
    if (!j.part) return true;
    return !seen.has(j.part.no) && Boolean(seen.add(j.part.no));
  });
}

/** The log sorted out by agent; a run is a new object with every change, so it is read once. */
function bookOf(run: FlowRun): Book {
  const known = books.get(run);
  if (known) return known;
  const cast = castOf(run.def);
  const makers = new Set(cast.makers.map((r) => r.id));
  const checks = new Set(cast.checks.map((r) => r.id));
  const book: Book = { jobs: partJobs(run, cast), lead: [], check: [], parts: new Map(), desk: [] };
  const open = new Map<string | null, SwarmSpan>();
  for (const mark of run.log ?? []) {
    const before = open.get(mark.role);
    if (before) before.to = mark.at;
    const span: SwarmSpan = { from: mark.at, to: null, mark };
    open.set(mark.role, span);
    if (mark.role === null) book.desk.push(span);
    else if (makers.has(baseRole(mark.role))) {
      const no = mark.part ?? partNo(mark.role);
      if (no != null) book.parts.set(no, [...(book.parts.get(no) ?? []), span]);
    } else (checks.has(baseRole(mark.role)) ? book.check : book.lead).push(span);
  }
  if (run.endedMs != null) for (const span of open.values()) span.to ??= run.endedMs;
  books.set(run, book);
  return book;
}

/** Can the run be played again from its start? */
export const canReplay = (run: FlowRun): boolean => Boolean(run.log?.length);
/** Where the replay ends: at the end of the run, or now. */
export const swarmEnd = (run: FlowRun, now: number): number => Math.max(run.startedMs + MINUTE, run.endedMs ?? now);

const AT_WORK = new Set<FlowMark["tone"]>(["work", "repair", "check", "test", "merge"]);
const overlap = (s: SwarmSpan, until: number) => Math.max(0, Math.min(s.to ?? until, until) - s.from);
const workedIn = (spans: SwarmSpan[], until: number): number | null =>
  spans.length ? spans.filter((s) => AT_WORK.has(s.mark.tone)).reduce((sum, s) => sum + overlap(s, until), 0) : null;

export interface SwarmBar {
  from: number;
  to: number;
  kind: "work" | "wait" | "ask" | "test";
}
const BAR: Partial<Record<FlowMark["tone"], SwarmBar["kind"]>> = { work: "work", repair: "work", check: "work", merge: "work", test: "test", question: "ask", limit: "ask" };

/** What an agent did from the start until `end`, as pieces of a line. */
export function swarmBars(run: FlowRun, id: string, end: number): SwarmBar[] {
  const book = bookOf(run);
  const job = book.jobs.find((j) => jobId(j) === id);
  const spans = id === "lead" ? book.lead : id === "check" ? book.check : (job?.part && book.parts.get(job.part.no)) || [];
  const bars = spans.flatMap((s): SwarmBar[] => {
    const kind = BAR[s.mark.tone];
    const to = Math.min(s.to ?? end, end);
    return kind && to > s.from ? [{ from: s.from, to, kind }] : [];
  });
  const first = spans.length ? spans[0].from : null;
  if (job?.after?.length) {
    // Nothing is written down for a part that has no session yet: it waits from the moment there was a plan.
    const plan = Math.max(run.startedMs, book.lead.find((s) => s.to != null)?.to ?? run.startedMs);
    const to = Math.min(first ?? end, end);
    if (to > plan) bars.unshift({ from: plan, to, kind: "wait" });
  }
  return bars;
}

// ── How an agent stands ──────────────────────────────────────────────────────

type Is =
  | "work" | "repair" | "test" | "conflict" | "ask" | "approval" | "stalled" | "limit" | "sleep" | "handing"
  | "handed" | "checked" | "merging" | "joined" | "waits" | "queued" | "stopped" | "left" | "lost";
interface Moment {
  is: Is;
  since: number | null;
  /** What its log or the engine says about it. */
  text: string;
  tries?: { n: number; of: number };
  wake?: number;
}

const jobId = (j: FlowJob): string => `job:${j.id}`;
const OPENING = new Set(["opening", "sending", "working"]);

/** The key of the session that has a part in hand, also when it checks it. */
const keyOf = (job: FlowJob): string => (job.role.includes("~") || !job.part ? job.role : `${job.role}~${job.part.no}`);

function lastSpan(spans: SwarmSpan[], t: number): SwarmSpan | undefined {
  let found: SwarmSpan | undefined;
  for (const s of spans) if (s.from <= t) found = s;
  return found;
}

/** The part at the moment `t`, from the log alone. */
function partAt(book: Book, job: FlowJob, t: number): Moment {
  const no = job.part?.no;
  const own = lastSpan((no != null && book.parts.get(no)) || [], t);
  const joined = no == null ? undefined : book.desk.find((s) => s.mark.part === no && (s.mark.tone === "merge" || s.mark.tone === "done") && s.from <= t);
  if (joined && job.part?.commit && !(own && own.from > joined.from)) return { is: "joined", since: joined.from, text: "" };
  const base = { since: own?.from ?? null, text: own?.mark.text ?? "" };
  if (!own) return { is: job.after?.length ? "waits" : "queued", since: null, text: "" };
  switch (own.mark.tone) {
    case "work":
    case "check":
    case "merge":
      return { is: "work", ...base };
    case "repair":
      return { is: "repair", ...base };
    case "test":
      return { is: "test", ...base };
    case "question":
      return { is: "ask", ...base };
    case "limit":
      return { is: "limit", ...base };
    case "stopped":
      return { is: "stopped", ...base };
  }
  const check = [...book.check].reverse().find((s) => s.mark.part === no && s.from <= t && s.from >= own.from);
  return { is: check && (check.to == null || check.to > t) ? "checked" : "handed", since: own.from, text: "" };
}

/** How long a session may stay in `opening`/`sending` without accepting its task before the screen says so (N-12). */
const TASK_ACCEPT_WAIT_MS = 30_000;

const needsApproval = (r?: FlowRun["roles"][string]): boolean =>
  r?.phase === "approval" || r?.phase === "opening" && r.turn === "approval";

const openingStalled = (r: FlowRun["roles"][string] | undefined, now: number): boolean =>
  Boolean(r && (r.phase === "opening" || r.phase === "sending") && r.turn !== "working" && !needsApproval(r) && !r.stopped && r.sinceMs > 0 && now - r.sinceMs >= TASK_ACCEPT_WAIT_MS);

/** The part as it stands now. */
function partNow(run: FlowRun, book: Book, cast: Cast, job: FlowJob, now: number): Moment {
  const mine = cast.makers.some((r) => r.id === baseRole(job.role));
  const live = run.roles[keyOf(job)];
  const last = job.part && book.parts.get(job.part.no)?.at(-1);
  const text = last?.mark.text ?? "";
  const since = last?.from ?? live?.sinceMs ?? null;
  if (job.abandoned) return { is: "left", since: null, text: "" };
  if (job.version?.state === "lost") return { is: "lost", since: null, text: "" };
  if (job.part?.commit || job.state === "done") return { is: "joined", since: null, text: "" };
  if (run.state === "stopped" || run.state === "done") return { is: "left", since: null, text: "" };
  const asked = run.questions.find((q) => q.answer == null && (q.job === job.id || run.jobs.some((j) => j.id === q.job && j.parent === job.id)));
  if (asked && mine) return { is: "ask", since: asked.askedMs, text: "" };
  if (live?.stopped || (run.state === "paused" && live?.job != null)) return { is: "stopped", since: null, text: "" };
  if (job.state === "merging") return { is: "merging", since, text: "" };
  if (needsApproval(live)) return { is: "approval", since: live?.sinceMs ?? since, text: "" };
  if (mine && openingStalled(live, now)) return { is: "stalled", since: live!.sinceMs, text: "" };
  if (!mine) return { is: live && OPENING.has(live.phase) ? "checked" : "handed", since: null, text: "" };
  if (live?.wakeMs) return { is: "sleep", since: live.sinceMs, text: "", wake: live.wakeMs };
  if (live?.phase === "handing") return { is: "handing", since: live.sinceMs, text: "" };
  if (last?.mark.tone === "limit" && last.to == null) return { is: "limit", since: last.from, text };
  const works = Boolean(live && OPENING.has(live.phase)) || job.state === "active" || job.state === "saving";
  if (job.trouble && works) {
    const is = ({ test: "test", check: "repair", conflict: "conflict" } as const)[job.trouble.kind] ?? "repair";
    return { is, since, text: job.trouble.text, tries: { n: job.trouble.try, of: job.trouble.max } };
  }
  if (works) return { is: "work", since, text };
  if (job.state === "aside") return { is: "left", since: null, text: "" };
  return { is: job.state === "waiting" || waitsFor(run, job).length ? "waits" : "queued", since: null, text: "" };
}

/** Parts that have to end before this one starts. */
const waitsFor = (run: FlowRun, job: FlowJob): FlowJob[] => run.jobs.filter((j) => job.after?.includes(j.id) && j.state !== "done" && !j.part?.commit);

// ── The whole ────────────────────────────────────────────────────────────────

const firstWord = (name: string) => name.split(" ")[0];
const lines = (text: string) => text.trim().split("\n")[0]?.trim() ?? "";

interface Held {
  agent: string;
  model: string | null;
  account: string;
  limit: number | null;
  used: number | null;
  slug: string | null;
  before: SwarmAgent["before"];
}

const add = (list: (number | null | undefined)[]): number | null =>
  list.length && list.every((n) => typeof n === "number") ? Math.round((list as number[]).reduce((a, b) => a + b, 0)) : null;

/** Which agent, account and session has the work of these roles, at the moment `t` or now. */
function heldBy(run: FlowRun, w: SwarmWords, role: FlowRole | undefined, keys: string[], t: number | null, clock: number): Held {
  const all = Object.entries(run.sessions ?? {})
    .filter(([, s]) => keys.includes(s.role) && (t == null || s.openedMs <= t))
    .sort(([, a], [, b]) => a.openedMs - b.openedMs);
  const live = t == null ? keys.map((k) => run.roles[k]).filter(Boolean) : [];
  const busy = live.find((r) => r.phase !== "idle") ?? live.at(-1);
  const at = busy?.slug ? all.findIndex(([slug]) => slug === busy.slug) : all.length - 1;
  const now: [string, FlowSession] | undefined = all[at < 0 ? all.length - 1 : at];
  const seat = seatAt(role, busy?.seat ?? 0);
  const agent = now?.[1].agent ?? seat.agent;
  const account = now?.[1].account ?? `${agent}/${seat.account ?? ""}`;
  const same = (s: FlowSession) => s.account === account && s.agent === agent;
  const share = (s: FlowSession) => (t == null ? s.limitPercent : percentAt(run, s, t, clock));
  const others = all.filter(([, s]) => !same(s)).map(([, s]) => s);
  const other = others.at(-1);
  const state = run.accounts[busy?.account ?? account] ?? run.accounts[account];
  const limit = add(all.filter(([, s]) => same(s)).map(([, s]) => share(s)));
  return {
    agent,
    account: accountName(w, account, agent),
    model: now?.[1].model ?? seat.model ?? null,
    limit,
    // A moment in the past: how much was gone then nobody has written down.
    used: t == null && state?.limit ? Math.min(100, Math.round(state.limit.used)) : null,
    slug: busy?.slug ?? now?.[0] ?? null,
    before: other ? { agent: other.agent, account: accountName(w, other.account, other.agent), limit: add([share(other)]) } : null,
  };
}
/** How much a session had used up at the moment `t`: between two readings it is taken as growing evenly. */
function percentAt(run: FlowRun, s: FlowSession, t: number, now: number): number | null {
  const end = s.closedMs ?? run.endedMs ?? now;
  const readings = (run.log ?? [])
    .filter((m) => m.role === s.role && m.limitPercent != null && m.at >= s.openedMs && m.at <= end && (m.agent == null || m.agent === s.agent) && (m.account == null || m.account === s.account))
    .map((m) => [m.at, m.limitPercent!] as const);
  if (s.limitPercent != null) readings.push([end, s.limitPercent]);
  const before = readings.filter(([at]) => at <= t).at(-1);
  const after = readings.find(([at]) => at > t);
  if (!before) return null;
  return after ? before[1] + ((after[1] - before[1]) * (t - before[0])) / (after[0] - before[0]) : before[1];
}

interface Look {
  tone: SwarmTone;
  text: string;
  doing: string;
}

function lookOf(m: Moment, w: SwarmWords, t: number, x: { title: string; worked: number | null; waits: string; files: boolean; checker: string; from: string | null }): Look {
  const { tr } = w;
  const span = m.since == null ? "" : spanText(t - m.since, tr);
  const long = (text: string) => (span ? swarmFill(tr("{n}, {m}"), text, span) : text);
  const doing = lines(m.text);
  switch (m.is) {
    case "work":
      return { tone: "work", text: span ? swarmFill(tr("pracuje {n}"), span) : tr("pracuje"), doing: doing || x.title };
    case "repair":
      return { tone: "work", text: span ? swarmFill(tr("poprawia {n}"), span) : tr("poprawia"), doing: doing || tr("Poprawia uwagi po sprawdzeniu") };
    case "test": {
      const tries = m.tries && m.tries.of > 1 ? swarmFill(tr("próba {n} z {m}"), m.tries.n, m.tries.of) : "";
      return { tone: "bad", text: long(tr("test nie przeszedł")), doing: [doing, tries && `${tr("Poprawia")}, ${tries}`].filter(Boolean).join(". ") || tr("Poprawia, bo test nie przeszedł") };
    }
    case "conflict":
      return { tone: "work", text: span ? swarmFill(tr("łączy z resztą {n}"), span) : tr("łączy z resztą"), doing: tr("Godzi swoje zmiany z resztą pracy, bo dotknęły tych samych miejsc") };
    case "ask":
      return { tone: "wait", text: long(tr("pyta Ciebie")), doing: tr("Czeka na Twoją odpowiedź") };
    case "approval":
      return { tone: "wait", text: long(tr("pyta o zgodę")), doing: tr("Czeka na Twoją zgodę w swojej sesji") };
    case "stalled":
      return { tone: "wait", text: long(tr("nie przyjął zadania")), doing: tr("Sesja nie przyjęła jeszcze zadania. Otwórz ją i sprawdź, na czym stoi.") };
    case "limit":
      return { tone: "wait", text: x.from ? swarmFill(tr("przejmuje od {n}"), firstWord(x.from)) : tr("zmienia konto"), doing: doing || tr("Następne konto przejmuje pracę od miejsca, w którym stanęła") };
    case "handing":
      return { tone: "wait", text: tr("przekazuje pracę"), doing: tr("Opisuje pracę dla następnego konta, bo kończy się limit") };
    case "sleep":
      return { tone: "wait", text: swarmFill(tr("limit do {n}"), clockAt(m.wake ?? t)), doing: tr("Czeka na odnowienie limitu i sam rusza dalej") };
    case "checked":
      return { tone: "done", text: swarmFill(tr("gotowe, sprawdza {n}"), firstWord(x.checker)), doing: tr("Oddał część, trwa sprawdzanie") };
    case "handed":
      return { tone: "done", text: tr("gotowe, do sprawdzenia"), doing: tr("Oddał część, czeka na sprawdzenie") };
    case "merging":
      return { tone: "done", text: tr("gotowe, wchodzi do całości"), doing: tr("Część jest sprawdzona i dołącza do reszty") };
    case "joined":
      return { tone: "done", text: x.worked == null ? tr("gotowe") : swarmFill(tr("gotowe w {n}"), spanText(x.worked, tr)), doing: tr("Część jest gotowa i sprawdzona") };
    case "waits":
      return {
        tone: "idle",
        text: x.waits ? swarmFill(tr("czeka na: {n}"), x.waits) : tr("czeka"),
        doing: !x.waits ? tr("Czeka na swoją kolej") : swarmFill(x.files ? tr("Zmienia te same pliki co „{n}”, więc rusza po tej części") : tr("Rusza, gdy skończy się „{n}”"), x.waits),
      };
    case "queued":
      return { tone: "idle", text: tr("w kolejce"), doing: tr("Czeka na wolne miejsce") };
    case "stopped":
      return { tone: "idle", text: tr("zatrzymany"), doing: tr("Zatrzymany. Zrobiona praca jest zapisana.") };
    case "lost":
      return { tone: "idle", text: tr("niewybrana"), doing: tr("Do zmiany weszła inna wersja") };
    case "left":
      return { tone: "idle", text: tr("niedokończona"), doing: tr("Rój skończył się przed tą częścią") };
  }
}

const nameOfJob = (run: FlowRun, job: FlowJob): string => {
  const item = run.items.find((i) => i.id === job.item)?.title;
  const role = run.def.roles.find((r) => r.id === baseRole(job.role));
  if (!item) return [role?.name ?? job.role, job.part?.no].filter(Boolean).join(" ");
  // Several versions of one case stand side by side.
  const twins = run.jobs.filter((j) => j.item === job.item && j.part && j.parent === job.parent);
  return twins.length > 1 && job.part ? `${item} ${twins.indexOf(job) + 1}` : item;
};

/**
 * The swarm at the moment `at`, or as it is now when `at` is null. `now` is the clock of the screen.
 */
export function swarmOf(run: FlowRun, w: SwarmWords, now: number, at: number | null = null): Swarm {
  const { tr } = w;
  const cast = castOf(run.def);
  const book = bookOf(run);
  const t = at ?? (run.endedMs != null ? run.endedMs : now);
  const ended = run.state === "done" || run.state === "stopped";
  const over = at == null ? ended : ended && t >= (run.endedMs ?? Infinity);
  const names = new Map(book.jobs.map((j) => [j.id, nameOfJob(run, j)]));
  const checkRole = cast.checks[0];
  const checkKeys = [...new Set([...Object.keys(run.roles), ...Object.values(run.sessions ?? {}).map((s) => s.role), ...cast.checks.map((r) => r.id)])].filter((k) => cast.checks.some((r) => r.id === baseRole(k)));

  // The one that checks: several sessions of the same job, one box.
  const busyChecks = at == null
    ? checkKeys.filter((k) => run.roles[k] && OPENING.has(run.roles[k].phase))
    : [...new Set(book.check.filter((s) => s.from <= t && (s.to == null || s.to > t) && AT_WORK.has(s.mark.tone)).map((s) => s.mark.role!))];
  const checkHeld = heldBy(run, w, cast.checks.find((r) => r.id === baseRole(busyChecks[0] ?? "")) ?? checkRole, busyChecks.length && at == null ? [...busyChecks, ...checkKeys] : checkKeys, at, now);
  const checkingNos = new Set(
    at == null
      ? busyChecks.flatMap((k) => partNo(k) ?? run.jobs.find((j) => j.id === run.roles[k].job)?.part?.no ?? [])
      : book.check.filter((s) => s.from <= t && (s.to == null || s.to > t) && AT_WORK.has(s.mark.tone)).flatMap((s) => s.mark.part ?? []),
  );

  const parts = book.jobs.map((job): SwarmAgent => {
    const moment = at == null || over && (job.abandoned || job.version?.state === "lost") ? partNow(run, book, cast, job, now)
      : over && job.part?.commit ? ({ is: "joined", since: null, text: "" } as Moment) : partAt(book, job, t);
    const maker = cast.makers.find((r) => r.id === baseRole(job.part?.role ?? job.role)) ?? cast.makers[0];
    const keys = job.part ? cast.makers.map((r) => `${r.id}~${job.part!.no}`) : [];
    const held = heldBy(run, w, maker, keys, at, now);
    const item = run.items.find((i) => i.id === job.item);
    const worked = job.part ? workedIn(book.parts.get(job.part.no) ?? [], t) : null;
    const waits = waitsFor(run, job)[0] ?? run.jobs.find((j) => j.id === job.after?.[0]);
    const look = lookOf(moment, w, t, {
      title: lines(item?.detail ?? "") || names.get(job.id)!, worked, checker: w.agent(checkHeld.agent), from: held.before && w.agent(held.before.agent),
      waits: waits ? (names.get(waits.id) ?? nameOfJob(run, waits)) : "", files: sharesFiles(waits?.files, job.files),
    });
    const role = keys.find((k) => run.roles[k]?.job != null) ?? keys.find((k) => run.roles[k]) ?? null;
    return {
      id: jobId(job), kind: "part", name: names.get(job.id)!, ...held, ...look, role, since: moment.since, worked, task: item?.detail || maker?.task || "", files: job.files ?? [],
      started: moment.is !== "waits" && moment.is !== "queued", stopped: moment.is === "stopped", asks: moment.is === "ask" || moment.is === "approval" || moment.is === "stalled", joined: moment.is === "joined",
    };
  });
  // The plan is known, the engine has not made cases of it yet.
  const planned = parts.length ? null : planOf(run.def, w);
  const shown = planned?.parts ?? parts;
  const joined = shown.filter((p) => p.joined).length;
  const lost = at == null || over ? book.jobs.filter((job) => job.abandoned || job.version?.state === "lost").length : 0;
  const allIn = joined > 0 && joined + lost === shown.length;
  const stopped = at == null && run.state === "paused";

  const agents: SwarmAgent[] = [];
  let lead: SwarmAgent | null = null;
  if (cast.lead) {
    const role = cast.lead;
    const live = run.roles[role.id];
    const held = heldBy(run, w, role, [role.id], at, now);
    const span = lastSpan(book.lead, t);
    const worked = workedIn(book.lead, t);
    const question = at == null ? run.questions.find((q) => q.answer == null && baseRole(q.role) === role.id) : undefined;
    const busy = at == null ? Boolean(live && OPENING.has(live.phase)) : Boolean(span && AT_WORK.has(span.mark.tone));
    const since = busy ? (span?.from ?? live?.sinceMs ?? null) : null;
    const done: Look = { tone: "done", text: worked == null ? tr("gotowe") : swarmFill(tr("gotowe w {n}"), spanText(worked, tr)), doing: tr("Podzielił zadanie i oddał części") };
    const leadDone = parts.length > 0 || Boolean(live?.done);
    const leadStarted = Boolean(span ?? live?.slug ?? live?.done);
    const look: Look = over
      ? leadDone ? done
        : leadStarted ? { tone: "idle", text: tr("niedokończone"), doing: tr("Rój skończył się przed podziałem") }
          : { tone: "idle", text: tr("nie zaczął"), doing: tr("Rój skończył się przed podziałem") }
      : question ? lookOf({ is: "ask", since: question.askedMs, text: "" }, w, t, NOTHING)
        : at == null && live?.stopped ? lookOf({ is: "stopped", since: null, text: "" }, w, t, NOTHING)
          : at == null && needsApproval(live) ? lookOf({ is: "approval", since: live?.sinceMs ?? null, text: "" }, w, t, NOTHING)
            : at == null && openingStalled(live, now) ? lookOf({ is: "stalled", since: live?.sinceMs ?? null, text: "" }, w, t, NOTHING)
            : at == null && live?.wakeMs ? lookOf({ is: "sleep", since: null, text: "", wake: live.wakeMs }, w, t, NOTHING)
              : busy ? { ...lookOf({ is: "work", since, text: span?.mark.text ?? "" }, w, t, NOTHING), doing: lines(span?.mark.text ?? "") || tr("Dzieli zadanie na części") }
                : parts.length || live?.done ? done
                  : { tone: "idle", text: tr("w kolejce"), doing: tr("Czeka na wolne miejsce") };
    lead = {
      id: "lead", kind: "lead", name: role.name, ...held, ...look, role: live ? role.id : null, since, worked, task: role.task, files: [],
      started: Boolean(span ?? live), stopped: Boolean(at == null && live?.stopped), asks: Boolean(question) || (at == null && (needsApproval(live) || openingStalled(live, now))), joined: false,
    };
    agents.push(lead);
  }
  agents.push(...shown);

  let check: SwarmAgent | null = null;
  if (checkRole) {
    const about = shown.filter((p) => book.jobs.some((j) => jobId(j) === p.id && j.part && checkingNos.has(j.part.no)));
    const spans = book.check.filter((s) => s.from <= t);
    const since = busyChecks.length ? Math.max(...spans.filter((s) => busyChecks.includes(s.mark.role!)).map((s) => s.from), busyChecks.length && at == null ? run.roles[busyChecks[0]].sinceMs : 0) : null;
    const question = at == null ? run.questions.find((q) => q.answer == null && cast.checks.some((r) => r.id === baseRole(q.role)) ) : undefined;
    const approval = at == null ? busyChecks.find((k) => needsApproval(run.roles[k])) : undefined;
    const stalled = at == null ? busyChecks.find((k) => openingStalled(run.roles[k], now)) : undefined;
    const halted = at == null && checkKeys.some((k) => run.roles[k]?.stopped);
    const what = about.length > 1 ? partsText(about.length, tr) : (about[0]?.name ?? tr("całość"));
    const hasWhole = cast.checks.some((r) => r.afterJoin);
    const wholeChecked = Object.values(run.copies).some((c) => !c.retired && c.wholeChecked);
    const checkStarted = spans.length > 0 || Boolean(busyChecks.length) || checkKeys.some((k) => (run.roles[k]?.done ?? 0) > 0);
    const look: Look = over && !allIn
      ? checkStarted
        ? { tone: "idle", text: tr("niedokończone"), doing: tr("Rój skończył się przed końcem sprawdzania") }
        : { tone: "idle", text: tr("nie zaczął"), doing: tr("Rój skończył się przed sprawdzeniem") }
      : over && allIn && hasWhole && !wholeChecked
        ? { tone: "idle", text: tr("sprawdzone tylko części"), doing: tr("Sprawdził części, ale nie sprawdził złączonej całości") }
      : (over || (allIn && !busyChecks.length && (!hasWhole || wholeChecked)))
        ? { tone: "done", text: tr("wszystko sprawdzone"), doing: wholeChecked ? tr("Sprawdził każdą część i całość") : tr("Sprawdził każdą część") }
      : question ? lookOf({ is: "ask", since: question.askedMs, text: "" }, w, t, NOTHING)
        : halted || (stopped && busyChecks.length > 0) ? lookOf({ is: "stopped", since: null, text: "" }, w, t, NOTHING)
          : approval ? lookOf({ is: "approval", since, text: "" }, w, t, NOTHING)
            : stalled ? lookOf({ is: "stalled", since: run.roles[stalled]?.sinceMs ?? since, text: "" }, w, t, NOTHING)
          : busyChecks.length ? { tone: "work", text: what, doing: swarmFill(tr("Sprawdza: {n}"), what) }
            : allIn && hasWhole && !wholeChecked ? { tone: "idle", text: tr("czeka na całość"), doing: tr("Czeka na sprawdzenie złączonej całości") }
            : { tone: "idle", text: tr("czeka na część"), doing: joined ? tr("Czeka na następną gotową część") : tr("Czeka na pierwszą gotową część") };
    const role = approval ?? stalled ?? busyChecks[0] ?? checkKeys.find((k) => run.roles[k]?.stopped) ?? null;
    check = {
      id: "check", kind: "check", name: cast.checks.length > 1 ? tr("Sprawdzają") : checkRole.name, ...checkHeld, ...look, slug: approval ? run.roles[approval].slug : stalled ? run.roles[stalled].slug : checkHeld.slug, role: at == null ? role : null,
      since: since || null, worked: workedIn(spans, t), task: checkRole.task, files: [], started: spans.length > 0 || Boolean(busyChecks.length),
      stopped: look.tone === "idle" && (halted || stopped) && look.text === tr("zatrzymany"), asks: Boolean(question || approval || stalled), joined: false,
    };
    agents.push(check);
  }

  const tests = at == null ? testsOf(run) : null;
  const testing = at == null ? tests?.state === "running" : book.desk.some((s) => s.mark.tone === "test" && s.from <= t && (s.to == null || s.to > t));
  const ready = over && (at != null || run.state === "done") && allIn && !missingRequiredTests(run);
  const change = ready ? { tone: "done" as const, text: tr("gotowa") }
    : over ? { tone: "idle" as const, text: tr("niedokończona") }
      : tests?.state === "failed" ? { tone: "bad" as const, text: tr("testy nie przeszły") }
        : testing || allIn ? { tone: "work" as const, text: allIn ? tr("ostatnie testy") : tr("trwają testy") }
          : { tone: "idle" as const, text: tr("powstaje") };

  return {
    lead, parts: shown, check, agents,
    lanes: planned?.lanes ?? lanesOf(book.jobs.map((j) => ({ id: jobId(j), files: j.files ?? [], after: (j.after ?? []).map((n) => `job:${n}`) }))),
    joined, total: shown.length, checking: [...shown.filter((p) => book.jobs.some((j) => jobId(j) === p.id && j.part && checkingNos.has(j.part.no))).map((p) => p.id)],
    change: { ...change, testing: Boolean(testing) }, over, stopped,
  };
}
const NOTHING = { title: "", worked: null, waits: "", files: false, checker: "", from: null };

// ── Before the start ─────────────────────────────────────────────────────────

const taskId = (i: number) => `task:${i + 1}`;

/** The split into parts as the definition knows it; empty when the sessions split the work once they start. */
export function planOf(def: FlowDef, w: SwarmWords): { parts: SwarmAgent[]; lanes: SwarmLane[]; count: number } {
  const cast = castOf(def);
  const tasks: FlowTask[] = def.tasks ?? [];
  const parts = tasks.map((task, i): SwarmAgent => {
    const seat = seatAt(def.roles.find((r) => r.id === task.to) ?? cast.makers[0]);
    return {
      id: taskId(i), kind: "part", name: task.title, agent: seat.agent, model: seat.model ?? null, account: accountName(w, seat.account, seat.agent), role: null, slug: null,
      ...lookOf({ is: task.after?.length ? "waits" : "queued", since: null, text: "" }, w, 0, { ...NOTHING, waits: tasks[(task.after?.[0] ?? 0) - 1]?.title ?? "", files: sharesFiles(tasks[(task.after?.[0] ?? 0) - 1]?.files, task.files) }),
      task: task.detail, files: task.files, since: null, started: false, worked: null, limit: null, used: null, before: null, stopped: false, asks: false, joined: false,
    };
  });
  const lanes = lanesOf(tasks.map((task, i) => ({ id: taskId(i), files: task.files, after: (task.after ?? []).map((n) => taskId(n - 1)) })));
  return { parts, lanes, count: parts.length + (cast.lead ? 1 : 0) + (cast.checks.length ? 1 : 0) };
}

/** How many sessions may work at once: at most one for every lane and one that checks, never over 12. */
export function mostAtOnce(def: FlowDef, w: SwarmWords): number {
  const { lanes } = planOf(def, w);
  return Math.min(12, Math.max(def.maxSessions, lanes.length ? lanes.length + 1 : 12));
}

/** Hours to choose the latest end from, the one from the definition (`own`) always among them. */
export function endHours(def: FlowDef, now: number): { hours: string[]; first: string; own: string | null } {
  const text = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const next = (h: number) => {
    const d = new Date(now);
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + (d.getHours() % 2 ? 1 : 2) + h);
    return d;
  };
  const own = def.end.at ?? (def.end.hours ? text(new Date(Math.ceil((now + def.end.hours * 3_600_000) / 1_800_000) * 1_800_000)) : null);
  const hours = [0, 2, 4, 6].map((h) => text(next(h)));
  return { hours: own && !hours.includes(own) ? [own, ...hours] : hours, first: own ?? hours[2], own };
}

// ── What the engine can do ───────────────────────────────────────────────────

/** What a button of a swarm needs from the engine. A button without it is off and says so. */
export interface SwarmReady {
  /** One agent stops and goes on alone (`flow_stop_session`, `flow_resume_session`). */
  stopOne: boolean;
  /** Into the main branch and back (`flow_merge`, `flow_unmerge`). */
  merge: boolean;
  /** A correction of the finished change (`flow_fix`). */
  fix: boolean;
  /** What a file looks like after the work (`flow_diff`). */
  diff: boolean;
  /** `flow_run` takes how many work at once and the latest hour. */
  options: boolean;
}
export const SWARM_ALL: SwarmReady = { stopOne: true, merge: true, fix: true, diff: true, options: true };
/** The engine in this version of Desk. A test compares it with the registered commands, so it cannot fall behind. */
export const SWARM_ENGINE: SwarmReady = SWARM_ALL;

// ── Trouble ──────────────────────────────────────────────────────────────────

/** What went wrong or waits for the owner, questions first. */
export function swarmTroubles(run: FlowRun, swarm: Swarm, w: SwarmWords): SwarmTrouble[] {
  const { tr } = w;
  if (swarm.over) return [];
  const list: SwarmTrouble[] = run.questions
    .filter((q) => q.answer == null)
    .map((q) => ({ key: `q${q.id}`, kind: "question", tone: "wait", who: agentOf(run, q.role, q.job), badge: tr("czeka na Ciebie"), title: q.text, text: q.why ?? "", question: q }));
  for (const a of swarm.agents) {
    const live = a.role ? run.roles[a.role] : undefined;
    if (a.role && needsApproval(live) && !a.stopped) {
      list.push({ key: `ok${a.id}`, kind: "approval", tone: "wait", who: a.id, badge: tr("czeka na Ciebie"), title: tr("Prosi o zgodę w swojej sesji"), text: tr("Reszta pracuje dalej."), question: null });
    } else if (a.role && !a.stopped && a.tone === "wait" && live && (live.phase === "opening" || live.phase === "sending") && !list.some((x) => x.kind === "question" && x.who === a.id)) {
      list.push({ key: `open${a.id}`, kind: "opening", tone: "wait", who: a.id, badge: tr("czeka na Ciebie"), title: tr("Nie przyjął jeszcze zadania"), text: tr("Sesja otwiera się zbyt długo — otwórz ją i sprawdź, co w niej widać."), question: null });
    }
    const job = bookOf(run).jobs.find((j) => jobId(j) === a.id);
    if (a.tone === "bad" && job?.trouble) {
      const tries = job.trouble.max > 1 ? swarmFill(tr("Agent poprawia, próba {n} z {m}."), job.trouble.try, job.trouble.max) : tr("Agent poprawia.");
      list.push({ key: `t${a.id}`, kind: "test", tone: "bad", who: a.id, badge: tr("poprawia"), title: tr("Test nie przeszedł"), text: [sentence(lines(job.trouble.text)), tries].filter(Boolean).join(" "), question: null });
    }
    const spans = job?.part ? bookOf(run).parts.get(job.part.no) : undefined;
    const moving = a.tone === "wait" && (live?.phase === "handing" || (spans?.at(-1)?.mark.tone === "limit" && spans.at(-1)!.to == null));
    if (live?.wakeMs && !a.stopped) {
      list.push({ key: `l${a.id}`, kind: "limit", tone: "idle", who: a.id, badge: tr("czeka na limit"), title: swarmFill(tr("Konto {n} doszło do limitu"), a.account), text: swarmFill(tr("Praca ruszy sama o {n}, gdy limit się odnowi."), clockAt(live.wakeMs)), question: null });
    } else if (moving) {
      const from = a.before?.account ?? a.account;
      list.push({ key: `l${a.id}`, kind: "limit", tone: "idle", who: a.id, badge: tr("zmienia konto"), title: swarmFill(tr("Konto {n} doszło do limitu"), from), text: a.before ? swarmFill(tr("Pracę przejmuje {n} od miejsca, w którym stanęła."), w.agent(a.agent)) : tr("Pracę przejmuje następne konto od miejsca, w którym stanęła."), question: null });
    }
  }
  const tests = testsOf(run);
  if (tests?.state === "failed") list.push({ key: "tests", kind: "test", tone: "bad", who: null, badge: tr("poprawia"), title: tr("Testy całości nie przeszły"), text: tests.repairs ? swarmFill(tr("Naprawa numer {n} jeszcze nie pomogła."), tests.repairs) : tr("Agent dostanie to do poprawy."), question: null });
  return list;
}
/** Whether the owner may answer in words of their own. Desk asks about changed tests (`job` 0) and takes only its own answers. */
export const ownAnswer = (q: FlowQuestion): boolean => q.job !== 0;
const sentence = (text: string) => (!text || /[.!?…]$/.test(text) ? text : `${text}.`);

/** The box on the screen a session belongs to. */
export function agentOf(run: FlowRun, key: string | null, job?: number | null): string | null {
  if (!key) return null;
  const book = bookOf(run);
  const cast = castOf(run.def);
  if (cast.lead?.id === baseRole(key)) return "lead";
  if (cast.checks.some((r) => r.id === baseRole(key))) return "check";
  const no = partNo(key);
  const found = book.jobs.find((j) => (no != null ? j.part?.no === no : j.id === job)) ?? book.jobs.find((j) => j.id === job);
  return found ? jobId(found) : null;
}

/** The one worth looking at first: whoever asks, then who has trouble, then who works. */
export function agentToShow(swarm: Swarm): string {
  const by = (f: (a: SwarmAgent) => boolean) => swarm.agents.find(f)?.id;
  return by((a) => a.asks) ?? by((a) => a.tone === "wait") ?? by((a) => a.tone === "bad") ?? by((a) => a.tone === "work" && a.kind === "part") ?? by((a) => a.tone === "work") ?? swarm.agents.at(-1)?.id ?? "";
}

// ── The finished change ──────────────────────────────────────────────────────

/** The tests of the joined work. */
export function testsOf(run: FlowRun): FlowTests | null {
  const into = new Set(bookOf(run).jobs.map((j) => j.part?.into));
  const own = Object.entries(run.copies).filter(([, c]) => c.tests);
  const mainTests = run.state === "done" ? run.copies["odlozone-main-proof"]?.tests : null;
  if (run.resultName) return mainTests ?? run.copies[run.resultName]?.tests ?? null;
  return mainTests ?? (own.find(([name]) => into.has(name)) ?? own.find(([, c]) => !c.into))?.[1].tests ?? null;
}

/** Older saved runs may have reached Done before their declared tests ran. */
export function missingRequiredTests(run: FlowRun): boolean {
  const required = run.def.tests ?? [];
  if (!required.length) return false;
  const result = testsOf(run);
  return result?.state !== "passed" || required.some((command, i) => command !== result.steps.at(i - required.length));
}

export interface SwarmChange {
  title: string;
  done: string[];
  tests: { text: string; good: boolean };
  checked: { agent: string; names: string; partial?: boolean } | null;
  /** How many times something went back to be corrected. */
  found: number | null;
  files: FlowFile[];
  added: number;
  removed: number;
}

/** What the swarm has made; null while it is still being made or when nothing came out of it. */
export function changeOf(run: FlowRun, w: SwarmWords): SwarmChange | null {
  const { tr } = w;
  const out = run.outcome;
  if (run.state !== "done" || !out) return null;
  const tests = testsOf(run);
  // The project has them, but they could not be run or the owner did not let them.
  const left = missingRequiredTests(run) && (!tests || tests.state === "passed")
    || tests?.state === "missing" && Boolean(run.def.tests?.length || tests.output || tests.steps.length || run.questions.some((q) => !ownAnswer(q)));
  const text = left ? tr("nie były uruchomione") : !tests || tests.state === "missing" ? tr("nie ma testów w projekcie")
    : tests.state === "running" ? tr("trwają")
      : typeof tests.passed === "number" && typeof tests.total === "number" ? swarmFill(tr("{n} z {m} przeszło"), tests.passed, tests.total)
        : tests.state === "passed" ? tr("wszystkie przeszły") : tr("nie przeszły");
  const names = [...new Set(out.checks.map((c) => w.agent(c.agent)))];
  const hasWhole = castOf(run.def).checks.some((r) => r.afterJoin);
  const wholeChecked = Object.values(run.copies).some((c) => !c.retired && c.wholeChecked);
  return {
    title: out.summary || run.def.goal || run.name,
    done: out.done,
    tests: { text, good: tests?.state === "passed" && !missingRequiredTests(run) },
    checked: names.length ? { agent: out.checks[0].agent, names: names.join(", "), ...(hasWhole && !wholeChecked ? { partial: true } : {}) } : null,
    found: out.checks.length ? out.checks.reduce((n, c) => n + c.found, 0) : null,
    files: out.files,
    added: out.files.reduce((n, f) => n + f.added, 0),
    removed: out.files.reduce((n, f) => n + f.removed, 0),
  };
}
export function foundText(found: number | null, tr: SwarmWords["tr"]): string {
  if (found == null) return "";
  if (found === 0) return tr("Bez uwag");
  return swarmFill(found === 1 ? tr("Raz odesłał do poprawy") : tr("Odesłał do poprawy {n} razy"), found);
}
export function filesText(n: number, tr: SwarmWords["tr"]): string {
  const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);
  return swarmFill(n === 1 ? tr("{n} zmieniony") : few ? tr("{n} zmienione") : tr("{n} zmienionych"), n);
}

// ── The board ────────────────────────────────────────────────────────────────

export interface SwarmSide {
  id: string | null;
  name: string;
  agent: string | null;
}
export interface SwarmPost {
  seq: number;
  at: number;
  kind: "note" | "error" | "question" | "answer" | "handover";
  from: SwarmSide;
  to: SwarmSide;
  text: string;
  items: string[];
  question: FlowQuestion | null;
}
export type SwarmFilter = "all" | "handover" | "question";

/** What the agents, the owner and Desk have written until `at`. */
export function swarmPosts(run: FlowRun, swarm: Swarm, filter: SwarmFilter, w: SwarmWords, at: number | null = null): SwarmPost[] {
  const { tr } = w;
  const you: SwarmSide = { id: null, name: tr("Ty"), agent: null };
  const desk: SwarmSide = { id: null, name: "Desk", agent: null };
  const all: SwarmSide = { id: null, name: tr("wszyscy"), agent: null };
  const side = (key: string | null, job?: number | null): SwarmSide | null => {
    if (!key) return null;
    const agent = swarm.agents.find((a) => a.id === agentOf(run, key, job));
    return agent ? { id: agent.id, name: agent.name, agent: agent.agent } : { id: null, name: run.def.roles.find((r) => r.id === baseRole(key))?.name ?? key, agent: null };
  };
  const kindOf = (kind: string): SwarmPost["kind"] => (kind === "handover" || kind === "question" || kind === "answer" || kind === "error" ? kind : "note");
  return run.bus
    .filter((m) => m.kind !== "round" && (at == null || m.at <= at))
    .filter((m) => filter === "all" || (filter === "handover" ? m.kind === "handover" : m.kind === "question" || m.kind === "answer"))
    .map((m) => {
      const mentioned = (m.mentions ?? []).flatMap((k) => side(k) ?? []);
      const several: SwarmSide = { id: null, name: [...new Set(mentioned.map((s) => s.name))].join(", "), agent: null };
      const question = run.questions.find((q) => q.id === m.question) ?? null;
      const mine = m.kind === "owner" || m.kind === "answer";
      return {
        seq: m.seq, at: m.at, kind: kindOf(m.kind), text: m.text, items: m.items, question,
        from: mine ? you : (side(m.from, question?.job) ?? desk),
        to: side(m.to, question?.job) ?? (mentioned.length === 1 ? mentioned[0] : mentioned.length ? several : m.kind === "question" ? you : all),
      };
    });
}

// ── The row in the list ──────────────────────────────────────────────────────

export interface SwarmRow {
  status: "working" | "waiting" | "finished" | "queued" | "error";
  /** `gotowe 3 z 8`, `1 pytanie`, `do scalenia`. */
  meta: string;
  state: string;
  /** Badge at the title. */
  badge: string;
  tone: SwarmTone;
}
export function swarmRow(run: FlowRun, swarm: Swarm, w: SwarmWords, now: number): SwarmRow {
  const { tr } = w;
  const asks = swarmTroubles(run, swarm, w).filter((x) => x.tone === "wait").length;
  if (run.state === "done") {
    if (missingRequiredTests(run)) {
      const failed = testsOf(run)?.state === "failed";
      const state = failed ? tr("testy nie przeszły") : tr("Bez wyniku testów");
      return { status: failed ? "error" : "queued", meta: state, state, badge: state, tone: failed ? "bad" : "idle" };
    }
    if (run.main?.state === "merged") return { status: "finished", meta: tr("scalony"), state: tr("gotowe"), badge: swarmFill(tr("Scalony do {n}"), run.main.branch), tone: "done" };
    return { status: "finished", meta: run.outcome ? tr("do scalenia") : tr("skończony"), state: tr("gotowe"), badge: run.outcome ? tr("Gotowy, czeka na Ciebie") : tr("Skończony"), tone: "done" };
  }
  if (run.state === "stopped") return { status: "queued", meta: tr("zakończony"), state: tr("zakończony"), badge: tr("Zakończony"), tone: "idle" };
  if (swarm.stopped) return { status: "queued", meta: tr("zatrzymany"), state: tr("zatrzymany"), badge: tr("Zatrzymany"), tone: "idle" };
  if (asks || run.state === "waiting") return { status: "waiting", meta: asks > 1 ? swarmFill(tr("{n} pytania do Ciebie"), asks) : tr("1 pytanie"), state: tr("czeka na Ciebie"), badge: tr("Czeka na Twoją odpowiedź"), tone: "wait" };
  return { status: "working", meta: swarm.total ? swarmFill(tr("gotowe {n} z {m}"), swarm.joined, swarm.total) : tr("dzieli zadanie"), state: tr("pracuje"), badge: swarmFill(tr("Pracuje {n}"), spanText(now - run.startedMs, tr)), tone: "work" };
}

// ── Which swarms are on the list ─────────────────────────────────────────────

const HOUR = 3_600_000;
/**
 * The swarms the list of sessions has a row for: those at work, finished ones that wait to be merged (a week)
 * and the other ended ones (a day). Older ones stay on the Workflow screen.
 */
export function listedSwarms(runs: FlowRun[], now: number): FlowRun[] {
  const latest = new Map<string, FlowRun>();
  for (const run of runs) {
    if (!isSwarm(run.def)) continue;
    const key = `${run.project}\n${run.flowId}`;
    const known = latest.get(key);
    if (!known || known.startedMs < run.startedMs) latest.set(key, run);
  }
  return [...latest.values()]
    .filter((run) => {
      if (run.endedMs == null) return true;
      const waits = run.state === "done" && Boolean(run.outcome) && run.main?.state !== "merged";
      return now - run.endedMs < (waits ? 7 * 24 : 24) * HOUR;
    })
    .sort((a, b) => a.startedMs - b.startedMs);
}

/** Slugs of the sessions a swarm works with, also of the closed ones. A session the owner had open already is not among them. */
export function swarmSlugs(runs: FlowRun[]): Map<string, FlowRun> {
  const out = new Map<string, FlowRun>();
  for (const run of runs) {
    if (!isSwarm(run.def)) continue;
    const theirs = new Set(run.def.roles.flatMap((r) => r.session ?? []));
    for (const slug of [...Object.values(run.roles).map((r) => r.slug), ...Object.keys(run.sessions ?? {})]) if (slug && !theirs.has(slug)) out.set(slug, run);
  }
  return out;
}
