// Dialogs, menus and what lies over the screens. Each begins on a fresh page, so none hides another.
import { ACCOUNT, RUN, click, hover, pass, ring, typeHere } from "./steps.mjs";

const over = (id, at, steps, screen = "sesje") => ({ id, screen, group: "okna i menu", at, states: [{ name: "otwarte", steps }] });
const S = "/sessions?notices=none";

export const DIALOGS = [
  over("okno: szukanie", S, [click("Szukaj projektów")]),
  over("okno: szukanie z tekstem", S, [click("Szukaj projektów"), typeHere("crm")]),
  over("okno: powiadomienia", "/sessions?notices=all", [click("Powiadomienia")]),
  over("okno: powiadomienia puste", S, [click("Powiadomienia")]),
  over("okno: powrót do komputera", "/sessions?notices=back", [pass(300)]),
  over("menu: więcej", S, [click("Więcej")]),
  over("okno: nowy projekt", S, [click("Nowy projekt")]),
  over("okno: blokada", "/?ov=lock&notices=none", [pass(300)], "start"),
  over("okno: zakończ Deska", "/?ov=quit&notices=none", [pass(300)], "start"),
  over("okno: agent dzwoni", "/?notices=none", [ring({ id: "demo-call", agent: "claude", title: "Claude dzwoni", subtitle: "acme-crm · lider", reason: "Testy przechodzą, została migracja. Zatwierdzasz?", initialPrompt: null })], "start"),
  over("okno: historia sesji", S, [click("Historia sesji")]),
  over("okno: nowa karta", S, [click("acme-crm · main · Kolejka webhooków"), click("Nowa karta")]),
  over("menu: nowa sesja w projekcie", S, [click("Nowa sesja w acme-crm")]),
  over("menu: sesja", S, [click("acme-crm · main · Kolejka webhooków", { button: "right" })]),
  over("menu: projekt", S, [click("Więcej opcji")]),
  over("menu: widok sesji", S, [click("Ustawienia widoku")]),
  over("okno: zamknij sesję", S, [click("Zamknij i zakończ Kolejka webhooków")]),
  over("okno: zamknij projekt", S, [click("Zamknij projekt")]),
  over("okno: zmiana konta", S, [click("acme-crm · main · Kolejka webhooków"), ACCOUNT]),
  over("okno: uruchom", S, [RUN]),
  over("panel: pliki", S, [click("Panel plików")]),
  over("panel: git", S, [click("css:button[aria-label=Git]")]),
  over("panel: notatka", S, [click("Przypnij notatkę")]),
  over("panel: przeglądarka", S, [click("Pokaż przeglądarkę")]),
  over("panel: zmiany obok", S, [click("Zmiany obok")]),
  over("panel: druga sesja obok", S, [click("Druga sesja obok")]),
  over("sesje: lista zwinięta", S, [click("Ukryj drzewo pracy")]),
  over("okno: kończę na dziś", "/?notices=ask", [click("Kończę na dziś")], "start"),
  over("menu: silnik docker", "/docker?notices=none", [click("Menu silnika Docker")], "docker"),
  over("menu: kontener", "/docker?notices=none", [click("Więcej akcji dla kontenera acme-crm-api-1")], "docker"),
  over("okno: usuń bota", "/bots?notices=none", [hover("css:.bots-row >> Majster"), click("Usuń Majster")], "boty"),
  over("okno: nowa automatyzacja", "/automations?notices=none", [click("Nowa automatyzacja")], "automaty"),
  over("okno: dodaj konto", "/accounts?notices=none", [click("Dodaj konto")], "konta"),
  over("okno: funkcje i głos", "/?notices=none", [click("Funkcje i głos")], "start"),
  over("dymek: szukanie", S, [hover("Szukaj projektów")]),
];
