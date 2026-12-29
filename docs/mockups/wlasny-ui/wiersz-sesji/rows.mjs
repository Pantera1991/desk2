// Własny UI 6: wiersz sesji i karty — źródła znaczników.
// Korzysta z przyjętych elementów: Stworki (awatary), Zorza (pole pisania), Nić (kroki), Latarnia (zgoda).
import { face } from "../awatary/avatars.mjs";
import { trail } from "../kroki/steps.mjs";
import { field } from "../pole-pisania/field.mjs";
import { card } from "../zgoda/consent.mjs";

const svg = (d, s = 14, w = 1.75) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export const IC = {
  chev: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  host: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  crown: '<path d="M11.6 3.3a.5.5 0 0 1 .8 0l3 5.6a1 1 0 0 0 1.5.3L21.2 5.5a.5.5 0 0 1 .8.5l-2.8 10.2a1 1 0 0 1-1 .8H5.8a1 1 0 0 1-1-.8L2 6a.5.5 0 0 1 .8-.5l4.3 3.7a1 1 0 0 0 1.5-.3zM5 21h14"/>',
  mute: '<path d="M10.3 21a2 2 0 0 0 3.4 0M17 17H4a1 1 0 0 1-.7-1.7C4.6 14 6 12.5 6 8a6 6 0 0 1 .3-1.7M2 2l20 20M8.7 3A6 6 0 0 1 18 8c0 2.7.8 4.7 1.7 6"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  pin: '<path d="M12 17v5M9 10.8a2 2 0 0 1-.9 1.7L6 14h12l-2.1-1.5a2 2 0 0 1-.9-1.7V6h1V4H8v2h1z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  sidebar: '<path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 3v18"/>',
  split: '<path d="M3 5q0-2 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2zM12 3v18"/>',
  // Znaki stanu zgodne z sessions.css i UI.md (rozpoznawalne bez koloru i ruchu)
  stWork: '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',
  stBg: '<path d="M3.5 8.9a9 9 0 0 1 17 0M20.5 15.1a9 9 0 0 1-17 0"/>',
  stWait: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
  stDone: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  stErr: '<path d="M6 6l12 12M18 6 6 18"/>',
  stIdle: '<circle cx="12" cy="12" r="5"/>',
  stSleep: '<path d="M18 14.5A6.5 6.5 0 0 1 9.5 6a7 7 0 1 0 8.5 8.5Z"/>',
};

const ST_ICON = {
  work: IC.stWork,
  bg: IC.stBg,
  wait: IC.stWait,
  done: IC.stDone,
  err: IC.stErr,
  rest: IC.stIdle,
  sleep: IC.stSleep,
};
const ST_TEXT = {
  work: "Pracuje",
  bg: "Pracuje w tle",
  wait: "Czeka na Ciebie",
  done: "Gotowe",
  err: "Błąd",
  rest: "Spoczynek",
  sleep: "Uśpiony",
};

/** Stworek z przyjętej makiety #4, zawsze w wariancie a (Stworki). */
export const stw = (id, size, state = "rest") =>
  `<span class="s6-av" data-v="a">${face(id, size, state, true)}</span>`;

export const stateMark = (st) =>
  `<span class="s6-st" data-st="${st}" role="img" aria-label="${ST_TEXT[st] || st}" title="${ST_TEXT[st] || st}">${svg(ST_ICON[st] || IC.stIdle, 13, 2.2)}</span>`;

export const STATES = [
  ["selected", "Wybrany", "Otwarta sesja ma wyraźne tło i znacznik aktywności, a jej gałąź w drzewie rozjaśnia pionową linię."],
  ["hover", "Najechany", "Najechanie lekko podnosi tło i odsłania ciche przyciski (zamykanie, uruchom, edytuj), bez przesuwania tekstu."],
  ["work", "Pracuje", "Stworek kręci się w pracy, znak stanu obraca się w zieleni, a czas liczy się w tabular-nums."],
  ["bg", "Pracuje w tle", "Wolniejsze tempo Stworka z trzema kropkami i dwoma łukami — od razu odróżnisz tło od aktywnej pracy."],
  ["wait", "Czeka na Ciebie", "Bursztyn, dymek Stworka z wykrzyknikiem i wpis na samej górze w bloku „Czeka na Ciebie” ze wszystkich projektów."],
  ["done", "Gotowe", "Po pracy nic nie kręci się w pętli: Stworek ma uśmiech i ptaszka, a nieprzeczytana sesja pogrubioną nazwę."],
  ["err", "Błąd", "Spłaszczony Stworek z krzyżykiem i różowy znak błędu. Błąd nie wchodzi do „Czeka na Ciebie” (zgodnie z UI.md)."],
  ["sleep", "Uśpiony", "Wyciszony wiersz (72% krycia), zero ruchu, Stworek z zamkniętymi oczami i półksiężyc stanu."],
  ["remote", "Inny komputer", "Nagłówek zdalnego komputera (Mac Studio · biuro) oraz ikona chmury w drugim wierszu obok modelu."],
  ["subs", "Z podsesjami", "Wiersz z przyciskiem zwijania podsesji, wcięciem co 16 px z „↳”, pomocnikiem oraz zwiniętym paskiem liczników."],
  ["folded", "Zwinięta gałąź", "Zwinięty projekt i gałąź z aktywną sesją w środku świecą delikatnie akcentem, a kropka mówi o stanie ukrytych sesji."],
  ["long", "Bardzo długa nazwa", "Nazwa dostaje cały pierwszy wiersz, a długi skrót (Ctrl+Shift+1) ustępuje nazwie w drugim wierszu i znika bez ucinania."],
  ["many40", "40 sesji naraz", "Pełne drzewo z 40 sesjami i wieloma kartami u góry — widać gęstość, skanowanie wzrokiem i płynne przewijanie."],
  ["narrow", "Wąski pasek", "Zwężony pasek boczny (212 px) i ciasny pasek kart: najpierw znika skrót i „główna”, potem nazwa skraca się z wielokropkiem."],
];

/** Jeden wiersz sesji w drzewie: zachowuje WSZYSTKIE obecne dane i przyciski z sessions.tpl.html. */
export function sessionRow({
  id = "s1",
  who = "claude",
  title = "Naprawa wolnej listy zamówień",
  st = "work",
  model = "Opus 5.6",
  age = "2 min",
  key = "⌘1",
  lead = false,
  cloud = false,
  cache = "",
  crown = false,
  muted = false,
  unread = false,
  active = false,
  hover = false,
  depth = 0,
  hasFold = false,
  foldOpen = true,
  closeable = false,
} = {}) {
  const slept = st === "sleep";
  return `<div class="s6-item-row" data-depth="${depth}">
    ${depth > 0 ? '<span class="s6-branch" aria-hidden="true">↳</span>' : ""}
    <button type="button" class="s6-item${hover ? " is-hover" : ""}" data-id="${id}" data-st="${st}" aria-current="${active ? "true" : "false"}" data-unread="${unread ? "true" : "false"}" data-slept="${slept ? "true" : "false"}" title="${title}${key ? ` (${key})` : ""}">
      <span class="s6-face">${stw(who, 22, st)}${crown ? `<span class="s6-crown" title="Kierownik">${svg(IC.crown, 12)}</span>` : ""}</span>
      <span class="s6-body">
        <span class="s6-line1">
          <span class="s6-title">${title}</span>
          ${muted ? `<span class="s6-muted-ic" title="Powiadomienia wyciszone">${svg(IC.mute, 12)}</span>` : ""}
          ${stateMark(st)}
        </span>
        <span class="s6-fit">
          <span class="s6-meta">
            ${lead ? '<span class="s6-lead">główna</span><span class="s6-sep">·</span>' : ""}
            ${cloud ? `<span class="s6-cloud" title="Pracuje na innym komputerze / w chmurze">${svg(IC.cloud, 12)}</span>` : ""}
            <span class="s6-model">${model}</span>
            ${age ? `<span class="s6-sep">·</span><span class="s6-age">${age}</span>` : ""}
            ${cache ? `<span class="s6-cache" title="Pamięć podręczna kontekstu">${cache}</span>` : ""}
          </span>
          ${key ? `<span class="s6-key">${key}</span>` : ""}
        </span>
      </span>
    </button>
    ${hasFold ? `<button type="button" class="s6-icbtn s6-foldbtn" aria-expanded="${foldOpen}" aria-label="${foldOpen ? "Zwiń podsesje" : "Rozwiń podsesje"}" title="${foldOpen ? "Zwiń podsesje" : "Rozwiń podsesje"}">${svg(IC.chev, 13)}</button>` : ""}
    ${closeable ? `<button type="button" class="s6-icbtn s6-closebtn" aria-label="Zamknij sesję ${title}" title="Zamknij sesję">${svg(IC.x, 12)}</button>` : ""}
  </div>`;
}

/** Karta u góry (ftab): stan + Stworek + nazwa (do 200 px) + skrót ustępujący nazwie + przycisk zamykania. */
export function topTab({ id = "t1", who = "claude", title = "Lista zamówień", st = "work", key = "⌘1", active = false, hover = false } = {}) {
  return `<div class="s6-tab${hover ? " is-hover" : ""}" data-tab="${id}" data-st="${st}" data-on="${active ? "true" : "false"}">
    <button type="button" class="s6-tab-main" aria-pressed="${active ? "true" : "false"}" title="${title}${key ? ` (${key})` : ""}">
      ${stateMark(st)}
      ${stw(who, 18, st)}
      <span class="s6-fit s6-tab-fit"><span class="s6-tab-title">${title}</span>${key ? `<span class="s6-key">${key}</span>` : ""}</span>
    </button>
    <button type="button" class="s6-tab-x" aria-label="Zamknij i zakończ ${title}" title="Zamknij i zakończ sesję">${svg(IC.x, 12)}</button>
  </div>`;
}

/** Blok „Czeka na Ciebie” nad drzewem (z WaitingList.tsx). */
export function waitingBlock(rows, { rest = 0 } = {}) {
  return `<section class="s6-wait" aria-label="Czeka na Ciebie">
    <header class="s6-wait-hd"><span class="s6-wait-dot"></span><b>Czeka na Ciebie</b><span class="s6-wait-num">${rows.length + rest}</span></header>
    <ul class="s6-wait-list">${rows.map((r) => `<li><button type="button" class="s6-wait-row${r.hover ? " is-hover" : ""}" data-open="${r.id}">
      ${stw(r.who, 20, "wait")}
      <span class="s6-wait-two">
        <span class="s6-wait-top"><b>${r.name}</b><span class="s6-wait-place">${r.place}</span><span class="s6-wait-since">${r.since}</span></span>
        <span class="s6-wait-asks">${r.asks}</span>
      </span>
    </button></li>`).join("")}</ul>
    ${rest > 0 ? `<button type="button" class="s6-wait-more">Jeszcze ${rest}</button>` : ""}
  </section>`;
}

/** Wiersz w liście Rozmów (z rozmowa.css). */
export function convRow({ who = "claude", title = "Plan wydania 2.4 i checklista", preview = "Zostały dwa testy migracji…", time = "14:22", st = "rest", active = false, hover = false } = {}) {
  return `<div class="s6-conv${hover ? " is-hover" : ""}" data-active="${active ? "true" : "false"}" data-st="${st}">
    <button type="button" class="s6-conv-main" aria-current="${active ? "true" : "false"}">
      ${stw(who, 20, st)}
      <span class="s6-conv-txt">
        <span class="s6-conv-top"><span class="s6-conv-title">${title}</span>${st !== "rest" ? stateMark(st) : ""}<span class="s6-conv-time">${time}</span></span>
        <span class="s6-conv-sub">${preview}</span>
      </span>
    </button>
    <div class="s6-conv-tools">
      <button type="button" class="s6-icbtn" aria-label="Przypnij rozmowę" title="Przypnij">${svg(IC.pin, 12)}</button>
      <button type="button" class="s6-icbtn" aria-label="Usuń rozmowę" title="Usuń">${svg(IC.trash, 12)}</button>
    </div>
  </div>`;
}

/** Wiersz w liście Botów (z bots.tsx). */
export function botRow({ who = "ceny", name = "Poranny przegląd cen", sub = "Codziennie 08:30 · sklep-demo", st = "rest", routine = "clock", muted = false, active = false, hover = false, unread = false } = {}) {
  return `<div class="s6-bot${hover ? " is-hover" : ""}" data-active="${active ? "true" : "false"}" data-unread="${unread ? "true" : "false"}" data-st="${st}">
    <button type="button" class="s6-bot-main" aria-current="${active ? "true" : "false"}">
      ${stw(who, 24, st)}
      <span class="s6-bot-meta">
        <span class="s6-bot-top">
          <span class="s6-bot-name">${name}</span>
          ${muted ? `<span class="s6-muted-ic" title="Wyciszony">${svg(IC.mute, 11)}</span>` : ""}
          ${routine ? `<span class="s6-bot-rut" title="Aktywna rutyna">${svg(routine === "zap" ? IC.zap : IC.clock, 11)}</span>` : ""}
          ${st !== "rest" ? stateMark(st) : ""}
        </span>
        <span class="s6-bot-sub">${sub}</span>
      </span>
    </button>
    <div class="s6-bot-acts">
      <button type="button" class="s6-icbtn" aria-label="Uruchom teraz ${name}" title="Uruchom teraz">${svg(IC.play, 11)}</button>
      <button type="button" class="s6-icbtn" aria-label="Edytuj ${name}" title="Edytuj">${svg(IC.edit, 12)}</button>
      <button type="button" class="s6-icbtn" aria-label="Usuń ${name}" title="Usuń">${svg(IC.trash, 12)}</button>
    </div>
  </div>`;
}

/** Buduje zawartość głównej sceny dla konkretnego z 14 stanów. */
export function stageFor(state, variant = "a") {
  const isNarrow = state === "narrow";
  const isMany = state === "many40";
  const keyWin = state === "long" ? "Ctrl+Shift+1" : "⌘1";

  const tabBar = (tabs) => `<div class="s6-tabbar">
    <button type="button" class="s6-icbtn" aria-label="Ukryj drzewo" title="Ukryj drzewo">${svg(IC.sidebar, 14)}</button>
    <div class="s6-tabs">${tabs.map(topTab).join("")}</div>
    <button type="button" class="s6-icbtn" aria-label="Nowa karta ⌘D" title="Nowa karta ⌘D">${svg(IC.plus, 14)}</button>
    <button type="button" class="s6-icbtn" aria-label="Podziel widok" title="Podziel widok">${svg(IC.split, 14)}</button>
  </div>`;

  // Scena specjalna: 40 sesji naraz
  if (isMany) {
    const agents = ["claude", "codex", "antigravity", "mistral", "opencode", "grok", "gemini", "shell"];
    const sts = ["work", "wait", "bg", "done", "rest", "err", "sleep", "work", "done", "rest"];
    const projects = [
      ["sklep-demo", "main", "#5CC292", 14],
      ["desk-2.0", "wf/wyglad/wlasny-ui", "#8EA8CF", 16],
      ["crm-panel", "fix/faktury", "#DEB055", 10],
    ];
    let n = 0;
    const treeHtml = projects.map(([proj, br, col, cnt]) => {
      const rows = Array.from({ length: cnt }, (_, j) => {
        n++;
        const st = n === 1 ? "wait" : n === 2 ? "work" : sts[(n * 3 + j) % sts.length];
        const who = agents[(n + j) % agents.length];
        return sessionRow({
          id: `m-${n}`, who, st, active: n === 2, lead: j === 0,
          title: `Zadanie #${n}: ${["Lista zamówień", "Testy koszyka", "Migracja bazy", "Poprawka stylów", "Kontrast motywów", "Import faktur", "Skróty klawiszy", "Kopia zapasowa"][(n - 1) % 8]}`,
          model: ["Opus 5.6", "Codex 5.3", "Neon High", "Vibe 2", "OpenCode"][n % 5],
          age: n < 10 ? `${n} min` : `${n} min`,
          key: n <= 9 ? `⌘${n}` : "",
          unread: st === "done" && n % 2 === 0,
        });
      }).join("");
      return `<div class="s6-proj"><button type="button" class="s6-proj-btn" aria-expanded="true">${svg(IC.chev, 12)}<span class="s6-proj-ic" style="color:${col}">${svg(IC.folder, 14)}</span><span class="s6-proj-name">${proj}</span><span class="s6-badge">${cnt}</span></button><button type="button" class="s6-icbtn" title="Nowa sesja">${svg(IC.plus, 13)}</button></div>
        <div class="s6-node" data-on="${proj === "sklep-demo"}"><div class="s6-work-row"><button type="button" class="s6-work" aria-expanded="true"><span class="s6-wdot" style="background:${col}"></span><span>${br}</span>${br === "main" ? '<span class="s6-wtag">główny</span>' : ""}</button><button type="button" class="s6-icbtn" title="Zamknij sesje w worktree">${svg(IC.x, 11)}</button></div>${rows}</div>`;
    }).join("");

    return `<div class="s6-showcase s6-many-wrap" data-sv="${variant}">
      ${tabBar([
        { id: "m1", who: "claude", title: "Lista zamówień", st: "wait", key: "⌘1" },
        { id: "m2", who: "codex", title: "Testy koszyka", st: "work", key: "⌘2", active: true },
        { id: "m3", who: "antigravity", title: "Migracja bazy", st: "bg", key: "⌘3" },
        { id: "m4", who: "mistral", title: "Poprawka stylów", st: "done", key: "⌘4" },
        { id: "m5", who: "opencode", title: "Kontrast motywów", st: "err", key: "⌘5" },
        { id: "m6", who: "grok", title: "Import faktur", st: "rest", key: "⌘6" },
      ])}
      <div class="s6-many-cols">
        <div class="s6-side s6-side-many">
          <div class="s6-side-hd"><b>Sesje</b><span class="s6-badge">40</span></div>
          ${waitingBlock([
            { id: "m-1", who: "claude", name: "Zadanie #1: Lista zamówień", place: "sklep-demo", since: "4 min", asks: "Publikacja paczki · hamulec pyta o zgodę" },
            { id: "m-11", who: "mistral", name: "Zadanie #11: Poprawka stylów", place: "desk-2.0", since: "1 min", asks: "Uruchomić migrację SQL na bazie testowej?" },
          ], { rest: 2 })}
          <div class="s6-tree s6-tree-scroll">${treeHtml}</div>
        </div>
        <div class="s6-many-info">
          <div class="s6-card-block">
            <div class="s6-subh">Co widać przy 40 sesjach naraz</div>
            <ul class="s6-pts">
              <li><b>„Czeka na Ciebie”</b> wyciąga 4 czekające sesje ze wszystkich 3 projektów ponad przewijane drzewo.</li>
              <li><b>Pionowy rytm</b> nie rozpada się: w 16–22 px Stworki nie rysują ziarna ani cieni, więc przewijanie 40 wierszy jest płynne.</li>
              <li><b>Karty u góry</b> przewijają się poziomo, zachowując pełną czytelność nazwy i przycisk zamykania.</li>
            </ul>
          </div>
          <div class="s6-card-block">
            <div class="s6-subh">Wiersze rozmów i botów w tym samym języku</div>
            ${convRow({ who: "claude", title: "Plan wydania 2.4 i checklista", preview: "Zostały 2 testy migracji", time: "14:22", st: "work", active: true })}
            ${botRow({ who: "ceny", name: "Poranny przegląd cen", sub: "Codziennie 08:30 · 14 zmian", st: "done", unread: true })}
          </div>
        </div>
      </div>
    </div>`;
  }

  // Pozostałe 13 stanów: pełny zestaw 4 elementów (Karty u góry, Drzewo Sesji + Czeka na Ciebie, Rozmowy, Boty)
  const mainSt = ["work", "bg", "wait", "done", "err", "sleep"].includes(state) ? state : state === "selected" ? "work" : "work";
  const isHover = state === "hover";
  const isSelected = state === "selected";
  const isRemote = state === "remote";
  const isSubs = state === "subs";
  const isFolded = state === "folded";
  const isLong = state === "long";

  const focusTitle = isLong
    ? "Naprawa bardzo długiego zapytania zamówień w panelu księgowości B2B 2026"
    : isRemote
    ? "Indeksowanie katalogu na Mac Studio"
    : "Naprawa wolnej listy zamówień";

  const tabs = [
    { id: "t1", who: "claude", title: focusTitle, st: mainSt, key: keyWin, active: true, hover: false },
    { id: "t2", who: "codex", title: isLong ? "Testy integracyjne koszyka, rabatów i fakturowania" : "Testy koszyka", st: isHover ? "work" : "bg", key: isLong ? "Ctrl+Shift+2" : "⌘2", hover: isHover },
    { id: "t3", who: "mistral", title: "Publikacja cennika", st: "wait", key: isLong ? "Ctrl+Shift+3" : "⌘3" },
    { id: "t4", who: "opencode", title: "Migracja SQL", st: "err", key: isLong ? "Ctrl+Shift+4" : "⌘4" },
  ];

  const waitingRows = [
    { id: "w1", who: "claude", name: isLong ? focusTitle : "Naprawa wolnej listy zamówień", place: "sklep-demo", since: "4 min", asks: "Opublikować nową paczkę @desk/orders?", hover: isHover },
    { id: "w2", who: "mistral", name: "Publikacja cennika", place: isFolded ? "crm-panel (zwinięty)" : "crm-panel", since: "1 min", asks: "Usunąć 12 nieaktualnych rekordów?" },
  ];

  const subRows = isSubs
    ? `${sessionRow({ id: "sub1", who: "codex", title: "Znajdź inne miejsca z wolnym zapytaniem", st: "done", model: "Codex 5.3", age: "0:41", key: "", depth: 1 })}
       ${sessionRow({ id: "sub2", who: "antigravity", title: "Dopisz testy regresyjne listy", st: "work", model: "Neon High", age: "1:02", key: "", depth: 1 })}
       <button type="button" class="s6-helper" data-depth="1"><span class="s6-branch">↳</span><span class="s6-hwho">Pomocnik · Vibe</span><span class="s6-htask">Mierzy czas po zmianie</span><span class="s6-hage">0:36</span></button>
       <button type="button" class="s6-under" data-holds="true"><span class="s6-branch">↳</span><span>Zwinięte podsesje</span><span class="s6-badge">3</span><span class="s6-grow"></span>${stateMark("work")}<span class="s6-un">1</span>${stateMark("wait")}<span class="s6-un">1</span>${stateMark("done")}<span class="s6-un">1</span></button>`
    : "";

  const hostHeader = isRemote
    ? `<button type="button" class="s6-host" aria-expanded="true">${svg(IC.host, 14)}<span>Mac Studio</span><span class="s6-host-sub">biuro · połączony</span><span class="s6-badge">2</span>${svg(IC.chev, 12)}</button>`
    : "";

  const foldedSection = isFolded
    ? `<div class="s6-proj"><button type="button" class="s6-proj-btn" aria-expanded="false" aria-current="true">${svg(IC.chev, 12)}<span class="s6-proj-ic" style="color:var(--amber)">${svg(IC.folder, 14)}</span><span class="s6-proj-name">crm-panel</span><span class="s6-wdot" style="background:var(--amber)" title="Czeka na Ciebie"></span><span class="s6-key">⌘→</span></button></div>
       <div class="s6-node" data-on="true"><div class="s6-work-row"><button type="button" class="s6-work" aria-expanded="false" aria-current="true"><span class="s6-wdot" style="background:var(--emerald)"></span><span>feat/eksport-vat</span><span class="s6-badge">3</span><span class="s6-grow"></span>${svg(IC.chev, 12)}</button></div></div>`
    : "";

  const sideTree = `<div class="s6-side${isNarrow ? " is-narrow" : ""}">
    <div class="s6-side-hd"><b>Sesje</b><span class="s6-badge">${isSubs ? "6" : "4"}</span><span class="s6-grow"></span><button type="button" class="s6-icbtn" title="Nowa sesja">${svg(IC.plus, 14)}</button></div>
    ${(state === "wait" || state === "folded" || state === "selected" || state === "hover" || state === "long" || state === "narrow") ? waitingBlock(waitingRows, { rest: state === "wait" ? 2 : 0 }) : ""}
    <div class="s6-tree">
      ${hostHeader}
      <div class="s6-proj"><button type="button" class="s6-proj-btn" aria-expanded="true">${svg(IC.chev, 12)}<span class="s6-proj-ic" style="color:var(--emerald)">${svg(IC.folder, 14)}</span><span class="s6-fit"><span class="s6-proj-name">sklep-demo</span><span class="s6-key">${isLong ? "Ctrl+Shift+→" : "⌘→"}</span></span></button><button type="button" class="s6-icbtn" title="Nowa sesja w sklep-demo">${svg(IC.plus, 13)}</button></div>
      <div class="s6-node" data-on="true">
        <div class="s6-work-row"><button type="button" class="s6-work" aria-expanded="true"><span class="s6-wdot" style="background:${mainSt === "wait" ? "var(--amber)" : mainSt === "err" ? "var(--rose)" : "var(--emerald)"}"></span><span>main</span><span class="s6-wtag">główny</span><span class="s6-grow"></span>${svg(IC.chev, 12)}</button><button type="button" class="s6-icbtn" title="Zamknij sesje w worktree">${svg(IC.x, 11)}</button></div>
        ${sessionRow({
          id: "s1", who: "claude", title: focusTitle, st: mainSt, model: "Opus 5.6", age: "2 min",
          key: keyWin, lead: true, cloud: isRemote, cache: mainSt === "work" ? "4:12" : "",
          crown: isSubs || isSelected, unread: mainSt === "done", active: !isHover, hover: isHover,
          hasFold: isSubs, foldOpen: true, closeable: isHover,
        })}
        ${subRows}
        ${sessionRow({
          id: "s2", who: "codex", title: isLong ? "Weryfikacja długiej nazwy podzadania w drugim wierszu bez ucinania" : "Testy koszyka i rabatów",
          st: isHover ? "work" : state === "bg" ? "bg" : "bg", model: "Codex 5.3", age: "0:48",
          key: isLong ? "Ctrl+Shift+2" : "⌘2", muted: state === "sleep", hover: false,
        })}
        ${sessionRow({
          id: "s3", who: "opencode", title: "Migracja na PostgreSQL 17",
          st: state === "err" ? "err" : state === "sleep" ? "sleep" : "done", model: "OpenCode", age: "14 min",
          key: isLong ? "Ctrl+Shift+3" : "⌘3", unread: state === "done",
        })}
      </div>
      ${foldedSection}
    </div>
  </div>`;

  const otherLists = `<div class="s6-others">
    <div class="s6-card-block">
      <div class="s6-subh">Wiersze w Rozmowach</div>
      ${convRow({ who: "claude", title: isLong ? "Bardzo długi tytuł rozmowy o planie wdrożenia nowego cennika B2B 2026" : "Plan wydania 2.4 i checklista", preview: "Zostały dwa testy migracji i podgląd mobilny", time: "14:22", st: mainSt, active: !isHover, hover: isHover })}
      ${convRow({ who: "gemini", title: "Porównanie ofert kurierów", preview: "Zebrałem 4 cenniki w tabeli", time: "wczoraj", st: "rest" })}
    </div>
    <div class="s6-card-block">
      <div class="s6-subh">Wiersze w Botach</div>
      ${botRow({ who: "ceny", name: isLong ? "Bot porannego przeglądu cen i marż w sklepie B2B" : "Poranny przegląd cen", sub: mainSt === "err" ? "Błąd połączenia z enova · 08:31" : "Codziennie 08:30 · sklep-demo", st: mainSt, routine: "clock", active: !isHover, hover: isHover, unread: mainSt === "done" })}
      ${botRow({ who: "raporty", name: "Raporty zwrotów", sub: "Gdy przyjdzie zgłoszenie · wyciszony", st: state === "sleep" ? "sleep" : "bg", routine: "zap", muted: true })}
    </div>
  </div>`;

  return `<div class="s6-showcase${isNarrow ? " is-narrow-stage" : ""}" data-sv="${variant}">
    ${tabBar(tabs)}
    <div class="s6-grid2">${sideTree}${otherLists}</div>
  </div>`;
}

/** Zwarty podgląd „Dziś w Desku” (wariant 0) do lewej karty porównania — ten sam wybrany stan. */
export function todayCompact(state) {
  const st = ["work", "bg", "wait", "done", "err", "sleep"].includes(state) ? state : "work";
  const isLong = state === "long";
  const isHover = state === "hover";
  const isRemote = state === "remote";
  const title = isLong ? "Naprawa bardzo długiego zapytania zamówień w panelu księgowości B2B 2026" : "Naprawa wolnej listy zamówień";
  const key = isLong ? "Ctrl+Shift+1" : "⌘1";
  return `<div class="s6-today-wrap" data-sv="0">
    <div class="s6-tabbar">
      <div class="s6-tabs">
        ${topTab({ id: "o1", who: "claude", title, st, key, active: true })}
        ${topTab({ id: "o2", who: "codex", title: "Testy koszyka", st: "bg", key: isLong ? "Ctrl+Shift+2" : "⌘2", hover: isHover })}
      </div>
      <button type="button" class="s6-icbtn" title="Nowa karta">${svg(IC.plus, 13)}</button>
    </div>
    <div class="s6-side">
      ${state === "wait" || state === "selected" ? waitingBlock([{ id: "ow1", who: "claude", name: title, place: "sklep-demo", since: "4 min", asks: "Opublikować paczkę @desk/orders?" }]) : ""}
      <div class="s6-tree">
        ${sessionRow({ id: "os1", who: "claude", title, st, model: "Opus 5.6", age: "2 min", key, lead: true, cloud: isRemote, active: !isHover, hover: isHover })}
        ${sessionRow({ id: "os2", who: "codex", title: "Testy koszyka i rabatów", st: "bg", model: "Codex 5.3", age: "0:48", key: isLong ? "Ctrl+Shift+2" : "⌘2" })}
      </div>
    </div>
    <div class="s6-card-block">
      ${convRow({ who: "claude", title: "Plan wydania 2.4 i checklista", preview: "Zostały dwa testy migracji…", time: "14:22", st, active: !isHover, hover: isHover })}
      ${botRow({ who: "ceny", name: "Poranny przegląd cen", sub: "Codziennie 08:30 · sklep-demo", st, active: !isHover, hover: isHover })}
    </div>
  </div>`;
}

/** Prawdziwe otoczenie na dole: Drzewo Sesji + Czeka na Ciebie + Karty + Czat (Nić + karta zgody Latarnia + Zorza) + przełączane Rozmowy/Boty. */
export function fullEnv(variant = "a") {
  const steps = trail("a")
    .replace('data-s="work"', 'data-s="ask"')
    .replace("Claude pracuje", "Czeka na Ciebie")
    .replace("0:00", "0:37")
    .replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) =>
      `data-i="${i}"${k} data-st="${i < 3 ? "done" : i === "3" ? "run" : "todo"}"${i === "3" ? " data-last" : ""}`);

  const consent = `<section class="z" data-v="a" data-brake><div class="box0">${card("publish")}</div></section>`;
  const composer = field("s6-c", "a", true)
    .replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"')
    .replace(/(placeholder="[^"]*">)[^<]*/, "$1")
    .replace('class="send hide-d"', 'class="send hide-d" disabled');

  const envTabs = [
    { id: "e1", who: "claude", title: "Wolna lista zamówień", st: "wait", key: "⌘1", active: true },
    { id: "e2", who: "codex", title: "Testy koszyka i rabatów", st: "work", key: "⌘2" },
    { id: "e3", who: "antigravity", title: "Refaktor zapytań SQL", st: "bg", key: "⌘3" },
    { id: "e4", who: "mistral", title: "Publikacja cennika B2B", st: "done", key: "⌘4" },
  ];

  return `<div class="s6-env-app" data-sv="${variant}">
    <aside class="s6-side s6-env-side" aria-label="Drzewo sesji">
      <div class="s6-side-hd"><b>Sesje</b><span class="s6-badge">9</span><span class="s6-grow"></span><button type="button" class="s6-icbtn" title="Nowa sesja">${svg(IC.plus, 14)}</button></div>
      ${waitingBlock([
        { id: "e1", who: "claude", name: "Wolna lista zamówień", place: "sklep-demo", since: "4 min", asks: "Hamulec: publikacja paczki @desk/orders" },
        { id: "e5", who: "opencode", name: "Migracja bazy klientów", place: "crm-panel", since: "2 min", asks: "Uruchomić migrację SQL na bazie testowej?" },
      ])}
      <div class="s6-tree">
        <div class="s6-proj"><button type="button" class="s6-proj-btn" aria-expanded="true">${svg(IC.chev, 12)}<span class="s6-proj-ic" style="color:var(--emerald)">${svg(IC.folder, 14)}</span><span class="s6-fit"><span class="s6-proj-name">sklep-demo</span><span class="s6-key">⌘→</span></span></button><button type="button" class="s6-icbtn" title="Nowa sesja">${svg(IC.plus, 13)}</button></div>
        <div class="s6-node" data-on="true">
          <div class="s6-work-row"><button type="button" class="s6-work" aria-expanded="true"><span class="s6-wdot" style="background:var(--amber)"></span><span>main</span><span class="s6-wtag">główny</span><span class="s6-grow"></span>${svg(IC.chev, 12)}</button></div>
          ${sessionRow({ id: "e1", who: "claude", title: "Wolna lista zamówień", st: "wait", model: "Opus 5.6", age: "4 min", key: "⌘1", lead: true, crown: true, active: true, hasFold: true, foldOpen: true })}
          ${sessionRow({ id: "e1a", who: "codex", title: "Sprawdź inne miejsca z zapytaniem", st: "done", model: "Codex 5.3", age: "0:41", key: "", depth: 1 })}
          ${sessionRow({ id: "e2", who: "codex", title: "Testy koszyka i rabatów", st: "work", model: "Codex 5.3", age: "0:48", key: "⌘2", cache: "3:40" })}
          ${sessionRow({ id: "e3", who: "antigravity", title: "Refaktor zapytań SQL", st: "bg", model: "Neon High", age: "6 min", key: "⌘3" })}
          ${sessionRow({ id: "e4", who: "mistral", title: "Publikacja cennika B2B", st: "done", model: "Vibe 2", age: "14 min", key: "⌘4", unread: true })}
        </div>
        <div class="s6-proj"><button type="button" class="s6-proj-btn" aria-expanded="false">${svg(IC.chev, 12)}<span class="s6-proj-ic" style="color:var(--amber)">${svg(IC.folder, 14)}</span><span class="s6-proj-name">crm-panel</span><span class="s6-wdot" style="background:var(--amber)" title="Czeka na Ciebie"></span></button></div>
        <button type="button" class="s6-host" aria-expanded="true" style="margin-top:8px">${svg(IC.host, 14)}<span>Mac Studio</span><span class="s6-host-sub">biuro</span><span class="s6-badge">2</span>${svg(IC.chev, 12)}</button>
        <div class="s6-node" data-on="false">
          ${sessionRow({ id: "e6", who: "opencode", title: "Indeksowanie zdjęć", st: "err", model: "OpenCode", age: "11 min", key: "⌘5", cloud: true })}
          ${sessionRow({ id: "e7", who: "shell", title: "Stary serwer testowy", st: "sleep", model: "Terminal", age: "wczoraj", key: "", cloud: true })}
        </div>
      </div>
      <div class="s6-side-foot"><button type="button" class="s6-foot-btn">${svg(IC.plus, 14)}Nowy worktree</button></div>
    </aside>
    <div class="s6-env-main">
      <div class="s6-tabbar">
        <div class="s6-tabs">${envTabs.map(topTab).join("")}</div>
        <button type="button" class="s6-icbtn s6-restore-tabs" hidden title="Przywróć zamknięte karty">↺</button>
        <button type="button" class="s6-icbtn" title="Nowa karta ⌘D">${svg(IC.plus, 14)}</button>
      </div>
      <div class="s6-env-chat">
        <div class="s6-env-msgs">
          <div class="me">Popraw wolną listę zamówień i opublikuj poprawkę paczki @desk/orders.</div>
          ${steps}
        </div>
        <div class="s6-env-foot">
          ${consent}
          ${composer}
        </div>
      </div>
    </div>
  </div>
  <div class="s6-env-extra" data-sv="${variant}">
    <section class="box">
      <p class="cap0"><b>Lista Rozmów</b><br><span class="muted">Ten sam rytm wiersza i ciche akcje przy najechaniu</span></p>
      <div class="s6-stack">
        ${convRow({ who: "claude", title: "Plan wydania 2.4 i checklista", preview: "Zostały dwa testy migracji…", time: "14:22", st: "work", active: true })}
        ${convRow({ who: "gemini", title: "Opis nowych kart dla klienta", preview: "Wersja krótka i wersja do maila", time: "11:05", st: "done" })}
        ${convRow({ who: "codex", title: "Szybkie pytanie o indeks SQL", preview: "Wystarczy indeks na (order_id, created_at)", time: "wczoraj", st: "rest" })}
      </div>
    </section>
    <section class="box">
      <p class="cap0"><b>Lista Botów</b><br><span class="muted">Stworki z oczami, rutyna i przyciski Uruchom / Edytuj / Usuń</span></p>
      <div class="s6-stack">
        ${botRow({ who: "ceny", name: "Poranny przegląd cen", sub: "Codziennie 08:30 · sklep-demo", st: "work", routine: "clock", active: true })}
        ${botRow({ who: "raporty", name: "Raporty zwrotów", sub: "Gdy przyjdzie zgłoszenie · 2 nowe", st: "done", routine: "zap", unread: true })}
        ${botRow({ who: "testy", name: "Nocne testy sklepu", sub: "Błąd w koszyk.test.ts · 03:12", st: "err", routine: "clock" })}
        ${botRow({ who: "kopie", name: "Kopie zapasowe", sub: "Uśpiony · ostatnio w niedzielę", st: "sleep", routine: "", muted: true })}
      </div>
    </section>
  </div>`;
}
