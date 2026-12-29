// Awatary i stany agenta (Własny UI 4): 9 własnych kształtów, 10 stanów, 3 warianty + „dziś w Desku” i prawdziwe otoczenie.
import { field } from "../pole-pisania/field.mjs";
import { trail } from "../kroki/steps.mjs";

export const SHAPES = {
  clover: "M50 11C62 11 69 20 71 29C80 31 89 38 89 50C89 62 80 69 71 71C69 80 62 89 50 89C38 89 31 80 29 71C20 69 11 62 11 50C11 38 20 31 29 29C31 20 38 11 50 11Z",
  cushion: "M50 12C76 12 88 23 88 50C88 77 76 88 50 88C24 88 12 77 12 50C12 23 24 12 50 12Z",
  spark: "M50 9C59 9 63 26 70 32C76 38 91 41 91 50C91 59 76 62 70 68C63 74 59 91 50 91C41 91 37 74 30 68C24 62 9 59 9 50C9 41 24 38 30 32C37 26 41 9 50 9Z",
  star: "M50 10C58 10 62 24 68 28C75 32 89 30 91 38C93 46 82 55 80 62C78 70 84 82 77 87C70 92 58 84 50 84C42 84 30 92 23 87C16 82 22 70 20 62C18 55 7 46 9 38C11 30 25 32 32 28C38 24 42 10 50 10Z",
  bloom: "M50 11C59 11 65 18 68 24C75 22 84 26 86 35C89 43 85 50 81 55C85 61 85 71 78 78C71 84 62 83 56 80C53 86 45 89 37 87C29 85 24 78 24 71C16 69 11 61 12 52C13 44 19 38 24 35C22 28 26 19 35 16C41 14 45 11 50 11Z",
  drop: "M52 13C73 13 88 29 88 50C88 71 72 87 50 87C41 87 33 84 26 80C19 84 13 85 12 82C11 79 15 73 17 66C14 61 12 55 12 49C12 28 30 13 52 13Z",
  pebble: "M55 13C73 12 88 28 87 49C86 71 70 87 48 87C27 87 12 73 13 53C14 33 34 14 55 13Z",
  dome: "M50 15C73 15 89 31 89 54C89 74 75 85 50 85C25 85 11 74 11 54C11 31 27 15 50 15Z",
  orb: "M50 12C71 12 88 29 88 50C88 71 71 88 50 88C29 88 12 71 12 50C12 29 29 12 50 12Z",
};

export const WHO = [
  { id: "claude", name: "Claude", group: "Agent", shape: "clover", shapeName: "koniczyna", lag: "0s" },
  { id: "codex", name: "Codex", group: "Agent", shape: "cushion", shapeName: "poduszka", lag: "-0.7s" },
  { id: "antigravity", name: "Antigravity", group: "Agent", shape: "spark", shapeName: "iskra", lag: "-1.3s" },
  { id: "vibe", name: "Vibe", group: "Agent", shape: "star", shapeName: "gwiazda", lag: "-0.4s" },
  { id: "opencode", name: "OpenCode", group: "Agent", shape: "bloom", shapeName: "kwiat", lag: "-1.8s" },
  { id: "bot-morning", name: "Bot Poranny", group: "Bot", shape: "drop", shapeName: "dymek", lag: "-1.1s" },
  { id: "bot-crm", name: "Bot CRM", group: "Bot", shape: "pebble", shapeName: "kamyk", lag: "-2.1s" },
  { id: "bot-pr", name: "Bot PR", group: "Bot", shape: "dome", shapeName: "kopuła", lag: "-0.9s" },
  { id: "session", name: "Sesja", group: "Sesja", shape: "orb", shapeName: "kula", lag: "-1.5s" },
];

export const STATES = [
  ["rest", "Spoczynek", "Nic się nie rusza — 0 animacji. Mieniące się warstwy stoją jako spokojna, miękka forma, bez znaczka."],
  ["work", "Pracuje", "Chmury światła płyną w środku (tylko transform i opacity), oczy rozglądają się na boki, a w rogu kręci się otwarty łuk."],
  ["bg", "Pracuje w tle", "Wolniejsze, cichsze mienienie (5,6 s) i spokojne spojrzenie. Dwa przeciwległe łuki odróżniają pracę w tle bez koloru."],
  ["think", "Myśli", "Fioletowa fala światła (ta sama rola co w Zorzy), oczy patrzą lekko w górę, a w rogu stoją trzy kropki."],
  ["speak", "Mówi", "Ciało i mała buźka pulsują miękko w rytmie głosu, światło nabiera zieleni, a znaczek pokazuje trzy słupki fali."],
  ["listen", "Słucha", "Skupione, otwarte oczy i delikatna fala nasłuchu z akcentu motywu. Znaczek mikrofonu / fal czytelny bez ruchu."],
  ["ask", "Czeka na Ciebie", "Dwa wyraźne skinienia i długa przerwa (ten sam rytm co w UI.md), ciepły bursztynowy błysk i wykrzyknik w rogu."],
  ["done", "Gotowe", "Po pracy jedno krótkie mrugnięcie i cisza — zero pętli. Oczy lekko uśmiechnięte, w rogu stały ptaszek."],
  ["error", "Błąd", "Stoi bez ruchu i przygasa. Oczy zmieniają się w małe krzyżyki, a w rogu stoi różowy krzyżyk — czytelne w 16 px."],
  ["sleep", "Uśpiony", "Spokojny, wyciszony (64% krycia), zero ruchu. Oczy zamknięte w dwie poziome kreski, w rogu półksiężyc."],
];

export const STATE_LABELS = Object.fromEntries(STATES.map(([k, n]) => [k, n]));

const WHO_MAP = Object.fromEntries(WHO.map((w) => [w.id, w]));

export function av(whoId, { size = 40, state = "work", variant = "a", fixed = false, lag, label } = {}) {
  const w = WHO_MAP[whoId] ?? WHO_MAP.claude;
  const sz = typeof size === "number" ? size : 40;
  const tier = sz <= 16 ? "16" : sz <= 22 ? "20" : sz <= 32 ? "28" : sz <= 56 ? "40" : "88";
  const lg = lag ?? w.lag;
  const aria = label ? ` role="img" aria-label="${label}"` : ` aria-hidden="true"`;
  return `<span class="av4" data-v="${variant}" data-who="${w.id}" data-shape="${w.shape}" data-st="${state}" data-tier="${tier}"${fixed ? " data-fixed" : ""} style="--sz:${sz}px;--lag:${lg}"${aria}><span class="av4-halo"></span><span class="av4-tile"><span class="av4-body"><span class="av4-fill"><i class="av4-c1"></i><i class="av4-c2"></i><i class="av4-c3"></i></span><span class="av4-face"><i class="av4-e av4-el"></i><i class="av4-e av4-er"></i><i class="av4-m"></i></span></span></span><span class="av4-badge"></span></span>`;
}

// Obecne ikony „Dziś w Desku” (odwzorowanie apps/desktop/src/components/AgentAvatar.tsx)
const TODAY_BRAND = {
  claude: `<svg viewBox="0 0 24 24" fill="none"><g stroke="#D97757" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="12" x2="12" y2="2.6"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(30 12 12)"/><line x1="12" y1="12" x2="12" y2="2.6" transform="rotate(60 12 12)"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(90 12 12)"/><line x1="12" y1="12" x2="12" y2="2.6" transform="rotate(120 12 12)"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(150 12 12)"/><line x1="12" y1="12" x2="12" y2="2.6" transform="rotate(180 12 12)"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(210 12 12)"/><line x1="12" y1="12" x2="12" y2="2.6" transform="rotate(240 12 12)"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(270 12 12)"/><line x1="12" y1="12" x2="12" y2="2.6" transform="rotate(300 12 12)"/><line x1="12" y1="12" x2="12" y2="4.6" transform="rotate(330 12 12)"/></g></svg>`,
  codex: `<svg viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.55"><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4"/><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4" transform="rotate(60 12 12)"/><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4" transform="rotate(120 12 12)"/><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4" transform="rotate(180 12 12)"/><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4" transform="rotate(240 12 12)"/><rect x="8.6" y="2.8" width="6.8" height="12.2" rx="3.4" transform="rotate(300 12 12)"/></g></svg>`,
  antigravity: `<svg viewBox="0 0 24 24" fill="none"><path d="M5.5 19.5C8 14.5 10 5 12 5C14 5 16 14.5 18.5 19.5C16.2 16.8 14.2 15.2 12 15.2C9.8 15.2 7.8 16.8 5.5 19.5Z" fill="#60A5FA"/></svg>`,
  vibe: `<svg viewBox="0 0 24 24" fill="none"><path fill="#FFD800" d="M2 3h4v4H2zM18 3h4v4h-4z"/><path fill="#FFAF00" d="M2 7h8v3.5H2zM14 7h8v3.5h-8z"/><path fill="#FF8205" d="M2 10.5h20V14H2z"/><path fill="#FA500F" d="M2 14h4v3.5H2zM10 14h4v3.5h-4zM18 14h4v3.5h-4z"/><path fill="#E10500" d="M2 17.5h4V21H2zM18 17.5h4V21h-4z"/></svg>`,
  opencode: `<svg viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="2.5" stroke="currentColor" stroke-width="2"/><rect x="9" y="9" width="6" height="6" rx="0.8" fill="currentColor"/></svg>`,
  session: `<svg viewBox="0 0 24 24" fill="none"><g stroke="var(--fg-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 7 5 5-5 5"/><path d="M13 17h6"/></g></svg>`,
};

const TODAY_BOT_COLOR = {
  "bot-morning": ["#DC768C", "#F2B6C3", "#9C4256", SHAPES.bloom],
  "bot-crm": ["#699B74", "#A8CCB0", "#3E6B48", SHAPES.pebble],
  "bot-pr": ["#5A8BB3", "#9DC2E0", "#355C7C", SHAPES.dome],
};

export function todayAv(whoId, state = "work") {
  const mapped = state === "error" ? "error" : state === "speak" ? "speaking" : state === "ask" ? "waiting" : (state === "work" || state === "bg" || state === "think" || state === "listen") ? "thinking" : "idle";
  if (TODAY_BRAND[whoId]) {
    return `<span class="t-av t-av--brand" data-st="${mapped}"><span class="t-av-ring"></span><span class="t-av-mk">${TODAY_BRAND[whoId]}</span></span>`;
  }
  const [c1, , , path] = TODAY_BOT_COLOR[whoId] ?? TODAY_BOT_COLOR["bot-crm"];
  return `<span class="t-av t-av--bot" data-st="${mapped}" style="--tb:${c1}"><svg viewBox="0 0 100 100" aria-hidden="true"><path d="${path}" fill="${c1}"/><ellipse cx="39" cy="48" rx="4.2" ry="6.2" fill="#1E1B18"/><ellipse cx="61" cy="48" rx="4.2" ry="6.2" fill="#1E1B18"/></svg></span>`;
}

export const SESSION_ROWS = [
  { group: "Czeka na Ciebie", title: "Naprawa wolnej listy zamówień", who: "claude", model: "Opus 5.6", st: "ask", time: "2 min", key: "⌘1", active: true, unread: true },
  { group: "sklep-demo", title: "Testy koszyka i rabatów", who: "codex", model: "Codex 5.3", st: "work", time: "0:48", key: "⌘2" },
  { group: "sklep-demo", title: "Refaktor zapytań SQL", who: "antigravity", model: "Neon High", st: "think", time: "0:19", key: "⌘3" },
  { group: "sklep-demo", title: "Rozmowa głosowa: plan wydania", who: "claude", model: "Na żywo", st: "speak", time: "1:12", key: "⌘4" },
  { group: "sklep-demo", title: "Notatka głosowa ze spotkania", who: "vibe", model: "Vibe 2", st: "listen", time: "0:06", key: "⌘5" },
  { group: "sklep-demo", title: "Indeksowanie dokumentacji", who: "opencode", model: "OpenCode", st: "bg", time: "4 min", key: "⌘6" },
  { group: "desk-2.0", title: "Migracja bazy na PostgreSQL 17", who: "codex", model: "Codex 5.3", st: "error", time: "11 min", key: "⌘7" },
  { group: "desk-2.0", title: "Sprawdzenie kontrastu motywów", who: "antigravity", model: "Neon High", st: "done", time: "14 min", key: "⌘8" },
  { group: "desk-2.0", title: "Szkic architektury v2", who: "session", model: "Terminal", st: "rest", time: "1 godz.", key: "⌘9" },
  { group: "Boty", title: "Przegląd PR #412 · bezpieczeństwo", who: "bot-pr", model: "Bot PR", st: "bg", time: "3 min" },
  { group: "Boty", title: "Poranny skrót zgłoszeń klientów", who: "bot-morning", model: "Bot Poranny", st: "done", time: "08:30" },
  { group: "Boty", title: "Archiwum testów integracyjnych", who: "opencode", model: "OpenCode", st: "sleep", time: "wczoraj" },
];

export function sessionList(variant = "a") {
  let lastGroup = "";
  const items = SESSION_ROWS.map((r, i) => {
    const hd = r.group !== lastGroup ? `<div class="se-grp${r.group === "Czeka na Ciebie" ? " is-ask" : ""}">${r.group}</div>` : "";
    lastGroup = r.group;
    return `${hd}<button type="button" class="se-row${r.st === "sleep" ? " is-sleep" : ""}" data-idx="${i}" data-who="${r.who}" data-st="${r.st}" aria-current="${r.active ? "true" : "false"}">
      ${av(r.who, { size: 20, state: r.st, variant })}
      <span class="se-mid"><span class="se-top"><span class="se-name${r.unread ? " is-bold" : ""}">${r.title}</span>${r.key ? `<span class="se-key">${r.key}</span>` : ""}</span>
      <span class="se-sub"><span class="se-st-txt" data-st="${r.st}">${STATE_LABELS[r.st]}</span><span>· ${r.model}</span><span class="se-time">${r.time}</span></span></span>
    </button>`;
  }).join("");
  return `<section class="win se-win" aria-label="Lista sesji (12 wierszy)"><div class="hd">Sesje<span class="muted">12 wierszy</span></div><div class="se-list">${items}</div></section>`;
}

export function chatEnv(variant = "a") {
  const rawSteps = trail("a")
    .replace('data-s="work"', 'data-s="help"')
    .replace("Claude pracuje", "Claude i 3 pomocników")
    .replace("0:00", "1:04")
    .replace(">Grok<", ">Vibe<")
    .replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) => `data-i="${i}"${k} data-st="${i < 3 ? "done" : i === "3" ? "run" : "todo"}"${i === "3" ? " data-last" : ""}`);
  const [beforeHelp, helpRest] = rawSteps.split('<ol class="help">');
  const helpWithAv = helpRest
    .replace(/(<span class="ico">)<svg[^>]*>.*?<\/svg>(<\/span>)/, `$1${av("codex", { size: 16, state: "done", variant })}$2`)
    .replace(/(<span class="ico">)<svg[^>]*>.*?<\/svg>(<\/span>)/, `$1${av("claude", { size: 16, state: "work", variant })}$2`)
    .replace(/(<span class="ico">)<svg[^>]*>.*?<\/svg>(<\/span>)/, `$1${av("vibe", { size: 16, state: "think", variant })}$2`);
  const steps = `${beforeHelp}<ol class="help">${helpWithAv}`;

  const composer = field("av-c1", "a", true)
    .replace('data-s="type" data-has="1"', 'data-s="work" data-has="0"')
    .replace(/(placeholder="[^"]*">)[^<]*/, "$1")
    .replaceAll("<b></b>", "<b>Claude pracuje</b>");

  return `<section class="win chat-win" aria-label="Karta rozmowy z Nicią i Zorzą">
    <div class="hd chat-hd">
      <span class="chat-hd-av">${av("claude", { size: 20, state: "work", variant })}</span>
      <span class="chat-hd-title">Naprawa wolnej listy zamówień</span>
      <span class="muted">sklep-demo</span>
    </div>
    <div class="msgs">
      <div class="me">Czemu lista zamówień tak długo się wczytuje? Popraw to i sprawdź pomocnikami inne miejsca.</div>
      ${steps}
      <div class="agent-msg">
        <span class="agent-msg-av">${av("claude", { size: 28, state: "done", variant })}</span>
        <div class="agent-msg-body">
          <div class="agent-msg-meta"><b>Claude</b><span class="muted">Opus 5.6 · przed chwilą</span></div>
          <p>Lista pobierała wszystkie pozycje każdego zamówienia osobno. Zmieniłem zapytanie na pojedyncze zliczenie — czas spadł z 4,1 s do 0,4 s.</p>
        </div>
      </div>
    </div>
    <div class="foot">${composer}</div>
  </section>`;
}

export function botEnv(variant = "a") {
  const runs = [
    { t: "Dziś, 08:30", note: "Podsumował 14 zgłoszeń, 2 pilne", st: "done", ms: "18 s" },
    { t: "Wczoraj, 08:30", note: "Podsumował 9 zgłoszeń", st: "done", ms: "12 s" },
    { t: "27 gru, 08:30", note: "Limit API skrzynki — ponowiono o 08:35", st: "error", ms: "4 s" },
  ];
  return `<section class="win bot-win" aria-label="Karta bota">
    <div class="hd">Bot<span class="muted">Harmonogram i rozmowa</span><span class="grow"></span><button type="button" class="pbtn bot-run-btn" data-bot-st="rest">Uruchom teraz</button></div>
    <div class="bot-body">
      <div class="bot-hero">
        <span class="bot-hero-av">${av("bot-morning", { size: 88, state: "rest", variant, label: "Awatar bota Poranny" })}</span>
        <div class="bot-info">
          <div class="bot-name">Poranny skrót zgłoszeń</div>
          <div class="muted">Codziennie 08:30 · sprawdza skrzynkę i CRM, wysyła 5 punktów na start dnia.</div>
          <div class="bot-pills">
            <span class="bot-pill bot-state-pill" data-st="rest">Spoczynek</span>
            <span class="bot-pill">Kształt: dymek</span>
            <span class="bot-pill">Bot Poranny</span>
          </div>
        </div>
      </div>
      <div class="bot-sec-h">Ostatnie uruchomienia</div>
      <div class="bot-runs">${runs.map((r) => `<div class="bot-run">${av("bot-morning", { size: 16, state: r.st, variant })}<span class="bot-run-t">${r.t}</span><span class="bot-run-n muted">${r.note}</span><span class="bot-run-ms muted">${r.ms}</span></div>`).join("")}</div>
      <div class="bot-sec-h">Zespół botów w Desku</div>
      <div class="bot-team">
        <div class="bot-mini">${av("bot-morning", { size: 28, state: "done", variant })}<div><b>Poranny</b><small class="muted">Gotowe</small></div></div>
        <div class="bot-mini">${av("bot-crm", { size: 28, state: "work", variant })}<div><b>CRM</b><small class="muted">Pracuje</small></div></div>
        <div class="bot-mini">${av("bot-pr", { size: 28, state: "bg", variant })}<div><b>PR</b><small class="muted">W tle</small></div></div>
        <div class="bot-mini">${av("session", { size: 28, state: "sleep", variant })}<div><b>Sesja</b><small class="muted">Uśpiony</small></div></div>
      </div>
    </div>
  </section>`;
}

export function stress30(variant = "a") {
  const activeStates = ["work", "bg", "think", "speak", "listen", "ask"];
  const sizes = [16, 20, 20, 28, 28, 40];
  const cells = [];
  for (let i = 0; i < 30; i++) {
    const w = WHO[i % WHO.length];
    const st = activeStates[i % activeStates.length];
    const sz = sizes[i % sizes.length];
    const lag = `-${((i * 0.37) % 3.1).toFixed(2)}s`;
    cells.push(`<div class="st30-item" title="${w.name} · ${STATE_LABELS[st]} · ${sz} px">${av(w.id, { size: sz, state: st, variant, lag })}<span>${sz}</span></div>`);
  }
  return cells.join("");
}
