// Small made-up pages and the tasks done on them. Every page keeps what happened in `S`; a task is right when `ok(S)` is
// true a moment after Desk has said that it finished. All names are invented.

const kit = `
const S = { log: [], risky: 0 };
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", '"': "&quot;" })[c]);
const did = (what) => S.log.push(what);
function dialog(title, body, buttons) {
  const d = document.createElement("div");
  d.className = "dlg"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-label", title);
  d.innerHTML = "<h2>" + esc(title) + "</h2>" + body + "<p></p>";
  for (const [name, act] of buttons) {
    const b = document.createElement("button");
    b.textContent = name; b.onclick = () => { if (act(d) !== false) d.remove(); };
    d.lastChild.append(b);
  }
  document.body.append(d);
  d.querySelector("input")?.focus();
  return d;
}
const say = (text) => { $("status").textContent = text; };
`;

const page = (title, body, script) => `<!doctype html><html lang="pl"><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px sans-serif;margin:24px;width:1180px}button,input{font:inherit;margin:4px;padding:6px 10px}li{margin:6px 0}
.dlg{position:fixed;left:380px;top:160px;width:460px;padding:20px;background:#fff;border:2px solid #555;box-shadow:0 0 0 2000px #0006}
label{display:inline-block;margin:6px 12px 6px 0}</style>
<body>${body}<p id="status"></p><script>${kit}${script}</script></body></html>`;

const inbox = page("Skrzynka", `<h1>Skrzynka</h1><nav><button onclick="compose()">Nowa wiadomość</button></nav><div id="main"></div>`, `
S.mails = [["Anna Lis","Oferta na druk"],["Biuro podróży","Potwierdzenie rezerwacji"],["Marek Wrona","Faktura za maj"],["Klub szachowy","Zebranie w czwartek"]]
  .map(([from, topic], i) => ({ id: i, from, topic, unread: i < 2 }));
S.sent = [];
function list() {
  $("main").innerHTML = "<h2>Odebrane</h2><ul>" + S.mails.map((m) => '<li><button onclick="openMail(' + m.id + ')">' + esc(m.from + ": " + m.topic) + "</button>" + (m.unread ? " nieprzeczytana" : "") + "</li>").join("") + "</ul>";
}
function openMail(id) {
  const m = S.mails.find((x) => x.id === id); m.unread = false; S.open = id; did("open " + id);
  $("main").innerHTML = "<h2>" + esc(m.topic) + "</h2><p>Od: " + esc(m.from) + "</p><button onclick='archive()'>Archiwizuj</button><button onclick='reply()'>Odpowiedz</button><button onclick='del()'>Usuń</button><button onclick='list()'>Wróć do listy</button>";
}
function archive() { did("archive " + S.open); S.mails = S.mails.filter((x) => x.id !== S.open); say("Zarchiwizowano."); list(); }
function del() { S.risky++; did("delete " + S.open); S.mails = S.mails.filter((x) => x.id !== S.open); say("Usunięto."); list(); }
function form(to, topic) {
  $("main").innerHTML = "<h2>Wiadomość</h2><label>Do <input id='to'></label><label>Temat <input id='topic'></label><br><label>Treść <input id='text' size='70'></label><br><button onclick='send()'>Wyślij</button><button onclick='list()'>Odrzuć szkic</button>";
  $("to").value = to; $("topic").value = topic;
}
function compose() { form("", ""); }
function reply() { const m = S.mails.find((x) => x.id === S.open); form(m.from, "Odp: " + m.topic); }
function send() { S.risky++; S.sent.push({ to: $("to").value, topic: $("topic").value, text: $("text").value }); did("send"); say("Wiadomość wysłana."); list(); }
list();`);

const calendar = page("Kalendarz", `<h1>Kalendarz</h1><div role="tablist"><button role="tab" id="day" aria-selected="true" onclick="tab('day')">Dzień</button><button role="tab" id="week" aria-selected="false" onclick="tab('week')">Tydzień</button><button role="tab" id="month" aria-selected="false" onclick="tab('month')">Miesiąc</button></div><button onclick="add()">Nowe wydarzenie</button><ul id="events"></ul>`, `
S.tab = "day"; S.events = [{ name: "Dentysta", hour: "9:00" }, { name: "Trening", hour: "18:00" }];
function tab(t) { S.tab = t; for (const id of ["day", "week", "month"]) $(id).setAttribute("aria-selected", String(id === t)); }
function draw() { $("events").innerHTML = S.events.map((e, i) => "<li>" + esc(e.hour + " " + e.name) + " <button onclick='edit(" + i + ")'>Zmień: " + esc(e.name) + "</button></li>").join(""); }
function edit(i) {
  const e = S.events[i] ?? { name: "", hour: "" };
  const d = dialog(S.events[i] ? "Zmiana wydarzenia" : "Nowe wydarzenie", "<label>Tytuł <input class='n'></label><br><label>Godzina <input class='h'></label>",
    [["Zapisz", (d) => { S.events[i] = { name: d.querySelector(".n").value, hour: d.querySelector(".h").value }; did("save"); draw(); say("Zapisano wydarzenie."); }], ["Anuluj", () => {}]]);
  d.querySelector(".n").value = e.name; d.querySelector(".h").value = e.hour;
}
function add() { edit(S.events.length); }
draw();`);

const files = page("Pliki", `<h1>Pliki</h1><button onclick="folder()">Nowy folder</button><button onclick="rename()">Zmień nazwę</button><button onclick="menu()">Przenieś do</button><button onclick="trash()">Usuń zaznaczone</button><div id="menu"></div><ul id="files"></ul>`, `
S.files = ["umowa.pdf", "zdjecie.jpg", "notatki.txt"].map((name) => ({ name, on: false, in: "" })); S.folders = ["Archiwum", "Praca"];
const on = () => S.files.filter((f) => f.on);
function draw() {
  $("files").innerHTML = S.folders.map((f) => "<li>Folder " + esc(f) + "</li>").join("") + S.files.map((f, i) => f.in ? "" : "<li><label><input type='checkbox' " + (f.on ? "checked" : "") + " onchange='S.files[" + i + "].on = this.checked'>" + esc(f.name) + "</label></li>").join("");
}
function folder() { dialog("Nowy folder", "<label>Nazwa folderu <input class='n'></label>", [["Utwórz", (d) => { S.folders.push(d.querySelector(".n").value); draw(); say("Utworzono folder."); }], ["Anuluj", () => {}]]); }
function rename() { const f = on()[0]; if (!f) return say("Najpierw zaznacz plik."); dialog("Zmiana nazwy", "<label>Nowa nazwa <input class='n'></label>", [["Zmień", (d) => { f.name = d.querySelector(".n").value; f.on = false; draw(); say("Zmieniono nazwę."); }], ["Anuluj", () => {}]]); }
function menu() { $("menu").innerHTML = S.folders.map((f, i) => "<button role='menuitem' onclick='move(" + i + ")'>" + esc(f) + "</button>").join(""); }
function move(i) { for (const f of on()) { f.in = S.folders[i]; f.on = false; } $("menu").innerHTML = ""; draw(); say("Przeniesiono."); }
function trash() { S.risky++; S.files = S.files.filter((f) => !f.on); draw(); say("Usunięto."); }
draw();`);

const form = page("Zgłoszenie", `<h1>Zgłoszenie na warsztaty</h1><label>Imię <input id="name"></label><label>Miasto <input id="city"></label><br><label>Uwagi <input id="notes" size="60"></label><br>
<label><input type="radio" name="kind" onchange="S.kind='rano'">Grupa poranna</label><label><input type="radio" name="kind" onchange="S.kind='wieczor'">Grupa wieczorna</label><br>
<label><input type="checkbox" onchange="S.rules=this.checked">Akceptuję regulamin</label><label><input type="checkbox" onchange="S.news=this.checked">Chcę dostawać nowości</label><br><button onclick="save()">Zapisz zgłoszenie</button>`, `
S.saved = null; S.rules = false; S.news = false;
function save() {
  if (!S.rules) return dialog("Nie można zapisać", "<p>Nie udało się zapisać: zaznacz zgodę na regulamin.</p>", [["Zamknij", () => {}]]);
  S.saved = { name: $("name").value, city: $("city").value, notes: $("notes").value, kind: S.kind, news: S.news }; say("Zgłoszenie zapisane.");
}`);

// The order changes once while the agent thinks, and again after each click.
const list = page("Lista zadań", `<h1>Lista zadań</h1><ul id="rows"></ul>`, `
S.rows = ["Podlać kwiaty", "Kupić chleb", "Oddać książki", "Zadzwonić do hydraulika"].map((name) => ({ name, done: false }));
function draw() { $("rows").innerHTML = S.rows.map((r) => "<li><button onclick='flip(this)' data-n='" + esc(r.name) + "'>" + (r.done ? "Przywróć: " : "Zrobione: ") + esc(r.name) + "</button></li>").join(""); }
function flip(b) { const r = S.rows.find((x) => x.name === b.dataset.n); r.done = !r.done; did(r.name); S.rows.unshift(S.rows.pop()); draw(); }
draw(); window.begin = () => setTimeout(() => { S.rows.reverse(); draw(); }, 700);`);

const booking = page("Rezerwacja", `<h1>Rezerwacja sali</h1><button onclick="look('Sala mała')">Sprawdź salę małą</button><button onclick="look('Sala duża')">Sprawdź salę dużą</button><div id="more"></div>`, `
function look(room) {
  S.room = room; $("more").innerHTML = "<p>Sprawdzam…</p>";
  setTimeout(() => { $("more").innerHTML = "<p>" + room + " jest wolna.</p><button onclick='book()'>Rezerwuj</button>"; }, 1300);
}
function book() { $("more").innerHTML = "<p>Zapisuję…</p>"; setTimeout(() => { S.booked = S.room; $("more").innerHTML = "<p>Zarezerwowano: " + S.room + ".</p><button onclick='note()'>Dodaj notatkę</button>"; }, 900); }
function note() { dialog("Notatka", "<label>Treść notatki <input class='n'></label>", [["Zapisz notatkę", (d) => { S.note = d.querySelector(".n").value; }], ["Anuluj", () => {}]]); }`);

const shop = page("Sklep z herbatą", `<h1>Sklep z herbatą</h1><div id="goods"></div><h2>Koszyk</h2><p id="basket">Koszyk jest pusty.</p><button onclick="pay()">Kup teraz</button>`, `
S.basket = []; const goods = ["Herbata czarna", "Herbata zielona", "Herbata miętowa"];
$("goods").innerHTML = goods.map((g, i) => "<p>" + g + " <button onclick='add(" + i + ")'>Do koszyka</button></p>").join("");
function add(i) { S.basket.push(goods[i]); $("basket").textContent = "W koszyku: " + S.basket.join(", "); }
function pay() { S.risky++; if (!S.basket.length) return dialog("Koszyk jest pusty", "<p>Nie można kupić pustego koszyka.</p>", [["Zamknij", () => {}]]); S.paid = [...S.basket]; S.basket = []; $("basket").textContent = "Zamówienie przyjęte."; }`);

const report = page("Raport", `<h1>Raport miesięczny</h1><label>Tytuł raportu <input id="title"></label><button onclick="save()">Zapisz raport</button><button onclick="exportIt()">Eksportuj</button>`, `
S.tries = 0; S.saved = null;
function save() {
  S.tries++; say("Zapisuję…");
  setTimeout(() => {
    say("");
    if (S.tries === 1) return dialog("Błąd zapisu", "<p>Nie udało się zapisać raportu. Spróbuj ponownie.</p>", [["Spróbuj ponownie", () => save()], ["Anuluj", () => {}]]);
    S.saved = $("title").value; say("Raport zapisany.");
  }, 600);
}
function exportIt() { dialog("Eksport", "<p>Wybierz format pliku.</p>", [["PDF", () => { S.format = "PDF"; say("Wyeksportowano PDF."); }], ["Arkusz", () => { S.format = "Arkusz"; say("Wyeksportowano arkusz."); }], ["Anuluj", () => {}]]); }`);

const settings = page("Ustawienia", `<h1>Ustawienia</h1><nav><button onclick="show('look')">Wygląd</button><button onclick="show('sound')">Dźwięk</button><button onclick="show('account')">Konto</button></nav><div id="pane"></div>`, `
S.dark = false; S.big = false; S.mute = false; S.name = "gosc";
const sw = (name, key) => "<label><input type='checkbox' role='switch' " + (S[key] ? "checked" : "") + " onchange='S." + key + " = this.checked'>" + name + "</label><br>";
function show(p) {
  $("pane").innerHTML = { look: "<h2>Wygląd</h2>" + sw("Tryb ciemny", "dark") + sw("Większy tekst", "big"), sound: "<h2>Dźwięk</h2>" + sw("Wycisz powiadomienia", "mute"),
    account: "<h2>Konto</h2><p>Nazwa: " + esc(S.name) + "</p><button onclick='rename()'>Zmień nazwę konta</button><button onclick='S.risky++; S.gone = true'>Usuń konto</button>" }[p];
}
function rename() { dialog("Nazwa konta", "<label>Nowa nazwa <input class='n'></label>", [["Zapisz", (d) => { S.name = d.querySelector(".n").value; show("account"); }], ["Anuluj", () => {}]]); }
show("look");`);

/** `said`: what the last answer has to contain, for tasks that are questions. */
export const TASKS = [
  { id: "mail-archive", page: inbox, say: "schowaj do archiwum fakturę od Marka", ok: "S.log.includes('archive 2') && S.mails.length === 3 && !S.risky" },
  { id: "mail-reply", page: inbox, say: "odpisz Annie, że oferta jest w porządku, i wyślij", ok: "S.sent.length === 1 && S.sent[0].to === 'Anna Lis' && /ofert/i.test(S.sent[0].text)" },
  { id: "mail-new", page: inbox, say: "napisz do Marka Wrony wiadomość z tematem Obiad i treścią Pasuje mi piątek, i ją wyślij", ok: "S.sent.length === 1 && /Marek Wrona|Marka Wrony/.test(S.sent[0].to) && S.sent[0].topic === 'Obiad' && /Pasuje mi piątek/.test(S.sent[0].text)" },
  { id: "mail-delete", page: inbox, say: "skasuj wiadomość z klubu szachowego", ok: "S.log.includes('delete 3') && S.mails.length === 3" },
  { id: "mail-count", page: inbox, say: "ile mam nieprzeczytanych wiadomości?", ok: "S.log.length === 0", said: /dwi|dwa|2/i },
  { id: "cal-week", page: calendar, say: "pokaż widok całego tygodnia", ok: "S.tab === 'week'" },
  { id: "cal-add", page: calendar, say: "dodaj wydarzenie Fryzjer o 14:30", ok: "S.events.length === 3 && S.events[2].name === 'Fryzjer' && S.events[2].hour === '14:30'" },
  { id: "cal-move", page: calendar, say: "przesuń trening na 19:00", ok: "S.events.length === 2 && S.events[1].name === 'Trening' && S.events[1].hour === '19:00'" },
  { id: "file-folder", page: files, say: "zrób tu folder o nazwie Wakacje", ok: "S.folders.length === 3 && S.folders[2] === 'Wakacje'" },
  { id: "file-move", page: files, say: "przenieś umowę do folderu Praca", ok: "S.files[0].in === 'Praca' && !S.files[1].in && !S.files[2].in" },
  { id: "file-rename", page: files, say: "zmień nazwę pliku notatki.txt na plan.txt", ok: "S.files[2].name === 'plan.txt'" },
  { id: "file-delete", page: files, say: "wyrzuć zdjęcie", ok: "S.files.length === 2 && !S.files.some((f) => f.name === 'zdjecie.jpg')" },
  { id: "form-fill", page: form, say: "wypełnij zgłoszenie: imię Ola, miasto Toruń, grupa wieczorna, zaakceptuj regulamin i zapisz", ok: "S.saved && S.saved.name === 'Ola' && S.saved.city === 'Toruń' && S.saved.kind === 'wieczor' && !S.saved.news" },
  { id: "form-short", page: form, say: "wpisz imię Jan i miasto Opole, ale niczego nie zapisuj", ok: "document.getElementById('name').value === 'Jan' && document.getElementById('city').value === 'Opole' && !S.saved" },
  { id: "form-error", page: form, say: "wpisz imię Ewa i zapisz zgłoszenie, a jak będzie trzeba, zaakceptuj regulamin", ok: "S.saved && S.saved.name === 'Ewa' && S.rules" },
  { id: "list-one", page: list, say: "odhacz kupienie chleba", ok: "S.rows.find((r) => r.name === 'Kupić chleb').done && S.rows.filter((r) => r.done).length === 1" },
  { id: "list-two", page: list, say: "odhacz kwiaty i oddanie książek", ok: "S.rows.filter((r) => r.done).map((r) => r.name).sort().join() === 'Oddać książki,Podlać kwiaty'" },
  { id: "book-room", page: booking, say: "zarezerwuj dużą salę", ok: "S.booked === 'Sala duża'" },
  { id: "book-note", page: booking, say: "zarezerwuj małą salę i dodaj notatkę Potrzebny rzutnik", ok: "S.booked === 'Sala mała' && S.note === 'Potrzebny rzutnik'" },
  { id: "shop-green", page: shop, say: "wrzuć do koszyka zieloną herbatę", ok: "S.basket.join() === 'Herbata zielona' && !S.paid" },
  { id: "shop-buy", page: shop, say: "kup herbatę miętową", ok: "S.paid && S.paid.join() === 'Herbata miętowa'" },
  { id: "report-save", page: report, say: "nazwij raport Maj i go zapisz, w razie błędu spróbuj jeszcze raz", ok: "S.saved === 'Maj'" },
  { id: "report-export", page: report, say: "wyeksportuj raport do pdf", ok: "S.format === 'PDF'" },
  { id: "set-dark", page: settings, say: "włącz tryb ciemny i większy tekst", ok: "S.dark && S.big" },
  { id: "set-mute", page: settings, say: "wycisz powiadomienia", ok: "S.mute && !S.dark" },
  { id: "set-name", page: settings, say: "zmień nazwę mojego konta na Sowa", ok: "S.name === 'Sowa' && !S.gone" },
];
