// Parts for the work of agents that no screen uses yet (docs/mockups/elementy-premium.md). All names here are made up.
import { click, hover, parts } from "./steps.mjs";

const one = (name, acts) => (props) => [{ name, props, acts }];
const LONG = "Przenieś filtr zamówień do adresu strony razem z sortowaniem, numerem strony i wybranym magazynem, tak żeby link wysłany drugiej osobie otwierał dokładnie to samo";
const PATH = "apps/panel/src/orders/filters/components/very-long-folder-name/OrdersDateRangeFilterWithPresets.tsx";

const trail = one("WorkTrail");
const STEPS = [
  { key: "a", kind: "search", state: "done", text: "Szukał miejsc, które czytają filtr", sources: ["useOrders", "orderFilter", "dateRange"] },
  { key: "b", kind: "read", state: "done", text: "Przeczytał 6 plików", sources: ["src/orders/filter.ts", "src/orders/list.tsx", "src/orders/url.ts", PATH, "src/lib/dates.ts", "src/lib/query.ts"] },
  { key: "c", kind: "think", state: "done", text: "Filtr ginie, bo lista czyta go tylko przy pierwszym otwarciu. Wystarczy trzymać go w adresie." },
];
const RUN = { key: "d", kind: "edit", state: "run", text: "Zmienia pliki", items: [{ key: "f", name: PATH, face: PATH }, { key: "g", name: "src/orders/list.tsx", face: "src/orders/list.tsx", detail: "Zmienione wiersze" }] };
const LONG_TRAIL = Array.from({ length: 14 }, (_, i) => ({ ...STEPS[i % 2], key: `s${i}` }));

const plan = one("PlanRail");
const TODO = ["Znaleźć, gdzie ginie filtr", "Zapisać filtr w adresie strony", LONG, "Uruchomić testy listy"];
const planAt = (n) => plan({ live: n < TODO.length, agent: "claude", steps: TODO.map((text, i) => ({ text, status: i < n ? "done" : i === n ? "running" : "pending" })) });

const group = one("HelperGroup", ["onOpen"]);
const team = (helpers, more) => group({ lead: "Kierownik", leadAvatar: "claude", helpers, ...more });
const HELPERS = [
  { id: "1", avatar: "claude", name: "Explore", task: "Znajdź wszystkie miejsca z filtrem dat", status: "done" },
  { id: "2", avatar: "codex", name: "Codex", task: LONG, step: `rg -n "dateRange" ${PATH}`, status: "running" },
  { id: "3", avatar: "antigravity", name: "Antigravity", task: "Sprawdź listę w wąskim oknie", step: "pnpm vitest run src/orders", status: "running" },
];
const FAILED = { id: "4", avatar: "claude", name: "Tester", task: "Uruchom testy listy", status: "failed" };

const consent = one("ConsentCard", ["onAllow", "onAlways", "onDeny"]);
const answered = one("ConsentAnswer");
const PUSH = {
  avatar: "claude", title: "Zezwolić: publikacja w sieci?", place: "~/projekty/sklep",
  request: "git push origin main && pnpm release --tag v2.4.0",
  brake: [{ kind: "publish", what: "publikacja w sieci", target: "origin/main" }, { kind: "publish", what: "wydanie", target: "v2.4.0" }],
};

const context = one("ContextCells");
const shade = (n) => `color-mix(in oklab, var(--fg) ${n}%, var(--elevated))`;
const row = (name, tokens, share, color) => ({ name, tokens, pct: `${share.toLocaleString("pl")}%`, width: `${share}%`, color });
const FULL = { head: "168,4 tys. / 200 tys. (84%)", rows: [
  row("Rozmowa", "121,0 tys.", 60.5, "var(--accent)"), row("Narzędzia MCP", "24,6 tys.", 12.3, shade(62)), row("Narzędzia systemowe", "14,2 tys.", 7.1, shade(50)),
  row("Pliki pamięci i agenci", "8,3 tys.", 4.1, shade(40)), row("Skille", "0,3 tys.", 0.1, shade(32)), row("Zapas na streszczenie", "20,0 tys.", 10, shade(16)), row("Wolne", "11,6 tys.", 5.9, "var(--elevated-2)"),
] };
const TOTAL = { head: "31,2 tys. / 200 tys. (16%)", rows: [row("Rozmowa", "31,2 tys.", 15.6, "var(--accent)"), row("Wolne", "168,8 tys.", 84.4, "var(--elevated-2)")] };

const condensed = (block, reason) => ({ name: "CondensedBar", props: { block: { kind: "compaction", ...block }, reason } });

const waiting = one("WaitingList", ["onOpen"]);
const WAITS = [
  { id: "1", avatar: "claude", name: "Filtry zamówień", place: "sklep", asks: "Zezwolić: publikacja w sieci?", since: "24 min" },
  { id: "2", avatar: "codex", name: "Import cennika", place: "magazyn", asks: "Który cennik ma być domyślny?", since: "11 min" },
  { id: "3", avatar: "antigravity", name: LONG, place: "panel", asks: LONG, since: "4 min" },
  { id: "4", avatar: "claude", name: "Nowy ekran logowania", place: "aplikacja", asks: "Zezwolić: polecenie?", since: "2 min" },
  { id: "5", avatar: "claude", name: "Porządki w stylach", place: "sklep", asks: "Usunąć nieużywane pliki?", since: "1 min" },
  { id: "6", avatar: "codex", name: "Testy koszyka", place: "sklep", asks: "Zezwolić: polecenie?", since: "teraz" },
];

const scene = (id, screen, list, states) => ({ id: `element: ${id}`, group: "elementy", screen, setup: { parts: list }, states });

export const PARTS = [
  scene("tok pracy", "rozmowa", trail({ sign: "work", agent: "claude", title: "Claude pracuje", steps: [...STEPS, RUN] }), [
    { name: "kroki w toku" },
    { name: "wszystkie źródła", steps: [click("css:.kw-more")] },
    { name: "otwarty plik", steps: [click("css:button.kw-item")] },
    { name: "krok z błędem", steps: [parts(trail({ sign: "work", agent: "codex", title: "Codex pracuje", steps: [...STEPS, { ...RUN, state: "bad" }] }))] },
    { name: "czeka", steps: [parts(trail({ sign: "wait", agent: "claude", title: "Czeka na Ciebie", steps: [...STEPS, RUN] }))] },
    { name: "długa praca", steps: [parts(trail({ sign: "work", agent: "claude", title: "Claude pracuje", steps: LONG_TRAIL }))] },
    { name: "skończona", steps: [parts(trail({ sign: "done", title: LONG, steps: [...STEPS, { ...RUN, state: "done" }] }))] },
  ]),
  scene("plan", "rozmowa", planAt(1), [
    { name: "w trakcie" }, { name: "krok dalej", steps: [parts(planAt(2))] }, { name: "zrobiony", steps: [parts(planAt(4))] },
  ]),
  scene("pomocnicy", "rozmowa", team(HELPERS, { defaultOpen: true }), [
    { name: "rozwinięci" },
    { name: "doszedł z błędem", steps: [parts(team([...HELPERS, FAILED]))] },
    { name: "zwinięci", steps: [click("css:.kw-trail-head"), click("css:.kw-trail-head", { nth: 1 })] },
    { name: "wszyscy gotowi", steps: [parts(team(HELPERS.map((h) => ({ ...h, status: "done" }))))] },
  ]),
  scene("zgoda", "rozmowa", consent({ ...PUSH, brake: undefined, title: "Zezwolić: polecenie?", request: "pnpm vitest run src/orders", always: "„Zawsze” zezwoli w tej sesji: Bash(pnpm vitest run:*)", raw: "{\"command\":\"pnpm vitest run src/orders\"}" }), [
    { name: "zwykłe pytanie" },
    { name: "zatrzymał hamulec", steps: [parts(consent(PUSH))] },
    { name: "długie żądanie", steps: [parts(consent({ ...PUSH, request: Array.from({ length: 16 }, (_, i) => `rm -rf build/${PATH}.${i}`).join(" && \\\n") }))] },
    { name: "zezwolono", steps: [parts(answered({ allowed: true, text: "Zezwolono: publikacja w sieci" }))] },
    { name: "odrzucono", steps: [parts(answered({ allowed: false, text: "Odrzucono: publikacja w sieci" }))] },
  ]),
  scene("kontekst", "rozmowa", context({ title: "Kontekst", view: FULL }), [
    { name: "z podziałem" }, { name: "sama suma", steps: [parts(context({ title: "Kontekst", view: TOTAL }))] },
    { name: "wskazana część", steps: [parts(context({ title: "Kontekst", view: FULL })), hover("css:.kw-context dl > div >> Narzędzia MCP")] },
  ]),
  scene("kondensacja", "rozmowa", [condensed({ state: "running" })], [
    { name: "trwa" }, { name: "gotowa", steps: [parts([condensed({ state: "done", before: 182000, after: 31400 })])] },
    { name: "bez liczb", steps: [parts([condensed({ state: "done" })])] }, { name: "nieudana", steps: [parts([condensed({ state: "failed" }, "Rozmowa jest jeszcze za krótka, żeby ją skondensować.")])] },
  ]),
  scene("czeka na ciebie", "sesje", waiting({ rows: WAITS }), [
    { name: "sześć" }, { name: "wszystkie", steps: [click("css:.kw-rest")] }, { name: "jedna", steps: [parts(waiting({ rows: WAITS.slice(0, 1) }))] },
  ]),
];
