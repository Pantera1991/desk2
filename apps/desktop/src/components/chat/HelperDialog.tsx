import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import type { Block, SubagentCard, Turn } from "@/lib/chatModel";
import { AnswerParts } from "./AnswerParts";
import { helperWork } from "./helperWork";
import { RichMarkdown } from "./RichMarkdown";

export { helperWork };

/** What one helper did: its steps and what it gave back. */
export interface Work { turnId: string; children: Block[]; card: SubagentCard }

export function HelperWork({ chatId, root, work: { turnId, children, card } }: { chatId: string; root: string; work: Work }) {
  const tr = useTr();
  const result = card.result.trim();
  if (!children.length && !result) return <p className="muted">{tr("Podagent jeszcze nic nie zrobił.")}</p>;
  const said = children.some((b) => b.kind === "text" && b.text.trim() === result);
  return (
    <>
      <AnswerParts chatId={chatId} turnId={turnId} blocks={children} view="full" root={root} running={card.status === "running"} agentName={card.agent} nested />
      {!said && result && <div className="say"><RichMarkdown text={card.result} root={root} /></div>}
    </>
  );
}

/** What an agent without a tile of its own does, live, opened from the list of sessions. */
export function HelperDialog({ turns, helperId, ...rest }: { chatId: string; turns: readonly Turn[]; root: string; helperId: string; onClose: () => void }) {
  const found = helperWork(turns, helperId);
  return <HelperWindow {...rest} work={found && { turnId: found.turnId, children: found.block.children, card: found.card }} />;
}

/** The same window, opened from the conversation itself. */
export function HelperWindow({ chatId, root, work, onClose }: { chatId: string; root: string; work: Work | null; onClose: () => void }) {
  const tr = useTr();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="dialog se-helper-dialog"
      aria-labelledby="se-helper-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="row" style={{ gap: 8 }}>
        <div className="subheading grow" id="se-helper-title">{work ? work.card.task || work.card.agent : tr("Podgląd podagenta")}</div>
        <button type="button" className="icon-btn" aria-label={tr("Zamknij")} title={tr("Zamknij")} onClick={onClose}><X size={16} /></button>
      </div>
      {work && <p className="muted" role="status" style={{ margin: 0 }}>{work.card.agent} · {tr(work.card.status === "running" ? "pracuje" : work.card.status === "failed" ? "błąd" : "zakończony")}</p>}
      <div className="se-helper-work" tabIndex={0}>
        {work ? <HelperWork chatId={chatId} root={root} work={work} /> : <p className="muted">{tr("Tej pracy nie ma już w rozmowie.")}</p>}
      </div>
    </dialog>,
    document.body,
  );
}
