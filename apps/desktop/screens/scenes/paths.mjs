// What a person does, step by step. Every step is a picture, and a step that cannot be done is a finding of its own.
const N = "?notices=none";
const path = (id, screen, at, steps, more = {}) => ({
  id: `ścieżka: ${id}`, kind: "path", screen, group: "ścieżki", at, weight: steps.length, ...more,
  run: async (s) => {
    await s.shot("0. początek");
    // After a step that cannot be done the rest would show something else, so the path ends there.
    for (const [i, [name, act]] of steps.entries()) if (!(await s.part(`${i + 1}. ${name}`, () => act(s)))) return;
  },
});
const click = (target, more) => (s) => s.click(target, more);
const FIELD = "Treść wiadomości";

export const PATHS = [
  path("wysłanie wiadomości i odpowiedź", "rozmowa", `/rozmowa${N}`, [
    ["otwarta rozmowa", click("Filtry zamówień")],
    ["wpisana wiadomość", (s) => s.type(FIELD, "Dodaj test")],
    ["wysłana", (s) => s.key("Enter", { wait: 100 })],
    ["agent pracuje", (s) => s.pass(1500)],
    ["odpowiedź gotowa", (s) => s.pass(12000)],
  ]),
  path("odpowiedź na pytania agenta", "rozmowa", `/rozmowa${N}`, [
    ["otwarta rozmowa", click("Filtry zamówień")],
    ["agent pyta", async (s) => { await s.type(FIELD, "Zadaj mi pytania"); await s.key("Enter", { wait: 2000 }); }],
    ["pierwsza odpowiedź", click("css:.question-option >> 1 Redis")],
    ["druga odpowiedź", click("css:.question-option >> 1 24 godziny")],
    ["pytania odrzucone", click("Odrzuć")],
  ]),
  path("zgoda na polecenie", "rozmowa", `/rozmowa${N}`, [
    ["rozmowa czeka na zgodę", click("Kolejka webhooków")],
    ["zgoda dana", click("Zatwierdź")],
  ]),
  path("zatrzymanie agenta", "rozmowa", `/rozmowa${N}`, [
    ["agent pracuje", async (s) => { await s.click("Filtry zamówień"); await s.type(FIELD, "Dodaj test"); await s.key("Enter", { wait: 1200 }); }],
    ["zatrzymany", click("Zatrzymaj odpowiedź")],
  ]),
  path("nowa rozmowa", "rozmowa", `/rozmowa${N}`, [
    ["czysta rozmowa", click("Nowa rozmowa w czystym folderze")],
    ["wpisana wiadomość", (s) => s.type(FIELD, "Ułóż plan tygodnia")],
    ["wysłana", (s) => s.key("Enter", { wait: 300 })],
  ]),
  path("szukanie i usunięcie rozmowy", "rozmowa", `/rozmowa${N}`, [
    ["wynik szukania", (s) => s.type("Szukaj rozmowy", "Filtry")],
    ["po usunięciu", async (s) => { await s.hover("css:.conv-main >> Filtry zamówień"); await s.click("Usuń rozmowę Filtry zamówień"); }],
  ]),
  path("otwarcie i zamknięcie sesji", "sesje", `/sessions${N}`, [
    ["druga sesja", click("acme-crm · main · Codex #2")],
    ["pytanie o zamknięcie", click("css:button[aria-label^='Zamknij i zakończ']", { nth: 1 })],
    ["zamknięta", (s) => s.pass(9000)],
  ]),
  path("przejście po projektach", "sesje", `/sessions${N}`, [
    ["desk_2.0", click("desk_2.0 · main · Claude Code #2")],
    ["shop-frontend", click("shop-frontend · main · shell #2")],
    ["siatka", click("Wróć do siatki")],
  ]),
  path("zwijanie drzewa", "sesje", `/sessions${N}`, [
    ["bez podsesji", click("Zwiń podsesje: 1")],
    ["projekt zwinięty", click("css:.se-project")],
    ["drzewo ukryte", click("Ukryj drzewo pracy")],
  ]),
  path("nowa sesja", "sesje", `/sessions${N}`, [
    ["wybór agenta", click("Nowa sesja w acme-crm")],
    ["anulowane", (s) => s.key("Escape")],
  ]),
  path("nowy projekt", "sesje", `/sessions${N}`, [
    ["okno", click("Nowy projekt")],
    ["wpisana nazwa", (s) => s.typeHere("sklep-demo")],
    ["anulowane", (s) => s.key("Escape")],
  ]),
  path("szukanie i skok do ekranu", "start", `/${N}`, [
    ["szukanie", click("Szukaj projektów")],
    ["wpisane", (s) => s.typeHere("dock")],
    ["otwarty ekran", (s) => s.key("Enter")],
  ]),
  path("zmiana konta sesji", "sesje", `/sessions${N}`, [
    ["okno konta", async (s) => { await s.click("acme-crm · main · Kolejka webhooków"); await s.shortcut("account"); }],
    ["anulowane", (s) => s.key("Escape")],
  ]),
  path("zmiana konta na ekranie Konta", "konta", `/accounts${N}`, [
    ["drugie konto aktywne", click("Ustaw jako aktywne")],
    ["automat włączony", click("Przełączaj konta automatycznie")],
  ], { tall: true }),
  path("opcje: język i motyw", "opcje", `/settings${N}`, [
    ["inny motyw", click("Tokyo Night")],
    ["pasek stanu przełączony", click("Pasek stanu")],
    ["większa czcionka", click("Zwiększ czcionkę")],
  ]),
  path("opcje: szukanie prowadzi do ustawienia", "opcje", `/settings${N}`, [
    ["wyniki", (s) => s.type("Szukaj w opcjach", "monitor")],
    ["wyczyszczone", (s) => s.clear("Szukaj w opcjach")],
  ]),
  path("co nowego", "nowosci", `/whats-new${N}`, [
    ["starsza wersja", click("2.0.12")],
    ["rozwinięte poprawki", click("Poprawki")],
    ["powrót do nowych", click("Nowe dla Ciebie")],
  ], { tall: true }),
  path("powiadomienia", "sesje", "/sessions?notices=all", [
    ["skrzynka", click("Powiadomienia")],
    ["zamknięta", (s) => s.key("Escape")],
  ]),
  path("bot: uruchomienie i raport", "boty", `/bots${N}`, [
    ["szczegóły przebiegu", click("Szczegóły przebiegu")],
    ["uruchomiony", click("Uruchom teraz w tle")],
    ["panel zamknięty", click("Zamknij panel")],
  ]),
  path("nowy bot", "boty", `/bots${N}`, [
    ["formularz", click("Nowy bot")],
    ["anulowane", (s) => s.key("Escape")],
  ]),
  path("przegląd: uwaga do linii i commit", "przeglad", `/przeglad${N}`, [
    ["pole uwagi", click("Dodaj uwagę do linii 34")],
    ["wpisana uwaga", (s) => s.typeHere("Tu brakuje testu.")],
    ["opis commita", (s) => s.type("Opis commita", "Pamiętaj filtr zamówień")],
  ]),
  path("workflow: odpowiedź na pytanie", "workflow", `/workflow${N}`, [
    ["krok czeka", click("03")],
    ["odpowiedź", click("200 MB")],
    ["zatrzymanie", click("Zatrzymaj")],
  ]),
  path("docker: zatrzymanie kontenera", "docker", `/docker${N}`, [
    ["zatrzymany", click("Zatrzymaj acme-crm-api-1")],
    ["logi", click("Logi")],
  ]),
  path("automatyzacja: wyłączenie", "automaty", `/automations${N}`, [
    ["wyłączona", click("Poranne podsumowanie")],
    ["historia", click("Historia i opcje")],
  ]),
  path("makieta: ocena", "makiety", `/makiety${N}`, [
    ["otwarta", click("css:.mk-card")],
    ["zamknięta", (s) => s.key("Escape")],
  ]),
  path("pierwsze kroki", "onboarding", `/onboarding${N}`, [
    ["wygląd", click("5")],
    ["telefon", click("6")],
    ["wstecz", click("Wstecz")],
    ["później", click("Dokończę później")],
  ]),
  path("kończę na dziś", "start", "/?notices=ask", [
    ["okno", click("Kończę na dziś")],
    ["anulowane", (s) => s.key("Escape")],
  ]),
];
