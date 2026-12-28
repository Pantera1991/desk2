import { useRef } from "react";
import { D, Icon } from "@/components/chat/icons";
import "./kit-work.css";

export type MarkState = "run" | "done" | "wait" | "bad" | "todo";

/** The state of one row. Work and waiting are the signs of `styles/motion.css`; whoever draws a mark puts the word next to it. */
export function Mark({ is }: { is: MarkState }) {
  return (
    <span className="kw-mark" data-is={is} aria-hidden="true">
      {is === "done" ? <Icon d={D.done} size={12} width={2.5} />
        : is === "todo" ? null
        : <i className={is === "run" ? "dot dot--emerald is-work" : is === "wait" ? "dot dot--amber is-ask" : "dot dot--rose is-bad"} />}
    </span>
  );
}

/** Which rows came after the first look, while things may move (`animate`). Only those come in with a motion: history is simply there. */
export function useArrived(keys: string[], animate = true): (key: string) => true | undefined {
  const known = useRef<{ first: Set<string>; later: Set<string> } | null>(null);
  known.current ??= { first: new Set(keys), later: new Set() };
  for (const key of keys) if (!known.current.first.has(key) && !known.current.later.has(key)) known.current[animate ? "later" : "first"].add(key);
  return (key) => known.current!.later.has(key) || undefined;
}
