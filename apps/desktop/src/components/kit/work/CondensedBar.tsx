import { D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import type { CompactionBlock } from "@/lib/chatModel";
import { tokenCount } from "@/lib/contextReport";
import { usePrefs } from "@/state/prefs";
import { Mark } from "./bits";

/** A conversation was condensed: how much of it is left, seen against what it was. */
export function CondensedBar({ block: { state, before, after }, reason }: {
  block: CompactionBlock;
  /** Why it did not succeed. */
  reason?: string;
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const known = state === "done" && !!before && after !== undefined;
  const left = known ? Math.min(1, after / before) : 1;
  const freed = known ? before - after : 0;
  const text = state === "running" ? tr("Kondensuję rozmowę…") : state === "failed" ? reason || tr("Nie udało się skondensować rozmowy.") : tr("Rozmowa skondensowana");
  return (
    <div className="kw-condensed" role="status">
      <div className="kw-condensed-line">
        {state === "done" ? <Icon d={D.condense} /> : <Mark is={state === "running" ? "run" : "bad"} />}
        <span>{text}</span>
        {known && <span className="kw-num kw-end">{tokenCount(before, lang)} → {tokenCount(after, lang)}</span>}
      </div>
      {(known || state === "running") && <div className="kw-bar" aria-hidden="true"><i style={{ transform: `translateX(${(left - 1) * 100}%)` }} /></div>}
      {freed > 0 && <span className="kw-soft">{tr("Zwolniło się {n} tokenów").replace("{n}", tokenCount(freed, lang))}</span>}
    </div>
  );
}
