// What only the one who drives the page can see: errors of its scripts, failed requests and clicks that do nothing.
// These functions do not touch the page, so they work in Node, in a webview and next to CDP.
import { say, short } from "./say";
import type { Problem, Rect, Report } from "./types";

const nobody = { text: "", what: "element" } as const;

/** Numbers, ids and quoted values differ from view to view; the error stays the same. */
const pattern = (text: string) => text.replace(/["'`][^"'`]*["'`]/g, "…").replace(/\b[0-9a-f]{8,}\b|\d+/gi, "#").slice(0, 160);

/** Host and path only: the rest of an address may carry keys, passwords and personal data. */
const bare = (address: string) => {
  if (!URL.canParse(address)) return address.split(/[?#]/)[0];
  const url = new URL(address);
  return `${url.host}${url.pathname}`;
};

export function fromError(error: { message: string; source?: string; line?: number }): Problem {
  const message = error.message.split("\n")[0].replace(/^Uncaught (\(in promise\) )?/, "").replace(/\b[a-z][a-z+.-]*:\/\/[^\s"'`<>)]+/gi, bare).slice(0, 200);
  const numbers = { message, ...(error.source ? { source: bare(error.source) } : {}), ...(error.line ? { line: error.line } : {}) };
  return { kind: "js-error", severity: "high", key: `js-error|${pattern(message)}`, rects: [], element: null, numbers, say: say("js-error", undefined, numbers, nobody) };
}

/** Null when nothing is wrong: the page itself gave the request up, or the answer was fine. */
export function fromRequest(request: { url: string; method?: string; status?: number; error?: string; type?: string }): Problem | null {
  const status = request.status ?? 0;
  if (/ERR_ABORTED|cancel/i.test(request.error ?? "") || (status > 0 && status < 400)) return null;
  // A missing picture is reported where it shows; an icon of the tab nobody sees.
  if (/^image$/i.test(request.type ?? "") || /favicon/i.test(request.url)) return null;
  const address = bare(request.url);
  const method = request.method ?? "GET";
  const numbers = { address: address.slice(0, 160), method, ...(status ? { status } : {}) };
  return {
    kind: "request-failed",
    severity: status >= 500 || status === 0 ? "high" : "medium",
    key: `request-failed|${method}|${pattern(address)}|${status}`,
    rects: [], element: null, numbers,
    say: say("request-failed", undefined, numbers, nobody),
  };
}

/**
 * The driver clicked a control and nothing happened. `coveredBy` names what lies on it and takes the click.
 * `slot` is what the driver knows this control by on every view; numbers in it do not count, so all rows of a list are one.
 */
export function fromDeadClick(click: { selector: string; slot?: string; text?: string; rect?: Rect; coveredBy?: string }): Problem {
  const variant = click.coveredBy ? "covered" : undefined;
  const text = short(click.text ?? "");
  const numbers: Problem["numbers"] = click.coveredBy ? { cover: click.coveredBy } : {};
  return {
    kind: "dead-click",
    // Without a cover it is less certain: the click may have done something that nobody sees.
    severity: variant ? "high" : "medium",
    key: ["dead-click", variant, (click.slot ?? click.selector).replace(/\d+/g, "#")].filter(Boolean).join("|"),
    rects: click.rect ? [click.rect] : [],
    element: { selector: click.selector, text },
    numbers,
    say: say("dead-click", variant, numbers, { text, what: "element" }),
  };
}

/**
 * Two checks of one page, a moment apart: what is still in the same place stays.
 * Scripts that move things step by step cannot be told from the inside, and half of a movement looks like a defect.
 */
export function steady(before: Report, after: Report): Report {
  const place = (p: Problem) => p.rects.map((r) => `${p.key}|${Math.round(r.x / 3)}|${Math.round(r.y / 3)}|${Math.round(r.width / 3)}`);
  const keep = (was: Problem[], is: Problem[]) => {
    const known = new Set(was.flatMap(place));
    return is.filter((p) => p.rects.length === 0 || place(p).some((one) => known.has(one)));
  };
  return { ...after, problems: keep(before.problems, after.problems), review: keep(before.review, after.review) };
}

export interface Seen<View> {
  problem: Problem;
  views: View[];
}

/** One defect on 24 views is one problem that knows its 24 views. */
export function acrossViews<View>(list: Iterable<{ view: View; problems: Problem[] }>): Seen<View>[] {
  const seen = new Map<string, Seen<View>>();
  for (const { view, problems } of list) {
    for (const problem of problems) {
      const known = seen.get(problem.key);
      if (known) known.views.push(view);
      else seen.set(problem.key, { problem, views: [view] });
    }
  }
  return [...seen.values()];
}
