// The screen „Skille i połączenia” as the mockup draws it. A drawing on made-up data, not code to move into Desk:
// `build.mjs` puts it in the place of routes/skills.tsx only while the mockup is built.
import { useState, type ReactNode } from "react";
import { Check, ChevronDown, CircleAlert, FileText, Globe, KeyRound, RefreshCw, Search, SquareTerminal, Undo2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Dialog } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import "@/styles/skills.css";
import "./parts.css";

type AgentId = "codex" | "agy" | "opencode" | "vibe";
type Step = "preview" | "saving" | "done" | "failed" | "partial";
interface Look {
  state?: "diff" | "same" | "empty";
  open?: Step;
  conflict?: boolean;
  /** Agents that are not on this computer. */
  missing?: AgentId[];
  tab?: "skills" | "links";
  short?: boolean;
  /** A connection that was added to Claude after the switch „keep the same” was turned on. */
  waiting?: boolean;
  one?: string;
}
const scene = (window as unknown as { __scene?: { sk?: Look; lang?: string } }).__scene;
const L: Look = scene?.sk ?? {};
const en = scene?.lang === "en";
const t = (pl: string, eng: string) => (en ? eng : pl);
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;
const skillsN = (n: number) => (en ? `${n} ${n === 1 ? "skill" : "skills"}` : plural(n, "skill", "skille", "skilli"));
const linksN = (n: number) => (en ? `${n} ${n === 1 ? "connection" : "connections"}` : plural(n, "połączenie", "połączenia", "połączeń"));
const both = (s: number, c: number) => [s ? skillsN(s) : "", c ? linksN(c) : ""].filter(Boolean).join(t(" i ", " and "));

const NAME: Record<AgentId, string> = { codex: "Codex", agy: "Antigravity", opencode: "OpenCode", vibe: "Vibe" };
const FACE: Record<AgentId, string> = { codex: "codex", agy: "antigravity", opencode: "opencode", vibe: "mistral" };
const AGENTS = (Object.keys(NAME) as AgentId[]).filter((a) => !L.missing?.includes(a));

interface Skill { id: string; about: string; scripts?: boolean; has: AgentId[] }
interface Link { id: string; where: string; program?: boolean; key?: boolean; has: AgentId[] }
const SKILLS: Skill[] = L.state === "empty" ? [] : [
  { id: t("oferty", "quotes"), about: t("Pisze oferty według wzoru firmy", "Writes quotes from the company template"), has: ["codex", "opencode"] },
  { id: t("faktury-pdf", "pdf-invoices"), about: t("Odczytuje kwoty i terminy z faktur", "Reads amounts and dates from invoices"), scripts: true, has: ["opencode"] },
  { id: t("przeglad-kodu", "code-review"), about: t("Sprawdza zmiany przed wysłaniem", "Checks changes before they are sent"), has: ["codex", "opencode"] },
  { id: t("notatki-ze-spotkan", "meeting-notes"), about: t("Robi z nagrania listę ustaleń", "Turns a recording into a list of decisions"), has: ["opencode"] },
  { id: t("raport-tygodnia", "weekly-report"), about: t("Zbiera, co zrobiono w tygodniu", "Collects what was done this week"), has: ["opencode"] },
  { id: t("testy-strony", "page-tests"), about: t("Przechodzi stronę jak klient", "Walks through a page like a customer"), scripts: true, has: ["opencode"] },
];
const LINKS: Link[] = L.state === "empty" ? [] : [
  { id: "CRM", where: "crm.example.com", key: true, has: [] },
  { id: t("Baza zamówień", "Order database"), where: t("npx baza-zamowien", "npx order-database"), program: true, key: true, has: [] },
  { id: t("Dokumentacja", "Documentation"), where: "docs.example.com", has: ["codex"] },
  { id: t("Podgląd stron", "Page preview"), where: t("npx podglad-stron", "npx page-preview"), program: true, has: [] },
];
if (L.waiting) LINKS.push({ id: t("Magazyn", "Warehouse"), where: "magazyn.example.com", key: true, has: [] });
const keyed = LINKS.filter((l) => l.key);

const Faces = ({ of }: { of: AgentId[] }) => (
  <span className="ws-faces" title={of.map((a) => NAME[a]).join(", ")} aria-label={of.map((a) => NAME[a]).join(", ")} role="img">
    {of.map((a) => <AgentAvatar key={a} id={FACE[a]} size="xs" />)}
  </span>
);
const Kind = ({ link }: { link: Link }) => (
  <span className="ws-kind">
    {link.program ? <SquareTerminal size={14} aria-hidden /> : <Globe size={14} aria-hidden />}
    <span>{link.program ? t("Uruchamia program na tym komputerze:", "Runs a program on this computer:") : t("Łączy się ze stroną:", "Connects to a site:")} <span className="mono">{link.where}</span></span>
  </span>
);
const Key = () => <span className="badge"><KeyRound size={11} aria-hidden />{t("używa klucza", "uses a key")}</span>;
function Fold({ title, sum, open, children }: { title: string; sum: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="ws-fold" open={open}>
      <summary><ChevronDown size={14} aria-hidden /><b>{title}</b><span className="muted">{sum}</span></summary>
      <div className="ws-fold-in">{children}</div>
    </details>
  );
}

export function SkillsHubView() {
  const [same, setSame] = useState(L.state === "same" || ["done", "failed", "partial"].includes(L.open ?? ""));
  const [open, setOpen] = useState<Step | null>(L.open ?? null);
  const [one, setOne] = useState<{ link: Link; to: AgentId[] } | null>(() => { const link = LINKS.find((l) => l.id === L.one); return link ? { link, to: ["codex"] } : null; });
  const [tab, setTab] = useState(L.tab ?? "skills");
  const [picked, setPicked] = useState<AgentId[]>(AGENTS);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [keys, setKeys] = useState(L.state === "same" || ["done", "failed", "partial"].includes(L.open ?? ""));
  const [keep, setKeep] = useState(true);
  const [mine, setMine] = useState(true);
  const [broken, setBroken] = useState(L.open === "failed");
  const [waiting, setWaiting] = useState(!!L.waiting);
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [on, setOn] = useState<Record<string, AgentId[]>>({});

  const before = (row: Skill | Link) => on[row.id] ?? row.has.filter((a) => AGENTS.includes(a));
  const has = (row: Skill | Link) => (same && !on[row.id] && !(waiting && row === LINKS.at(-1)) && !skipped.includes(row.id) && !("key" in row && row.key && !keys)
    ? AGENTS.filter((a) => before(row).includes(a) || (picked.includes(a) && !(broken && a === "agy"))) : before(row));
  const lacks = (a: AgentId, rows: (Skill | Link)[]) => rows.filter((r) => !has(r).includes(a));
  const sent = LINKS.filter((l) => !skipped.includes(l.id) && (!l.key || keys));
  const lacked = (a: AgentId, rows: (Skill | Link)[]) => rows.filter((x) => !before(x).includes(a));
  const gets = (a: AgentId) => ({ s: lacked(a, SKILLS).length, c: lacked(a, sent).length - (L.conflict && mine && a === "codex" && keys ? 1 : 0) });
  const everybody = AGENTS.every((a) => !lacks(a, SKILLS).length && !lacks(a, LINKS).length);
  const give = () => { setOpen("saving"); setTimeout(() => { setOpen("done"); setBroken(false); setSame(true); }, 700); };
  const finish = () => { setOpen(null); setOn({}); };
  const undo = () => { setOpen(null); setOn({}); setSame(false); setBroken(false); setNote(t("Cofnięto. Agenci mają to, co przedtem.", "Undone. The agents have what they had before.")); };
  const flip = (row: Skill | Link, to: AgentId[], value: boolean) => {
    if (value && "where" in row && row.key) return setOne({ link: row, to });
    const now = has(row);
    setOn({ ...on, [row.id]: value ? [...new Set([...now, ...to])] : now.filter((a) => !to.includes(a)) });
  };
  const shown = SKILLS.filter((s) => (s.id + s.about).toLowerCase().includes(query.toLowerCase()));

  const missing = L.missing?.length ? (
    <p className="ws-soft">{t("Nie ma na tym komputerze: ", "Not on this computer: ")}{L.missing.map((a) => NAME[a]).join(", ")}. {t("Gdy ich zainstalujesz, Desk zaproponuje to samo.", "When you install them, Desk will offer the same.")}</p>
  ) : null;

  const card = L.state === "empty" ? (
    <section className="surface ws-card ws-empty">
      <h2>{t("Claude nie ma jeszcze skilli ani połączeń", "Claude has no skills or connections yet")}</h2>
      <p>{t("Gdy je dodasz, jednym przyciskiem dasz to samo pozostałym agentom.", "Once you add some, one button gives the same to the other agents.")}</p>
      <div className="row"><button className="btn-primary">{t("Dodaj połączenie", "Add a connection")}</button></div>
    </section>
  ) : (
    <section className="surface ws-card" aria-label={t("Czy agenci mają to samo", "Whether the agents have the same")}>
      <div className="ws-top">
        <div className="ws-say">
          <h2>{broken ? t("Nie wszystko się zapisało", "Not everything was saved") : everybody ? <><Check size={18} className="t-emerald" aria-hidden />{t("Wszyscy mają to samo co Claude", "Everybody has the same as Claude")}</> : waiting ? t("Claude ma nowe połączenie: Magazyn", "Claude has a new connection: Warehouse") : t("Inni agenci nie mają wszystkiego, co Claude", "The other agents do not have all that Claude has")}</h2>
          {!everybody && !broken && !waiting && <p>{t(`Claude ma ${skillsN(SKILLS.length)} i ${linksN(LINKS.length)}.`, `Claude has ${both(SKILLS.length, LINKS.length)}.`)}{L.short && ` ${t("Brakuje czegoś:", "Something is missing for:")} ${AGENTS.map((a) => NAME[a]).join(", ")}.`}</p>}
          {waiting && <p>{t("Zanim dostaną je inni, zobacz, z czym się łączy.", "Before the others get it, see what it connects to.")}</p>}
        </div>
        {broken ? <button className="btn-primary" onClick={() => setOpen("failed")}>{t("Zobacz, co się stało", "See what happened")}</button>
          : waiting ? <span className="row"><button className="btn-ghost" onClick={() => { setWaiting(false); setSame(true); }}>{t("Tylko dla Claude", "Only for Claude")}</button><button className="btn-primary" onClick={() => setOne({ link: LINKS.at(-1)!, to: AGENTS })}>{t("Zobacz i daj innym", "See it and give it")}</button></span>
          : everybody ? <button className="btn-ghost" onClick={undo}><Undo2 size={14} aria-hidden />{t("Cofnij", "Undo")}</button>
          : <span className="row">{same && <button className="btn-ghost" onClick={undo}><Undo2 size={14} aria-hidden />{t("Cofnij", "Undo")}</button>}<button className="btn-primary ws-main" onClick={() => setOpen("preview")}>{t("Daj innym to samo co Claude", "Give the others the same as Claude")}</button></span>}
      </div>
      {!L.short && !waiting && <ul className="ws-agents">
        {AGENTS.map((a) => {
          const s = SKILLS.length - lacks(a, SKILLS).length, c = LINKS.length - lacks(a, LINKS).length, bad = broken && a === "agy", all = !bad && s === SKILLS.length && c === LINKS.length;
          return (
            <li key={a}>
              <AgentAvatar id={FACE[a]} size="sm" />
              <span className="ws-two"><b>{NAME[a]}</b><span>{bad ? <span className="t-rose">{t("Nie zapisano, zostało jak było", "Not saved, left as it was")}</span> : all ? t("ma wszystko", "has everything") : t(`skille ${s} z ${SKILLS.length}, połączenia ${c} z ${LINKS.length}`, `skills ${s} of ${SKILLS.length}, connections ${c} of ${LINKS.length}`)}</span></span>
            </li>
          );
        })}
      </ul>}
      {(everybody || waiting) && <Keep on={keep} set={setKeep} />}
      {missing}
    </section>
  );

  return (
    <div className="scr stage-bg skills" style={{ overflow: "hidden" }}>
      <div className="grow" style={{ overflow: "auto", minHeight: 0 }}>
        <div className="page">
          <header className="page-head" style={{ alignItems: "center" }}>
            <div className="stack" style={{ gap: 6 }}>
              <div className="hero-title">{t("Skille i połączenia", "Skills and connections")}</div>
              <div className="muted">{t("Skill mówi agentowi, jak coś zrobić. Połączenie (MCP) daje mu dostęp do programu albo strony.", "A skill tells an agent how to do something. A connection (MCP) gives it access to a program or a site.")}</div>
            </div>
            <button className="btn-ghost"><RefreshCw size={14} aria-hidden />{t("Odśwież", "Refresh")}</button>
          </header>
          {card}
          {L.state !== "empty" && <>
            <div className="between wrap sk-bar">
              <div className="tabs">
                <button className="row" aria-pressed={tab === "skills"} onClick={() => setTab("skills")}>{t("Skille", "Skills")}<span className="sk-count">{SKILLS.length}</span></button>
                <button className="row" aria-pressed={tab === "links"} onClick={() => setTab("links")}>{t("Połączenia (MCP)", "Connections (MCP)")}<span className="sk-count">{LINKS.length}</span></button>
              </div>
              {tab === "skills"
                ? <label className="row surface sk-search"><Search size={14} aria-hidden /><input type="search" aria-label={t("Szukaj skilla", "Find a skill")} placeholder={t("Szukaj skilla…", "Find a skill…")} value={query} onChange={(e) => setQuery(e.target.value)} /></label>
                : <button className="btn-ghost sk-add">{t("+ Dodaj połączenie", "+ Add a connection")}</button>}
            </div>
            {tab === "skills" ? (
              <div className="surface sk-table">
                <table className="ws-table" aria-label={t("Skille agentów", "Skills of agents")}>
                  <thead><tr>
                    <th>{t("Skill", "Skill")}</th>
                    <th><span><AgentAvatar id="claude" size="xs" />Claude</span></th>
                    {AGENTS.map((a) => <th key={a}><span><AgentAvatar id={FACE[a]} size="xs" />{NAME[a]}</span></th>)}
                    <th className="ws-all"><span>{t("Wszyscy", "Everybody")}</span></th>
                  </tr></thead>
                  <tbody>{shown.map((s) => (
                    <tr key={s.id}>
                      <td><span className="ws-two"><b>{s.id}{s.scripts && <span className="badge">{t("ma skrypty", "has scripts")}</span>}</b><span>{s.about}</span></span></td>
                      <td><Check size={14} className="t-emerald" aria-label={t("Claude ma ten skill", "Claude has this skill")} /></td>
                      {AGENTS.map((a) => <td key={a}><Switch label={`${s.id}: ${NAME[a]}`} checked={has(s).includes(a)} onChange={(v) => flip(s, [a], v)} /></td>)}
                      <td className="ws-all"><Switch label={`${s.id}: ${t("wszyscy", "everybody")}`} checked={AGENTS.every((a) => has(s).includes(a))} onChange={(v) => flip(s, AGENTS, v)} /></td>
                    </tr>))}
                  </tbody>
                </table>
                {!shown.length && <div className="stack sk-empty"><div className="section">{t("Brak pasujących skilli", "No matching skills")}</div><button className="btn-ghost btn-sm" onClick={() => setQuery("")}>{t("Wyczyść wyszukiwanie", "Clear the search")}</button></div>}
              </div>
            ) : (
              <div className="sk-grid">{LINKS.map((l) => (
                <article className="surface ws-link" key={l.id}>
                  <div className="between"><h3>{l.id}</h3>{l.key && <Key />}</div>
                  <Kind link={l} />
                  <div className="ws-link-agents">
                    {AGENTS.map((a) => <div className="between" key={a}><span className="row"><AgentAvatar id={FACE[a]} size="xs" />{NAME[a]}</span><Switch label={`${l.id}: ${NAME[a]}`} checked={has(l).includes(a)} onChange={(v) => flip(l, [a], v)} /></div>)}
                  </div>
                  <div className="between ws-link-all"><b>{t("Wszyscy", "Everybody")}</b><Switch label={`${l.id}: ${t("wszyscy", "everybody")}`} checked={AGENTS.every((a) => has(l).includes(a))} onChange={(v) => flip(l, AGENTS, v)} /></div>
                </article>))}
              </div>
            )}
          </>}
        </div>
      </div>

      {(open === "preview" || open === "saving") && (() => {
        const total = both(new Set(picked.flatMap((a) => lacked(a, SKILLS).map((s) => s.id))).size, new Set(picked.flatMap((a) => lacked(a, sent).map((l) => l.id))).size);
        return (
          <Dialog modal className="ws-dialog" label={t("Daj innym to samo co Claude", "Give the others the same as Claude")} onClose={() => setOpen(null)}>
            <header><h2>{t("Daj innym to samo co Claude", "Give the others the same as Claude")}</h2><p>{t("Dokładamy tylko to, czego brakuje. Niczego nie usuwamy, a w Claude nic się nie zmienia.", "We only add what is missing. Nothing is removed, and nothing changes in Claude.")}</p></header>
            <div className="ws-body">
              <section>
                <h3>{t("Kto dostanie", "Who gets it")}</h3>
                <div className="ws-who">{AGENTS.map((a) => {
                  const { s, c } = gets(a), yes = picked.includes(a);
                  return (
                    <label key={a}><input type="checkbox" checked={yes} onChange={() => setPicked(yes ? picked.filter((x) => x !== a) : [...picked, a])} /><AgentAvatar id={FACE[a]} size="sm" />
                      <span className="ws-two"><b>{NAME[a]}</b><span>{yes ? both(s, c) || t("ma już wszystko", "already has everything") : t("bez zmian", "no change")}{yes && a === "opencode" ? t(" (skille Claude już czyta)", " (already reads the skills of Claude)") : ""}</span></span></label>
                  );
                })}</div>
                {missing}
              </section>
              {L.conflict && <section className="ws-conflict">
                <h3>{t("CRM: Codex ma już takie połączenie, ale z innym adresem", "CRM: Codex already has this connection, with a different address")}</h3>
                <div className="ws-pair" role="radiogroup" aria-label={t("Które ustawienia CRM ma mieć Codex", "Which CRM settings Codex should have")}>
                  <label><input type="radio" name="crm" checked={mine} onChange={() => setMine(true)} /><span className="ws-two"><b>{t("Zostaw to, co ma Codex", "Keep what Codex has")}</b><span className="mono">stary-crm.example.com</span></span></label>
                  <label><input type="radio" name="crm" checked={!mine} onChange={() => setMine(false)} /><span className="ws-two"><b>{t("Weź to, co ma Claude", "Take what Claude has")}</b><span className="mono">crm.example.com</span></span></label>
                </div>
              </section>}
              <section>
                <h3>{t("Połączenia", "Connections")}</h3>
                <p>{t("Agent będzie mógł z nich korzystać tak jak Claude.", "The agent will be able to use them the way Claude does.")}</p>
                <ul className="ws-rows">{LINKS.map((l) => {
                  const off = skipped.includes(l.id), wait = l.key && !keys;
                  return (
                    <li key={l.id} data-off={off || wait || undefined}>
                      <span className="ws-two"><b>{l.id}{l.key && <Key />}</b><Kind link={l} /></span>
                      {!off && !wait && <Faces of={picked.filter((a) => !before(l).includes(a) && !(L.conflict && mine && l.id === "CRM" && a === "codex"))} />}
                      {wait && !off && <span className="ws-soft">{t("czeka na zgodę niżej", "needs your consent below")}</span>}
                      <Switch label={t(`Daj połączenie ${l.id}`, `Give the connection ${l.id}`)} checked={!off} onChange={(v) => setSkipped(v ? skipped.filter((x) => x !== l.id) : [...skipped, l.id])} />
                    </li>
                  );
                })}</ul>
                <label className="ws-consent"><input type="checkbox" checked={keys} onChange={() => setKeys(!keys)} />
                  <span className="ws-two"><b>{t(`Zgadzam się dać im też klucze: ${keyed.map((l) => l.id).join(", ")}`, `I agree to give them the keys too: ${keyed.map((l) => l.id).join(", ")}`)}</b><span>{t("Z kluczem agent może tam czytać i zmieniać to samo co Ty. Desk przepisze klucz do ustawień wybranych agentów na tym komputerze i nigdzie go nie pokaże.", "With a key the agent can read and change there whatever you can. Desk copies the key into the settings of the chosen agents on this computer and shows it nowhere.")}</span></span></label>
              </section>
              <Fold title={skillsN(SKILLS.length)} sum={SKILLS.map((s) => s.id).join(", ")}>
                <p>{t("To instrukcje dla agenta. Same nic nie robią, ale agent może wykonać polecenia, które w nich są.", "These are instructions for an agent. They do nothing by themselves, but the agent may carry out the commands in them.")}</p>
                <ul className="ws-rows">{SKILLS.map((s) => <li key={s.id}><span className="ws-two"><b>{s.id}{s.scripts && <span className="badge">{t("ma skrypty", "has scripts")}</span>}</b><span>{s.about}</span></span><Faces of={picked.filter((a) => !before(s).includes(a))} /></li>)}</ul>
              </Fold>
              <Fold title={t("Tego nie da się przenieść", "This cannot be moved")} sum={t("Gmail, Dysk Google, wtyczka „Biuro”", "Gmail, Google Drive, the “Office” plugin")} >
                <ul className="ws-plain">
                  <li>{t("Gmail i Dysk Google są podłączone do Twojego konta Claude, a nie do tego komputera. W innym agencie podłącz je osobno.", "Gmail and Google Drive are linked to your Claude account, not to this computer. Link them separately in the other agent.")}</li>
                  <li>{t("Wtyczka „Biuro” działa tylko w Claude. Jej 2 skille są na liście wyżej i inni je dostaną.", "The “Office” plugin works only in Claude. Its 2 skills are on the list above, and the others get them.")}</li>
                </ul>
              </Fold>
              <Keep on={keep} set={setKeep} />
            </div>
            <footer><span className="ws-soft">{keys ? t("Potem możesz to cofnąć jednym kliknięciem.", "You can undo this with one click.") : t(`Bez zgody na klucze pominiemy: ${keyed.map((l) => l.id).join(", ")}.`, `Without consent to the keys we skip: ${keyed.map((l) => l.id).join(", ")}.`)}</span><span className="row"><button className="btn-ghost" onClick={() => setOpen(null)}>{t("Anuluj", "Cancel")}</button>
              <button className="btn-primary" disabled={open === "saving" || !picked.length || !total} onClick={give}>{open === "saving" ? <><RefreshCw size={14} className="is-loading-icon" aria-hidden />{t("Zapisuję…", "Saving…")}</> : `${t("Daj", "Give")} ${total}`}</button></span></footer>
          </Dialog>
        );
      })()}

      {(open === "done" || open === "failed" || open === "partial") && (
        <Dialog modal className="ws-dialog ws-small" label={t("Wynik", "Result")} onClose={finish}>
          <header><h2>{open === "done" ? t("Gotowe", "Done") : open === "failed" ? t("Nie udało się zapisać u Antigravity", "Antigravity could not be saved") : t("Gotowe, jedno połączenie nie odpowiada", "Done, but one connection does not answer")}</h2></header>
          <div className="ws-body">
            <ul className="ws-rows">{picked.map((a) => {
              const bad = open === "failed" && a === "agy", { s, c } = gets(a);
              return <li key={a}><AgentAvatar id={FACE[a]} size="sm" /><span className="ws-two"><b>{NAME[a]}</b><span>{bad ? t("Plik ustawień Antigravity jest uszkodzony. Nie ruszyliśmy go, żeby niczego nie stracić.", "The settings file of Antigravity is damaged. We left it alone so that nothing is lost.") : `+ ${both(s, c)}`}</span></span>{bad ? <CircleAlert size={16} className="t-rose" aria-label={t("Błąd", "Error")} /> : <Check size={16} className="t-emerald" aria-label={t("Zapisano", "Saved")} />}</li>;
            })}</ul>
            {open === "partial" && <div className="ws-trouble"><CircleAlert size={16} className="t-rose" aria-hidden /><span className="ws-two"><b>{t("Baza zamówień nie odpowiada", "Order database does not answer")}</b><span>{t("Desk ją zapisał, ale program się nie uruchomił. W Claude też nie działa, więc to nie wina przeniesienia.", "Desk saved it, but the program did not start. It does not work in Claude either, so the move is not the cause.")}</span></span></div>}
            <p>{t("Zadziała w nowej rozmowie. Dwie otwarte sesje (Codex i Antigravity) zobaczą to dopiero, gdy otworzysz je od nowa.", "It works in a new conversation. Two open sessions (Codex and Antigravity) will see it only after you open them again.")}</p>
          </div>
          <footer><button className="btn-ghost" onClick={undo}><Undo2 size={14} aria-hidden />{open === "failed" ? t("Cofnij u wszystkich", "Undo for everybody") : t("Cofnij", "Undo")}</button>
            <span className="row">{open === "failed" && <button className="btn-ghost"><FileText size={14} aria-hidden />{t("Pokaż plik", "Show the file")}</button>}{open === "failed" ? <button className="btn-primary" onClick={give}>{t("Spróbuj jeszcze raz", "Try again")}</button> : <button className="btn-primary" onClick={finish}>{t("Zamknij", "Close")}</button>}</span></footer>
        </Dialog>
      )}

      {one && (
        <Dialog modal className="ws-dialog ws-small" label={one.link.id} onClose={() => setOne(null)}>
          <header><h2>{t(`Dać połączenie ${one.link.id}?`, `Give the connection ${one.link.id}?`)}</h2><p className="row wrap">{t("Dostanie:", "Goes to:")} {one.to.map((a) => <span className="row" key={a}><AgentAvatar id={FACE[a]} size="xs" />{NAME[a]}</span>)}</p></header>
          <div className="ws-body"><Kind link={one.link} /><span className="ws-kind"><KeyRound size={14} aria-hidden /><span>{t("Używa Twojego klucza: agent może tam czytać i zmieniać to samo co Ty. Desk przepisze go do ustawień agenta na tym komputerze i nigdzie go nie pokaże.", "Uses your key: the agent can read and change there whatever you can. Desk copies it into the settings of the agent on this computer and shows it nowhere.")}</span></span></div>
          <footer><span /><span className="row"><button className="btn-ghost" onClick={() => setOne(null)}>{t("Anuluj", "Cancel")}</button><button className="btn-primary" onClick={() => { setOn({ ...on, [one.link.id]: [...new Set([...has(one.link), ...one.to])] }); setWaiting(false); setOne(null); }}>{t("Daj razem z kluczem", "Give it with the key")}</button></span></footer>
        </Dialog>
      )}
      {note && <div className="notice toast surface" role="status"><div className="row">{note}<button className="icon-btn" aria-label={t("Zamknij powiadomienie", "Close the notice")} onClick={() => setNote("")}>✕</button></div></div>}
    </div>
  );
}

function Keep({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <div className="ws-keep"><span className="ws-two"><b>{t("Trzymaj takie same", "Keep them the same")}</b><span>{t("Nowy skill z Claude trafi też do nich. O każde nowe połączenie Desk najpierw zapyta.", "A new skill in Claude goes to them too. Desk asks first about every new connection.")}</span></span><Switch label={t("Trzymaj takie same", "Keep them the same")} checked={on} onChange={set} /></div>
  );
}
