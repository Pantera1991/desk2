// The conversation: one picture for every kind of thing that an answer can hold.
import { CHAT_STATES, PROOFS, asked, end, reset, start, text } from "./data.mjs";

const CHAT = "crm-419";
const AT = "/rozmowa?notices=none";
const open = (s) => s.click("Filtry zamówień");

const names = Object.keys(CHAT_STATES);
const PARTS = 4;
/** The states are spread over a few scenes, so that the pages share them. */
const chats = Array.from({ length: PARTS }, (_, part) => ({
  id: `czat ${part + 1}`, screen: "rozmowa", group: "czat", at: AT, weight: 8,
  run: async (s) => {
    await open(s);
    for (const name of names.filter((_, i) => i % PARTS === part)) await s.part(name, () => s.say(CHAT, [reset, ...CHAT_STATES[name]]));
  },
}));

export const CHATS = [
  ...chats,
  ...Object.entries(PROOFS).map(([name, view]) => ({
    id: `czat: karta gotowe, ${name}`, screen: "rozmowa", group: "czat", at: AT, answers: { proofView: view, proofRun: view },
    run: async (s) => { await open(s); await s.say(CHAT, [reset, asked("Popraw filtr."), start, text("Filtr pamięta wybór."), end()]); await s.shot("w rozmowie"); },
  })),
  { id: "czat: kolejka", screen: "rozmowa", group: "czat", at: AT, run: async (s) => {
    await open(s);
    await s.say(CHAT, [reset, asked("Popraw filtr."), start, text("Pracuję.")]);
    await s.type("Treść wiadomości", "Dodaj też filtr po dacie.");
    await s.key("Enter");
    await s.shot("jedna wiadomość czeka");
    await s.type("Treść wiadomości", "A potem uruchom wszystkie testy.");
    await s.key("Enter");
    await s.shot("dwie wiadomości czekają");
  } },
  { id: "czat: pole pisania", screen: "rozmowa", group: "czat", at: AT, weight: 4, run: async (s) => {
    await open(s);
    await s.part("polecenia po ukośniku", () => s.type("Treść wiadomości", "/"));
    await s.key("Escape");
    await s.part("długi tekst", () => s.type("Treść wiadomości", "Pierwsza linia.\n".repeat(14)));
    await s.part("menu plusa", () => s.click("Dodaj plik, skill albo narzędzie"));
    await s.key("Escape");
    await s.part("uprawnienia", () => s.click("Uprawnienia"));
    await s.key("Escape");
    await s.part("wybór modelu", () => s.click("css:.model-pick"));
    await s.key("Escape");
    await s.part("kontekst", () => s.click("Kontekst"));
    await s.key("Escape");
    await s.part("tryb wytrwały", () => s.click("Tryb wytrwały"));
    await s.key("Escape");
    await s.part("widok kroków", () => s.click("Ile kroków agenta widać"));
    await s.key("Escape");
    await s.part("gałąź", () => s.click("Zmień gałąź"));
  } },
];
