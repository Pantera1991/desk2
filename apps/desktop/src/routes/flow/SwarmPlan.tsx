import { agentsText, castOf, endHours, mostAtOnce, partsText, planOf, seatsOf, swarmFill as fill, type Account, type AccountUsage, type AgentInfo, type FlowDef, type FlowRun, type FlowSeat, type FlowStartOptions, type FlowView } from "@desk2/protocol";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Eye, GitMerge, Minus, Play, Plus } from "lucide-react";
import { Fragment, useState, type MouseEvent } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { TmuxNeeded } from "@/components/TmuxNeeded";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { agentName } from "@/lib/projectView";
import { showSwarm } from "@/lib/shownSwarm";
import { swarmReady } from "@/lib/swarmReady";
import { useDesk } from "@/state/deskContext";
import { clockText, isOver } from "./flowModel";
import { useCommand } from "./flowData";
import { FlowWarnings } from "./FlowRules";
import { FlowTasks } from "./FlowTasks";
import { SwarmMark } from "./SwarmMark";
import { useSwarmWords } from "./swarmOpen";

const accountOf = (seat: FlowSeat, accounts: Account[]): Account | undefined => {
  const own = accounts.filter((a) => a.agent === seat.agent);
  return seat.account ? own.find((a) => a.name === seat.account || a.id === seat.account) : (own.find((a) => a.isDefault) ?? own[0]);
};
/** How much of an account is gone: its fullest limit. Null: not known. */
export function usedOf(account: Account | undefined, usage: AccountUsage[]): number | null {
  const windows = usage.find((u) => u.accountId === account?.id && !u.problem)?.windows.filter((w) => !w.group) ?? [];
  return windows.length ? Math.round(Math.max(...windows.map((w) => w.usedPercent))) : null;
}

function seatInstalled(agent: string, agents: AgentInfo[]): boolean {
  if (!agents.length) return true;
  if (agent === "gemini") return agents.some((a) => (a.id === "antigravity" || a.id === "gemini") && a.installed);
  return agents.some((a) => a.id === agent && a.installed);
}

/** The accounts a swarm may use and how full each of them is now. */
function Accounts({ def }: { def: FlowDef }) {
  const tr = useTr();
  const { accounts, agents = [] } = useDesk();
  const seats = seatsOf(def);
  const known = [...new Set(accounts.filter((a) => seats.some((s) => s.agent === a.agent)).map((a) => a.agent as string))].sort();
  const { data: usage = [] } = useQuery({ queryKey: ["accounts-usage", known], queryFn: () => api.accountsUsage(known), enabled: known.length > 0, staleTime: 60_000, retry: false });
  return (
    <dd className="wrap">
      {seats.map((s) => {
        const installed = seatInstalled(s.agent, agents);
        const account = accountOf(s, accounts);
        const used = usedOf(account, usage);
        return (
          <span key={`${s.agent}:${s.account ?? ""}`} className="rj-konto">
            <AgentAvatar id={s.agent} size={16} />
            {s.account ?? account?.name ?? agentName(s.agent)}
            <span className="muted">{!installed ? tr("niezainstalowany") : used == null ? tr("nie wiadomo") : `${used}%`}</span>
          </span>
        );
      })}
    </dd>
  );
}

/** Before the start: how the task is split, how many work at once, on which accounts, who checks it and when it ends. */
export function SwarmPlan({ view, def, run }: { view: FlowView; def: FlowDef; run?: FlowRun }) {
  const tr = useTr();
  const words = useSwarmWords();
  const navigate = useNavigate();
  const { tmuxMissing = false } = useDesk();
  const [refused, setRefused] = useState("");
  const { busy, run: perform } = useCommand(setRefused);
  const [now] = useState(() => Date.now());
  const most = mostAtOnce(def, words);
  // Without the options the engine keeps to the definition, so nothing else may be shown or chosen.
  const { options } = swarmReady();
  const { hours, first, own: planned } = endHours(def, now);
  const [wanted, setWanted] = useState<number | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  // Pre-start opt-ins for this single swarm run only; never pre-checked and never alter global settings.
  const [autoApprove, setAutoApprove] = useState(false);
  const [trustFolder, setTrustFolder] = useState(false);
  const atOnce = Math.min(wanted ?? def.maxSessions, most);
  const endAt = end ?? first;

  const { parts, lanes, count } = planOf(def, words);
  const cast = castOf(def);
  const checks = [...new Set(cast.checks.map((r) => r.agent))];
  const active = Boolean(run && !isOver(run));
  const own = active && run!.hash === view.hash;
  const show = (id: string) => {
    showSwarm(id);
    void navigate({ to: SCREEN_ROUTE.sesje });
  };
  // The tile of a chat chooses its session on a click, which brings the tiles back: without this the swarm would close at once.
  const look = (e: MouseEvent, id: string) => {
    e.stopPropagation();
    show(id);
  };
  const start = () => {
    setRefused("");
    const startOptions: FlowStartOptions = {
      ...(options ? { maxSessions: atOnce, endAt } : {}),
      ...(autoApprove && view.needsAutoApprove ? { autoApprove: true } : {}),
      ...(trustFolder && view.needsTrust ? { trustFolder: true } : {}),
    };
    void perform(async () => show(await api.flowRun(view.project, view.id, view.hash, startOptions)));
  };
  const arrow = (down = false) => (
    <span className={down ? "rj-potem rj-wdol" : "rj-potem"} role="img" aria-label={tr("potem")}>
      <ArrowRight size={14} aria-hidden="true" />
    </span>
  );
  const stuck = { zapytaj: tr("pyta Ciebie, reszta pracuje dalej"), odloz: tr("odkłada część dla Ciebie, reszta pracuje dalej"), zdecyduj: tr("raz decyduje sam, potem pyta Ciebie") }[def.stuck];
  return (
    <>
      <header className="between">
        <span className="row fl-card-name">
          <SwarmMark />
          <span className="section">{def.name}</span>
          <span className="caption muted">{parts.length ? `${agentsText(count, tr)}, ${partsText(parts.length, tr)}` : view.projectName}</span>
        </span>
        <span className={own ? "badge badge--accent" : "badge"} role="status">
          {own && <span className="dot dot--accent" aria-hidden="true" />}
          {run?.manager && run.hash === view.hash ? tr("Uruchomił Kierownik") : own ? tr("Pracuje") : tr("Propozycja")}
        </span>
      </header>
      <div className="rj-podzial dot-grid">
        <div className="rj-ksztalt">
          {parts.length ? (
            <ul>
              {lanes.map((lane) => (
                <li key={lane.ids[0]}>
                  {lane.ids.map((id, i) => {
                    const part = parts.find((p) => p.id === id)!;
                    return (
                      <Fragment key={id}>
                        {i > 0 && arrow()}
                        <span className="rj-czesc surface" title={part.task}>
                          <AgentAvatar id={part.agent} size={20} />
                          <span className="rj-cut">{part.name}</span>
                        </span>
                      </Fragment>
                    );
                  })}
                </li>
              ))}
            </ul>
          ) : (
            <p className="rj-bez">{def.maxTasks ? fill(tr("{n} podzieli zadanie po starcie, najwyżej na {m} części."), cast.lead?.name ?? tr("Lider"), def.maxTasks) : fill(tr("{n} podzieli zadanie na części po starcie."), cast.lead?.name ?? tr("Lider"))}</p>
          )}
          <span className="rj-klamra" aria-hidden="true" />
          <div className="rj-dalej">
            {checks.length > 0 && (
              <>
                <span className="rj-czesc surface">
                  <AgentAvatar id={checks[0]} size={20} />
                  <span className="rj-cut">{checks.length > 1 ? fill(tr("{n} sprawdzają"), checks.map(agentName).join(", ")) : fill(tr("{n} sprawdza"), agentName(checks[0]))}</span>
                </span>
                {arrow(true)}
              </>
            )}
            <span className="rj-czesc rj-jedna surface">
              <GitMerge size={14} aria-hidden="true" />
              <span className="rj-cut">{tr("Jedna zmiana")}</span>
            </span>
          </div>
        </div>
        {lanes.some((l) => l.ids.length > 1) && <p className="caption muted">{lanes.every((l) => l.shared || l.ids.length < 2) ? tr("Strzałka: te same pliki, więc druga część czeka na pierwszą.") : tr("Strzałka: druga część czeka na pierwszą.")}</p>}
      </div>
      <div className="fl-card-body">
        <dl className="rj-ustal">
          <div>
            <dt>{tr("Pracuje naraz")}</dt>
            <dd>
              <span className="rj-krok">
                <button type="button" className="icon-btn" aria-label={tr("Mniej agentów naraz")} disabled={active || !options || atOnce <= 1} onClick={() => setWanted(atOnce - 1)}>
                  <Minus size={14} aria-hidden="true" />
                </button>
                <b aria-live="polite">{own ? run!.def.maxSessions : atOnce}</b>
                <button type="button" className="icon-btn" aria-label={tr("Więcej agentów naraz")} disabled={active || !options || atOnce >= most} onClick={() => setWanted(atOnce + 1)}>
                  <Plus size={14} aria-hidden="true" />
                </button>
              </span>
              <span className="caption muted">{!options ? tr("Liczbę agentów i godzinę ustala plan.") : atOnce < def.maxSessions ? tr("praca potrwa dłużej") : tr("reszta czeka na swoją kolej")}</span>
            </dd>
          </div>
          <div>
            <dt>{tr("Koniec")}</dt>
            <dd>
              {tr("gdy całość sprawdzona, najpóźniej o")}{" "}
              <select className="field" aria-label={tr("Najpóźniej o")} value={options ? endAt : (planned ?? "")} disabled={active || !options} onChange={(e) => setEnd(e.target.value)}>
                {(options ? hours : [planned ?? ""]).map((h) => (
                  <option key={h} value={h}>
                    {h ? clockText(h) : tr("nie ustalono")}
                  </option>
                ))}
              </select>
            </dd>
          </div>
          <div className="rj-szer">
            <dt>{tr("Konta i ile z nich zajęte")}</dt>
            <Accounts def={def} />
          </div>
          <div>
            <dt>{tr("Gdy agent utknie")}</dt>
            <dd>{stuck}</dd>
          </div>
          <div>
            <dt>{tr("Gdy konto dojdzie do limitu")}</dt>
            <dd>{def.roles.some((r) => r.relay?.length) ? tr("pracę przejmuje następne konto") : tr("praca czeka na odnowienie limitu")}</dd>
          </div>
          {def.assumptions.length > 0 && (
            <div className="rj-szer">
              <dt>{tr("Przyjęte bez pytania")}</dt>
              {def.assumptions.map((a) => (
                <dd key={a}>{a}</dd>
              ))}
            </div>
          )}
        </dl>
        <FlowTasks def={def} />
        <FlowWarnings list={view.warnings} />
      </div>
      <div className="row wrap rj-start">
        {tmuxMissing && !active && <TmuxNeeded what="swarm" />}
        {!active && (view.needsAutoApprove || view.needsTrust) && (
          <div className="rj-zgody">
            {view.needsAutoApprove && (
              <label className="rj-zgoda">
                <input type="checkbox" checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} />
                <span>
                  <span>{tr("Agenci będą pytać o zgodę na zapis plików i testy. Włącz auto-zgody tylko dla tego roju (Claude: tryb auto).")}</span>
                  <span className="caption muted">{tr("Nie zmienia globalnego ustawienia „Auto-zgody agentów” na Starcie.")}</span>
                </span>
              </label>
            )}
            {view.needsTrust && (
              <label className="rj-zgoda">
                <input type="checkbox" checked={trustFolder} onChange={(e) => setTrustFolder(e.target.checked)} />
                <span>
                  <span>{tr("Ten folder nie jest jeszcze zaufany. Ufam projektowi i kopiom roboczym tego roju.")}</span>
                  <span className="caption muted">{tr("Desk odpowie raz za Ciebie w tym roju i nie zmieni ustawień agentów.")}</span>
                </span>
              </label>
            )}
          </div>
        )}
        {refused && (
          <p className="fl-error" role="alert">
            {refused}
          </p>
        )}
        {active ? (
          <>
            {!own && (
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void perform(() => api.flowApply(run!.id, view.hash))}>
                {tr("Zastosuj od następnego kroku")}
              </button>
            )}
            <button type="button" className="btn-primary" onClick={(e) => look(e, run!.id)}>
              <Eye size={14} aria-hidden="true" />
              {tr("Zobacz na żywo")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn-primary" disabled={busy || tmuxMissing} onClick={start}>
              <Play size={14} aria-hidden="true" />
              {run ? tr("Uruchom jeszcze raz") : tr("Uruchom")}
            </button>
            {run && (
              <button type="button" className="btn-ghost" onClick={(e) => look(e, run.id)}>
                <Eye size={14} aria-hidden="true" />
                {tr("Zobacz przebieg")}
              </button>
            )}
          </>
        )}
        <span className="caption muted">{view.git ? tr("Dostaniesz jedną gotową zmianę. Do głównego kodu trafi dopiero, gdy ją scalisz.") : tr("Projekt nie ma gita: agenci zmieniają pliki od razu w jego folderze.")}</span>
      </div>
    </>
  );
}
