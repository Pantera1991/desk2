import type { Finding } from "./finding";
import { readPage, type PageModel } from "./page";
import { emptyScreen, leaks, pictures } from "./problems/content";
import { contrast } from "./problems/contrast";
import { nameless, touchTargets } from "./problems/controls";
import { offScreen, overlaps, wide } from "./problems/layout";
import { squashed } from "./problems/shapes";
import { textProblems } from "./problems/text";
import { gather } from "./report";
import type { Options, Report } from "./types";

export { acrossViews, fromDeadClick, fromError, fromRequest, steady } from "./outside";
export type { Kind, Options, Problem, Rect, Report, Severity } from "./types";

const SEARCHES: ((page: PageModel) => Finding[])[] = [wide, textProblems, offScreen, overlaps, contrast, touchTargets, pictures, squashed, emptyScreen, leaks, nameless];

/** A button that sticks out of the screen has a cut label too: the first one says it all. */
function withoutEchoes(findings: Finding[]): Finding[] {
  const out = new Set(findings.filter((f) => f.kind === "off-screen").map((f) => f.node));
  const covered = new Set(findings.filter((f) => f.kind === "overlap" && f.sure).map((f) => f.node));
  return findings.filter((f) => {
    if (f.kind !== "text-cut" && f.kind !== "text-spill") return true;
    if (f.kind === "text-spill" && covered.has(f.node)) return false;
    for (let n = f.node; n; n = n.parent) if (out.has(n)) return false;
    return true;
  });
}

/** Looks at the page as it is now and changes nothing on it. */
export function check(options: Options = {}): Report {
  const start = performance.now();
  const page = readPage(options);
  const skip = new Set(options.skip);
  const findings = withoutEchoes(SEARCHES.flatMap((search) => search(page))).filter((f) => !skip.has(f.kind));
  const problems = gather(findings.filter((f) => f.sure));
  const review = gather(findings.filter((f) => !f.sure));
  const root = document.scrollingElement ?? document.documentElement;
  return {
    problems, review,
    settling: page.settling,
    ms: Number((performance.now() - start).toFixed(1)),
    view: { width: innerWidth, height: innerHeight, pageWidth: root.scrollWidth, pageHeight: root.scrollHeight },
  };
}
