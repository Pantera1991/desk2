// Every screen of `SCREEN_ROUTE` (src/lib/nav.ts) with its tabs and with nothing in it.
// `scenes.test.mjs` fails when a screen of the application is missing here.
import { click, key, type } from "./steps.mjs";

const QUIET = "?notices=none";
const one = (name) => [{ name }];
/** A tab is opened by its name, so the first picture of a tab that is gone says so. */
const tabs = (id, screen, at, list, { noFirst, ...more } = {}) => ({
  id, screen, at: `${at}${QUIET}`, tall: true, weight: list.length, ...more,
  states: [...(noFirst ? [] : one("główny")), ...list.map(([name, ...clicks]) => ({ name, steps: clicks.map((c) => click(c)) }))],
});
const empty = (id, screen, at, answers, { chats, ...more } = {}) => ({ id, screen, at: `${at}${QUIET}`, tall: true, setup: { answers, ...(chats === false && { chats }) }, states: one("pusty"), ...more });

const NO_SESSIONS = { listSessions: [], listProjects: [], sessionHistory: [], sessionHistoryListing: { sessions: [], botSessions: [] } };
const OPTIONS = ["Powiadomienia", "Dropdown", "Skróty", "Agenci", "Czat i głos", "Przeglądarka i komputer", "Orkiestracja", "Projekty", "Płynna praca", "Temperatura i kawa", "Aktualizacje", "Prywatność i dane"];
const half = Math.ceil(OPTIONS.length / 2);
const byName = (names, where = "") => names.map((n) => [n, where + n]);

/** Many sessions with long names; five of them wait, one in a folded project, one under the session that gave it work. */
const ROOT = "/Users/adam/Documents/projects";
const NAMES = ["Filtr zamówień pamięta wybór razem z sortowaniem i numerem strony", "Import cennika", "Przeniesienie płatności na nową wersję biblioteki bez przerwy w sprzedaży", "Testy koszyka", "Bardzodługanazwabezżadnejspacjiktóramusisięgdzieśuciąć", "Faktury PDF", "Nowy ekran logowania", "Porządki w stylach"];
const MANY = Array.from({ length: 24 }, (_, i) => ({
  slug: `many-${i}`, path: `${ROOT}/${["acme-crm", "desk_2.0", "shop-frontend"][Math.floor(i / 8)]}`, agent: ["claude", "codex", "claude", "opencode"][i % 4], instance: i, view: "term", title: NAMES[i % 8],
  ...(i > 0 && i < 4 && { parent: `many-${i - 1}` }),
}));
const WAITING = { "many-2": ["Który cennik ma być domyślny?", 1500], "many-4": ["Zezwolić na polecenie: pnpm migrate:staging", 660], "many-9": [null, 240], "many-13": ["Usunąć nieużywane pliki?", 90], "many-17": ["Czy opublikować wersję testową?", 7300] };
const manyStates = MANY.map((s, i) => ({ slug: s.slug, state: WAITING[s.slug] ? "waiting" : i % 3 ? "idle" : "working", message: WAITING[s.slug]?.[0] ?? null, ago: WAITING[s.slug]?.[1] ?? 60 * (i + 1) }));

export const SCREENS = [
  { id: "start", screen: "start", tall: true, at: `/${QUIET}`, states: one("główny") },
  { id: "start: czekają pytania", screen: "start", tall: true, at: "/?notices=all", states: one("główny") },
  { id: "start: cisza do rana", screen: "start", tall: true, at: "/?notices=ask&evening=on", states: one("główny") },
  { id: "start: rano", screen: "start", tall: true, at: "/?notices=morning&evening=morning", states: one("główny") },
  empty("start: bez danych", "start", "/", { ...NO_SESSIONS, automationsList: [], accountsList: [] }),

  { id: "sesje", screen: "sesje", at: `/sessions${QUIET}`, weight: 3, states: [{ name: "terminal albo czat" }, { name: "siatka", steps: [click("Wróć do siatki")] }] },
  { id: "sesje: czat", screen: "sesje", at: `/sessions${QUIET}&view=chat`, states: one("główny") },
  { id: "sesje: karty powiadomień", screen: "sesje", at: "/sessions?notices=all", states: one("główny") },
  { id: "sesje: dużo sesji", screen: "sesje", at: `/sessions${QUIET}`, weight: 4, chain: true, setup: { boot: { sessions: MANY, states: manyStates, layout: { slept: [], hiddenSessionSlugs: [], titles: {} } } }, states: [
    { name: "pięć czeka" },
    { name: "wszyscy, którzy czekają", steps: [click("css:.kw-rest")] },
    { name: "projekt zwinięty", steps: [click("css:.se-project", { nth: 2 })] },
    { name: "otwarta sesja z listy", steps: [click("css:.kw-waiting .kw-row")] },
    { name: "lista ukryta", steps: [click("Ukryj drzewo pracy")] },
    { name: "lista znowu widoczna", steps: [click("css:.se-open-tree")] },
  ] },
  { id: "sesje: Windows", screen: "sesje", at: `/sessions${QUIET}`, weight: 5, chain: true, setup: { platform: "Win32", boot: { sessions: MANY, states: manyStates, layout: { slept: [], hiddenSessionSlugs: [], titles: {} } } }, states: [
    { name: "karty i drzewo" },
    { name: "menu widoku", steps: [click("Ustawienia widoku")] },
    { name: "siatka", steps: [key("Escape"), click("Wróć do siatki")] },
    { name: "sesje jako karty w kafelku", steps: [click("Karty")] },
  ] },
  { id: "sesje: Windows, zwykłe nazwy", screen: "sesje", at: `/sessions${QUIET}`, setup: { platform: "Win32" }, states: one("główny") },
  empty("sesje: bez sesji", "sesje", "/sessions", NO_SESSIONS, { tall: false }),

  { id: "rozmowa", screen: "rozmowa", at: `/rozmowa${QUIET}`, weight: 2, states: [
    { name: "bez otwartej rozmowy" },
    { name: "rozmowa z krokami i zgodą", steps: [click("Kolejka webhooków")] },
    { name: "krótka rozmowa", steps: [click("Filtry zamówień")] },
  ] },
  empty("rozmowa: bez rozmów", "rozmowa", "/rozmowa", { recentConversations: [], ...NO_SESSIONS }, { tall: false, chats: false }),

  tabs("makiety", "makiety", "/makiety", [["do oceny", "Do oceny"], ["do poprawy", "Do poprawy"], ["zaakceptowane", "Zaakceptowane"], ["anulowane", "Anulowane"]]),
  { id: "makiety: jedna makieta", screen: "makiety", at: `/makiety${QUIET}`, states: [{ name: "podgląd", steps: [click("css:.mk-card")] }] },
  empty("makiety: bez makiet", "makiety", "/makiety", { artifactList: [] }),

  tabs("boty", "boty", "/bots", [
    ["rutyny", "css:[role=tab]:nth-of-type(2)"], ["pamięć", "css:[role=tab]:nth-of-type(3)"], ["logi", "css:[role=tab]:nth-of-type(4)"],
    ["drugi bot", "Bot przeglądu PR"], ["kanał zespołu", "Kanał zespołu"], ["nowy bot", "Nowy bot"],
  ], { tall: false }),
  empty("boty: bez botów", "boty", "/bots", { automationsList: [], automationsRuns: [] }, { tall: false }),

  tabs("pliki", "pliki", "/pliki", [["folder", "src"], ["plik", "README.md"]], { tall: false }),
  empty("pliki: bez projektów", "pliki", "/pliki", NO_SESSIONS, { tall: false }),

  tabs("przeglądarka", "przegladarka", "/browser", [["ustawienia", "Ustawienia przeglądarki"]], { tall: false }),

  tabs("workflow", "workflow", "/workflow", [["pytania", "Pytania"], ["przekazania", "Przekazania"], ["krok czeka", "03"]], { tall: false }),
  empty("workflow: bez workflow", "workflow", "/workflow", { flowList: [], flowRuns: [], workflowList: [] }, { tall: false }),

  tabs("przegląd", "przeglad", "/przeglad", [["historia", "Historia"], ["actions", "Actions"], ["zmiany w stage", "Zmiany", "W stage"], ["pull request", "PR #219"], ["nowy pull request", "Nowy PR"]], { tall: false }),
  empty("przegląd: bez zmian", "przeglad", "/przeglad", { reviewStatus: { branch: "main", base: "main", files: [], ahead: 0, behind: 0 }, reviewDiff: [], reviewListPrs: [], reviewListCommits: [] }, { tall: false }),

  tabs("automatyzacje", "automaty", "/automations", [["kanały", "Kanały automatyzacji"], ["dziennik MCP", "Dziennik akcji MCP"], ["historia jednej", "Historia i opcje"]]),
  empty("automatyzacje: bez automatyzacji", "automaty", "/automations", { automationsList: [], mcpActionLog: [], automationsRuns: [] }),

  tabs("głos: gesty", "glos", "/glos", byName(["Okna i aplikacje", "Pozy dłoni", "Wzrok i usta", "Pisanie w powietrzu", "Kawa i blokada"])),
  tabs("głos", "glos", "/glos", [["głos", "Głos"], ["agent dzwoni", "Agent dzwoni do Ciebie"], ["na żywo", "Na żywo"], ["transkrypcja", "Transkrypcja"], ["tryb nasłuch", "Nasłuch"], ["tryb desk", "Tryb desk"]], { noFirst: true }),

  tabs("skille", "skille", "/skills", [["treść skilla", "css:.sk-name"], ["podgląd", "Zamknij", "Daj innym to samo co Claude"], ["połączenia", "Anuluj", "Połączenia (MCP)"]]),
  empty("skille: pusto", "skille", "/skills", { skillsShareLoad: { agents: ["codex", "agy"], missing: ["opencode"], skills: [], links: [], damaged: [], connectors: [], plugins: [], canUndo: false, keep: true, waiting: [] } }),

  tabs("konta", "konta", "/accounts", [["menu konta", "Opcje konta Claude"]]),
  tabs("konta: boty API", "konta", "/accounts", [["boty API i czaty", "Boty API i czaty"]], { noFirst: true }),
  { id: "konta: limit się kończy", screen: "konta", at: `/accounts${QUIET}&evening=limit`, tall: true, states: one("główny") },
  empty("konta: bez kont", "konta", "/accounts", { accountsList: [], accountsUsage: [] }),

  tabs("zdalnie", "zdalnie", "/remote", [["tunel cloudflare", "Tunel Cloudflare"], ["tailscale", "Tailscale"], ["podgląd: czat", "Czat"], ["podgląd: bus", "Bus"], ["podgląd: tui", "TUI"]]),
  empty("zdalnie: bez urządzeń", "zdalnie", "/remote", { remoteDevices: [], remoteStatus: { running: false, nodeId: "", relayUrl: null, devices: [] } }),

  tabs("serwery", "serwery", "/serwery", [["jeden serwer", "css:.dn-host-row"], ["kto może się łączyć", "Kto może się łączyć"], ["tylko prod", "prod ("], ["nowy serwer", "Dodaj serwer"]]),

  tabs("docker", "docker", "/docker", [["obrazy", "Obrazy"], ["wolumeny", "Wolumeny"], ["sieci", "Sieci"], ["logi", "Kontenery", "Logi"]]),
  empty("docker: bez kontenerów", "docker", "/docker", { dockerSnapshot: { groups: [], images: [], volumes: [] } }),

  tabs("co nowego", "nowosci", "/whats-new", [["starsza wersja", "2.0.11"], ["wersja bez opisu", "2.0.6"]]),
  { id: "co nowego: rozwinięte", screen: "nowosci", at: `/whats-new${QUIET}`, tall: true, states: [{ name: "poprawki", steps: [click("Poprawki")] }] },

  tabs("opcje", "opcje", "/settings", byName(OPTIONS.slice(0, half), "css:.nav-btn >> "), { weight: 9 }),
  tabs("opcje, dalej", "opcje", "/settings", byName(OPTIONS.slice(half), "css:.nav-btn >> "), { weight: 9, noFirst: true }),
  { id: "opcje: szukanie", screen: "opcje", at: `/settings${QUIET}`, tall: true, states: [
    { name: "znalezione", steps: [type("Szukaj w opcjach", "kawa")] },
    { name: "nic nie pasuje", steps: [type("Szukaj w opcjach", "qqqq")] },
  ] },

  // The browser skips macOS permissions. Count from the end to compare with older builds.
  tabs("pierwsze kroki", "onboarding", "/onboarding", [["agenci i konta", "2"], ["głos i gesty", "css:.onboard-steps button:nth-last-of-type(4)"], ["wygląd", "css:.onboard-steps button:nth-last-of-type(3)"], ["telefon", "css:.onboard-steps button:nth-last-of-type(2)"], ["dane poprzedniego", "css:.onboard-steps button:last-of-type"]], { tall: false }),
];
