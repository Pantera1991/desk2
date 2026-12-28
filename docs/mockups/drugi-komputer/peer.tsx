// The new parts of the mockup. `plugin.mjs` puts them into the real screens of Desk while the mockup is built;
// nothing here gets into the application. What to show comes from the scene (`scenes.js`), as `window.__scene.peer`.
import { useState, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { ChevronDown, ChevronsUpDown, Check, Laptop, Monitor, MonitorOff, RefreshCw, Settings2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import "./peer.css";

interface Other { id: string; name: string; os: "Windows" | "macOS"; note: string; waits?: string; to: string; off?: boolean }
interface Peer {
  /** The computer whose work is on the screen; null: this one. */
  on: string | null;
  name?: string;
  others: Other[];
  link?: "good" | "slow" | "lost" | "back" | "off" | "old";
  /** Screens that show the other computer in this stage. */
  screens?: string[];
  menu?: boolean;
  dialog?: "code" | "match" | "done" | "ask";
  /** The window is the one on the other computer. */
  side?: "pc" | "pc-used";
  devices?: boolean;
}
const w = window as unknown as Record<string, any>;
const P: Peer = { on: null, others: [], ...(w.__scene?.peer ?? {}) };
const PC = P.name ?? "PC w domu";
/** Another state of the mockup: the page around the frame opens it. */
const go = (id: string) => parent.postMessage({ peerGo: id }, "*");
const isPc = () => P.side !== undefined;
const HERE = isPc() ? "ten komputer" : "tego Maca";

w.__peerName = () => (P.on ? PC : isPc() ? "Ten komputer" : "Ten Mac");
w.__peerPlace = (place?: string) => (place && P.on ? `${PC} · ${place}` : place);
w.__peerBoot = (boot: any) => {
  const more = w.__scene?.boot;
  if (!more) return boot;
  const now = Math.floor(Date.now() / 1000);
  return { ...boot, ...more, layout: { ...boot.layout, ...more.layout }, states: more.states.map((s: any) => ({ event: "", message: null, sessionId: null, ...s, ts: now - s.ago })) };
};
w.__peerNotices = (row: (n: any, minutes: number) => any) => [
  row({ id: "pk1", chat: "sklep-koszyk", kind: "approval", name: "Koszyk na telefonie", project: `/${PC} · sklep-online`, text: "Chce uruchomić testy w przeglądarce.", command: "pnpm test:e2e koszyk" }, 1),
];
w.__peerInvoke = async (name: string) => {
  const answers: Record<string, unknown> = {
    remote_push_settings: { server: "", hasToken: false, preferences: { events: ["call"], quiet: false, quietStart: 1320, quietEnd: 420 }, devices: { "9b1c44f0aa": true }, apple: ["9b1c44f0aa"], direct: {}, channels: [], lastDelivery: null },
    apns_status: { configured: true, teamId: "", keyId: "", bundleId: "", server: true }, serve_hosts: [],
  };
  return answers[name] ?? null;
};

/** The first row of the work tree. With one computer it is not used at all: the row of today stays. */
w.__peerHead = (host: { count: number; open: boolean; toggle: (e: any) => void }) => (P.others.length ? <HostHead {...host} /> : null);
w.__peerAlone = P.others.length === 0;

const MINE = { name: "Ten Mac", note: "praca na tym komputerze" };
const Icon = ({ os, off, size = 16 }: { os: string; off?: boolean; size?: number }) => (off ? <MonitorOff size={size} aria-hidden /> : os === "macOS" ? <Laptop size={size} aria-hidden /> : <Monitor size={size} aria-hidden />);

function HostHead({ count, open, toggle }: { count: number; open: boolean; toggle: (e: any) => void }) {
  const [menu, setMenu] = useState(!!P.menu);
  const waits = !P.on && P.others.find((o) => o.waits);
  return (
    <div className="pk-head">
      <button type="button" className="se-host" aria-haspopup="menu" aria-expanded={menu} title="Wybierz komputer, na którym pracujesz" onClick={() => setMenu(!menu)}>
        <Icon os={P.on ? "Windows" : "macOS"} size={14} />
        <span>{P.on ? PC : "Ten Mac"}</span>
        <span className="muted cut grow">{P.on ? "Windows" : ""}</span>
        {waits && <span className="dot is-ask" role="img" aria-label={`${waits.name}: ${waits.waits}`} title={`${waits.name}: ${waits.waits}`} />}
        <span className="badge mono">{count}</span>
        <ChevronsUpDown size={14} aria-hidden />
      </button>
      <button type="button" className="icon-btn" aria-expanded={open} aria-label={open ? "Zwiń drzewo" : "Rozwiń drzewo"} title={open ? "Zwiń drzewo" : "Rozwiń drzewo"} onClick={toggle}>
        <ChevronDown size={14} aria-hidden style={{ rotate: open ? "none" : "-90deg" }} />
      </button>
      {menu && (
        <div className="menu" role="menu" aria-label="Komputer">
          <Pick os="macOS" name={MINE.name} note={MINE.note} on={!P.on} pick={() => (P.on ? go("mac") : setMenu(false))} />
          {P.others.map((o) => <Pick key={o.id} os={o.os} off={o.off} name={o.name} note={o.note} waits={o.waits} on={P.on === o.id} pick={() => (P.on === o.id ? setMenu(false) : go(o.to))} />)}
          <div className="sep" />
          <button type="button" role="menuitem" onClick={() => go("komputery")}><span className="row" style={{ gap: 8 }}><Settings2 size={16} aria-hidden />Twoje komputery</span></button>
        </div>
      )}
    </div>
  );
}

function Pick({ os, off, name, note, waits, on, pick }: { os: string; off?: boolean; name: string; note: string; waits?: string; on: boolean; pick: () => void }) {
  return (
    <button type="button" className="pk-pick" role="menuitemradio" aria-checked={on} onClick={pick}>
      <Icon os={os} off={off} />
      <span className="pk-two"><span>{name}</span><span>{note}{waits && <b className="pk-waits"> · {waits}</b>}</span></span>
      {on && <Check size={14} aria-hidden />}
    </button>
  );
}

/** Screens that belong to the computer one sits at, whatever is chosen. */
const OWN: Record<string, string> = { "/settings": "Opcje", "/remote": "Ten ekran", "/glos": "Głos i gesty", "/whats-new": "Ten ekran" };
const NAMES: Record<string, string> = { "/": "Start", "/rozmowa": "Rozmowy", "/makiety": "Makiety", "/bots": "Boty", "/pliki": "Pliki", "/browser": "Przeglądarka", "/workflow": "Workflow", "/przeglad": "Przegląd", "/automations": "Automatyzacje", "/skills": "Skille", "/accounts": "Konta i limity", "/serwery": "Serwery", "/docker": "Docker" };
const usePath = () => useRouterState({ select: (s) => s.location.pathname });

/** Always over the screen while another computer works for this one. */
export function PeerStrip() {
  const path = usePath();
  if (P.side === "pc-used") return (
    <div className="pk-strip" role="status"><Laptop size={16} aria-hidden /><b>MacBook Adama pracuje na tym komputerze</b><span className="pk-more">Sesje i zgody. Możesz pracować tu równocześnie.</span>
      <button type="button" className="btn-ghost btn-sm" onClick={() => go("cofniecie")}>Dostęp</button></div>
  );
  if (!P.on) return null;
  const back = <button type="button" className="btn-ghost btn-sm" onClick={() => go("mac")}>Wróć na tego Maca</button>;
  if (OWN[path]) return <div className="pk-strip" role="status"><Laptop size={16} aria-hidden /><b>{OWN[path] === "Opcje" ? "Opcje dotyczą tego Maca" : `${OWN[path]}: ten Mac`}</b><span className="pk-more">Sesje masz otwarte na {PC}.</span>{back}</div>;
  switch (P.link) {
    case "lost": return <div className="pk-strip" data-tone="bad" role="alert"><MonitorOff size={16} aria-hidden /><b>Brak połączenia z {PC}</b><span className="pk-more">Widzisz stan z 10:26. Praca tam idzie dalej, a wysłanie i zgody wrócą z połączeniem. Łączę ponownie.</span><button type="button" className="btn-ghost btn-sm" onClick={() => go("powrot")}>Połącz teraz</button>{back}</div>;
    case "off": return <div className="pk-strip" data-tone="bad" role="alert"><MonitorOff size={16} aria-hidden /><b>{PC} nie odpowiada</b><span className="pk-more">Ostatnio widziany wczoraj o 18:40</span>{back}</div>;
    case "old": return <div className="pk-strip" role="status"><Monitor size={16} aria-hidden /><b>{PC} ma starszego Deska</b><span className="pk-more">Praca z tego Maca ruszy po aktualizacji</span>{back}</div>;
    case "slow": return <div className="pk-strip" role="status"><Monitor size={16} aria-hidden /><b>Pracujesz na: {PC}</b><span className="pk-more">Słabe łącze, 1,4 s. Odpowiedzi widać z opóźnieniem, agenci pracują normalnie.</span>{back}</div>;
    case "back": return <div className="pk-strip" role="status"><Monitor size={16} aria-hidden /><b>Pracujesz na: {PC}</b><span className="pk-more">Znowu połączono. Przez 6 minut agenci skończyli 1 pracę, 1 prośba czeka na Ciebie.</span>{back}</div>;
    default: return <div className="pk-strip" role="status"><Monitor size={16} aria-hidden /><b>Pracujesz na: {PC}</b><span className="pk-more">Windows · sieć domowa · 8 ms</span>{back}</div>;
  }
}

function State({ icon, title, children, acts }: { icon: ReactNode; title: string; children: ReactNode; acts: ReactNode }) {
  return <div className="scr stage-bg" style={{ display: "flex", flexDirection: "column" }}><div className="pk-full"><section className="pk-state">{icon}<h2>{title}</h2>{children}<div className="pk-acts">{acts}</div></section></div></div>;
}

/** What stands in the place of a screen that the other computer cannot show. */
export function PeerScreen({ children }: { children: ReactNode }) {
  const path = usePath();
  if (!P.on || OWN[path]) return <>{children}</>;
  const mac = <button type="button" className="btn-ghost" onClick={() => go("mac")}>Wróć na tego Maca</button>;
  if (P.link === "off") return (
    <State icon={<MonitorOff size={28} aria-hidden />} title={`${PC} nie odpowiada`} acts={<><button type="button" className="btn-primary" onClick={() => go("wylaczony")}><RefreshCw size={14} aria-hidden /> Spróbuj ponownie</button>{mac}</>}>
      <p>Komputer jest wyłączony, uśpiony albo nie ma na nim włączonego Deska. Połączę się sam, gdy wróci.</p>
      <ul><li><b>Komputer</b><span>Włącz go albo wybudź. Desk nie zrobi tego jeszcze z daleka.</span></li><li><b>Desk</b><span>Musi być uruchomiony i odblokowany. Sam Windows może być zablokowany.</span></li><li><b>Rozmowy</b><span>Są zapisane na {PC}. Praca przerwana wyłączeniem nie rusza sama.</span></li></ul>
    </State>
  );
  if (P.link === "old") return (
    <State icon={<Monitor size={28} aria-hidden />} title={`Zaktualizuj Deska na ${PC}`} acts={<><button type="button" className="btn-primary" onClick={() => go("praca")}><RefreshCw size={14} aria-hidden /> Sprawdź ponownie</button>{mac}</>}>
      <p>Do pracy z drugiego komputera obie strony potrzebują Deska 2.0.21 albo nowszego.</p>
      <dl className="pk-facts"><dt>Ten Mac</dt><dd>2.0.21</dd><dt>{PC}</dt><dd>starszy niż 2.0.21</dd></dl>
      <p>Na {PC} otwórz Opcje, Aktualizacje. Agenci pracują tam bez zmian, a parowanie zostaje.</p>
    </State>
  );
  if (!(P.screens ?? ["/sessions"]).includes(path)) return (
    <State icon={<Monitor size={28} aria-hidden />} title={`${NAMES[path] ?? "Ten ekran"}: jeszcze nie z ${PC}`} acts={<><button type="button" className="btn-primary" onClick={() => go("praca")}>Wróć do Sesji</button>{mac}</>}>
      <p>Tego ekranu nie da się jeszcze zobaczyć z drugiego komputera. Nie pokazuję tu danych z tego Maca, żeby nic się nie pomyliło.</p>
    </State>
  );
  return <div data-pk-frozen={P.link === "lost" || undefined} style={{ display: "contents" }}>{children}</div>;
}

const RIGHTS: [string, boolean][] = [["Sesje i czat", true], ["Odpowiadanie na zgody", true], ["Pliki projektów i załączniki", true]];
const Rights = () => <div className="pk-rights">{RIGHTS.map(([name, on]) => <Right key={name} name={name} first={on} />)}</div>;
function Right({ name, first }: { name: string; first: boolean }) {
  const [on, set] = useState(first);
  return <label><button type="button" className="switch" role="switch" aria-checked={on} aria-label={name} onClick={() => set(!on)} /><span>{name}</span></label>;
}
const Never = () => <p className="pk-never">Hasła, tokeny i pliki logowania zostają na swoim komputerze. Agenci używają kont, które są zalogowane tam, gdzie pracują.</p>;

export function PeerDialogs() {
  const [at, set] = useState(P.dialog);
  const [code, setCode] = useState("");
  w.__peerPair = () => set("code");
  if (!at) return null;
  const close = () => set(undefined);
  if (at === "ask") return (
    <Dialog label="Prośba o połączenie" onClose={close} className="pk-dialog">
      <h2>Połączyć ten komputer z „MacBook Adama”?</h2>
      <p>Agenci zlecani z tamtego komputera mogą tu uruchamiać polecenia, więc łącz tylko swój komputer. Porównaj znaki na obu ekranach.</p>
      <span className="pk-code">K7 4M QX</span>
      <h3 className="section">Co wolno z tamtego komputera</h3>
      <Rights /><Never />
      <div className="pk-acts"><button type="button" className="btn-primary" onClick={() => go("pc")}>Zezwól</button><button type="button" className="btn-ghost" onClick={close}>Odrzuć</button></div>
    </Dialog>
  );
  if (at === "match") return (
    <Dialog label="Potwierdź na drugim komputerze" onClose={close} className="pk-dialog">
      <h2>Potwierdź na „{PC}”</h2>
      <p>Na tamtym ekranie jest pytanie o połączenie. Zezwól, jeśli widać na nim te same znaki.</p>
      <span className="pk-code">K7 4M QX</span>
      <p className="row" style={{ gap: 8 }}><span className="dot is-work" aria-hidden />Czekam na odpowiedź</p>
      <div className="pk-acts"><button type="button" className="btn-ghost" onClick={close}>Anuluj</button><button type="button" className="btn-ghost" onClick={() => go("parowanie-pc")}>Makieta: pokaż ekran PC</button></div>
    </Dialog>
  );
  if (at === "done") return (
    <Dialog label="Połączono" onClose={close} className="pk-dialog">
      <h2>Połączono z „{PC}”</h2>
      <dl className="pk-facts"><dt>System</dt><dd>Windows 11, Desk 2.0.21</dd><dt>Połączenie</dt><dd>sieć domowa, 8 ms</dd><dt>Projekty</dt><dd>3, w tym sklep-online</dd></dl>
      <p>Komputer wybierasz na górze Sesji, tam gdzie dziś jest „Ten Mac”.</p>
      <div className="pk-acts"><button type="button" className="btn-primary" onClick={() => go("praca")}>Przejdź na {PC}</button><button type="button" className="btn-ghost" onClick={() => go("mac")}>Zostań na tym Macu</button></div>
    </Dialog>
  );
  return (
    <Dialog label="Połącz komputer" onClose={close} className="pk-dialog">
      <h2>Połącz komputer</h2>
      <ol className="pk-steps"><li><span>Na drugim komputerze otwórz w Desku „Zdalnie i telefon”, a na dole „Twoje komputery”.</span></li><li><span>Kliknij „Pokaż kod” i skopiuj go. Kod działa 5 minut i tylko raz.</span></li><li><span>Wklej go tutaj.</span></li></ol>
      <label className="lbl">Kod z drugiego komputera<input className="field mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="desk://pair/…" spellCheck={false} /></label>
      <div className="pk-acts"><button type="button" className="btn-primary" disabled={!code.trim().startsWith("desk://pair/")} onClick={() => set("match")}>Połącz</button><button type="button" className="btn-ghost" onClick={close}>Anuluj</button><button type="button" className="btn-ghost" onClick={() => setCode("desk://pair/eyJ2IjoxLCJub2RlIjoiN2YzYTFj")}>Makieta: wklej kod</button></div>
    </Dialog>
  );
}

/** At the very end of „Zdalnie i telefon”: nothing that is there today moves. */
export function PeerSection() {
  const [code, setCode] = useState(false);
  const [asked, ask] = useState("");
  const list: Other[] = P.devices ? [{ id: "mac", name: "MacBook Adama", os: "macOS", note: "Może pracować na tym komputerze · połączony teraz, sieć domowa", to: "" }] : P.others;
  return (
    <section className="surface card stack" id="twoje-komputery" style={{ gap: 12 }}>
      <div className="between wrap"><h2 className="subheading">Twoje komputery</h2>{list.length > 0 && <span className="badge mono">{list.length}</span>}</div>
      <p className="muted caption">Klikasz tutaj, a agenci i testy pracują na drugim komputerze z Deskiem. Po rozłączeniu praca idzie tam dalej.</p>
      {list.length > 0 && <div className="pk-list">{list.map((o) => (
        <div className="pk-item" key={o.id}><Icon os={o.os} off={o.off} size={18} /><span className="pk-two"><span className="ui-strong">{o.name}</span><span>{o.note}</span></span>
          {!P.devices && <button type="button" className="btn-ghost btn-sm" onClick={() => go(o.to)}>Pracuj na nim</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={() => ask(o.id)}>Odłącz</button>
          {P.devices && <Rights />}
          {asked === o.id && <div className="stack" role="alertdialog" aria-label="Odłącz" style={{ gap: 8, flex: "1 1 100%" }}><span className="caption">{P.devices ? "Odłączyć „MacBook Adama”? Od razu straci dostęp. Rozpoczęta praca na tym komputerze idzie dalej." : `Odłączyć „${o.name}”? Praca tam idzie dalej, a ponowne połączenie wymaga nowego kodu.`}</span><div className="row" style={{ gap: 8 }}><button type="button" className="btn-primary btn-sm" onClick={() => go(P.devices ? "pc-sam" : "jeden-zdalnie")}>Tak, odłącz</button><button type="button" className="btn-ghost btn-sm" onClick={() => ask("")}>Anuluj</button></div></div>}
        </div>))}</div>}
      <div className="row wrap" style={{ gap: 8 }}><button type="button" className="btn-primary btn-sm" onClick={() => w.__peerPair()}>Połącz komputer</button><button type="button" className="btn-ghost btn-sm" aria-expanded={code} onClick={() => setCode(!code)}>Pokaż kod</button><span className="muted caption">„Pokaż kod” klikasz na tym komputerze, który ma pracować.</span></div>
      {code && <div className="stack" style={{ gap: 8 }}><input className="field mono" readOnly aria-label="Kod do wklejenia" value="desk://pair/eyJ2IjoxLCJub2RlIjoiN2YzYTFj" /><span className="muted caption">Wygasa za 4:58. Nie wysyłaj go nikomu: kto go wklei, poprosi o dostęp do {HERE === "ten komputer" ? "tego komputera" : HERE}.</span></div>}
      <Never />
    </section>
  );
}
