/**
 * "Screens" of a project: Desk goes through a web front by itself and lists what is broken.
 * One contract for the engine (Rust), the desktop app and the phone.
 *
 * A state is one thing a person can see, such as the cart with a product in it. A view is a state in one
 * size, theme and language: one tile on the wall. The first run maps the project (finds its states and the
 * shortest way to each); later runs check only the states that use a changed file.
 */

export type FrontSize = "phone" | "tablet" | "desktop";

/** Deterministic data modes tested without AI: normal, empty lists, server 500 error, very long text. */
export type FrontDataMode = "normal" | "empty" | "error" | "long";

/** What Desk recognised in a folder before it started anything. A project can have a few fronts. */
export interface FrontProject {
  root: string;
  /** Where this front is inside of `root`: "" or for example "apps/web". */
  dir: string;
  /** For a person, for example "React i Vite". */
  label: string;
  /** The project's own command that starts it. */
  start: string;
  screens: number;
  sizes: FrontSize[];
  themes: string[];
  languages: string[];
  /** Data variants available for this front (defaults to normal, empty, error, long). */
  dataModes?: FrontDataMode[];
  /** The person agreed that Desk may start this project and check it by itself. */
  allowed: boolean;
}

/** One step on the way to a state. `target` is what a person would call it, for example "Do koszyka". */
export interface FrontStep {
  act: "open" | "click" | "type" | "key";
  target: string;
  value?: string;
}

export interface FrontState {
  id: string;
  /** Parent state id in the shortest-path tree, if reached from another state. */
  parent?: string;
  /** For example "Koszyk". */
  screen: string;
  /** For example "z jednym produktem". */
  name: string;
  /** The shortest way here from the start address. */
  steps: FrontStep[];
  /** Files of the project this state is made of, relative to `root`. */
  files: string[];
}

export interface FrontView {
  id: string;
  state: string;
  size: FrontSize;
  theme: string;
  language: string;
  /** Data mode used for this view; omitted means "normal". */
  data?: FrontDataMode;
  status: "waiting" | "checking" | "ok" | "problem" | "failed";
  /** It looks different than before the change. Then there is also a picture from before. */
  changed: boolean;
}

export type FrontPhase = "starting" | "mapping" | "checking" | "done" | "stopped" | "failed";

export interface FrontRun {
  id: string;
  phase: FrontPhase;
  startedAt: number;
  ms: number;
  /** While mapping: found so far. The number of all views is known only once the map is ready. */
  states: number;
  views: number;
  checked: number;
  changed: number;
  problems: number;
  /** Why it stopped or failed, in words for a person. */
  reason?: string;
  /** What this run did not see. Always shown: a clean result must not promise more than was checked. */
  skipped: { what: string; why: "login" | "server" | "time" | "unreachable" }[];
}

export interface FrontRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrontProblem {
  /** The same defect on many views is one problem with one id, also in later runs. */
  id: string;
  kind: string;
  severity: "high" | "medium" | "low";
  title: string;
  why: string;
  places: { view: string; rects: FrontRect[] }[];
  file?: string;
  line?: number;
  /** The shortest way to break it, when it takes a few clicks. */
  steps?: FrontStep[];
  /** "back": it was fixed once and has returned. "kept": the person said it is on purpose. */
  status: "new" | "fixing" | "checking" | "fixed" | "back" | "kept";
}

/** Events of the engine while it works, in small batches so the wall can fill smoothly. */
export type FrontEvent =
  | { type: "run"; run: FrontRun }
  | { type: "states"; run: string; states: FrontState[] }
  | { type: "views"; run: string; views: FrontView[] }
  | { type: "problems"; run: string; problems: FrontProblem[] };
