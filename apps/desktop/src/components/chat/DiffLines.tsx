import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { highlight } from "@/components/file-panel/model";
import type { DiffRow } from "@/lib/answerParts";
import { MOTION_MS, prefersReducedMotion } from "@/lib/chatMotion";
import type { FileChange } from "@desk2/protocol";

const TONE = { keyword: "tk-k", string: "tk-s", comment: "tk-c", number: undefined, plain: undefined };
/** In a text or a list of settings "for" and "#" are no code. */
const PROSE = /\.(?:md|mdx|txt|rst|csv|log|lock)$/i;

const Code = memo(function Code({ text, path }: { text: string; path: string }) {
  if (PROSE.test(path) || text.length > 500) return <>{text}</>;
  return <>{highlight(text).map((token, i) => (TONE[token.kind] ? <span key={i} className={TONE[token.kind]}>{token.text}</span> : <Fragment key={i}>{token.text}</Fragment>))}</>;
});

/** One line of a change: its numbers, the sign and the coloured text. */
export function DiffLine({ row, path, numbers, children }: { row: DiffRow; path: string; numbers: (number | null)[]; children?: ReactNode }) {
  return (
    <div className="cx-line" data-kind={row.sign === "+" ? "add" : row.sign === "-" ? "del" : undefined}>
      {numbers.map((n, i) => <span key={i} className="cx-n">{n}</span>)}
      {children}
      <span className="cx-s">{row.sign === "-" ? "−" : row.sign}</span>
      <span className="cx-t"><Code text={row.text} path={path} /></span>
    </div>
  );
}

function useAnimatedNumber(target: number, animate: boolean): number {
  const [shown, setShown] = useState(target);
  const fromRef = useRef(target);
  const mountedRef = useRef(false);

  useEffect(() => {
    const startVal = fromRef.current;
    fromRef.current = target;
    if (!mountedRef.current) {
      mountedRef.current = true;
      setShown(target);
      return;
    }
    if (!animate || startVal === target || prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
      setShown(target);
      return;
    }
    let raf = 0;
    let last = startVal;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / MOTION_MS.count);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = Math.round(startVal + (target - startVal) * eased);
      if (next !== last) {
        last = next;
        setShown(next);
      }
      if (p < 1 && next !== target) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, animate]);

  return shown;
}

export function Counts({ added, removed, animate = false }: { added: number; removed: number; animate?: boolean }) {
  const showAdd = useAnimatedNumber(added, animate);
  const showRem = useAnimatedNumber(removed, animate);
  return (
    <span className="cx-counts">
      {added > 0 && <span className="cx-plus">+{showAdd}</span>}
      {removed > 0 && <span className="cx-minus">−{showRem}</span>}
    </span>
  );
}

/** "queue.ts" and, quieter, the folder it is in; "nowy" or "usunięty" where it is one. */
export function FileName({ path, kind, from, tr }: { path: string; kind?: FileChange["kind"]; from?: string; tr: (text: string) => string }) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return (
    <>
      <span className="cx-name">{parts.at(-1) ?? path}</span>
      {/* Cut at its beginning: the marks keep the slashes in their places in text that runs from the right. */}
      {parts.length > 1 && <span className="cx-dir" title={path}>{`\u2066${path.slice(0, path.lastIndexOf(parts.at(-1)!)).replace(/(.)[\\/]$/, "$1")}\u2069`}</span>}
      {from && <span className="cx-tag" title={from}>{tr("przeniesiony")}</span>}
      {kind === "add" && <span className="cx-tag">{tr("nowy")}</span>}
      {kind === "delete" && <span className="cx-tag">{tr("usunięty")}</span>}
    </>
  );
}
