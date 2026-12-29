// A made-up computer for the mockup of the phone. It answers the real requests of the app (`IrohTransport`), so every
// screen, button and sheet is the one of `apps/mobile/src`. No name, project or number here comes from a real computer.
import { SWARM_ALL, lightRun, swarmDemoRun, swarmDemoView, type PhoneBlock, type PhoneSession, type PhoneTurn } from '@desk2/protocol';
import { demoFrontSnapshot, getDemoMobileShot } from '@mobile/src/demo/frontDemo';

const MIN = 60_000;
const start = Date.now();
const sec = (minutes: number) => Math.floor((start - minutes * MIN) / 1000);
const text = (value: string): PhoneBlock => ({ kind: 'text', text: value });
const step = (name: string, detail = '', more = {}): PhoneBlock => ({ kind: 'step', name, detail, ...more }) as PhoneBlock;
const turn = (user: string, from: number, to: number | null, blocks: PhoneBlock[], more: Partial<PhoneTurn> = {}): PhoneTurn => ({ user, started: start - from * MIN, ended: to === null ? 0 : start - to * MIN, blocks, files: [], ...more });

const SHOP = { path: '/demo/kwiaciarnia', name: 'kwiaciarnia', color: '#5BB98C', group: null };
const WEATHER = { path: '/demo/pogoda', name: 'pogoda', color: '#D6A54A', group: null };
const RECIPES = { path: '/demo/przepisy', name: 'przepisy', color: '#8EA3C4', group: null };
const DEPLOY = 'npm run deploy:preview';

const ASK_DEPLOY = { id: 'ask-1', title: 'Uruchomić polecenie?', text: DEPLOY, cut: false, always: 'npm run deploy:preview w projekcie kwiaciarnia', questions: [] };
const ASK_COLOR = {
  id: 'ask-2', title: 'Pytanie', text: '', cut: false,
  questions: [{ question: 'Jak pokazać kolory bukietów w filtrze?', header: 'Kolory', multi: false, options: ['Kółka z kolorem i nazwą', 'Lista nazw', 'Tylko kółka'], details: ['Najłatwiej trafić palcem', 'Zajmuje najmniej miejsca', 'Bez słów, trudniejsze dla części osób'] }],
};

const session = (slug: string, agent: string, project: typeof SHOP, title: string, state: PhoneSession['state'], ago: number, more: Partial<PhoneSession> = {}): PhoneSession => ({
  slug, agent, path: project.path, instance: 0, state, title, said: '', project, branch: 'main', uses: agent === 'codex' ? 'GPT-6.3-Astra' : 'Opus 5.6', lastActiveTs: sec(ago), ...more,
});

let sessions: PhoneSession[] = [
  session('koszyk', 'claude', SHOP, 'Koszyk na telefonie', 'waiting', 2, { said: 'Chcę wystawić podgląd.', ask: ASK_DEPLOY }),
  session('kolory', 'codex', SHOP, 'Filtr kolorów', 'waiting', 6, { branch: 'filtry', said: 'Mam pytanie o kolory.', ask: ASK_COLOR }),
  session('bukiety', 'codex', SHOP, 'Filtry bukietów', 'working', 1, { said: 'Dodaję filtr do listy bukietów.', manager: true }),
  session('testy', 'claude', SHOP, 'Testy filtrów na małym telefonie i na tablecie', 'working', 1, { branch: 'filtry', parent: 'bukiety', said: 'Sprawdzam listę na 360 px.' }),
  session('opady', 'claude', WEATHER, 'Wykres opadów', 'idle', 12, { said: 'Wykres pokazuje siedem dni.' }),
  session('widzet', 'gemini', WEATHER, 'Widżet na ekran główny', 'idle', 95, { branch: 'widzet', said: 'Widżet gotowy.' }),
  session('import', 'claude', RECIPES, 'Import przepisów z pliku', 'idle', 180, { said: 'Limit konta się skończył.' }),
  session('terminal', 'shell', RECIPES, '', 'idle', 240, { uses: undefined }),
];

const cartFile = {
  path: 'src/strony/Koszyk.tsx', added: 6, removed: 2, parts: [{ from: 0, old: 41, new: 41 }, { from: 9, old: 77, new: 81 }],
  lines: [' export function Koszyk({ pozycje }: Props) {', '   const suma = policz(pozycje);', '-  return <main>', '+  return <main className="z-paskiem">', '     <Lista pozycje={pozycje} />', '+    <Pasek>', '+      <Zaplac suma={suma} />', '+    </Pasek>', '   </main>;', ' .pasek {', '-  position: static;', '+  position: sticky;', '+  bottom: env(safe-area-inset-bottom);', ' }'],
};
const styleFile = { path: 'src/style/koszyk.css', added: 12, removed: 3, parts: [{ from: 0, old: 12, new: 12 }], lines: [' .zaplac {', '-  height: 36px;', '+  min-height: 48px;', '+  font-weight: 600;', ' }'] };

type Chat = Record<string, unknown> & { turns: PhoneTurn[]; state: string };
const chat = (slug: string, agent: string, state: string, turns: PhoneTurn[], more = {}): Chat => ({
  rev: `${slug}-1`, state, agent, title: null, found: true, cut: false, model: agent === 'codex' ? 'gpt-6.3-astra' : 'claude-opus-5-6', effort: 'high', permission: 'ask', window: true, pending: null, queue: [], context: 34, turns, ...more,
});
const chats: Record<string, Chat> = {
  koszyk: chat('koszyk', 'claude', 'waiting', [
    turn('Ułóż koszyk tak, żeby na telefonie dało się zapłacić jedną ręką.', 4, null, [
      step('Read', 'src/strony/Koszyk.tsx'), step('Read', 'src/style/koszyk.css'), step('Edit', 'src/strony/Koszyk.tsx'),
      text('Przycisk „Zapłać” jest teraz na dole ekranu, w zasięgu kciuka. Chcę wystawić podgląd, żeby można było go obejrzeć.'),
    ], { files: [cartFile, styleFile] }),
  ], { pending: ASK_DEPLOY }),
  kolory: chat('kolory', 'codex', 'waiting', [
    turn('Dodaj wybór koloru do filtrów.', 9, null, [step('Read', 'src/filtry/Filtry.tsx'), text('Filtr może wyglądać na trzy sposoby. Wolę zapytać, niż zgadywać.')]),
  ], { pending: ASK_COLOR }),
  bukiety: chat('bukiety', 'codex', 'working', [
    turn('Dodaj filtr po kolorze i cenie.', 4, null, [
      step('Read', 'src/filtry/Filtry.tsx'), text('Dodaję filtr do listy bukietów. Najpierw cena, potem kolor.'),
      step('Edit', 'src/filtry/Cena.tsx'), step('Bash', 'pnpm vitest related src/filtry', { command: true, state: 'running' }),
    ], {
      files: [{ path: 'src/filtry/Cena.tsx', added: 38, removed: 0, lines: ['+export function Cena({ od, do: max }: Zakres) {', '+  return <Suwak od={od} do={max} />;', '+}'], parts: [{ from: 0, old: 0, new: 1 }] }],
      plan: [{ text: 'Filtr ceny', status: 'done' }, { text: 'Filtr koloru', status: 'running' }, { text: 'Testy na telefonie', status: 'pending' }],
      helpers: [{ id: 'h1', name: 'Sprawdzający', task: 'Czyta zmiany w filtrach', status: 'running' }],
    }),
  ], { queue: [{ id: 'q1', text: 'Dodaj też sortowanie po cenie.', mode: 'after' }] }),
  opady: chat('opady', 'claude', 'idle', [
    turn('Pokaż opady na cały tydzień, nie tylko na dziś.', 16, 12, [
      step('Read', 'src/wykres/Opady.tsx'), step('Edit', 'src/wykres/Opady.tsx'), step('Bash', 'pnpm test', { command: true, state: 'done', ms: 8200, id: 'c1' }),
      text('Wykres pokazuje teraz opady na **siedem dni**.\n\n## Co się zmieniło\n\n- Dane odświeżają się co godzinę.\n- Bez internetu widać ostatnie zapisane wartości.\n\n| Dzień | Opady | Szansa |\n| --- | --- | --- |\n| Poniedziałek | 4 mm | 80% |\n| Wtorek | 1 mm | 35% |\n| Środa | 0 mm | 10% |\n\n```ts\nexport const DNI = 7;\nconst dane = await pobierz({ dni: DNI });\n```\n\nPełny opis jest w `docs/opady.md`.'),
    ], { files: [{ path: 'src/wykres/Opady.tsx', added: 41, removed: 17, lines: ['-const DNI = 1;', '+export const DNI = 7;', ' const dane = await pobierz({ dni: DNI });'], parts: [{ from: 0, old: 8, new: 8 }] }] }),
  ]),
  import: chat('import', 'claude', 'idle', [turn('Zaimportuj przepisy z pliku CSV.', 190, 180, [text('Wczytałem 120 z 300 przepisów.')])], { error: 'Limit konta się skończył', errorKind: 'limit' }),
  widzet: chat('widzet', 'gemini', 'idle', [turn('Zrób mały widżet z pogodą.', 110, 95, [text('Widżet pokazuje temperaturę i najbliższy deszcz.')])]),
  testy: chat('testy', 'claude', 'working', [turn('Sprawdź filtry na małym telefonie.', 3, null, [step('Bash', 'pnpm playwright test filtry', { command: true, state: 'running' })])]),
  'talk:wiosna': chat('talk:wiosna', 'claude', 'idle', [turn('Podaj trzy pomysły na wiosenną ofertę kwiaciarni.', 84, 83, [text('1. Bukiet tygodnia w stałej cenie.\n2. Dostawa w sobotę rano.\n3. Kartka pisana ręcznie w cenie.')])]),
  'bot:poranny': chat('bot:poranny', 'claude', 'idle', []),
  'bot:nocny': chat('bot:nocny', 'claude', 'working', []),
  'team:': chat('team:', '', 'idle', []),
};

const form = (name: string, prompt: string, avatar: string) => ({ name, prompt, avatar, agent: 'claude', model: '', effort: '', accountId: '', permission: 'ask', projectPath: SHOP.path, when: { kind: 'schedule', cron: '30 8 * * 1-5' }, replies: 'phone', emailTo: '', fallback: '' });
const REPORT = {
  id: 'run-1', status: 'ok', trigger: 'Codziennie, 8:30', started: start - 130 * MIN, ended: start - 125 * MIN, title: 'Wszystko działa, jedna strona zwolniła', notes: [],
  summary: '# Wszystko działa, jedna strona zwolniła\n\nSprawdziłem 12 wczorajszych zmian. Wszystkie testy przeszły.\n\n## Do obejrzenia\n\n- Strona **Katalog** ładuje się 2,4 s, wczoraj 1,1 s.\n- Zdjęcia bukietów nie są zmniejszane.\n\n## Liczby\n\n| Co | Dziś | Wczoraj |\n| --- | --- | --- |\n| Testy | 214 | 209 |\n| Katalog | 2,4 s | 1,1 s |\n\n## Co dalej\n\nMogę dodać zmniejszanie zdjęć.',
};
const bots = {
  dot: { id: 'dot-1', name: 'Dot', connected: true },
  bots: [
    { id: 'poranny', name: 'Poranny przegląd', avatar: 'bot-pr', agent: 'claude', state: 'idle', last: { status: 'ok', started: REPORT.started, ended: REPORT.ended, summary: REPORT.summary, title: REPORT.title, lead: 'Sprawdziłem 12 wczorajszych zmian.', state: 'important' }, schedule: 'Codziennie, 8:30', routines: ['Codziennie, 8:30'], form: form('Poranny przegląd', 'Sprawdź wczorajsze zmiany.', 'bot-pr') },
    { id: 'nocny', name: 'Nocne testy', avatar: 'bot-fix', agent: 'claude', state: 'working', last: { status: 'running', started: start - 6 * MIN, ended: null, summary: '' }, schedule: 'Codziennie, 23:00', form: form('Nocne testy', 'Uruchom testy.', 'bot-fix') },
    { id: 'ceny', name: 'Ceny kwiatów', avatar: 'bot-news', agent: 'codex', paused: true, state: 'idle', last: { status: 'failed', started: start - 1500 * MIN, ended: start - 1499 * MIN, summary: 'Strona hurtowni nie odpowiada.', title: 'Strona hurtowni nie odpowiada', state: 'failed' }, schedule: 'W poniedziałki, 7:00', form: form('Ceny kwiatów', 'Porównaj ceny.', 'bot-news') },
  ],
};
const talks = [
  { id: 'talk:wiosna', title: 'Pomysły na wiosenną ofertę', agent: 'claude', at: start - 84 * MIN, state: 'idle', said: 'Trzy pomysły: bukiet tygodnia, dostawa w sobotę rano i kartka.', project: '', canDelete: true },
  { id: 'talk:nazwa', title: 'Nazwa dla nowego działu z roślinami doniczkowymi', agent: 'codex', at: start - 26 * 60 * MIN, state: 'idle', said: 'Najkrótsza to „Doniczki”.', project: 'kwiaciarnia', canDelete: true },
  { id: 'talk:deszcz', title: 'Czym różni się deszcz od mżawki', agent: 'gemini', at: start - 3 * 24 * 60 * MIN, state: 'idle', said: 'Mżawka ma krople do pół milimetra.', project: '', canDelete: true },
];

const at = (hours: number) => Math.floor(start / 1000 + hours * 3600);
const usage = [
  { agent: 'claude', account: 'Claude 1', name: 'Claude 1', windows: [{ label: '5h', usedPercent: 91, resetsAt: at(1.6) }, { label: '7d', usedPercent: 48, resetsAt: at(80) }], checkedAt: sec(1) },
  { agent: 'claude', account: 'Claude 2', name: 'Claude 2', windows: [{ label: '5h', usedPercent: 12, resetsAt: at(4) }, { label: '7d', usedPercent: 30, resetsAt: at(110) }], checkedAt: sec(1) },
  { agent: 'codex', account: 'Codex', name: 'Codex', windows: [{ label: '5h', usedPercent: 34, resetsAt: at(3) }, { label: '7d', usedPercent: 21, resetsAt: at(60) }], checkedAt: sec(2) },
  { agent: 'gemini', account: 'Gemini', name: null, windows: [], problem: 'signedOut' },
];

const notice = (id: string, chatId: string, kind: string, name: string, agent: string, ago: number, value: string, more = {}) => ({
  id, chat: chatId, kind, name, project: SHOP.path, agent, child: false, at: sec(ago), text: value, command: '', answers: [], request: '', via: 'chat', cut: false, fresh: true, done: null, part: 'finished', card: false, muted: false, ...more,
});
let inbox: any = {
  locked: false, dots: ['opady'], muted: [], off: [],
  rows: [
    notice('n1', 'koszyk', 'approval', 'Koszyk na telefonie', 'claude', 2, 'Chce wystawić podgląd strony', { command: DEPLOY, request: 'ask-1', part: 'waiting', card: true }),
    notice('n2', 'kolory', 'question', 'Filtr kolorów', 'codex', 6, 'Jak pokazać kolory bukietów w filtrze?', { answers: ASK_COLOR.questions[0].options, request: 'ask-2', part: 'waiting' }),
    notice('n3', 'mockup:m1', 'mockup', 'Koszyk na telefonie: dwa układy', 'claude', 25, 'Makieta czeka na decyzję', { part: 'waiting' }),
    notice('n4', 'opady', 'finished', 'Wykres opadów', 'claude', 12, 'Wykres pokazuje teraz opady na siedem dni.', { project: WEATHER.path }),
    notice('n5', 'import', 'failed', 'Import przepisów z pliku', 'claude', 180, 'Limit konta się skończył.', { project: RECIPES.path, stands: true }),
    notice('n6', 'bot:poranny', 'botReply', 'Poranny przegląd', 'claude', 125, 'Wszystko działa, jedna strona zwolniła.', { fresh: false, part: 'earlier' }),
  ],
};

// One moment for all of it: the name of a run holds the time when it began.
const run = () => ({ ...swarmDemoRun('large', state.swarm, start), project: SHOP.path });
const small = () => ({ ...swarmDemoRun('small', 'done', start), project: WEATHER.path });
const plan = () => ({ ...swarmDemoView('large', start), id: 'nocne-testy', project: SHOP.path });
const mockupPage = '<!doctype html><meta name=viewport content="width=device-width"><style>body{font:max(16px,2.6vw) system-ui;margin:0;padding:5vw;background:#faf8f3;color:#222}b{display:block;padding:4vw;border-radius:12px;background:#255c41;color:#fff;text-align:center;margin-top:40px}</style><h2>Koszyk</h2><p>Bukiet wiosenny, 89 zł</p><p>Kartka, 5 zł</p><b>Zapłać 94 zł</b>';
/** What the phone sees of the screen of the computer: a drawing of a window, never a picture of a real one. */
const drawn = () => {
  const c = document.createElement('canvas'); c.width = 800; c.height = 500;
  const g = c.getContext('2d')!;
  const box = (color: string, ...all: number[][]) => { g.fillStyle = color; for (const [x, y, w, h] of all) { g.beginPath(); g.roundRect(x, y, w, h, Math.min(8, h / 2)); g.fill(); } };
  box('#2B3340', [0, 0, 800, 500]); box('#121215', [40, 36, 720, 428]); box('#0E0E10', [240, 36, 520, 428]);
  box('#3A3A44', [60, 60, 110, 10], [60, 100, 150, 8], [72, 122, 120, 8], [72, 144, 134, 8], [60, 184, 140, 8], [72, 206, 110, 8], [264, 110, 380, 8], [264, 130, 340, 8], [264, 150, 220, 8]);
  box('#1F1F24', [540, 64, 196, 28], [264, 180, 420, 120], [264, 404, 472, 40]); box('#5CC292', [280, 200, 220, 6], [280, 218, 180, 6]); box('#E5827E', [280, 240, 160, 6]);
  return c.toDataURL('image/jpeg', 0.8).split(',')[1];
};
const b64 = (value: string) => btoa(String.fromCharCode(...new TextEncoder().encode(value)));

/** What the scene asks for before the app starts. */
export const state = { swarm: 'trouble' as 'work' | 'trouble' | 'done', ring: false, offline: false, /** The request is too long to be seen whole. */ long: false, rights: { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true } };

let evening: any = { night: null, lid: false, lidAsks: false };
let awake = true;
const project = (p: typeof SHOP, branches: string[]) => ({ ...p, branches: branches.map((name) => ({ name, main: name === 'main' })) });
const models = {
  agent: 'claude', model: 'claude-opus-5-6', effort: 'high', manager: false,
  agents: [
    { id: 'claude', name: 'Claude', models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'max'] }, { id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] }] },
    { id: 'codex', name: 'Codex', models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high'] }] },
  ],
};

function answered(slug: string, allow: boolean, said?: Record<string, string>) {
  const c = chats[slug];
  if (!c) return;
  const last = c.turns[c.turns.length - 1];
  const more = said ? [text(`Dobrze: ${Object.values(said).join(', ')}.`)] : allow ? [step('Bash', DEPLOY, { command: true, state: 'running' })] : [text('W porządku, nie wystawiam podglądu. Zmiany zostają w plikach.')];
  chats[slug] = { ...c, rev: `${slug}-2`, pending: null, state: allow || said ? 'working' : 'idle', turns: [...c.turns.slice(0, -1), { ...last, blocks: [...last.blocks, ...more], ended: allow || said ? 0 : Date.now() }] };
  sessions = sessions.map((s) => (s.slug === slug ? { ...s, ask: undefined, state: allow || said ? 'working' : 'idle' } : s));
  inbox = { ...inbox, rows: inbox.rows.map((r: any) => (r.chat === slug && r.part === 'waiting' ? { ...r, part: 'earlier', done: 'answered', fresh: false } : r)) };
}
function say(slug: string, value: string) {
  const c = chats[slug] ?? chat(slug, 'claude', 'idle', []);
  chats[slug] = { ...c, rev: `${slug}-${Date.now()}`, state: 'working', error: null, errorKind: undefined, turns: [...c.turns, { user: value, started: Date.now(), ended: 0, blocks: [], files: [] }] };
}

const front = demoFrontSnapshot('pl');
const frontState = { seq: 1, epoch: 'e', root: SHOP.path, dir: '', label: 'React + Vite', allowed: true, run: front.run, views: front.views, problems: front.problems, autoFix: false, preexistingOpenProblems: 0 };

const LONG = Array.from({ length: 24 }, (_, i) => `cp build/strona-${i + 1}.html podglad/`).concat('rm -rf podglad/stare').join('\n');
const asking = <T,>(one: T): T => (state.long && one === (ASK_DEPLOY as unknown) ? { ...one, text: LONG } : one);

/** One answer to one action, or nothing when the made-up computer has nothing to say. */
function act(a: any): unknown {
  switch (a.kind) {
    case 'computer': return { name: 'Komputer domowy', os: 'macos', locked: false, screenLocked: false, battery: { percent: 82, charging: false }, celsius: null, awake, evening, seesScreen: true, controls: true, network: [{ mac: 'aa', ip: '192.0.2.5', broadcast: '192.0.2.255' }], rights: state.rights };
    case 'overview': return { sessions: sessions.map((s) => ({ ...s, ask: asking(s.ask) })), places: [project(SHOP, ['main', 'filtry']), project(WEATHER, ['main', 'widzet']), project(RECIPES, ['main'])], permission: 'ask', accounts: true };
    case 'chat': { const c = chats[a.slug] ?? chat(a.slug, 'claude', 'idle', []); return a.after === c.rev ? { rev: c.rev, same: true, state: c.state } : { ...c, pending: asking(c.pending) }; }
    case 'answer': answered(a.slug, a.allow, a.answers); return {};
    case 'say': say(a.slug, a.text); return {};
    case 'interrupt': { const c = chats[a.slug]; if (c) chats[a.slug] = { ...c, state: 'idle', rev: `${c.rev}s` }; sessions = sessions.map((s) => (s.slug === a.slug ? { ...s, state: 'idle' } : s)); return {}; }
    case 'step': return { text: ' ✓ src/wykres/Opady.test.tsx (6 tests)\n ✓ src/wykres/dane.test.ts (3 tests)\n\n Test Files  2 passed (2)\n      Tests  9 passed (9)', cut: false };
    case 'models': return models;
    case 'setModel': return { waits: false, applies: null };
    case 'chatAccount': return { id: 'claude-1', agent: 'claude', restarts: false };
    case 'queue': { const c = chats.bukiety; chats.bukiety = { ...c, rev: `${c.rev}q`, queue: a.mode === 'remove' ? [] : [{ ...(c.queue as any)[0], mode: a.mode }] }; return { text: 'Dodaj też sortowanie po cenie.' }; }
    case 'inbox': if (a.act?.act === 'readFinished') inbox = { ...inbox, dots: [], rows: inbox.rows.map((r: any) => (r.part === 'finished' ? { ...r, fresh: false, part: 'earlier' } : r)) }; return inbox;
    case 'talks': return { talks };
    case 'bots': return bots;
    case 'botRun': return { run: a.id === 'poranny' ? REPORT : null };
    case 'botMemory': return { text: 'Raport ma być krótki.' };
    case 'botChoices': return { agents: models.agents, accounts: [{ id: 'claude-1', agent: 'claude', name: 'Claude 1' }], projects: [{ path: SHOP.path, name: SHOP.name }], avatars: ['bot-pr', 'bot-fix', 'bot-news'], templates: [] };
    case 'usage': return { accounts: usage };
    case 'swarms': return { runs: [lightRun(run()), lightRun(small())], plans: [{ project: SHOP.path, projectName: 'kwiaciarnia', id: plan().id, name: 'Zwroty biletów, plan', agents: 6, parts: 8 }], ready: SWARM_ALL };
    case 'swarm': return { run: a.run === run().id ? run() : small() };
    case 'swarmPlan': return plan();
    case 'startSwarm': return { run: run().id };
    case 'mockups': return { mockups: [
      { id: 'm1', title: 'Koszyk na telefonie: dwa układy', project: 'kwiaciarnia', agent: 'claude', slug: 'koszyk', at: start - 25 * MIN, versions: [{ n: 1, at: start - 60 * MIN }, { n: 2, at: start - 25 * MIN }], verdict: null, note: '' },
      { id: 'm2', title: 'Wykres opadów', project: 'pogoda', agent: 'claude', slug: 'opady', at: start - 300 * MIN, versions: [{ n: 1, at: start - 300 * MIN }], verdict: 'accepted', note: '' },
      { id: 'm3', title: 'Druga wersja menu', project: 'przepisy', agent: 'codex', slug: 'import', at: start - 900 * MIN, versions: [{ n: 1, at: start - 900 * MIN }], verdict: 'cancelled', note: 'Zostaje obecne menu.' },
    ] };
    case 'mockup': return { data: mockupPage, next: null, size: mockupPage.length };
    case 'choices': return { projects: [SHOP, WEATHER, RECIPES].map((p) => ({ path: p.path, name: p.name, git: true, active: 1, account: 'claude-1' })), agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Gemini' }, { id: 'shell', name: 'Terminal' }] };
    case 'newSession': return { slug: 'opady' };
    case 'keepAwake': awake = a.on; return {};
    case 'evening': evening = a.act.act === 'start' ? { ...evening, night: { since: sec(0), until: at(10), hour: a.act.hour } } : { ...evening, night: null }; return evening;
    case 'screen': return { id: 's', jpeg: a.after === 's' ? null : drawn(), width: 800, height: 500, screen: { w: 1440, h: 900 }, pointer: { x: 700, y: 400 } };
    case 'files': return a.path ? { path: a.path, cut: false, entries: [{ name: 'src', folder: true, size: 0 }, { name: 'docs', folder: true, size: 0 }, { name: 'package.json', folder: false, size: 1240 }, { name: 'README.md', folder: false, size: 3310 }] } : { path: '', cut: false, entries: [{ name: '/demo/kwiaciarnia', folder: true, size: 0 }, { name: '/demo/pogoda', folder: true, size: 0 }] };
    case 'readFile': return { path: a.path, size: 60, text: '# Kwiaciarnia\n\nSklep z bukietami.\n' };
    case 'clipboard': return { text: 'https://example.com/koszyk' };
    case 'frontState': return a.path === SHOP.path ? frontState : null;
    case 'frontShot': { const [head, body] = getDemoMobileShot(a.name ?? 'cart').split(','); return { data: b64(decodeURIComponent(body)), next: null, size: body.length, mimeType: head.slice(5).split(';')[0] }; }
    default: return {};
  }
}

const listeners: Record<string, ((e: any) => void)[]> = {};
/** What the native part of the app would send during a call: words, levels. */
export const emit = (name: string, e: unknown) => { for (const run of listeners[name] ?? []) run(e); };
/** Every request, for the check of what works. */
export const asked: string[] = [];

export const iroh = {
  generateSecretKey: () => '0'.repeat(64),
  publicId: async () => 'demo',
  connect: async () => { if (state.offline) throw new Error('connect failed'); return 1; },
  close: async () => {},
  wake: async () => {},
  packageName: () => 'app.desk2.mobile',
  startKeepAlive: async () => true, clearNotices: async () => {}, setOpenChat: () => {}, noticesStopped: () => false, keepAliveRunning: () => true, clearStop: () => {},
  startCallAudio: async () => true, setCallAudioSpeaker: () => {}, setCallAudioMuted: () => {}, bargeInCallAudio: () => {}, stopCallAudio: async () => {},
  addListener: (name: string, run: (e: any) => void) => { (listeners[name] ??= []).push(run); return { remove: () => { listeners[name] = listeners[name].filter((x) => x !== run); } }; },
  request: async (_: number, raw: string) => {
    if (state.offline) throw new Error('connection closed');
    const r = JSON.parse(raw);
    asked.push(r.type === 'do' ? r.action.kind : r.type);
    const answers: Record<string, () => unknown> = {
      do: () => { const data = act(r.action); return data === null ? { type: 'error', code: 'bad_request', message: 'unknown variant' } : { type: 'done', data }; },
      listPermissions: () => ({ type: 'permissions', requests: [] }),
      pendingCalls: () => ({ type: 'pendingCalls', calls: state.ring ? [{ id: 'ring-1', agent: 'claude', title: 'Koszyk na telefonie', reason: 'Podgląd jest gotowy. Chcę zapytać o kolor przycisku.', project: SHOP.path, initialPrompt: null, ts: sec(0) }] : [] }),
      botReplies: () => ({ type: 'botReplies', replies: [] }),
      readLines: () => ({ type: 'lines', slug: r.slug, text: '$ pnpm dev\n\n  VITE v6.4.6  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  press h + enter to show help\n\n$ ' }),
      sendText: () => ({ type: 'sent' }),
      answerPermission: () => ({ type: 'answered' }),
      keepRights: () => { state.rights = r.rights; return { type: 'done', data: {} }; },
      callStart: () => ({ type: 'callStarted', callId: 'call-1', project: SHOP.path, greeting: r.incomingId ? 'Podgląd koszyka jest gotowy. Jaki kolor ma mieć przycisk „Zapłać”?' : 'Słucham. W czym pomóc?', can: ['audio', 'progress'] }),
      callSay: () => ({ type: 'callReply', callId: 'call-1', text: 'Dobrze, zmieniam przycisk na zielony i wystawiam nowy podgląd.' }),
      callProgress: () => ({ type: 'callProgress', callId: 'call-1', activity: null, text: null }),
      callEnd: () => ({ type: 'callEnded' }),
      deskInfo: () => ({ type: 'deskInfo', info: { name: 'Komputer domowy', os: 'macos', worktrees: 3, activeSessions: 4 } }),
      pushSubscription: () => ({ type: 'pushSubscription', subscription: null }),
      pushToken: () => ({ type: 'done', data: {} }),
    };
    return JSON.stringify((answers[r.type] ?? (() => ({ type: 'error', code: 'bad_request', message: 'unknown variant' })))());
  },
};
