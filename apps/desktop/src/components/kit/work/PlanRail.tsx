import type { PlanStep } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { Mark } from "./bits";

const STATE = { done: "done", running: "run", pending: "todo" } as const;
const WORD = { done: "zrobione", running: "w toku", pending: "czeka" } as const;

/** The plan of an agent: numbered steps on a line that fills as they get done. */
export function PlanRail({ steps }: { steps: PlanStep[] }) {
  const tr = useTr();
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <section className="kw-card kw-plan" aria-label={tr("Plan")}>
      <header className="kw-head">
        <b>{tr("Plan")}</b>
        <span className="kw-num kw-end">{tr("{done} z {all}").replace("{done}", String(done)).replace("{all}", String(steps.length))}</span>
      </header>
      <ol>
        {steps.map((step, i) => (
          <li key={i} data-state={STATE[step.status]} aria-current={step.status === "running" ? "step" : undefined}>
            <span className="kw-node">{step.status === "pending" ? <span aria-hidden="true">{i + 1}</span> : <Mark is={STATE[step.status]} />}</span>
            <span className="kw-plan-text">{step.text}<span className="sr-only"> · {tr(WORD[step.status])}</span></span>
          </li>
        ))}
      </ol>
    </section>
  );
}
