import { useEffect, useRef, useState } from "react";
import { useTr } from "@/dc/useTr";
import { D, Icon } from "./icons";

/**
 * "Copy" under a message. Its sign turns into a tick for a moment, after Message Actions of github.com/flohoeller/affectui
 * (MIT, (c) 2026 Florian Höller); written anew for Desk. The tick is known only here, so that it does not draw the conversation again.
 */
export function CopyButton({ onCopy }: { /** False when nothing was copied. */ onCopy: () => Promise<boolean> }) {
  const tr = useTr();
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await onCopy())) return;
    setDone(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" className="msg-icon-btn" onClick={() => void copy()} title={tr("Kopiuj")} aria-label={tr("Kopiuj")}>
      <span className="msg-copy" data-done={done || undefined}><Icon d={D.copy} size={14} /><Icon d={D.done} size={14} width={2.25} /></span>
      <span className="msg-word">{tr("Kopiuj")}</span>
    </button>
  );
}
