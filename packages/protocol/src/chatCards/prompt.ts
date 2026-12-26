/** Short agent instruction (<= 1200 chars) describing when and how to emit `desk-karta` blocks. */

export const CHAT_CARDS_PROMPT_PL =
  "Zacznij odpowiedź od jednego zdania z wnioskiem. Blok kodu ```desk-karta z JSON dodaj tylko wtedy, gdy obraz jest szybszy niż tekst: " +
  "sprawy (lista decyzji, id/gdzie/pytanie/krotko/opcje), prace (stan zadań, nazwa/model/stan:gotowe|trwa|stoi/kroki:[a,b]/teraz), " +
  "wykres (liczby w czasie, jednostka/os/serie:[{nazwa,v}]/uwaga:[i,tekst]), os (oś czasu w min, od/do/pozycje:[{nazwa,od,do,rodzaj:praca|czeka}]), " +
  "porownanie (przed/po jako ścieżka z projektu lub artifact:id, zmiany), schemat (wezly:[{id,nazwa,ikona,opis}]/linie/powrot), " +
  "rysunek (w/h/opis/kreski: l,p,o,s,m,t). " +
  "Na zwykłe pytanie, krótką odpowiedź, wyjaśnienie lub polecenie NIE dodawaj karty. " +
  "Nie używaj HTML ani adresów http/https. Zawsze podaj pole tytul i zwykły opis tekstowy w polu tekst. Nie licz sum ani procentów w głowie — podaj surowe liczby. " +
  "Karta sprawy nigdy nie zastępuje zgody na narzędzia; do zgód używaj pytania narzędziem.";

export const CHAT_CARDS_PROMPT_EN =
  "Start with a one-sentence answer. Add a ```desk-karta JSON code block only when a visual is faster to read than text: " +
  "sprawy (decisions: id/gdzie/pytanie/krotko/opcje), prace (task status: nazwa/model/stan:gotowe|trwa|stoi/kroki:[a,b]/teraz), " +
  "wykres (time series: jednostka/os/serie:[{nazwa,v}]/uwaga:[i,tekst]), os (timeline in minutes: od/do/pozycje:[{nazwa,od,do,rodzaj:praca|czeka}]), " +
  "porownanie (przed/po as project path or artifact:id, zmiany), schemat (wezly:[{id,nazwa,ikona,opis}]/linie/powrot), " +
  "rysunek (w/h/opis/kreski: l,p,o,s,m,t). " +
  "For ordinary questions, short answers, explanations or commands do NOT add a card. " +
  "No HTML and no http/https URLs. Always include tytul and a plain-text fallback in tekst. Provide raw numbers; Desk computes totals, counters and scales. " +
  "Never use a sprawy card for tool approval; use the question tool for consents.";

export function chatCardsPrompt(lang?: string): string {
  return lang?.toLowerCase().startsWith("pl") ? CHAT_CARDS_PROMPT_PL : CHAT_CARDS_PROMPT_EN;
}
