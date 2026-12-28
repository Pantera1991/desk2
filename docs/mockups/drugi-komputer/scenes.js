// The states of the mockup, only as data: where in Desk, on which computer, what is done there, and what to say about it.
const S = "/sessions?notices=none&view=chat", R = "/remote?notices=none";
const C = "C:\\Projekty\\";
const asked = (text) => ({ type: "user_message", text }), start = { type: "turn_start" }, text = (t) => ({ type: "text_delta", text: t }), end = { type: "turn_end", sessionId: "demo", interrupted: false };
const call = (id, name, input) => ({ type: "tool_call", id, name, input: JSON.stringify(input) }), done = (id, output = "", more = {}) => ({ type: "tool_result", id, ok: true, output, ...more });
const change = { path: "src/koszyk/Koszyk.tsx", kind: "update", added: 3, removed: 1, hunks: [{ old: 24, new: 24, lines: [" export function Koszyk({ pozycje }: Props) {", "-  return <Tabela pozycje={pozycje} />;", "+  const waski = useWaskiEkran();", "+  if (waski) return <Lista pozycje={pozycje} />;", "+  return <Tabela pozycje={pozycje} />;", " }"] }] };
const work = [{ type: "reset" }, asked("Koszyk na telefonie ucina ceny. Popraw to i uruchom testy."), start, text("Sprawdzam, jak koszyk układa pozycje na wąskim ekranie."), call("r1", "Read", { file_path: "src/koszyk/Koszyk.tsx" }), done("r1", "export function Koszyk() {}"), call("e1", "Edit", { file_path: change.path }), done("e1", "", { changes: [change] })];
const tests = [...work, text("Na wąskim ekranie koszyk jest teraz listą. Uruchamiam testy."), call("b1", "Bash", { command: "pnpm vitest run src/koszyk" })];
const finished = [...tests, done("b1", "Tests  14 passed (14)", { ms: 21400 }), text("Gotowe. Ceny się mieszczą, 14 testów przeszło."), end];
const consent = { type: "permission_request", id: "z1", tool: "Bash", summary: "{\"command\":\"pnpm test:e2e koszyk\"}", cwd: C + "sklep-online", alwaysRule: "Bash(pnpm test:e2e:*)" };
const brake = { type: "permission_request", id: "z2", tool: "Bash", summary: "{\"command\":\"git push origin koszyk-telefon\"}", cwd: C + "sklep-online", brake: [{ kind: "publish", what: "git push", target: "adam/sklep-online (koszyk-telefon)" }] };

const project = (name, more = {}) => ({ path: C + name, name, lastActiveMs: 1791966000000, isGit: true, worktreeOf: null, claudeSessions: 2, ...more });
const TILE = "sklep-online-claude-1", CHAT = "seschat:" + TILE;
const sessions = [
  { slug: TILE, path: C + "sklep-online", agent: "claude", instance: 1 },
  { slug: "sklep-online-codex-1", path: C + "sklep-online", agent: "codex", instance: 1 },
  { slug: "magazyn-api-claude-1", path: C + "magazyn-api", agent: "claude", instance: 1 },
];
const projects = [project("sklep-online"), project("magazyn-api"), project("strona-firmowa")];
const titles = { [TILE]: "Koszyk na telefonie", "sklep-online-codex-1": "Testy płatności", "magazyn-api-claude-1": "Import stanów" };
const pcBoot = (first = "working", second = "working") => ({ sessions, home: "C:\\Users\\Adam", projectsDir: C.slice(0, -1), layout: { titles, projectsDir: C.slice(0, -1), saved: {} }, states: [{ slug: TILE, state: first, ago: 40 }, { slug: "sklep-online-codex-1", state: second, ago: 380 }, { slug: "magazyn-api-claude-1", state: "idle", ago: 1500 }] });
const PCDATA = { listProjects: projects, listSessions: sessions, sessionHistory: [], recentConversations: [] };
const pc = (id, name, more, notes) => ({ id, name, at: S, boot: pcBoot(more.first, more.second), answers: PCDATA, chats: false, steps: [["say", CHAT, more.say ?? tests]], ...more.scene, peer: { on: "pc", others: OTHERS, ...more.peer }, notes });
const OTHERS = [
  { id: "pc", name: "PC w domu", os: "Windows", note: "Windows · 2 pracują", to: "praca" },
  { id: "old", name: "Laptop Ani", os: "Windows", note: "Nie odpowiada od wczoraj", to: "wylaczony", off: true },
];
const WAITS = [{ ...OTHERS[0], waits: "1 czeka" }, OTHERS[1]];
const macWork = [["say", "tile", [{ type: "reset" }, asked("Webhooki czasem zapisują to samo zamówienie dwa razy."), start, text("Kolejka ponawia zapis po przekroczeniu czasu. Dodałem klucz, który nie wpuszcza drugiego takiego samego zamówienia."), end]]];
const show = [["wait", 300], ["show", "css:#twoje-komputery", "end"]];

window.SCENES = [
  { id: "praca", group: "Praca", ...pc("praca", "Pracuję na PC", {}, [
    ["Zawsze widać, na czym pracuję", "Pasek nad ekranem jest na każdym ekranie, dopóki pracujesz na drugim komputerze. To samo mówi pierwszy wiersz drzewa i przycisk pod polem pisania."],
    ["Wszystko z tamtego komputera", "Projekty, sesje i czat są z PC. Agent, pliki i testy też są tam. Ten Mac tylko pokazuje. To, czego pierwszy etap jeszcze nie umie (Rój, Wytrwały, panel po prawej), zostanie na miejscu i powie, że działa tylko na PC."],
    ["Powrót jednym kliknięciem", "„Wróć na tego Maca” pokazuje sesje z Maca. Praca na PC idzie dalej."]]) },
  { id: "wybor", group: "Praca", name: "Wybór komputera", at: S, steps: macWork, narrow: [["click", "css:.se-open-tree"]], peer: { others: WAITS, menu: true }, notes: [
    ["Miejsce, które już jest", "Wiersz „Ten Mac” na górze Sesji otwiera listę komputerów. Zwijanie drzewa zostaje, pod strzałką obok."],
    ["Widać, gdzie coś czeka", "Przy każdym komputerze stoi, ilu agentów pracuje i czy ktoś czeka na Twoją odpowiedź. Bursztynowy znaczy tylko „czeka na Ciebie”. W wąskim oknie lista jest w wysuwanym drzewie."]] },
  { id: "mac", group: "Praca", name: "Z powrotem na Macu", at: S, steps: macWork, peer: { others: WAITS }, notes: [
    ["Na Macu bez paska", "Gdy pracujesz na tym komputerze, wszystko wygląda jak dziś. Kropka w pierwszym wierszu mówi, że na PC ktoś czeka na odpowiedź."]] },
  { id: "brak-ekranu", group: "Praca", ...pc("brak-ekranu", "Ekran, którego jeszcze nie ma", { scene: { at: "/docker?notices=none", steps: [] } }, [
    ["Bez pomyłek", "Przyciski z lewego paska zostają. Ekran, którego nie da się jeszcze pokazać z PC, mówi to wprost i nie podstawia danych z Maca."],
    ["Pierwszy etap to Sesje", "Rozmowy, Pliki i limity są w drugim etapie, terminal i zmiany w plikach w trzecim."]]) },
  { id: "opcje", group: "Praca", ...pc("opcje", "Opcje", { scene: { at: "/settings?notices=none", steps: [] } }, [
    ["Opcje są zawsze tego Maca", "Pasek mówi to wprost. Ustawień PC nie zmienia się z daleka."]]) },

  { id: "jeden", group: "Jeden komputer", name: "Sesje bez zmian", at: S, steps: macWork, peer: {}, notes: [
    ["Dokładnie jak dziś", "Bez drugiego komputera nie ma paska, listy komputerów ani nowego przycisku. Wiersz „Ten Mac” zwija drzewo tak jak teraz."]] },
  { id: "jeden-zdalnie", group: "Jeden komputer", name: "Gdzie zacząć", at: R, peer: {}, steps: show, notes: [
    ["Jedna nowa sekcja, na samym dole", "„Twoje komputery” stoi na końcu ekranu „Zdalnie i telefon”. Nic, co tam jest dziś, się nie przesuwa. To jedyna nowość dla osób z jednym komputerem."],
    ["To nie są „Serwery Desk”", "Serwer Desk daje sam terminal na Linuksie i macOS. Tu po drugiej stronie jest zwykły Desk, także na Windowsie."]] },

  { id: "parowanie", group: "Parowanie", name: "1. Kod na Macu", at: R, peer: { dialog: "code" }, steps: [], notes: [
    ["Jak przy telefonie", "Ten sam jednorazowy kod, ważny 5 minut. Komputer nie ma czym zeskanować obrazka, więc kod się wkleja."],
    ["Do przeklikania", "„Makieta: wklej kod” i „Połącz” prowadzą dalej. Tych pomocniczych przycisków nie będzie w Desku."]] },
  { id: "potwierdz", group: "Parowanie", name: "2. Porównanie znaków", at: R, peer: { dialog: "match" }, notes: [["Sam kod nie wystarczy", "Dziś telefon łączy się od razu po podaniu kodu. Komputer dostaje dodatkowe pytanie na drugim ekranie, bo kod przechodzi przez schowek albo wiadomość."]] },
  { id: "parowanie-pc", group: "Parowanie", name: "3. Pytanie na PC", at: S, pc: true, boot: pcBoot(), answers: PCDATA, chats: false, peer: { side: "pc", dialog: "ask" }, notes: [
    ["Decyduje osoba przy PC", "To PC wybiera, co wolno, i może to później zmienić. Sterowania ekranem, uśpienia i blokady tu nie ma."],
    ["Bez haseł", "Odblokowania hasłem, które ma telefon, komputer w ogóle nie dostaje."]] },
  { id: "polaczono", group: "Parowanie", name: "4. Połączono", at: R, peer: { others: OTHERS.slice(0, 1), dialog: "done" }, notes: [["Od razu wiadomo, co dalej", "Okno mówi, gdzie później wybiera się komputer."]] },
  { id: "komputery", group: "Parowanie", name: "Twoje komputery", at: R, peer: { others: OTHERS }, steps: show, notes: [["Lista w jednym miejscu", "Stąd zaczynasz pracę na komputerze i stąd go odłączasz. Odłączenie najpierw pyta."]] },

  { id: "slabe", group: "Łącze", ...pc("slabe", "Słabe łącze", { peer: { link: "slow" } }, [["Wolniej widać, nie wolniej pracuje", "Pasek podaje opóźnienie. Nie jest bursztynowy, bo ten kolor znaczy „czeka na Ciebie”."]]) },
  { id: "rozlaczenie", group: "Łącze", ...pc("rozlaczenie", "Rozłączenie", { say: [...work, consent], first: "waiting", peer: { link: "lost" } }, [
    ["Praca idzie dalej", "Agenci działają na PC, więc brak internetu na Macu ich nie zatrzymuje. Czekają tylko prośby o zgodę."],
    ["Nic nie wyśle się za plecami", "Tekst w polu zostaje. Wysłanie i zgody są wyłączone, bo sytuacja na PC mogła się zmienić."]]) },
  { id: "powrot", group: "Łącze", ...pc("powrot", "Powrót", { say: finished, first: "idle", second: "waiting", peer: { link: "back" } }, [["Co się stało przez ten czas", "Pasek mówi to jednym zdaniem i po chwili wraca do zwykłej postaci. Rozmowa dociąga brakujące odpowiedzi."]]) },
  { id: "wylaczony", group: "Łącze", ...pc("wylaczony", "Komputer wyłączony", { peer: { on: "old", name: "Laptop Ani", link: "off" }, scene: { steps: [] } }, [
    ["Powód i co zrobić", "Desk nie wie, czy komputer jest wyłączony, uśpiony, czy bez internetu, więc nie udaje, że wie."],
    ["Zamknięcie Deska kończy sesje na Windowsie", "Na Macu sesje przeżywają zamknięcie Deska, na Windowsie nie. Dlatego na PC Desk ma zostać włączony."]]) },
  { id: "stary", group: "Łącze", ...pc("stary", "Starsza wersja Deska", { peer: { link: "old" }, scene: { steps: [] } }, [["Wiadomo, co zaktualizować", "Starszy Desk nie podaje jeszcze swojego numeru, więc widać tylko, że jest za stary. Gdy starszy jest Mac, ten sam ekran prowadzi do aktualizacji na Macu. Gdy różnica jest mała, znikają tylko te ekrany, których starsza strona nie zna."]]) },

  { id: "zgoda-mac", group: "Zgody", name: "Prośba z PC, gdy jestem na Macu", at: "/sessions?notices=peer&view=chat", steps: macWork, peer: { others: WAITS }, notes: [["Karta mówi, z którego komputera", "Prośba z PC przychodzi w to samo miejsce co inne. „PC w domu” stoi przed projektem."]] },
  { id: "zgoda", group: "Zgody", ...pc("zgoda", "Prośba w rozmowie", { say: [...work, consent], first: "waiting" }, [
    ["Komputer przy każdej prośbie", "Pod pytaniem stoi komputer i folder, w którym polecenie się wykona. Kolejność jak zawsze: Zezwól, Zawsze, Odrzuć."],
    ["Pokazuje się na obu", "Liczy się pierwsza odpowiedź, a na drugim komputerze karta znika."]]) },
  { id: "hamulec", group: "Zgody", ...pc("hamulec", "Hamulec", { say: [...work, brake], first: "waiting" }, [["Hamulec działa na PC", "Sprawdza polecenie tam, gdzie się wykona, i nie zależy od Maca ani od połączenia. Tak jak dziś nie ma tu „Zawsze”."]]) },

  { id: "pc", group: "Ekran PC", name: "Gdy Mac pracuje na PC", at: S, pc: true, boot: pcBoot(), answers: PCDATA, chats: false, steps: [["say", CHAT, tests]], peer: { side: "pc-used" }, notes: [["Widać, że ktoś jest połączony", "Osoba przy PC widzie ten sam czat i może pisać równocześnie. Stąd jednym kliknięciem dochodzi do praw i odłączenia."]] },
  { id: "cofniecie", group: "Ekran PC", name: "Prawa i odłączenie", at: R, pc: true, boot: pcBoot(), answers: PCDATA, peer: { side: "pc", devices: true }, steps: show, notes: [["Cofnięcie działa od razu", "Odłączony komputer traci dostęp przy następnym żądaniu, także w trakcie pracy. To, co agent już robi, idzie dalej."]] },
  { id: "pc-sam", group: "Ekran PC", name: "Po odłączeniu", at: R, pc: true, boot: pcBoot(), answers: PCDATA, peer: { side: "pc" }, steps: show, notes: [["Ślad znika", "MacBooka nie ma na liście. Ponowne połączenie wymaga nowego kodu i zgody."]] },
];
