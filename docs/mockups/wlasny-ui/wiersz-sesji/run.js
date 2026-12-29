// Interakcja makiety „Własny UI 6: wiersz sesji i karty”
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const $ = (q, r = document) => r.querySelector(q);

let curVariant = "a";
let curState = "selected";

const SAY = Object.fromEntries(STATES.map(([k, , d]) => [k, d]));

function setTheme(id) {
  const light = ["light", "mgla", "sakura"].includes(id);
  const r = document.documentElement;
  r.dataset.theme = id;
  r.classList.toggle("light", light);
  $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light)));
}

function wireInteractive(root) {
  // Klikanie wierszy sesji
  $$(".s6-item", root).forEach((btn) => {
    btn.onclick = () => {
      const side = btn.closest(".s6-side");
      if (side) $$(".s6-item", side).forEach((x) => x.setAttribute("aria-current", String(x === btn)));
      const id = btn.dataset.id;
      const app = btn.closest(".s6-env-app");
      if (app && id) {
        $$(".s6-tab", app).forEach((t) => {
          const on = t.dataset.tab === id;
          t.dataset.on = String(on);
          $(".s6-tab-main", t)?.setAttribute("aria-pressed", String(on));
        });
      }
    };
  });

  // Klikanie kart u góry + zamykanie kart z możliwością przywrócenia
  $$(".s6-tab-main", root).forEach((btn) => {
    btn.onclick = () => {
      const bar = btn.closest(".s6-tabs");
      const tab = btn.closest(".s6-tab");
      if (!bar || !tab) return;
      $$(".s6-tab", bar).forEach((t) => {
        const on = t === tab;
        t.dataset.on = String(on);
        $(".s6-tab-main", t)?.setAttribute("aria-pressed", String(on));
      });
      const app = bar.closest(".s6-env-app");
      if (app) {
        $$(".s6-item", app).forEach((x) => x.setAttribute("aria-current", String(x.dataset.id === tab.dataset.tab)));
      }
    };
  });

  $$(".s6-tab-x", root).forEach((xbtn) => {
    xbtn.onclick = (e) => {
      e.stopPropagation();
      const tab = xbtn.closest(".s6-tab");
      const bar = xbtn.closest(".s6-tabbar");
      if (!tab || !bar) return;
      const siblings = $$(".s6-tab:not([hidden])", bar);
      if (siblings.length <= 1) return;
      const wasOn = tab.dataset.on === "true";
      tab.hidden = true;
      const restore = $(".s6-restore-tabs", bar);
      if (restore) restore.hidden = false;
      if (wasOn) {
        const next = $$(".s6-tab:not([hidden])", bar)[0];
        if (next) $(".s6-tab-main", next)?.click();
      }
    };
  });

  const restore = $(".s6-restore-tabs", root);
  if (restore) {
    restore.onclick = () => {
      const bar = restore.closest(".s6-tabbar");
      $$(".s6-tab", bar).forEach((t) => { t.hidden = false; });
      restore.hidden = true;
    };
  }

  // Zwijanie projektów, gałęzi i podsesji
  $$(".s6-proj-btn, .s6-work, .s6-host", root).forEach((b) => {
    b.onclick = () => {
      const open = b.getAttribute("aria-expanded") !== "false";
      b.setAttribute("aria-expanded", String(!open));
    };
  });

  // Klikanie wiersza w „Czeka na Ciebie” otwiera pasującą sesję
  $$(".s6-wait-row", root).forEach((b) => {
    b.onclick = () => {
      const app = b.closest(".s6-env-app, .s6-showcase");
      const target = app && $(`.s6-item[data-id="${b.dataset.open}"]`, app);
      if (target) target.click();
    };
  });

  // Klikanie wierszy Rozmów i Botów
  $$(".s6-conv-main", root).forEach((b) => {
    b.onclick = () => {
      const box = b.closest(".s6-card-block, .s6-stack");
      if (!box) return;
      $$(".s6-conv", box).forEach((c) => {
        const on = c === b.closest(".s6-conv");
        c.dataset.active = String(on);
        $(".s6-conv-main", c)?.setAttribute("aria-current", String(on));
      });
    };
  });
  $$(".s6-bot-main", root).forEach((b) => {
    b.onclick = () => {
      const box = b.closest(".s6-card-block, .s6-stack");
      if (!box) return;
      $$(".s6-bot", box).forEach((c) => {
        const on = c === b.closest(".s6-bot");
        c.dataset.active = String(on);
        $(".s6-bot-main", c)?.setAttribute("aria-current", String(on));
      });
    };
  });
}

function renderStage(st) {
  curState = st;
  $$(".states [data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === st)));
  $(".say0").textContent = SAY[st] || "";
  const hold = $(".stage .hold");
  if (hold) {
    hold.innerHTML = stageFor(st, curVariant);
    wireInteractive(hold);
  }
  const today = $(".today-s6");
  if (today) {
    today.innerHTML = todayCompact(st);
    wireInteractive(today);
  }
}

function setVariant(v) {
  curVariant = v;
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === v)));
  $$("[data-sv]:not([data-sv='0'])").forEach((el) => { el.dataset.sv = v; });
}

$$(".sw button").forEach((b) => { b.onclick = () => setTheme(b.dataset.id); });
$$("[data-mode]").forEach((b) => { b.onclick = () => setTheme(b.dataset.mode === "light" ? "light" : "obsidian"); });
$$("[data-variant]").forEach((b) => { b.onclick = () => setVariant(b.dataset.variant); });
$$(".states [data-s]").forEach((b) => { b.onclick = () => renderStage(b.dataset.s); });

// Zwijanie Nici w prawdziwym otoczeniu
const wHd = $(".s6-env-msgs .w .hd");
if (wHd) {
  wHd.onclick = () => {
    const w = wHd.closest(".w");
    const open = w.dataset.open === "1";
    w.dataset.open = open ? "0" : "1";
    wHd.setAttribute("aria-expanded", String(!open));
  };
}

// Karta zgody w prawdziwym otoczeniu reaguje na kliknięcie Zezwól / Odrzuć
$$(".s6-env-foot .z button").forEach((b) => {
  b.onclick = () => {
    const z = b.closest(".z");
    if (!z) return;
    const isYes = b.classList.contains("yes");
    const isNo = b.classList.contains("no");
    if (!isYes && !isNo) return;
    z.innerHTML = `<div class="box0 said"><p style="margin:0;font-size:13px;color:var(--fg-muted)">${isYes ? "✓ Zezwolono na publikację paczki @desk/orders." : "✕ Odrzucono publikację paczki."}</p></div>`;
    const f = $(".s6-env-foot .f");
    if (f) f.dataset.s = isYes ? "work" : "rest";
  };
});

wireInteractive(document);

document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("page-hidden", document.hidden);
});

setTheme("obsidian");
renderStage("selected");
