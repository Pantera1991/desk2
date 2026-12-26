import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FastForward, Pause, Play, RotateCcw } from "lucide-react";
import type { FrontEvent } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import type { Lang } from "@/i18n";
import { applyWindowTheme } from "@/lib/windowThemes";
import {
  buildDemoScenario,
  createDemoImageResolver,
  type DemoAiLimit,
  type DemoSceneId,
} from "./frontDemo";
import {
  applyFrontEvent,
  applyFrontEvents,
  createFrontStoreState,
  setProblemKept,
  type FrontStoreState,
} from "./frontState";
import { FrontScreensView, type FrontActions } from "./FrontView";

const SCENE_OPTIONS: { id: DemoSceneId; label: string }[] = [
  { id: "mapping", label: "Mapowanie" },
  { id: "result", label: "Wynik" },
  { id: "repair", label: "Naprawa" },
  { id: "fast", label: "Szybki przebieg" },
  { id: "stress3000", label: "3000 widoków" },
  { id: "detect", label: "Wykrycie" },
  { id: "edge-failed", label: "Brzegowe: start" },
  { id: "edge-login", label: "Brzegowe: logowanie" },
  { id: "edge-clean", label: "Brzegowe: czysto" },
  { id: "edge-ai-limit", label: "Brzegowe: limit AI" },
  { id: "edge-stopped", label: "Brzegowe: przerwane" },
];

const VALID_SCENES = new Set<string>(SCENE_OPTIONS.map((s) => s.id));

function readQuery(): {
  scene: DemoSceneId;
  theme: "obsidian" | "light";
  lang: Lang;
  jump: boolean;
  problemId: string | null;
} {
  if (typeof window === "undefined") {
    return { scene: "mapping", theme: "obsidian", lang: "pl", jump: false, problemId: null };
  }
  const params = new URLSearchParams(window.location.search);
  const rawScene = params.get("scene") ?? "mapping";
  const scene: DemoSceneId = VALID_SCENES.has(rawScene) ? (rawScene as DemoSceneId) : "mapping";
  const theme: "obsidian" | "light" = params.get("theme") === "light" ? "light" : "obsidian";
  const lang: Lang = params.get("lang") === "en" ? "en" : "pl";
  const jump = params.get("jump") === "1" || params.get("jump") === "true";
  const problemId = params.get("problem");
  return { scene, theme, lang, jump, problemId };
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface PreviewRuntime {
  scene: DemoSceneId;
  state: FrontStoreState;
  queue: FrontEvent[];
  cursor: number;
  stepMs: number;
  playing: boolean;
  aiLimit?: DemoAiLimit;
  startErrorLog?: string;
}

function initRuntime(scene: DemoSceneId, immediateEnd: boolean): PreviewRuntime {
  const scenario = buildDemoScenario(scene);
  let state = applyFrontEvents(createFrontStoreState(scenario.project), scenario.initialEvents);
  let cursor = 0;
  if (immediateEnd && scenario.playbackEvents.length > 0) {
    state = applyFrontEvents(state, scenario.playbackEvents);
    cursor = scenario.playbackEvents.length;
  }
  const playing = !immediateEnd && cursor < scenario.playbackEvents.length;
  return {
    scene,
    state,
    queue: scenario.playbackEvents,
    cursor,
    stepMs: scenario.stepIntervalMs || 220,
    playing,
    aiLimit: scenario.aiLimit,
    startErrorLog: scenario.startErrorLog,
  };
}

/**
 * Standalone non-Tauri preview of the "Ekrany" (Screens) screen.
 * Accessible at `/?preview=front` or `/#/front-preview` in Vite dev/preview without Tauri.
 */
export function FrontPreviewPage() {
  const initial = useMemo(() => readQuery(), []);
  const [theme, setTheme] = useState<"obsidian" | "light">(initial.theme);
  const [lang, setLang] = useState<Lang>(initial.lang);
  const [sceneKey, setSceneKey] = useState(0);
  const [initialProblemId, setInitialProblemId] = useState<string | null>(initial.problemId);
  const [runtime, setRuntime] = useState<PreviewRuntime>(() =>
    initRuntime(initial.scene, initial.jump || prefersReducedMotion()),
  );
  const [pageHidden, setPageHidden] = useState<boolean>(
    typeof document !== "undefined" ? document.hidden : false,
  );
  const [statusNote, setStatusNote] = useState<string>("");

  const tr = useMemo(() => makeTr(lang), [lang]);

  // Apply Desk window theme + lang
  useEffect(() => {
    applyWindowTheme(theme);
    document.documentElement.lang = lang;
  }, [theme, lang]);

  // Track visibility so playback pauses completely when tab is hidden (zero background CPU)
  useEffect(() => {
    const onVis = () => setPageHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // Keep lazy image resolver stable for the current scene's views/problems
  const viewsRef = useRef(runtime.state.views);
  const problemsRef = useRef(runtime.state.problems);
  viewsRef.current = runtime.state.views;
  problemsRef.current = runtime.state.problems;

  const resolver = useMemo(() => {
    void sceneKey;
    return createDemoImageResolver(
      () => viewsRef.current,
      () => problemsRef.current,
    );
  }, [sceneKey]);

  const getViewImage = useCallback(
    (viewId: string, variant: "thumb" | "before" | "after") => {
      return resolver.getViewImage(viewId, variant);
    },
    [resolver],
  );

  // Expose lightweight perf snapshot on window for headless Chrome measurements
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__frontPreviewMetrics = () => ({
      scene: runtime.scene,
      totalViews: runtime.state.viewOrder.length,
      mountedTiles: document.querySelectorAll(".fr-tile").length,
      ...resolver.stats(),
      playing: runtime.playing,
      pageHidden: document.hidden,
    });
    return () => {
      delete win.__frontPreviewMetrics;
    };
  }, [runtime.scene, runtime.state.viewOrder.length, runtime.playing, resolver]);

  // Playback timer: completely idle (no timer scheduled) when paused, finished, or tab hidden
  useEffect(() => {
    if (!runtime.playing || pageHidden || runtime.cursor >= runtime.queue.length) return;
    const id = window.setTimeout(() => {
      setRuntime((prev) => {
        if (!prev.playing || prev.cursor >= prev.queue.length) {
          return { ...prev, playing: false };
        }
        const nextEvent = prev.queue[prev.cursor];
        const nextState = applyFrontEvent(prev.state, nextEvent);
        const nextCursor = prev.cursor + 1;
        return {
          ...prev,
          state: nextState,
          cursor: nextCursor,
          playing: nextCursor < prev.queue.length,
        };
      });
    }, runtime.stepMs);
    return () => window.clearTimeout(id);
  }, [runtime.playing, runtime.cursor, runtime.queue.length, runtime.stepMs, pageHidden]);

  const selectScene = useCallback((nextScene: DemoSceneId, forcePlay = false) => {
    setInitialProblemId(null);
    setStatusNote("");
    setSceneKey((k) => k + 1);
    setRuntime(initRuntime(nextScene, !forcePlay && prefersReducedMotion()));
  }, []);

  const handleReplay = useCallback(() => {
    setStatusNote("");
    setSceneKey((k) => k + 1);
    // Explicit user Replay plays even if reduced motion was detected on load
    setRuntime(initRuntime(runtime.scene, false));
  }, [runtime.scene]);

  const handleJumpEnd = useCallback(() => {
    setRuntime((prev) => {
      if (prev.cursor >= prev.queue.length) return { ...prev, playing: false };
      const remaining = prev.queue.slice(prev.cursor);
      return {
        ...prev,
        state: applyFrontEvents(prev.state, remaining),
        cursor: prev.queue.length,
        playing: false,
      };
    });
  }, []);

  // Build synthetic repair event queue for interactive "Napraw" / "Napraw wszystkie"
  const enqueueRepair = useCallback((problemIds: string[]) => {
    setRuntime((prev) => {
      const runId = prev.state.run?.id ?? "run-demo-fix";
      const events: FrontEvent[] = [];
      for (const pid of problemIds) {
        const prob = prev.state.problems[pid];
        if (!prob || prob.status === "fixed" || prob.status === "kept") continue;
        events.push({ type: "problems", run: runId, problems: [{ ...prob, status: "fixing" }] });
        events.push({ type: "problems", run: runId, problems: [{ ...prob, status: "checking" }] });
        const viewUpdates = prob.places
          .map((pl) => prev.state.views[pl.view])
          .filter((v): v is NonNullable<typeof v> => Boolean(v))
          .map((v) => ({ ...v, status: "ok" as const, changed: true }));
        if (viewUpdates.length > 0) {
          events.push({ type: "views", run: runId, views: viewUpdates });
        }
        events.push({ type: "problems", run: runId, problems: [{ ...prob, status: "fixed" }] });
      }
      if (events.length === 0) return prev;
      if (prefersReducedMotion()) {
        return {
          ...prev,
          state: applyFrontEvents(prev.state, events),
          queue: [],
          cursor: 0,
          playing: false,
        };
      }
      return {
        ...prev,
        queue: events,
        cursor: 0,
        stepMs: 260,
        playing: true,
      };
    });
  }, []);

  const actions: FrontActions = useMemo(
    () => ({
      onAllowAndStart: () => selectScene("mapping", true),
      onStartCheck: () => {
        if (runtime.scene === "edge-failed" || runtime.scene === "edge-stopped") {
          selectScene("mapping", true);
        } else {
          handleReplay();
        }
      },
      onStopCheck: () => {
        setRuntime((prev) => {
          if (!prev.state.run) return { ...prev, playing: false };
          const stopped: FrontEvent = {
            type: "run",
            run: {
              ...prev.state.run,
              phase: "stopped",
              reason: "Przerwano sprawdzanie na prośbę użytkownika.",
            },
          };
          return {
            ...prev,
            state: applyFrontEvent(prev.state, stopped),
            playing: false,
          };
        });
      },
      onFixProblem: (problemId) => enqueueRepair([problemId]),
      onFixAll: (problemIds) => enqueueRepair(problemIds),
      onKeepProblem: (problemId) => {
        setRuntime((prev) => ({
          ...prev,
          state: setProblemKept(prev.state, problemId, true),
        }));
      },
      onUndoKeep: (problemId) => {
        setRuntime((prev) => ({
          ...prev,
          state: setProblemKept(prev.state, problemId, false),
        }));
      },
      onAskAgentStart: () => {
        setStatusNote(tr("Naprawione i ponownie sprawdzone przez Desk."));
        selectScene("fast", true);
      },
      onPrepareSampleData: () => {
        setStatusNote(tr("Naprawione i ponownie sprawdzone przez Desk."));
        selectScene("result", false);
      },
      onSwitchAccount: () => {
        setRuntime((prev) => ({ ...prev, aiLimit: undefined }));
      },
    }),
    [enqueueRepair, handleReplay, runtime.scene, selectScene, tr],
  );

  const hasPlayback = runtime.queue.length > 0;
  const isFinished = runtime.cursor >= runtime.queue.length;

  return (
    <div className="fr-preview-shell">
      <header className="fr-preview-bar" aria-label={tr("Podgląd ekranu „Ekrany” (dane pokazowe)")}>
        <div className="fr-row-wrap">
          <strong>{tr("Podgląd ekranu „Ekrany” (dane pokazowe)")}</strong>
          <select
            className="fr-select"
            aria-label={tr("Scena")}
            value={runtime.scene}
            onChange={(e) => selectScene(e.target.value as DemoSceneId)}
          >
            {SCENE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {tr(opt.label)}
              </option>
            ))}
          </select>

          {hasPlayback && (
            <div className="fr-row-wrap">
              <button type="button" className="fr-btn is-ghost" onClick={handleReplay}>
                <RotateCcw size={12} aria-hidden="true" />
                {tr("Odtwórz od nowa")}
              </button>
              <button
                type="button"
                className="fr-btn is-ghost"
                disabled={isFinished}
                onClick={() => setRuntime((p) => ({ ...p, playing: !p.playing }))}
              >
                {runtime.playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
                {runtime.playing ? tr("Pauza") : tr("Wznów")}
              </button>
              <button
                type="button"
                className="fr-btn is-ghost"
                disabled={isFinished}
                onClick={handleJumpEnd}
              >
                <FastForward size={12} aria-hidden="true" />
                {tr("Przeskocz do końca")}
              </button>
            </div>
          )}
        </div>

        <div className="fr-row-wrap">
          <div className="fr-row-wrap" role="group" aria-label={tr("Motyw")}>
            <button
              type="button"
              className="fr-pill"
              aria-pressed={theme === "obsidian"}
              onClick={() => setTheme("obsidian")}
            >
              {tr("Ciemny")}
            </button>
            <button
              type="button"
              className="fr-pill"
              aria-pressed={theme === "light"}
              onClick={() => setTheme("light")}
            >
              {tr("Jasny")}
            </button>
          </div>
          <div className="fr-row-wrap" role="group" aria-label={tr("Język")}>
            <button
              type="button"
              className="fr-pill"
              aria-pressed={lang === "pl"}
              onClick={() => setLang("pl")}
            >
              PL
            </button>
            <button
              type="button"
              className="fr-pill"
              aria-pressed={lang === "en"}
              onClick={() => setLang("en")}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      <main className="fr-preview-stage">
        <div className="fr-preview-win">
          <FrontScreensView
            key={`${runtime.scene}-${sceneKey}`}
            state={runtime.state}
            getViewImage={getViewImage}
            actions={actions}
            aiLimit={runtime.aiLimit}
            startErrorLog={runtime.startErrorLog}
            initialProblemId={initialProblemId}
            tr={tr}
          />
        </div>
        <footer className="fr-preview-note">
          <span>{tr("Liczby i ekran pokazowy są przykładem (sklep „Czajnik i Liść”).")}</span>
          {statusNote && <span>{statusNote}</span>}
        </footer>
      </main>
    </div>
  );
}
