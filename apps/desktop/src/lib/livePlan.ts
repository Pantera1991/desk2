// How Desk carries out the agent's plan without asking it after every step: where a step goes on the screen as it is now,
// whether it has worked, and whether something came up that the plan did not reckon with. Pure rules over the list of the
// front window. What stands on the screen is only ever compared or quoted, never obeyed.
import { isTextual, type LiveAction, type LookItem, MAX_LABEL_CHARS, middleOf, oneLine, type PlanStep, type ScreenLook } from "./screenLive";

const plainLetters = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLowerCase().replace(/\s+/g, " ").trim();
/** Names are the same when they read the same: without case, accents and the dots or the colon at the end. */
const norm = (name: string) => plainLetters(name).replace(/[\s.:…*]+$/, "");
/** As the agent has seen it on the list. */
const shown = (i: LookItem) => oneLine(i.name, MAX_LABEL_CHARS);
/** Somebody else's text inside a sentence to the agent. */
const quote = (text: string) => JSON.stringify(oneLine(text, MAX_LABEL_CHARS));

// ── Where ──────────────────────────────────────────────────────────────────

export type Place = LookItem | "none" | "many" | "disabled";

/** Two names of one thing: a link and the text in it. */
const SAME_PLACE = 6;
/** How far a thing may shift and still be taken for the same one by its place. */
const SHIFT = 4;

const near = (a: LookItem, b: LookItem, by: number) => {
  const [p, q] = [middleOf(a), middleOf(b)];
  return Math.abs(p.x - q.x) <= by && Math.abs(p.y - q.y) <= by;
};

function oneOf(found: LookItem[]): Place {
  if (!found.length) return "none";
  const [first] = found;
  if (found.some((i) => !near(i, first, SAME_PLACE))) return "many";
  return found.find((i) => i.state !== "disabled") ?? "disabled";
}

/** The four things closest to it, from the closest, which tell one "Do koszyka" from another. */
function company(item: LookItem, items: LookItem[]): string {
  const { x, y } = middleOf(item);
  const far = (i: LookItem) => Math.hypot(middleOf(i).x - x, (middleOf(i).y - y) * 3);
  return items.filter((i) => i !== item && i.name).sort((a, b) => far(a) - far(b)).slice(0, 4).map((i) => `${i.role} ${norm(i.name)}`).join("\n");
}

/**
 * Where the step goes on the screen as it is now. `asked`: the list from which the agent chose. Only a name that fits
 * exactly one thing counts; a thing without a name of its own has to be where it was, among the same things.
 */
export function locate(step: PlanStep, now: ScreenLook, asked: ScreenLook): Place {
  if (step.named) {
    const { name, role } = step.named;
    const fits = now.items.filter((i) => i.name && (!role || i.role === role));
    const exact = fits.filter((i) => shown(i) === name);
    const named = exact.length ? exact : fits.filter((i) => norm(shown(i)) === norm(name));
    const controls = named.filter((i) => !isTextual(i));
    return oneOf(controls.length ? controls : named);
  }
  const { item } = step;
  if (!item) return "none";
  const like = (look: ScreenLook) => look.items.filter((i) => i.role === item.role && norm(i.name) === norm(item.name));
  const same = like(now);
  if (item.name && like(asked).length === 1 && same.length <= 1) return oneOf(same);
  const there = same.find((i) => near(i, item, SHIFT));
  if (!there) return same.length ? "many" : "none";
  if (company(there, now.items) !== company(item, asked.items)) return "many";
  return there.state === "disabled" ? "disabled" : there;
}

export const nameOf = (step: PlanStep): string => quote(step.named?.name ?? step.item?.name ?? "");

/** Why a step had no place, for the agent. */
export function lost(step: PlanStep, place: "none" | "many" | "disabled"): string {
  const name = nameOf(step);
  if (place === "many") return `Na ekranie jest teraz kilka elementów ${name} i nie wiadomo, o który chodzi. Podaj numer z listy.`;
  if (place === "disabled") return `Element ${name} jest nieaktywny i nie da się go użyć.`;
  return `Na ekranie nie ma elementu ${name}.`;
}

// ── Whether it has worked ──────────────────────────────────────────────────

/** A clock, a counter of seconds, a percentage or a spinner changes on its own. */
const RESTLESS = /^[\d\s:.,/%⠀-⣿|\\-]*(?:am|pm|s|min|sek|temu)?$/i;

const trace = (i: LookItem): string =>
  JSON.stringify([i.role, RESTLESS.test(i.name) ? "" : i.name, i.state, i.focused === true, i.mark ?? "", Math.round(i.x / 8), Math.round(i.y / 8)]);

/** Two looks with the same print show the same thing. */
export const print = (look: ScreenLook): string => [look.app, look.window, String(look.dialog === true), ...look.items.map(trace)].join("\n");

const CHOICES = new Set(["checkbox", "switch", "radio", "tab"]);
/** Keys that need not change anything that a list can show. */
const SILENT = /^(?:(?:cmd|command|meta)\+[ac]|(?:(?:cmd|command|meta|shift|alt|option|ctrl|control)\+)*(?:left|right|up|down|home|end))$/;
export const isSilent = (a: LiveAction): boolean => a.type === "key" && SILENT.test(a.key);

const again = (item: LookItem, look: ScreenLook): LookItem | undefined => {
  const same = look.items.filter((i) => i.role === item.role && i.name === item.name);
  return same.length === 1 ? same[0] : same.find((i) => near(i, item, SHIFT));
};

export const isCalled = (app: string, names: string[]) => names.some((n) => norm(n) === norm(app));

/** Whether `after` shows what the action was for. `item`: what was clicked. `opened`: names of the application to open. */
export function worked(action: LiveAction, before: ScreenLook, after: ScreenLook, item: LookItem | null, opened: string[] | null = null): boolean {
  if (action.type === "open") return isCalled(after.app, opened ?? [action.app]);
  if (isSilent(action)) return true;
  if (action.type === "type") {
    const field = before.items.find((i) => i.role === "field" && i.focused);
    const now = field && again(field, after);
    if (field && now && field.mark !== undefined && now.mark !== undefined) return field.mark !== now.mark;
  }
  if (action.type === "click" && item) {
    const now = again(item, after);
    if (now && item.role === "field") {
      if (now.focused) return true;
      // The text that follows would go somewhere else.
      if (after.items.some((i) => i.focused)) return false;
    }
    // On a control that holds a choice only the choice counts, not something else that moved meanwhile.
    if (now && action.button === "left" && !action.double && CHOICES.has(item.role) && [item, now].every((i) => i.state === "on" || i.state === "off")) {
      return item.role === "radio" || item.role === "tab" ? now.state === "on" : now.state !== item.state;
    }
  }
  return print(before) !== print(after);
}

// ── What nobody expected ───────────────────────────────────────────────────

const ALARM =
  /\b(?:blad|bledu|bledy|bledne|bledny|bledna|nie udalo sie|nie powiodl\w*|nie mozna|nie moze byc|nieprawidlow\w*|niepoprawn\w*|(?:jest|sa) wymagan\w*|odmowa|brak dostepu|czy na pewno|czy chcesz|error|failed|failure|unable to|cannot|can't|denied|invalid|is required|are you sure|do you want to)\b/;
const CALM = /\b(?:bez|brak|0|zadnych) bled\w*|\b(?:no|0|without) errors?\b/g;
const alarming = (text: string) => ALARM.test(plainLetters(text).replace(CALM, " "));

const names = (look: ScreenLook) => new Set(look.items.map((i) => i.name));
/** Texts that were not there before; what is written on buttons does not tell how anything went. */
const newTexts = (before: ScreenLook, after: ScreenLook): string[] => {
  const known = names(before);
  return after.items.filter((i) => isTextual(i) && i.name && !known.has(i.name)).map((i) => i.name);
};
const passwords = (look: ScreenLook) => look.items.filter((i) => i.state === "password").length;

export interface Surprise {
  /** For the agent. */
  why: string;
  /** False for a window that may still turn out to be the expected one, once all of it is there. */
  sure: boolean;
}

/**
 * What came up on the screen between two looks and was not in the plan; null when nothing did. `opened`: the names of the
 * application that the step was to open, the only one that may come to the front. `next`: the step that is to follow, null after the last one; when it goes into a new window, the
 * window was expected.
 */
export function surprise(before: ScreenLook, after: ScreenLook, opened: string[] | null, next: PlanStep | null, asked: ScreenLook): Surprise | null {
  const sure = (why: string) => ({ why, sure: true });
  const other = `Na wierzchu jest teraz inny program: ${quote(after.app)}.`;
  // Also the one that was there before. The right one may still be on its way.
  if (opened && !isCalled(after.app, opened)) return { why: other, sure: false };
  if (after.app !== before.app) {
    if (!opened) return sure(other);
    // All that it shows is new.
    before = { ...before, app: after.app, window: "", dialog: false, items: [] };
  }
  const alarm = newTexts(before, after).find(alarming) ?? (after.window !== before.window && alarming(after.window) ? after.window : undefined);
  if (alarm !== undefined) return sure(`Na ekranie pojawił się komunikat: ${quote(alarm)}.`);
  if (passwords(after) > passwords(before)) return sure("Na ekranie pojawiło się pole hasła.");
  if (after.dialog && !(before.dialog && before.window === after.window)) {
    const place = next && (next.named || next.item) ? locate(next, after, asked) : null;
    const writes = next && (next.action.type === "type" || next.action.type === "key") && after.items.some((i) => i.role === "field" && i.focused);
    if (!writes && (place === null || place === "none")) return { why: `Pojawiło się okno ${quote(after.window)}, którego nie było w planie.`, sure: false };
  }
  return null;
}

const LOADING = /^(?:ladowanie|wczytywanie|zapisywanie|wysylanie|prosze czekac|loading|saving|sending|please wait)\b/;

/** Something that has appeared says that the work is still going on ("Zapisuję…"). */
export const isBusy = (before: ScreenLook, after: ScreenLook): boolean =>
  newTexts(before, after).some((t) => t.length <= 40 && (/(?:…|\.\.\.)$/.test(t.trim()) || LOADING.test(plainLetters(t))));
