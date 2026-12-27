/** Short agent instruction (<= 1200 chars) describing when and how to emit `desk-karta` blocks. */

export const CHAT_CARDS_PROMPT_PL =
  'Zacznij od jednego zdania z wnioskiem. Blok ```desk-karta z JSON {"karta":"...","tytul":"...","tekst":"...",...} dodaj tylko wtedy, gdy grafika jest szybsza niż tekst: ' +
  'sprawy: pozycje:[{id,gdzie,pytanie,krotko,opcje:[]}]; ' +
  'prace: pozycje:[{nazwa,model,stan:"gotowe"|"trwa"|"stoi",kroki:[a,b],teraz}]; ' +
  'wykres: jednostka,os:[],serie:[{nazwa,v:[]}],uwaga:[idx,tekst]; ' +
  'os: od,do (min od północy, np. 10:00=600),pozycje:[{nazwa,od,do,rodzaj:"praca"|"czeka"}]; ' +
  'porownanie: przed,po (ścieżka z projektu lub artifact:id),zmiany:[]; ' +
  'schemat: wezly:[{id,nazwa,ikona,opis}],linie:[[od,do,opis]],powrot:[od,do,opis]; ' +
  'rysunek: w,h,opis,kreski:[["l",x1,y1,x2,y2],["p",x1,y1,...],["o",cx,cy,r],["s",x1,y1,x2,y2],["m",x1,y1,x2,y2],["t",x,y,"etykieta","middle"]]. ' +
  'Na zwykłe pytanie, wyjaśnienie lub polecenie NIE dodawaj karty. ' +
  'Bez HTML i adresów http/https. Zawsze podaj pola karta, tytul i zwykły opis w tekst. Podaj surowe liczby; Desk sam liczy sumy i skalę. ' +
  'Karta sprawy nie zastępuje zgody na narzędzia; do zgód używaj pytania narzędziem.';

export const CHAT_CARDS_PROMPT_EN =
  'Start with a one-sentence answer. Add a ```desk-karta JSON block {"karta":"...","tytul":"...","tekst":"...",...} only when a visual is faster than text: ' +
  'sprawy: pozycje:[{id,gdzie,pytanie,krotko,opcje:[]}]; ' +
  'prace: pozycje:[{nazwa,model,stan:"gotowe"|"trwa"|"stoi",kroki:[a,b],teraz}]; ' +
  'wykres: jednostka,os:[],serie:[{nazwa,v:[]}],uwaga:[idx,label]; ' +
  'os: od,do (minutes from midnight, e.g. 10:00=600),pozycje:[{nazwa,od,do,rodzaj:"praca"|"czeka"}]; ' +
  'porownanie: przed,po (project path or artifact:id),zmiany:[]; ' +
  'schemat: wezly:[{id,nazwa,ikona,opis}],linie:[[from,to,label]],powrot:[from,to,label]; ' +
  'rysunek: w,h,opis,kreski:[["l",x1,y1,x2,y2],["p",x1,y1,...],["o",cx,cy,r],["s",x1,y1,x2,y2],["m",x1,y1,x2,y2],["t",x,y,"label","middle"]]. ' +
  'Do NOT add a card for ordinary questions, explanations or commands. ' +
  'No HTML and no http/https URLs. Always include karta, tytul and plain-text fallback in tekst. Provide raw numbers; Desk computes totals and scales. ' +
  'Never use sprawy for tool approval; use the question tool for consents.';

export function chatCardsPrompt(lang?: string): string {
  return lang?.toLowerCase().startsWith("pl") ? CHAT_CARDS_PROMPT_PL : CHAT_CARDS_PROMPT_EN;
}
