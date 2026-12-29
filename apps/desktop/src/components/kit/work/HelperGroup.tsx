import { useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Chevron } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { restOutOfView } from "@/lib/restOutOfView";
import { Mark, Sign, useArrived } from "./bits";

export interface Helper {
  id: string;
  /** Whose face it has: "claude", "codex", "antigravity"… */
  avatar: string;
  name: string;
  task: string;
  /** What it does right now; empty when it is idle or done. */
  step?: string;
  status: "running" | "done" | "failed";
}

const MARK = { running: "run", done: "done", failed: "bad" } as const;
const WORD = { running: "pracuje", done: "gotowe", failed: "błąd" } as const;
const FACES = 4;

/** Everyone an agent has called to help: each on a branch of the thread, in the colour of its agent. */
export function HelperGroup({ lead, leadAvatar, helpers, defaultOpen = false, animate, detail, onOpen }: {
  lead: string;
  leadAvatar: string;
  helpers: Helper[];
  defaultOpen?: boolean;
  /** Whether a helper that comes now may move. */
  animate?: boolean;
  /** The work of each, right under its row. */
  detail?: (id: string) => ReactNode;
  /** Shows the work of one of them. */
  onOpen: (id: string) => void;
}) {
  const tr = useTr();
  const [open, setOpen] = useState(defaultOpen);
  const arrived = useArrived(helpers.map((h) => h.id), animate);
  const count = (status: Helper["status"]) => helpers.filter((h) => h.status === status).length;
  const [working, failed, n] = [count("running"), count("failed"), helpers.length];
  const title = !working ? `${n} ${plural(n, tr("pomocnik"), tr("pomocników"), tr("pomocników"))}`
    : n === 1 ? tr("Pracuje pomocnik")
    : tr("Pracuje {n} z {all} pomocników").replace("{n}", String(working)).replace("{all}", String(n));
  return (
    <section className="kw-trail kw-helpers" data-open={open || undefined} data-live={working > 0 || undefined} data-agent={leadAvatar} aria-label={tr("Pomocnicy")} ref={working ? restOutOfView : undefined}>
      <button type="button" className="kw-trail-head" aria-expanded={open} title={lead} onClick={() => setOpen(!open)}>
        <Sign is={working ? "work" : failed === n ? "bad" : "done"} />
        <span className="kw-title">{title}</span>
        {!open && <span className="kw-faces" aria-hidden="true">{helpers.slice(0, FACES).map((h) => <AgentAvatar key={h.id} id={h.avatar} size="xs" />)}</span>}
        {failed > 0 && <span className="kw-bad">{tr("błąd")}: {failed}</span>}
        <Chevron size={13} />
      </button>
      {open && (
        <ul className="kw-branch">
          {helpers.map((h) => (
            <li key={h.id} data-new={arrived(h.id)} data-state={MARK[h.status]} data-agent={h.avatar}>
              <button type="button" className="kw-row" onClick={() => onOpen(h.id)}>
                <AgentAvatar id={h.avatar} size="xs" state={h.status === "running" ? "working" : "idle"} />
                <span className="kw-two">
                  <span className="kw-line" title={h.task}><b>{h.name}</b> {h.task}</span>
                  {h.status === "running" && h.step && <span className="kw-line kw-soft kw-code" title={h.step}>{h.step}</span>}
                </span>
                <span className={h.status === "failed" ? "kw-sum kw-bad" : "kw-sum"}><Mark is={MARK[h.status]} />{tr(WORD[h.status])}</span>
              </button>
              {detail && <div className="kw-detail">{detail(h.id)}</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
