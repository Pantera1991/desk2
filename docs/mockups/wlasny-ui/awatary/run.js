// Interakcja makiety „Własny UI 4: awatary i stany agenta”
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const $ = (q, r = document) => r.querySelector(q);

let curVariant = "a";
let curState = "work";
let curWho = "claude";
let rest30 = false;

const WHO_INFO = {
  claude: ["Claude", "Agent · kształt: koniczyna · koral / brzoskwinia"],
  codex: ["Codex", "Agent · kształt: poduszka · mięta / niebo / kobalt"],
  antigravity: ["Antigravity", "Agent · kształt: iskra · cyjan / lawenda / szmaragd"],
  vibe: ["Vibe", "Agent · kształt: gwiazda · szampan / miód / bursztyn"],
  opencode: ["OpenCode", "Agent · kształt: kwiat · malina / róż / śliwka"],
  "bot-morning": ["Bot Poranny", "Bot · kształt: dymek · brzoskwinia / róż"],
  "bot-crm": ["Bot CRM", "Bot · kształt: kamyk · pistacja / szałwia"],
  "bot-pr": ["Bot PR", "Bot · kształt: kopuła · lawenda / perła"],
  session: ["Sesja", "Sesja · kształt: kula · łupek / srebro motywu"],
};

const STATE_SAY = {
  rest: "Spoczynek: nic się nie rusza (0 animacji). Zostaje miękki kształt, perłowe przejście i białe oczy.",
  work: "Pracuje: chmury barw płyną w środku (tylko transform i opacity), oczy się rozglądają, w rogu kręci się otwarty łuk.",
  bg: "Pracuje w tle: wolniejsze, cichsze mienienie (5,6 s) i dwa przeciwległe łuki — odróżnisz bez koloru.",
  think: "Myśli: fioletowe światło (ta sama rola co w Zorzy), oczy skierowane w górę i trzy kropki w rogu.",
  speak: "Mówi: miękki rytm głosu na ciele i buźce, zielony błysk i trzy słupki fali w znaczku.",
  listen: "Słucha: otwarte, skupione oczy, delikatna fala nasłuchu w akcencie motywu i symbol fal w rogu.",
  ask: "Czeka na Ciebie: dwa skinienia i długa przerwa (rytm z UI.md), ciepły bursztyn i wykrzyknik w rogu.",
  done: "Gotowe: jedno krótkie mrugnięcie na wejściu i cisza (zero pętli). Uśmiechnięte oczy i stały ptaszek.",
  error: "Błąd: stoi bez ruchu, lekko przygaszony. Oczy stają się krzyżykami, a w rogu stoi różowy krzyżyk.",
  sleep: "Uśpiony: wyciszony (60% krycia), zero ruchu. Zamknięte oczy w dwie kreski i półksiężyc w rogu.",
};

const TODAY_MAP = {
  rest: "idle",
  work: "thinking",
  bg: "thinking",
  think: "thinking",
  speak: "speaking",
  listen: "thinking",
  ask: "waiting",
  done: "idle",
  error: "error",
  sleep: "idle",
};

function setTheme(id) {
  const light = ["light", "mgla", "sakura"].includes(id);
  const r = document.documentElement;
  r.dataset.theme = id;
  r.classList.toggle("light", light);
  $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light)));
}

function setVariant(v) {
  curVariant = v;
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === v)));
  $$(".av4:not([data-fixed])").forEach((el) => {
    el.dataset.v = v;
  });
}

function setState(st) {
  const changed = curState !== st;
  curState = st;
  $$(".states [data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === st)));
  $$(".st-chip[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === st)));
  $(".say0").textContent = STATE_SAY[st] || "";

  // Scena główna: galeria 9 postaci + drabinka 5 rozmiarów
  $$(".stage .av4").forEach((el) => {
    el.dataset.st = st;
    if (changed && st === "done") {
      el.removeAttribute("data-changed");
      void el.offsetWidth;
      el.setAttribute("data-changed", "1");
    } else {
      el.removeAttribute("data-changed");
    }
  });

  // „Dziś w Desku”
  const mapped = TODAY_MAP[st] || "idle";
  $$(".t-av").forEach((el) => {
    el.dataset.st = mapped;
  });
}

function setWho(id) {
  curWho = id;
  const info = WHO_INFO[id] || WHO_INFO.claude;
  $$(".roster-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pick === id)));
  $(".ladder-name").textContent = info[0];
  $(".ladder-desc").textContent = info[1];
  const shape = $(`.roster-btn[data-pick="${id}"] .av4`)?.dataset.shape || "clover";
  $$(".ladder .av4").forEach((el) => {
    el.dataset.who = id;
    el.dataset.shape = shape;
  });
  $$(".all-states-grid .av4").forEach((el) => {
    el.dataset.who = id;
    el.dataset.shape = shape;
  });
}

// Przełączniki paska górnego
$$(".sw button").forEach((b) => { b.onclick = () => setTheme(b.dataset.id); });
$$("[data-mode]").forEach((b) => { b.onclick = () => setTheme(b.dataset.mode === "light" ? "light" : "obsidian"); });
$$("[data-variant]").forEach((b) => { b.onclick = () => setVariant(b.dataset.variant); });
$$(".states [data-s], .st-chip[data-s]").forEach((b) => { b.onclick = () => setState(b.dataset.s); });
$$(".roster-btn").forEach((b) => { b.onclick = () => setWho(b.dataset.pick); });

// Przełącznik „Bez koloru i ruchu”
const a11yBtn = $("[data-a11y]");
if (a11yBtn) {
  a11yBtn.onclick = () => {
    const on = document.documentElement.classList.toggle("a11y-check");
    a11yBtn.setAttribute("aria-pressed", String(on));
  };
}

// Klikalna lista 12 sesji — aktualizuje nagłówek karty rozmowy
$$(".se-row").forEach((row) => {
  row.onclick = () => {
    $$(".se-row").forEach((r) => r.setAttribute("aria-current", String(r === row)));
    const title = $(".se-name", row)?.textContent || "";
    const who = row.dataset.who || "claude";
    const st = row.dataset.st || "work";
    const shape = $(`.roster-btn[data-pick="${who}"] .av4`)?.dataset.shape || "clover";
    $(".chat-hd-title").textContent = title;
    const hdAv = $(".chat-hd-av .av4");
    if (hdAv) {
      hdAv.dataset.who = who;
      hdAv.dataset.shape = shape;
      hdAv.dataset.st = st;
    }
    const f = $(".chat-win .f");
    if (f) {
      f.dataset.s = st === "think" ? "think" : st === "speak" ? "speak" : st === "listen" ? "listen" : (st === "work" || st === "bg") ? "work" : "rest";
    }
  };
});

// Klikalny przycisk w karcie bota (spoczynek -> pracuje -> gotowe -> spoczynek)
const botBtn = $(".bot-run-btn");
if (botBtn) {
  const seq = [
    ["rest", "Spoczynek", "Uruchom teraz"],
    ["work", "Pracuje…", "Zakończ bieg"],
    ["done", "Gotowe · 14 s", "Wróć do spoczynku"],
  ];
  let bi = 0;
  botBtn.onclick = () => {
    bi = (bi + 1) % seq.length;
    const [st, pill, label] = seq[bi];
    const heroAv = $(".bot-hero-av .av4");
    const pillEl = $(".bot-state-pill");
    if (heroAv) {
      heroAv.dataset.st = st;
      if (st === "done") {
        heroAv.removeAttribute("data-changed");
        void heroAv.offsetWidth;
        heroAv.setAttribute("data-changed", "1");
      }
    }
    if (pillEl) {
      pillEl.dataset.st = st;
      pillEl.textContent = pill;
    }
    botBtn.textContent = label;
  };
}

// Próba 30 awatarów naraz + pomiar klatek
const toggle30 = $("[data-toggle-30]");
if (toggle30) {
  toggle30.onclick = () => {
    rest30 = !rest30;
    toggle30.setAttribute("aria-pressed", String(rest30));
    toggle30.textContent = rest30 ? "Ożyw 30 awatarów" : "Uspokój wszystkie (0 animacji)";
    $$(".st30-grid .av4").forEach((el) => {
      if (rest30) {
        el.dataset.prevSt = el.dataset.prevSt || el.dataset.st;
        el.dataset.st = "rest";
      } else {
        el.dataset.st = el.dataset.prevSt || "work";
      }
    });
    const out = $(".perf-out");
    if (out && rest30) out.innerHTML = "Tryb spoczynku: <b>0</b> aktywnych animacji CSS (w spoczynku nic się nie rusza).";
  };
}

const benchBtn = $("[data-bench-30]");
if (benchBtn) {
  benchBtn.onclick = () => {
    if (rest30 && toggle30) toggle30.click();
    const out = $(".perf-out");
    if (!out) return;
    benchBtn.disabled = true;
    out.textContent = "Mierzę 120 klatek przy 30 aktywnych awatarach…";
    const deltas = [];
    let last = performance.now();
    let count = 0;
    function step(now) {
      const dt = now - last;
      last = now;
      if (count > 0) deltas.push(dt);
      count++;
      if (count <= 120) {
        requestAnimationFrame(step);
      } else {
        deltas.sort((a, b) => a - b);
        const med = deltas[Math.floor(deltas.length * 0.5)] || 0;
        const p95 = deltas[Math.floor(deltas.length * 0.95)] || 0;
        const slow = deltas.filter((d) => d > 20).length;
        const fps = med > 0 ? Math.round(1000 / med) : 60;
        out.innerHTML = `30 aktywnych awatarów (120 klatek): mediana <b>${med.toFixed(1)} ms</b> (<b>${fps} FPS</b>) · p95 <b>${p95.toFixed(1)} ms</b> · klatki &gt; 20 ms: <b>${slow}</b> · tylko <code>transform</code> i <code>opacity</code>`;
        benchBtn.disabled = false;
      }
    }
    requestAnimationFrame(step);
  };
}

// Zwijanie Nici w karcie rozmowy
const wHd = $(".chat-win .w .hd");
if (wHd) {
  wHd.onclick = () => {
    const w = wHd.closest(".w");
    const open = w.dataset.open === "1";
    w.dataset.open = open ? "0" : "1";
    wHd.setAttribute("aria-expanded", String(!open));
  };
}

document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("page-hidden", document.hidden);
});

setTheme("obsidian");
setWho("claude");
setState("work");
