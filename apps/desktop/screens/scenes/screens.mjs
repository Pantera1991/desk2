// Every screen of `SCREEN_ROUTE` (src/lib/nav.ts) with its tabs and with nothing in it.
// `lib/scenes.test.mjs` fails when a screen of the application is missing here.

const QUIET = "?notices=none";
/** A tab is opened by its name, so the first picture of a tab that is gone says so. */
const tabs = (id, screen, at, list, more = {}) => ({
  id, screen, at: `${at}${QUIET}`, tall: true, weight: list.length, ...more,
  run: async (s) => {
    if (!more.noFirst) await s.shot("główny");
    for (const [name, ...clicks] of list) await s.part(name, async () => { for (const c of clicks) await s.click(c); });
    await more.after?.(s);
  },
});
const empty = (id, screen, at, answers, more = {}) => ({ id, screen, at: `${at}${QUIET}`, tall: true, answers, run: (s) => s.shot("pusty"), ...more });

const NO_SESSIONS = { listSessions: [], listProjects: [], sessionHistory: [] };
const OPTIONS = ["Powiadomienia", "Dropdown", "Skróty", "Agenci", "Czat i głos", "Przeglądarka i komputer", "Orkiestracja", "Projekty", "Płynna praca", "Temperatura i kawa", "Aktualizacje", "Prywatność i dane"];
const half = Math.ceil(OPTIONS.length / 2);
const byName = (names, where = "") => names.map((n) => [n, where + n]);

export const SCREENS = [
  { id: "start", screen: "start", tall: true, at: `/${QUIET}`, run: (s) => s.shot("główny") },
  { id: "start: czekają pytania", screen: "start", tall: true, at: "/?notices=all", run: (s) => s.shot("główny") },
  { id: "start: cisza do rana", screen: "start", tall: true, at: "/?notices=ask&evening=on", run: (s) => s.shot("główny") },
  { id: "start: rano", screen: "start", tall: true, at: "/?notices=morning&evening=morning", run: (s) => s.shot("główny") },
  empty("start: bez danych", "start", "/", { ...NO_SESSIONS, automationsList: [], accountsList: [] }),

  { id: "sesje", screen: "sesje", at: `/sessions${QUIET}`, weight: 3, run: async (s) => {
    await s.shot("terminal albo czat");
    await s.part("siatka", () => s.click("Wróć do siatki"));
  } },
  { id: "sesje: czat", screen: "sesje", at: `/sessions${QUIET}&view=chat`, run: (s) => s.shot("główny") },
  { id: "sesje: karty powiadomień", screen: "sesje", at: "/sessions?notices=all", run: (s) => s.shot("główny") },
  empty("sesje: bez sesji", "sesje", "/sessions", NO_SESSIONS, { tall: false }),

  { id: "rozmowa", screen: "rozmowa", at: `/rozmowa${QUIET}`, weight: 2, run: async (s) => {
    await s.shot("bez otwartej rozmowy");
    await s.part("rozmowa z krokami i zgodą", () => s.click("Kolejka webhooków"));
    await s.part("krótka rozmowa", () => s.click("Filtry zamówień"));
  } },
  empty("rozmowa: bez rozmów", "rozmowa", "/rozmowa", { recentConversations: [], ...NO_SESSIONS }, { tall: false, chats: false }),

  tabs("makiety", "makiety", "/makiety", [["do oceny", "Do oceny"], ["do poprawy", "Do poprawy"], ["zaakceptowane", "Zaakceptowane"]]),
  { id: "makiety: jedna makieta", screen: "makiety", at: `/makiety${QUIET}`, run: async (s) => { await s.part("podgląd", () => s.click("css:.mk-card")); } },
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

  tabs("skille", "skille", "/skills", [["serwery MCP", "Serwery MCP"], ["wtyczki", "Wtyczki"], ["treść skilla", "css:.scr button.row >> Skille", "css:.sk-name"]]),
  empty("skille: bez skilli", "skille", "/skills", { claudeDiscoverAll: { claudeConfigFound: false, scannedAtMs: 0, mcpServers: [], skills: [] } }),

  tabs("konta", "konta", "/accounts", [["menu konta", "Opcje konta Claude"]]),
  tabs("konta: boty API", "konta", "/accounts", [["boty API i czaty", "Boty API i czaty"]], { noFirst: true }),
  { id: "konta: limit się kończy", screen: "konta", at: `/accounts${QUIET}&evening=limit`, tall: true, run: (s) => s.shot("główny") },
  empty("konta: bez kont", "konta", "/accounts", { accountsList: [], accountsUsage: [] }),

  tabs("zdalnie", "zdalnie", "/remote", [["tunel cloudflare", "Tunel Cloudflare"], ["tailscale", "Tailscale"], ["podgląd: czat", "Czat"], ["podgląd: bus", "Bus"], ["podgląd: tui", "TUI"]]),
  empty("zdalnie: bez urządzeń", "zdalnie", "/remote", { remoteDevices: [], remoteStatus: { running: false, nodeId: "", relayUrl: null, devices: [] } }),

  tabs("serwery", "serwery", "/serwery", [["jeden serwer", "css:.dn-host-row"], ["kto może się łączyć", "Kto może się łączyć"], ["tylko prod", "prod ("], ["nowy serwer", "Dodaj serwer"]]),

  tabs("docker", "docker", "/docker", [["obrazy", "Obrazy"], ["wolumeny", "Wolumeny"], ["sieci", "Sieci"], ["logi", "Kontenery", "Logi"]]),
  empty("docker: bez kontenerów", "docker", "/docker", { dockerSnapshot: { groups: [], images: [], volumes: [] } }),

  tabs("co nowego", "nowosci", "/whats-new", [["starsza wersja", "2.0.11"], ["wersja bez opisu", "2.0.6"]]),
  { id: "co nowego: rozwinięte", screen: "nowosci", at: `/whats-new${QUIET}`, tall: true, run: async (s) => { await s.part("poprawki", () => s.click("Poprawki")); } },

  tabs("opcje", "opcje", "/settings", byName(OPTIONS.slice(0, half), "css:.nav-btn >> "), { weight: 9 }),
  tabs("opcje, dalej", "opcje", "/settings", byName(OPTIONS.slice(half), "css:.nav-btn >> "), { weight: 9, noFirst: true }),
  { id: "opcje: szukanie", screen: "opcje", at: `/settings${QUIET}`, tall: true, run: async (s) => {
    await s.part("znalezione", () => s.type("Szukaj w opcjach", "kawa"));
    await s.part("nic nie pasuje", () => s.type("Szukaj w opcjach", "qqqq"));
  } },

  tabs("pierwsze kroki", "onboarding", "/onboarding", [["agenci i konta", "2"], ["uprawnienia", "3"], ["głos i gesty", "4"], ["wygląd", "5"], ["telefon", "6"], ["dane poprzedniego", "7"]], { tall: false }),
];
