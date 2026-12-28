import { useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Chevron } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { Mark, useArrived } from "./bits";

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

/** Everyone an agent has called to help: a row of faces that opens into who does what. */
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
  return (
    <section className="kw-card kw-helpers" data-open={open || undefined} aria-label={tr("Pomocnicy")}>
      <button type="button" className="kw-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="kw-faces" aria-hidden="true">
          <AgentAvatar id={leadAvatar} size="xs" />
          {!open && helpers.slice(0, FACES).map((h) => <AgentAvatar key={h.id} id={h.avatar} size="xs" />)}
        </span>
        <span className="kw-lead">
          <b>{lead}</b>
          <span className="kw-soft">{n} {plural(n, tr("pomocnik"), tr("pomocników"), tr("pomocników"))}</span>
        </span>
        <span className="kw-end kw-sums">
          {working > 0 && <span className="kw-sum"><Mark is="run" />{tr("pracuje")}: {working}</span>}
          {failed > 0 && <span className="kw-sum kw-bad"><Mark is="bad" />{tr("błąd")}: {failed}</span>}
          {!working && !failed && <span className="kw-sum"><Mark is="done" />{tr("gotowe")}</span>}
        </span>
        <Chevron />
      </button>
      {open && (
        <ul className="kw-branch">
          {helpers.map((h) => (
            <li key={h.id} data-new={arrived(h.id)}>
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
