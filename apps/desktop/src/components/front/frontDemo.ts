import type {
  FrontEvent,
  FrontProblem,
  FrontProject,
  FrontSize,
  FrontState,
  FrontView,
} from "@desk2/protocol";

export type DemoSceneId =
  | "mapping"
  | "result"
  | "repair"
  | "fast"
  | "stress3000"
  | "detect"
  | "edge-failed"
  | "edge-login"
  | "edge-clean"
  | "edge-ai-limit"
  | "edge-stopped";

export interface DemoAiLimit {
  exhausted: boolean;
  resetsAt: string;
  fallbackAccount: string;
}

export interface DemoScenario {
  id: DemoSceneId;
  project: FrontProject;
  /** Applied immediately before playback begins. */
  initialEvents: FrontEvent[];
  /** Emitted incrementally during playback (or applied immediately when reduced motion / jump to end). */
  playbackEvents: FrontEvent[];
  stepIntervalMs: number;
  aiLimit?: DemoAiLimit;
  startErrorLog?: string;
  initialViewImageOverrides?: Record<string, "before" | "after">;
}

export const DEMO_PROJECT: FrontProject = {
  root: "/proj/czajnik-i-lisc",
  dir: "",
  label: "React i Vite",
  start: "pnpm dev --port 4173",
  screens: 14,
  sizes: ["desktop", "phone"],
  themes: ["light", "dark"],
  languages: ["pl", "de"],
  allowed: true,
};

const DEMO_SCREENS: { id: string; screen: string; path: string; files: string[] }[] = [
  { id: "home", screen: "Strona główna", path: "/", files: ["src/pages/Home.tsx", "src/components/Navbar.tsx"] },
  { id: "catalog", screen: "Katalog herbat", path: "/sklep", files: ["src/pages/Catalog.tsx", "src/components/ProductCard.tsx", "src/data/catalog.ts"] },
  { id: "product", screen: "Karta produktu", path: "/produkt/sencha", files: ["src/pages/Product.tsx", "src/components/AddToCartButton.tsx", "src/components/ProductCard.tsx"] },
  { id: "cart", screen: "Koszyk", path: "/koszyk", files: ["src/pages/Cart.tsx", "src/components/CartSummary.tsx"] },
  { id: "checkout", screen: "Kasa i dostawa", path: "/kasa", files: ["src/pages/CheckoutSummary.tsx", "src/pages/Cart.tsx"] },
  { id: "thanks", screen: "Podziękowanie", path: "/zamowienie", files: ["src/pages/Thanks.tsx"] },
  { id: "search", screen: "Wyszukiwarka", path: "/szukaj", files: ["src/pages/Search.tsx"] },
  { id: "guide", screen: "Poradnik parzenia", path: "/parzenie", files: ["src/pages/Guide.tsx", "src/styles/guide.css"] },
  { id: "article", screen: "Artykuł o herbacie", path: "/artykul", files: ["src/pages/Article.tsx", "src/styles/guide.css"] },
  { id: "about", screen: "O palarni liści", path: "/o-nas", files: ["src/pages/About.tsx"] },
  { id: "contact", screen: "Kontakt", path: "/kontakt", files: ["src/pages/Contact.tsx"] },
  { id: "account", screen: "Moje konto", path: "/konto", files: ["src/pages/Account.tsx"] },
  { id: "fav", screen: "Ulubione", path: "/ulubione", files: ["src/pages/Favorites.tsx", "src/pages/Cart.tsx"] },
  { id: "help", screen: "Pytania i zwroty", path: "/pomoc", files: ["src/pages/Help.tsx"] },
];

const STATE_VARIANTS = ["domyślny", "z produktami", "po kliknięciu"] as const;

interface TeaFixture {
  states: FrontState[];
  views: FrontView[];
  problems: FrontProblem[];
}

function buildTeaFixture(): TeaFixture {
  const states: FrontState[] = [];
  const views: FrontView[] = [];

  for (const s of DEMO_SCREENS) {
    for (let stIdx = 0; stIdx < STATE_VARIANTS.length; stIdx++) {
      const stateId = `st-${s.id}-${stIdx}`;
      const steps =
        stIdx === 0
          ? [{ act: "open" as const, target: s.path }]
          : stIdx === 1
            ? [
                { act: "open" as const, target: "/sklep" },
                { act: "click" as const, target: "Dodaj do koszyka" },
                { act: "open" as const, target: s.path },
              ]
            : [
                { act: "open" as const, target: s.path },
                { act: "click" as const, target: "Dodaj do koszyka" },
              ];
      states.push({
        id: stateId,
        screen: s.screen,
        name: STATE_VARIANTS[stIdx],
        steps,
        files: s.files,
      });

      for (const size of ["desktop", "phone"] as FrontSize[]) {
        for (const theme of ["light", "dark"]) {
          for (const language of ["pl", "de"]) {
            views.push({
              id: `v-${s.id}-${stIdx}-${size}-${theme}-${language}`,
              state: stateId,
              size,
              theme,
              language,
              status: "ok",
              changed: false,
            });
          }
        }
      }
    }
  }

  const matchViews = (pred: (v: FrontView) => boolean) => views.filter(pred);

  const overflowViews = matchViews(
    (v) =>
      (v.state.startsWith("st-cart-1") || v.state.startsWith("st-checkout-1") || v.state.startsWith("st-fav-1")) &&
      v.size === "phone",
  );
  const deadClickViews = matchViews((v) => v.state === "st-product-2");
  const undefinedViews = matchViews((v) => v.state === "st-checkout-1" || v.state === "st-checkout-2");
  const clippedDeViews = matchViews(
    (v) => (v.state.startsWith("st-catalog-") || v.state.startsWith("st-product-")) && v.language === "de",
  );
  const contrastViews = matchViews(
    (v) =>
      (v.state.startsWith("st-guide-0") ||
        v.state.startsWith("st-guide-1") ||
        v.state.startsWith("st-article-0") ||
        v.state.startsWith("st-article-1")) &&
      v.theme === "dark",
  );
  const brokenImgViews = matchViews((v) => v.state === "st-catalog-0");

  const problems: FrontProblem[] = [
    {
      id: "overflow-phone",
      kind: "overflow",
      severity: "high",
      title: "Przycisk „Zamawiam” wychodzi poza ekran telefonu",
      why: "Przycisk zakupu ma stałą szerokość i wystaje 46 px poza prawą krawędź ekranu, więc klient na telefonie musi przewijać stronę w bok.",
      places: overflowViews.map((v) => ({ view: v.id, rects: [{ x: 18, y: 204, width: 294, height: 34 }] })),
      file: "src/pages/Cart.tsx",
      line: 84,
      steps: [
        { act: "open", target: "/sklep" },
        { act: "click", target: "Dodaj do koszyka" },
        { act: "open", target: "/koszyk" },
      ],
      status: "new",
    },
    {
      id: "dead-click",
      kind: "dead_click",
      severity: "high",
      title: "Kliknięcie „Dodaj do koszyka” nic nie robi",
      why: "Przezroczysta warstwa opisu zasłania prawą część przycisku. Po kliknięciu licznik koszyka zostaje na zerze i sklep wygląda na zepsuty.",
      places: deadClickViews.map((v) => ({ view: v.id, rects: [{ x: 186, y: 174, width: 146, height: 34 }] })),
      file: "src/components/AddToCartButton.tsx",
      line: 42,
      steps: [
        { act: "open", target: "/produkt/sencha" },
        { act: "click", target: "Dodaj do koszyka" },
      ],
      status: "new",
    },
    {
      id: "undefined-text",
      kind: "raw_text",
      severity: "high",
      title: "Na ekranie widać napis „undefined” zamiast ceny dostawy",
      why: "Przy darmowej dostawie powyżej 150 zł pojawia się surowy tekst techniczny „undefined zł”, co podważa zaufanie tuż przed płatnością.",
      places: undefinedViews.map((v) => ({ view: v.id, rects: [{ x: 356, y: 148, width: 112, height: 22 }] })),
      file: "src/pages/CheckoutSummary.tsx",
      line: 61,
      steps: [
        { act: "open", target: "/koszyk" },
        { act: "click", target: "Przejdź do kasy" },
      ],
      status: "new",
    },
    {
      id: "clipped-de",
      kind: "clipped_text",
      severity: "medium",
      title: "Tekst ucięty w wersji niemieckiej",
      why: "Niemiecki napis „In den Einkaufswagen” nie mieści się na wąskim przycisku dobranym pod krótkie „Do koszyka” i urywa się w połowie.",
      places: clippedDeViews.map((v) => ({ view: v.id, rects: [{ x: 26, y: 200, width: 116, height: 28 }] })),
      file: "src/components/ProductCard.tsx",
      line: 53,
      steps: [{ act: "open", target: "/sklep?lang=de" }],
      status: "new",
    },
    {
      id: "low-contrast",
      kind: "contrast",
      severity: "medium",
      title: "Za słaby kontrast opisu w ciemnym motywie",
      why: "Szare litery na ciemnym tle mają kontrast 2,1:1 (wymagane minimum to 4,5:1), więc opisu temperatur i czasu parzenia prawie nie widać.",
      places: contrastViews.map((v) => ({ view: v.id, rects: [{ x: 24, y: 114, width: 452, height: 64 }] })),
      file: "src/styles/guide.css",
      line: 29,
      steps: [{ act: "open", target: "/parzenie" }],
      status: "new",
    },
    {
      id: "broken-img",
      kind: "broken_image",
      severity: "medium",
      title: "Zdjęcie herbaty się nie wczytuje",
      why: "Brakujący plik zdjęcia dla „Oolong Górski” zostawia pustą ramkę z błędem 404 w katalogu i zniechęca do kliknięcia produktu.",
      places: brokenImgViews.map((v) => ({ view: v.id, rects: [{ x: 184, y: 92, width: 132, height: 74 }] })),
      file: "src/data/catalog.ts",
      line: 19,
      steps: [{ act: "open", target: "/sklep" }],
      status: "new",
    },
  ];

  const problemViewIds = new Set(problems.flatMap((p) => p.places.map((pl) => pl.view)));
  for (const v of views) {
    if (problemViewIds.has(v.id)) {
      v.status = "problem";
    }
  }

  return { states, views, problems };
}

let cachedTea: TeaFixture | null = null;
export function getTeaFixture(): TeaFixture {
  if (!cachedTea) cachedTea = buildTeaFixture();
  return cachedTea;
}

/** 3,000-view stress fixture for smoothness and lazy image loading verification. */
export function buildStress3000Fixture(): TeaFixture {
  const states: FrontState[] = [];
  const views: FrontView[] = [];
  const sizes: FrontSize[] = ["desktop", "tablet", "phone"];
  const themes = ["light", "dark"];
  const languages = ["pl", "de"];
  // 250 states x 3 sizes x 2 themes x 2 languages = 3,000 views
  for (let i = 0; i < 250; i++) {
    const base = DEMO_SCREENS[i % DEMO_SCREENS.length];
    const sid = `st-stress-${i}`;
    states.push({
      id: sid,
      screen: `${base.screen} #${Math.floor(i / DEMO_SCREENS.length) + 1}`,
      name: STATE_VARIANTS[i % 3],
      steps: [{ act: "open", target: `${base.path}?p=${i}` }],
      files: base.files,
    });
    for (const size of sizes) {
      for (const theme of themes) {
        for (const language of languages) {
          const id = `v-stress-${i}-${size}-${theme}-${language}`;
          const broken = (i % 19 === 0 && size === "phone") || (i % 29 === 0 && theme === "dark");
          views.push({
            id,
            state: sid,
            size,
            theme,
            language,
            status: broken ? "problem" : "ok",
            changed: i % 11 === 0,
          });
        }
      }
    }
  }

  const phoneBroken = views.filter((v) => v.status === "problem" && v.size === "phone");
  const darkBroken = views.filter((v) => v.status === "problem" && v.theme === "dark" && v.size !== "phone");
  const problems: FrontProblem[] = [
    {
      id: "overflow-phone",
      kind: "overflow",
      severity: "high",
      title: "Przycisk „Zamawiam” wychodzi poza ekran telefonu",
      why: "Stała szerokość przycisku wypycha stronę w bok na telefonie.",
      places: phoneBroken.map((v) => ({ view: v.id, rects: [{ x: 18, y: 204, width: 294, height: 34 }] })),
      file: "src/pages/Cart.tsx",
      line: 84,
      status: "new",
    },
    {
      id: "low-contrast",
      kind: "contrast",
      severity: "medium",
      title: "Za słaby kontrast opisu w ciemnym motywie",
      why: "Kontrast 2,1:1 na ciemnym tle utrudnia czytanie opisu.",
      places: darkBroken.map((v) => ({ view: v.id, rects: [{ x: 24, y: 114, width: 452, height: 64 }] })),
      file: "src/styles/guide.css",
      line: 29,
      status: "new",
    },
  ];
  return { states, views, problems };
}

export function buildDemoScenario(scene: DemoSceneId): DemoScenario {
  const tea = getTeaFixture();
  const baseTime = 1_766_770_000_000;

  if (scene === "detect") {
    return {
      id: scene,
      project: { ...DEMO_PROJECT, allowed: false },
      initialEvents: [],
      playbackEvents: [],
      stepIntervalMs: 120,
    };
  }

  if (scene === "mapping") {
    const runId = "run-map-1";
    const playbackEvents: FrontEvent[] = [
      {
        type: "run",
        run: {
          id: runId,
          phase: "mapping",
          startedAt: baseTime,
          ms: 500,
          states: 0,
          views: 0,
          checked: 0,
          changed: 0,
          problems: 0,
          skipped: [],
        },
      },
    ];

    // Phase 1: Mapping (states grow from 0 -> 42; total views unknown = 0, wall expands as views are discovered)
    const statesPerStep = 3;
    for (let i = 0; i < tea.states.length; i += statesPerStep) {
      const stateSlice = tea.states.slice(i, i + statesPerStep);
      const stateIds = new Set(stateSlice.map((s) => s.id));
      const discoveredViews = tea.views
        .filter((v) => stateIds.has(v.state))
        .map((v) => ({ ...v, status: "waiting" as const }));
      const foundStates = Math.min(tea.states.length, i + statesPerStep);
      playbackEvents.push({ type: "states", run: runId, states: stateSlice });
      playbackEvents.push({ type: "views", run: runId, views: discoveredViews });
      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          phase: "mapping",
          startedAt: baseTime,
          ms: Math.round((foundStates / tea.states.length) * 14000),
          states: foundStates,
          views: 0,
          checked: 0,
          changed: 0,
          problems: 0,
          skipped: [],
        },
      });
    }

    // Phase 2: Map is ready -> same wall transitions seamlessly into checking 336 views!
    const viewsPerStep = 28;
    const emittedProbIds = new Set<string>();
    for (let i = 0; i < tea.views.length; i += viewsPerStep) {
      const slice = tea.views.slice(i, i + viewsPerStep);
      const checked = Math.min(tea.views.length, i + viewsPerStep);
      playbackEvents.push({ type: "views", run: runId, views: slice });

      const newlyHit = tea.problems.filter((p) => {
        const hitSlice = p.places.some((pl) => slice.some((v) => v.id === pl.view));
        if (hitSlice) emittedProbIds.add(p.id);
        return hitSlice;
      });
      if (newlyHit.length > 0) {
        const partialProblems = newlyHit.map((p) => ({
          ...p,
          places: p.places.filter((pl) => tea.views.slice(0, checked).some((v) => v.id === pl.view)),
        }));
        playbackEvents.push({ type: "problems", run: runId, problems: partialProblems });
      }
      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          phase: checked >= tea.views.length ? "done" : "checking",
          startedAt: baseTime,
          ms: 14000 + Math.round((checked / tea.views.length) * 28000),
          states: tea.states.length,
          views: tea.views.length,
          checked,
          changed: 0,
          problems: emittedProbIds.size,
          skipped: [
            { what: "Prawdziwa płatność kartą i logowanie banku", why: "server" },
          ],
        },
      });
    }

    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents: playbackEvents.slice(0, 1),
      playbackEvents: playbackEvents.slice(1),
      stepIntervalMs: 110,
    };
  }

  if (scene === "fast") {
    // Full map already exists (336 views), now a fast run checks only 12 views that use src/pages/Cart.tsx!
    const baselineId = "run-base-full";
    const fastId = "run-fast-cart";
    const cleanViews = tea.views.map((v) => ({ ...v, status: "ok" as const, changed: false }));
    const initialEvents: FrontEvent[] = [
      {
        type: "run",
        run: {
          id: baselineId,
          phase: "done",
          startedAt: baseTime - 120_000,
          ms: 42_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: 0,
          problems: 0,
          skipped: [],
        },
      },
      { type: "states", run: baselineId, states: tea.states },
      { type: "views", run: baselineId, views: cleanViews },
    ];

    const cartViews = tea.views.filter(
      (v) =>
        (v.state === "st-cart-1" || v.state === "st-checkout-1" || v.state === "st-fav-1") &&
        v.size === "phone",
    );
    const playbackEvents: FrontEvent[] = [
      {
        type: "run",
        run: {
          id: fastId,
          phase: "checking",
          startedAt: baseTime,
          ms: 400,
          states: 3,
          views: cartViews.length,
          checked: 0,
          changed: 0,
          problems: 0,
          skipped: [],
        },
      },
      {
        type: "views",
        run: fastId,
        views: cartViews.map((v) => ({ ...v, status: "waiting" as const, changed: false })),
      },
    ];

    for (let i = 0; i < cartViews.length; i += 2) {
      const pair = cartViews.slice(i, i + 2).map((v) => ({
        ...v,
        status: "ok" as const,
        changed: true,
      }));
      const checked = Math.min(cartViews.length, i + 2);
      playbackEvents.push({ type: "views", run: fastId, views: pair });
      playbackEvents.push({
        type: "run",
        run: {
          id: fastId,
          phase: checked >= cartViews.length ? "done" : "checking",
          startedAt: baseTime,
          ms: 400 + Math.round((checked / cartViews.length) * 2800),
          states: 3,
          views: cartViews.length,
          checked,
          changed: checked,
          problems: 0,
          skipped: [],
        },
      });
    }

    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents,
      playbackEvents,
      stepIntervalMs: 220,
    };
  }

  if (scene === "repair") {
    const runId = "run-repair";
    const initialEvents: FrontEvent[] = [
      {
        type: "run",
        run: {
          id: runId,
          phase: "done",
          startedAt: baseTime,
          ms: 42_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: 0,
          problems: tea.problems.length,
          skipped: [],
        },
      },
      { type: "states", run: runId, states: tea.states },
      { type: "views", run: runId, views: tea.views },
      { type: "problems", run: runId, problems: tea.problems },
    ];

    const playbackEvents: FrontEvent[] = [];
    let fixedCount = 0;
    for (const prob of tea.problems) {
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "fixing" }],
      });
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "checking" }],
      });
      fixedCount++;
      const fixedViewIds = new Set(prob.places.map((p) => p.view));
      playbackEvents.push({
        type: "views",
        run: runId,
        views: tea.views
          .filter((v) => fixedViewIds.has(v.id))
          .map((v) => ({ ...v, status: "ok" as const, changed: true })),
      });
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "fixed" }],
      });
      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          phase: "done",
          startedAt: baseTime,
          ms: 42_000 + fixedCount * 3000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: fixedCount * 12,
          problems: Math.max(0, tea.problems.length - fixedCount),
          skipped: [],
        },
      });
    }

    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents,
      playbackEvents,
      stepIntervalMs: 320,
    };
  }

  if (scene === "stress3000") {
    const stress = buildStress3000Fixture();
    const runId = "run-stress-3000";
    return {
      id: scene,
      project: { ...DEMO_PROJECT, screens: 250, sizes: ["desktop", "tablet", "phone"] },
      initialEvents: [
        {
          type: "run",
          run: {
            id: runId,
            phase: "done",
            startedAt: baseTime,
            ms: 118_000,
            states: stress.states.length,
            views: stress.views.length,
            checked: stress.views.length,
            changed: 24,
            problems: stress.problems.length,
            skipped: [],
          },
        },
        { type: "states", run: runId, states: stress.states },
        { type: "views", run: runId, views: stress.views },
        { type: "problems", run: runId, problems: stress.problems },
      ],
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-failed") {
    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents: [
        {
          type: "run",
          run: {
            id: "run-failed",
            phase: "failed",
            startedAt: baseTime,
            ms: 2100,
            states: 0,
            views: 0,
            checked: 0,
            changed: 0,
            problems: 0,
            reason: "Projekt nie uruchomił się na lokalnym porcie: brakuje pakietu „vite-plugin-svg” po ostatniej zmianie w package.json.",
            skipped: [],
          },
        },
      ],
      playbackEvents: [],
      stepIntervalMs: 0,
      startErrorLog: "$ pnpm dev --port 4173\nError: Cannot find module 'vite-plugin-svg'\n  imported from vite.config.ts:4",
    };
  }

  if (scene === "edge-login") {
    const publicViews = tea.views.slice(0, 240);
    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents: [
        {
          type: "run",
          run: {
            id: "run-login",
            phase: "done",
            startedAt: baseTime,
            ms: 31_000,
            states: 30,
            views: 240,
            checked: 240,
            changed: 0,
            problems: 2,
            skipped: [
              { what: "Moje konto, Historia zamówień i Ulubione (72 widoki)", why: "login" },
              { what: "Płatność i status przesyłki na żywo (24 widoki)", why: "server" },
            ],
          },
        },
        { type: "states", run: "run-login", states: tea.states.slice(0, 30) },
        { type: "views", run: "run-login", views: publicViews },
        { type: "problems", run: "run-login", problems: tea.problems.slice(0, 2) },
      ],
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-clean") {
    const okViews = tea.views.map((v) => ({ ...v, status: "ok" as const }));
    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents: [
        {
          type: "run",
          run: {
            id: "run-clean",
            phase: "done",
            startedAt: baseTime,
            ms: 41_000,
            states: tea.states.length,
            views: okViews.length,
            checked: okViews.length,
            changed: 0,
            problems: 0,
            skipped: [
              { what: "Prawdziwa płatność kartą i logowanie banku", why: "server" },
            ],
          },
        },
        { type: "states", run: "run-clean", states: tea.states },
        { type: "views", run: "run-clean", views: okViews },
      ],
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-stopped") {
    const partialViews = tea.views.map((v, idx) =>
      idx < 184 ? v : { ...v, status: "waiting" as const },
    );
    return {
      id: scene,
      project: DEMO_PROJECT,
      initialEvents: [
        {
          type: "run",
          run: {
            id: "run-stopped",
            phase: "stopped",
            startedAt: baseTime,
            ms: 23_000,
            states: tea.states.length,
            views: tea.views.length,
            checked: 184,
            changed: 0,
            problems: 3,
            reason: "Przerwano w trakcie sprawdzania (zmieniono pliki w projekcie).",
            skipped: [{ what: "152 niesprawdzone widoki", why: "time" }],
          },
        },
        { type: "states", run: "run-stopped", states: tea.states },
        { type: "views", run: "run-stopped", views: partialViews },
        { type: "problems", run: "run-stopped", problems: tea.problems.slice(0, 3) },
      ],
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  // Default: "result" or "edge-ai-limit"
  const runId = scene === "edge-ai-limit" ? "run-ai-limit" : "run-result";
  return {
    id: scene,
    project: DEMO_PROJECT,
    initialEvents: [
      {
        type: "run",
        run: {
          id: runId,
          phase: "done",
          startedAt: baseTime,
          ms: 42_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: 14,
          problems: tea.problems.length,
          skipped: [{ what: "Prawdziwa płatność kartą", why: "server" }],
        },
      },
      { type: "states", run: runId, states: tea.states },
      { type: "views", run: runId, views: tea.views },
      { type: "problems", run: runId, problems: tea.problems },
    ],
    playbackEvents: [],
    stepIntervalMs: 0,
    aiLimit:
      scene === "edge-ai-limit"
        ? { exhausted: true, resetsAt: "19:00", fallbackAccount: "Codex (69%)" }
        : undefined,
  };
}

// ---- Lazy SVG Thumbnail & Full Detail Image Provider (keyed by viewId) ----

function toSvgUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildThumbSvg(view: FrontView): string {
  const isDark = view.theme === "dark";
  const isPhone = view.size === "phone";
  const bg = isDark ? "#1A201D" : "#FAF7F0";
  const nav = isDark ? "#131715" : "#EDE7DA";
  const accent = isDark ? "#589C74" : "#264B37";
  const muted = isDark ? "#313A35" : "#DDD6C7";
  const text = isDark ? "#9AA79F" : "#4C5650";

  const rx = isPhone ? 22 : 2;
  const rw = isPhone ? 52 : 92;
  const hash = [...view.state].reduce((a, c) => a + c.charCodeAt(0), 0);
  const kind = hash % 4;

  let body = "";
  if (kind === 0) {
    body = `<rect x="${rx + 4}" y="17" width="${rw - 8}" height="22" rx="2" fill="${accent}"/>
            <rect x="${rx + 4}" y="43" width="${(rw - 12) / 2}" height="20" rx="2" fill="${muted}"/>
            <rect x="${rx + 8 + (rw - 12) / 2}" y="43" width="${(rw - 12) / 2}" height="20" rx="2" fill="${muted}"/>`;
  } else if (kind === 1) {
    const cols = isPhone ? 2 : 3;
    const cw = (rw - 8 - (cols - 1) * 4) / cols;
    for (let c = 0; c < cols; c++) {
      const cx = rx + 4 + c * (cw + 4);
      const broken = c === 1 && view.status === "problem" && view.state.includes("catalog-0");
      body += `<rect x="${cx}" y="18" width="${cw}" height="28" rx="2" fill="${broken ? "#C53030" : muted}"/>
               <rect x="${cx}" y="50" width="${cw * 0.75}" height="4" rx="1" fill="${text}"/>`;
    }
  } else if (kind === 2) {
    body = `<rect x="${rx + 4}" y="18" width="${rw * 0.38}" height="42" rx="2" fill="${muted}"/>
            <rect x="${rx + 8 + rw * 0.38}" y="20" width="${rw * 0.44}" height="5" rx="1" fill="${text}"/>
            <rect x="${rx + 8 + rw * 0.38}" y="30" width="${rw * 0.32}" height="4" rx="1" fill="${muted}"/>
            <rect x="${rx + 8 + rw * 0.38}" y="44" width="${rw * 0.42}" height="12" rx="2" fill="${accent}"/>`;
  } else {
    body = `<rect x="${rx + 4}" y="18" width="${rw - 8}" height="5" rx="1" fill="${muted}"/>
            <rect x="${rx + 4}" y="27" width="${rw * 0.75}" height="5" rx="1" fill="${muted}"/>
            <rect x="${rx + 4}" y="36" width="${rw * 0.65}" height="5" rx="1" fill="${muted}"/>
            <rect x="${rx + 4}" y="48" width="${rw * 0.6}" height="11" rx="2" fill="${accent}"/>`;
  }

  return toSvgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 68" width="96" height="68">
      <rect width="96" height="68" fill="${isDark ? "#0F1210" : "#EAEAEF"}"/>
      <rect x="${rx}" y="2" width="${rw}" height="64" rx="${isPhone ? 5 : 3}" fill="${bg}" stroke="${isDark ? "#2D3631" : "#D5CFC2"}" stroke-width="1"/>
      <rect x="${rx}" y="2" width="${rw}" height="11" rx="2" fill="${nav}"/>
      <rect x="${rx + 4}" y="5" width="${Math.max(12, rw * 0.25)}" height="4" rx="1" fill="${accent}"/>
      ${body}
    </svg>`,
  );
}

function buildDetailSvg(problemId: string, variant: "before" | "after"): string {
  const isAfter = variant === "after";
  const font = "Inter, -apple-system, sans-serif";

  if (problemId === "overflow-phone") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
      <rect width="520" height="300" fill="#141618"/>
      <rect x="112" y="16" width="268" height="268" rx="18" fill="#FAF8F3" stroke="#2D332F" stroke-width="4"/>
      <rect x="114" y="18" width="264" height="32" rx="14" fill="#EFEAE0"/>
      <text x="128" y="38" font-family="${font}" font-size="12" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="364" y="38" font-family="${font}" font-size="11" text-anchor="end" fill="#5C6660">Koszyk (2)</text>
      <text x="128" y="76" font-family="${font}" font-size="15" font-weight="700" fill="#1F2421">Twój koszyk</text>
      <text x="128" y="108" font-family="${font}" font-size="12" fill="#4A544E">Zielona Sencha 100 g</text>
      <text x="364" y="108" font-family="${font}" font-size="12" font-weight="600" text-anchor="end" fill="#1F2421">48,00 zł</text>
      <line x1="128" y1="120" x2="364" y2="120" stroke="#E5DFD3"/>
      <text x="128" y="142" font-family="${font}" font-size="12" fill="#4A544E">Dzbanek żeliwny 0,8 l</text>
      <text x="364" y="142" font-family="${font}" font-size="12" font-weight="600" text-anchor="end" fill="#1F2421">129,00 zł</text>
      <line x1="128" y1="154" x2="364" y2="154" stroke="#E5DFD3"/>
      <text x="128" y="178" font-family="${font}" font-size="13" font-weight="700" fill="#1F2421">Razem</text>
      <text x="364" y="178" font-family="${font}" font-size="13" font-weight="700" text-anchor="end" fill="#1F2421">177,00 zł</text>
      ${
        isAfter
          ? `<rect x="128" y="204" width="236" height="36" rx="7" fill="#264B37"/>
             <text x="246" y="226" font-family="${font}" font-size="12" font-weight="600" text-anchor="middle" fill="#FFFFFF">Zamawiam i płacę · 177 zł</text>`
          : `<line x1="380" y1="18" x2="380" y2="282" stroke="#E05252" stroke-width="2" stroke-dasharray="5 4"/>
             <rect x="128" y="204" width="302" height="36" rx="7" fill="#264B37" stroke="#E05252" stroke-width="2.5"/>
             <text x="279" y="226" font-family="${font}" font-size="12" font-weight="600" text-anchor="middle" fill="#FFFFFF">Zamawiam i płacę · 177,00 zł →</text>
             <rect x="388" y="168" width="114" height="24" rx="5" fill="#C53030"/>
             <text x="445" y="184" font-family="${font}" font-size="11" font-weight="600" text-anchor="middle" fill="#FFFFFF">Wystaje 46 px</text>`
      }
    </svg>`);
  }

  if (problemId === "dead-click") {
    // Fix #3 from mockup critique: translucent hatch over button edge + callout cleanly ABOVE button so "Dodaj do koszyka" stays 100% readable!
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
      <rect width="520" height="300" fill="#141618"/>
      <rect x="20" y="18" width="480" height="264" rx="12" fill="#FAF8F3" stroke="#D7D0C2"/>
      <rect x="20" y="18" width="480" height="34" rx="12" fill="#EFEAE0"/>
      <text x="38" y="39" font-family="${font}" font-size="12" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="480" y="39" font-family="${font}" font-size="12" font-weight="700" text-anchor="end" fill="${isAfter ? "#2F855A" : "#C53030"}">Koszyk (${isAfter ? "1" : "0"})</text>
      <rect x="42" y="76" width="128" height="148" rx="10" fill="#E8EFE9"/>
      <rect x="74" y="106" width="64" height="82" rx="8" fill="#264B37"/>
      <rect x="82" y="96" width="48" height="12" rx="4" fill="#3B6E52"/>
      <circle cx="106" cy="147" r="14" fill="#EAE4D3"/>
      <text x="192" y="98" font-family="${font}" font-size="17" font-weight="700" fill="#1F2421">Biała Piwonia (Pai Mu Tan)</text>
      <text x="192" y="120" font-family="${font}" font-size="12" fill="#5C6660">Delikatne liście z wiosennego zbioru · 100 g</text>
      <text x="192" y="150" font-family="${font}" font-size="18" font-weight="700" fill="#1F2421">54,00 zł</text>
      ${
        isAfter
          ? `<rect x="192" y="184" width="168" height="38" rx="7" fill="#264B37"/>
             <text x="276" y="207" font-family="${font}" font-size="13" font-weight="600" text-anchor="middle" fill="#FFFFFF">Dodaj do koszyka</text>
             <rect x="372" y="190" width="108" height="26" rx="5" fill="#2F855A"/>
             <text x="426" y="207" font-family="${font}" font-size="11" font-weight="600" text-anchor="middle" fill="#FFFFFF">Dodano (1)</text>`
          : `<rect x="192" y="184" width="168" height="38" rx="7" fill="#264B37"/>
             <text x="276" y="207" font-family="${font}" font-size="13" font-weight="600" text-anchor="middle" fill="#FFFFFF">Dodaj do koszyka</text>
             <rect x="276" y="178" width="94" height="50" rx="6" fill="rgba(224,82,82,0.18)" stroke="#C53030" stroke-width="2" stroke-dasharray="4 3"/>
             <rect x="276" y="148" width="204" height="24" rx="5" fill="#C53030"/>
             <text x="378" y="164" font-family="${font}" font-size="11" font-weight="600" text-anchor="middle" fill="#FFFFFF">Niewidoczna warstwa zasłania klik</text>`
      }
    </svg>`);
  }

  if (problemId === "undefined-text") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
      <rect width="520" height="300" fill="#141618"/>
      <rect x="20" y="18" width="480" height="264" rx="12" fill="#FAF8F3" stroke="#D7D0C2"/>
      <rect x="20" y="18" width="480" height="34" rx="12" fill="#EFEAE0"/>
      <text x="38" y="39" font-family="${font}" font-size="12" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="480" y="39" font-family="${font}" font-size="11" text-anchor="end" fill="#5C6660">Kasa · krok 2 z 2</text>
      <text x="38" y="80" font-family="${font}" font-size="16" font-weight="700" fill="#1F2421">Podsumowanie zamówienia</text>
      <text x="38" y="112" font-family="${font}" font-size="12" fill="#4A544E">Zielona Sencha (100 g)</text>
      <text x="480" y="112" font-family="${font}" font-size="12" font-weight="600" text-anchor="end" fill="#1F2421">48,00 zł</text>
      <text x="38" y="138" font-family="${font}" font-size="12" fill="#4A544E">Dzbanek żeliwny 0,8 l</text>
      <text x="480" y="138" font-family="${font}" font-size="12" font-weight="600" text-anchor="end" fill="#1F2421">129,00 zł</text>
      <line x1="38" y1="152" x2="480" y2="152" stroke="#E2DDD2"/>
      <text x="38" y="176" font-family="${font}" font-size="12" fill="#4A544E">Dostawa (paczkomat)</text>
      ${
        isAfter
          ? `<rect x="348" y="160" width="132" height="24" rx="5" fill="#DCFCE7" stroke="#2F855A"/>
             <text x="414" y="176" font-family="${font}" font-size="11" font-weight="600" text-anchor="middle" fill="#166534">0,00 zł (darmowa)</text>`
          : `<rect x="372" y="160" width="108" height="24" rx="5" fill="#FEE2E2" stroke="#C53030" stroke-width="2"/>
             <text x="426" y="176" font-family="monospace" font-size="12" font-weight="700" text-anchor="middle" fill="#B91C1C">undefined zł</text>`
      }
      <text x="38" y="216" font-family="${font}" font-size="14" font-weight="700" fill="#1F2421">Do zapłaty</text>
      <text x="480" y="216" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">177,00 zł</text>
      <rect x="326" y="232" width="154" height="34" rx="7" fill="#264B37"/>
      <text x="403" y="253" font-family="${font}" font-size="12" font-weight="600" text-anchor="middle" fill="#FFFFFF">Potwierdź zamówienie</text>
    </svg>`);
  }

  if (problemId === "clipped-de") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
      <rect width="520" height="300" fill="#141618"/>
      <rect x="20" y="18" width="480" height="264" rx="12" fill="#FAF8F3" stroke="#D7D0C2"/>
      <rect x="20" y="18" width="480" height="34" rx="12" fill="#EFEAE0"/>
      <text x="38" y="39" font-family="${font}" font-size="12" font-weight="700" fill="#264B37">Teekanne &amp; Blatt</text>
      <text x="480" y="39" font-family="${font}" font-size="11" text-anchor="end" fill="#5C6660">Shop · DE · Warenkorb</text>
      <text x="38" y="80" font-family="${font}" font-size="16" font-weight="700" fill="#1F2421">Grüner Tee · Katalog</text>
      ${[0, 1, 2]
        .map((c) => {
          const x = 38 + c * 150;
          const names = ["Grüner Sencha", "Oolong Bergtee", "Schwarzer Assam"];
          const prices = ["11,50 €", "14,90 €", "9,20 €"];
          return `<rect x="${x}" y="98" width="138" height="162" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
            <rect x="${x + 10}" y="108" width="118" height="66" rx="6" fill="#E9F0EA"/>
            <circle cx="${x + 69}" cy="141" r="18" fill="${c === 0 ? "#2F6B48" : c === 1 ? "#9A6B32" : "#6E3B2B"}"/>
            <text x="${x + 10}" y="192" font-family="${font}" font-size="12" font-weight="600" fill="#1F2421">${names[c]}</text>
            <text x="${x + 10}" y="209" font-family="${font}" font-size="11" fill="#5C6660">${prices[c]}</text>
            ${
              isAfter
                ? `<rect x="${x + 10}" y="220" width="118" height="28" rx="6" fill="#264B37"/>
                   <text x="${x + 69}" y="238" font-family="${font}" font-size="11" font-weight="600" text-anchor="middle" fill="#FFFFFF">In den Warenkorb</text>`
                : `<rect x="${x + 10}" y="220" width="96" height="28" rx="6" fill="#264B37" stroke="#E05252" stroke-width="2"/>
                   <text x="${x + 16}" y="238" font-family="${font}" font-size="11" font-weight="600" fill="#FFFFFF">In den Einkaufs</text>`
            }`;
        })
        .join("")}
    </svg>`);
  }

  if (problemId === "low-contrast") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
      <rect width="520" height="300" fill="#0C0E0D"/>
      <rect x="20" y="18" width="480" height="264" rx="12" fill="#1A201D" stroke="#2F3833"/>
      <rect x="20" y="18" width="480" height="34" rx="12" fill="#141916"/>
      <text x="38" y="39" font-family="${font}" font-size="12" font-weight="700" fill="#8AC4A0">Czajnik i Liść</text>
      <text x="480" y="39" font-family="${font}" font-size="11" text-anchor="end" fill="#9DA8A1">Poradnik · Ciemny motyw</text>
      <text x="38" y="84" font-family="${font}" font-size="17" font-weight="700" fill="#EAECE9">Jak parzyć zieloną Senchę</text>
      <text x="38" y="106" font-family="${font}" font-size="12" fill="#8AC4A0">75 °C · 2 minuty · 2 g na filiżankę</text>
      <rect x="34" y="122" width="452" height="84" rx="8" fill="#1A201D" stroke="${isAfter ? "#2F855A" : "#E05252"}" stroke-width="2"/>
      <text x="46" y="146" font-family="${font}" font-size="12" fill="${isAfter ? "#DCE3DF" : "#3E4541"}">Zalej liście wodą o temperaturze 75 °C. Zbyt gorąca woda wydobędzie</text>
      <text x="46" y="166" font-family="${font}" font-size="12" fill="${isAfter ? "#DCE3DF" : "#3E4541"}">goryczkę zamiast słodkiego, trawiastego aromatu. Drugie parzenie</text>
      <text x="46" y="186" font-family="${font}" font-size="12" fill="${isAfter ? "#DCE3DF" : "#3E4541"}">skróć do 45 sekund.</text>
      <text x="38" y="238" font-family="${font}" font-size="12" font-weight="600" fill="${isAfter ? "#5BB98C" : "#E07A76"}">${isAfter ? "Kontrast 9,4 : 1 — czytelny" : "Kontrast 2,1 : 1 — za niski (min. 4,5 : 1)"}</text>
    </svg>`);
  }

  // broken-img
  return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 300" width="520" height="300">
    <rect width="520" height="300" fill="#141618"/>
    <rect x="20" y="18" width="480" height="264" rx="12" fill="#FAF8F3" stroke="#D7D0C2"/>
    <rect x="20" y="18" width="480" height="34" rx="12" fill="#EFEAE0"/>
    <text x="38" y="39" font-family="${font}" font-size="12" font-weight="700" fill="#264B37">Czajnik i Liść</text>
    <text x="480" y="39" font-family="${font}" font-size="11" text-anchor="end" fill="#5C6660">Katalog · 14 herbat</text>
    <text x="38" y="80" font-family="${font}" font-size="16" font-weight="700" fill="#1F2421">Katalog herbat liściastych</text>
    <rect x="38" y="98" width="138" height="156" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    <rect x="48" y="108" width="118" height="82" rx="6" fill="#E9F0EA"/>
    <circle cx="107" cy="149" r="20" fill="#2F6B48"/>
    <text x="48" y="212" font-family="${font}" font-size="12" font-weight="600" fill="#1F2421">Zielona Sencha</text>
    <text x="48" y="232" font-family="${font}" font-size="11" fill="#5C6660">48,00 zł</text>

    <rect x="190" y="98" width="138" height="156" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    ${
      isAfter
        ? `<rect x="200" y="108" width="118" height="82" rx="6" fill="#F3EBDD"/>
           <circle cx="259" cy="149" r="20" fill="#9A6B32"/>`
        : `<rect x="200" y="108" width="118" height="82" rx="6" fill="#F4E6E6" stroke="#C53030" stroke-width="2" stroke-dasharray="4 3"/>
           <text x="259" y="146" font-family="monospace" font-size="11" font-weight="700" text-anchor="middle" fill="#C53030">✕ 404</text>
           <text x="259" y="164" font-family="monospace" font-size="10" text-anchor="middle" fill="#C53030">oolong.webp</text>`
    }
    <text x="200" y="212" font-family="${font}" font-size="12" font-weight="600" fill="#1F2421">Oolong Górski</text>
    <text x="200" y="232" font-family="${font}" font-size="11" fill="#5C6660">62,00 zł</text>

    <rect x="342" y="98" width="138" height="156" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    <rect x="352" y="108" width="118" height="82" rx="6" fill="#EFE4DC"/>
    <circle cx="411" cy="149" r="20" fill="#6E3B2B"/>
    <text x="352" y="212" font-family="${font}" font-size="12" font-weight="600" fill="#1F2421">Czarna Assam</text>
    <text x="352" y="232" font-family="${font}" font-size="11" fill="#5C6660">39,00 zł</text>
  </svg>`);
}

export interface DemoImageResolver {
  getViewImage: (viewId: string, variant: "thumb" | "before" | "after") => string;
  stats: () => { thumbsGenerated: number; detailGenerated: number };
}

/**
 * Resolves thumbnail and before/after images lazily by view id.
 * Only tiles rendered inside the virtualized viewport ever trigger thumbnail generation.
 */
export function createDemoImageResolver(
  viewsOrGetter: Record<string, FrontView> | (() => Record<string, FrontView>),
  problemsOrGetter: Record<string, FrontProblem> | (() => Record<string, FrontProblem>),
): DemoImageResolver {
  const thumbCache = new Map<string, string>();
  const detailCache = new Map<string, string>();

  const getViews = typeof viewsOrGetter === "function" ? viewsOrGetter : () => viewsOrGetter;
  const getProblems = typeof problemsOrGetter === "function" ? problemsOrGetter : () => problemsOrGetter;

  const findProblemForView = (viewId: string): string => {
    for (const p of Object.values(getProblems())) {
      if (p.places.some((pl) => pl.view === viewId)) return p.id;
    }
    if (viewId.includes("cart") || viewId.includes("fav")) return "overflow-phone";
    if (viewId.includes("checkout")) return "undefined-text";
    if (viewId.includes("product")) return "dead-click";
    if (viewId.includes("guide") || viewId.includes("article")) return "low-contrast";
    return "broken-img";
  };

  return {
    getViewImage(viewId, variant) {
      if (variant === "thumb") {
        const hit = thumbCache.get(viewId);
        if (hit) return hit;
        const view = getViews()[viewId] ?? {
          id: viewId,
          state: viewId,
          size: "desktop" as const,
          theme: "light",
          language: "pl",
          status: "ok" as const,
          changed: false,
        };
        const uri = buildThumbSvg(view);
        thumbCache.set(viewId, uri);
        return uri;
      }

      const probId = findProblemForView(viewId);
      const key = `${probId}:${variant}`;
      const hit = detailCache.get(key);
      if (hit) return hit;
      const uri = buildDetailSvg(probId, variant);
      detailCache.set(key, uri);
      return uri;
    },
    stats() {
      return { thumbsGenerated: thumbCache.size, detailGenerated: detailCache.size };
    },
  };
}
