// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrontSnapshot } from "@desk2/protocol";

const invokeMock = vi.fn();
const listenHandlers = new Map<string, Set<(ev: { payload: unknown }) => void>>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: (ev: { payload: unknown }) => void) => {
    let set = listenHandlers.get(event);
    if (!set) {
      set = new Set();
      listenHandlers.set(event, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }),
}));

import { FRONT_EVENT, type FrontEventBatch, type FrontMeta, type FrontStateEnvelope } from "@/lib/api";
import { getFrontStore, resetFrontStores, setFrontDataSource } from "@/lib/frontSource";
import { FrontConnectedView } from "./FrontConnectedView";
import { clearFrontShotCache } from "./frontShots";
import { buildFrontProofModel } from "./FrontProofParts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function emitFrontEvent(batch: FrontEventBatch) {
  const set = listenHandlers.get(FRONT_EVENT);
  if (!set) return;
  for (const cb of set) cb({ payload: batch });
}

function makeMeta(overrides: Partial<FrontMeta> = {}): FrontMeta {
  return {
    sandbox: { kind: "macosSandboxExec", detail: "ok" },
    autoFix: true,
    unansweredRequests: 0,
    hasMockConfig: true,
    preexistingOpenProblems: 0,
    ...overrides,
  };
}

function makeSnapshot(root = "/var/folders/demo-proj", dir = "apps/web", runId = "run-1"): FrontSnapshot {
  return {
    project: {
      root,
      dir,
      label: "React + Vite",
      start: "pnpm dev",
      screens: 2,
      sizes: ["desktop", "phone"],
      themes: ["light"],
      languages: ["pl", "en"],
      dataModes: ["normal"],
      allowed: true,
    },
    run: {
      id: runId,
      scope: "all",
      changedFiles: [],
      phase: "done",
      startedAt: runId === "run-1" ? 1000 : 2000,
      ms: 5000,
      states: 1,
      views: 1,
      checked: 1,
      changed: 0,
      problems: 0,
      skipped: [],
    },
    states: [{ id: "st-1", screen: "Home", name: "", steps: [], files: ["src/Home.tsx"] }],
    views: [
      {
        id: "v-1",
        state: "st-1",
        size: "desktop",
        theme: "light",
        language: "pl",
        data: "normal",
        status: "ok",
        changed: false,
        shot: { name: "home.png", width: 1280, height: 800 },
      },
    ],
    problems: [],
  };
}

describe("Desktop Front real Tauri contract (items 2, 4, 5, 6, 7)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> }).__TAURI_INTERNALS__ = {};
    invokeMock.mockReset();
    listenHandlers.clear();
    clearFrontShotCache();
    setFrontDataSource(null);
    resetFrontStores();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    delete (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> }).__TAURI_INTERNALS__;
    clearFrontShotCache();
    resetFrontStores();
  });

  it("2. loads wall thumbnails (thumb: true) and full detail shots (thumb: false) via invoke('front_shot'), shows error state, and invalidates cache on new run", async () => {
    const env1: FrontStateEnvelope = { seq: 1, snapshot: makeSnapshot("/proj/web", "", "run-1"), meta: makeMeta() };
    let shotCalls = 0;

    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "front_state") return env1;
      if (cmd === "front_shot") {
        shotCalls++;
        if (args.name === "broken.png") throw new Error("missing");
        return args.thumb
          ? `data:image/png;base64,THUMB_${shotCalls}`
          : `data:image/png;base64,FULL_${shotCalls}`;
      }
      return null;
    });

    await act(async () => {
      root.render(<FrontConnectedView projectPath="/proj/web" />);
    });

    // Wall called invoke("front_shot") with thumb: true and rendered the data URL
    expect(invokeMock).toHaveBeenCalledWith("front_shot", {
      cwd: "/proj/web",
      dir: null,
      name: "home.png",
      thumb: true,
    });
    const wallImg = host.querySelector<HTMLImageElement>(".fr-tile-img")!;
    expect(wallImg?.src).toContain("data:image/png;base64,THUMB_1");

    // Clicking tile opens FrontViewDetail -> calls front_shot with thumb: false
    const tile = host.querySelector<HTMLButtonElement>(".fr-tile")!;
    await act(async () => tile.click());
    expect(invokeMock).toHaveBeenCalledWith("front_shot", {
      cwd: "/proj/web",
      dir: null,
      name: "home.png",
      thumb: false,
    });
    expect(host.querySelector<HTMLImageElement>(".fr-shot-img")?.src).toContain("data:image/png;base64,FULL_2");

    // New run with the EXACT SAME shot name ("home.png") must NOT serve stale FULL_2
    const env2: FrontStateEnvelope = { seq: 2, snapshot: makeSnapshot("/proj/web", "", "run-2"), meta: makeMeta() };
    await act(async () => {
      getFrontStore("/proj/web").applyEnvelope(env2);
    });
    expect(host.querySelector<HTMLImageElement>(".fr-shot-img")?.src).toContain("data:image/png;base64,FULL_3");
  });

  it("4. hides Przełącz konto when no real handler is wired, and invokes real callback when provided", async () => {
    const env: FrontStateEnvelope = { seq: 1, snapshot: makeSnapshot("/proj/web", ""), meta: makeMeta() };
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "front_state") return env;
      if (cmd === "front_shot") return "data:image/png;base64,AAA";
      return null;
    });

    const aiLimit = { exhausted: true, resetsAt: "15:00", fallbackAccount: "Work" };

    // Without onSwitchAccount: no dead button
    await act(async () => {
      root.render(<FrontConnectedView projectPath="/proj/web" aiLimit={aiLimit} />);
    });
    expect(host.textContent).not.toMatch(/Przełącz konto|Switch account/);

    // With real onSwitchAccount: clicking calls it directly
    const onSwitch = vi.fn();
    await act(async () => {
      root.render(<FrontConnectedView projectPath="/proj/web" aiLimit={aiLimit} onSwitchAccount={onSwitch} />);
    });
    const switchBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      /Przełącz konto|Switch account/.test(b.textContent ?? ""),
    )!;
    expect(switchBtn).toBeDefined();
    await act(async () => switchBtn.click());
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  it("5. buffers events before front_state, applies only seq > env.seq, resyncs on gap, ignores late older responses, and refreshes meta-only batches", async () => {
    let resolveInitial!: (v: FrontStateEnvelope) => void;
    let stateCalls = 0;
    const baseSnap = makeSnapshot("/proj/seq", "");

    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "front_state") {
        stateCalls++;
        if (stateCalls === 1) {
          return new Promise<FrontStateEnvelope>((r) => {
            resolveInitial = r;
          });
        }
        return Promise.resolve<FrontStateEnvelope>({
          seq: 5,
          snapshot: { ...baseSnap, run: { ...baseSnap.run!, checked: 55 } },
          meta: makeMeta(),
        });
      }
      return Promise.resolve(null);
    });

    const store = getFrontStore("/proj/seq");
    const unsub = store.subscribe(() => {});
    // Let listen() promise resolve
    await Promise.resolve();

    // Events arrive BEFORE front_state resolves: seq 1 (stale) and seq 2 (newer)
    emitFrontEvent({
      root: "/proj/seq",
      dir: "",
      seq: 1,
      events: [{ type: "run", run: { ...baseSnap.run!, checked: 1 } }],
    });
    emitFrontEvent({
      root: "/proj/seq",
      dir: "",
      seq: 2,
      events: [{ type: "run", run: { ...baseSnap.run!, checked: 22 } }],
    });

    // Now front_state resolves at seq 1 -> buffered seq 1 is ignored, seq 2 is applied!
    resolveInitial({ seq: 1, snapshot: baseSnap, meta: makeMeta() });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().seq).toBe(2);
    expect(store.getSnapshot().state?.run?.checked).toBe(22);

    // Meta-only batch (empty events) at seq 3 updates queue & autoFixed
    emitFrontEvent({
      root: "/proj/seq",
      dir: "",
      seq: 3,
      events: [],
      meta: makeMeta({
        waitingReason: { pl: "czeka na inny projekt", en: "waiting for another project" },
        lastAutoFix: {
          sessionId: "s-1",
          rounds: 1,
          fixed: [{ problemId: "p-1", kind: "text-cut", title: { pl: "Ucięty", en: "Cut" } }],
          remaining: 0,
          atMs: 3000,
        },
      }),
    });
    expect(store.getSnapshot().seq).toBe(3);
    expect(store.getSnapshot().queue?.queued).toBe(true);
    expect(store.getSnapshot().autoFixed).toHaveLength(1);

    // Late command response with older seq (seq: 2) must NOT roll back seq 3!
    store.applyEnvelope({ seq: 2, snapshot: baseSnap, meta: makeMeta() });
    expect(store.getSnapshot().seq).toBe(3);
    expect(store.getSnapshot().state?.run?.checked).toBe(22);

    // Sequence gap (seq 3 -> seq 5) triggers resync via front_state
    emitFrontEvent({
      root: "/proj/seq",
      dir: "",
      seq: 5,
      events: [],
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(stateCalls).toBe(2);
    expect(store.getSnapshot().seq).toBe(5);
    expect(store.getSnapshot().state?.run?.checked).toBe(55);
    unsub();
  });

  it("6. recovers from initial 'none' when an event arrives later and matches canonical macOS /private/var symlink + monorepo dir", async () => {
    let calls = 0;
    const monoSnap = makeSnapshot("/private/var/folders/demo-proj", "apps/web");
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "front_state") {
        calls++;
        if (calls === 1) return null; // initially no frontend
        return { seq: 1, snapshot: monoSnap, meta: makeMeta() };
      }
      return null;
    });

    const store = getFrontStore("/var/folders/demo-proj");
    const unsub = store.subscribe(() => {});
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().status).toBe("none");

    // Later, core emits an event using canonical `/private/var/...` root -> store recovers automatically!
    emitFrontEvent({
      root: "/private/var/folders/demo-proj",
      dir: "apps/web",
      seq: 1,
      events: [],
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().status).toBe("ready");
    expect(store.getSnapshot().dir).toBe("apps/web");
    unsub();
  });

  it("7. renders waitingReason in the selected language (EN vs PL)", () => {
    const queue = {
      queued: true,
      reason: { pl: "czeka na kompilację", en: "waiting for build" },
    };
    const plModel = buildFrontProofModel(null, queue, [], (s) => s, "pl");
    const enModel = buildFrontProofModel(null, queue, [], (s) => s, "en");
    expect(plModel?.subtitle).toBe("czeka na kompilację");
    expect(enModel?.subtitle).toBe("waiting for build");
  });

  it("8. resyncs automatically when Desk restarts and resets seq to 1 with a new epoch", async () => {
    let calls = 0;
    const snap1 = makeSnapshot("/proj/restart", "");
    const snap2 = { ...snap1, run: { ...snap1.run!, id: "after-restart", checked: 99 } };
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "front_state") {
        calls++;
        if (calls === 1) return { epoch: "ep-1", seq: 10, snapshot: snap1, meta: makeMeta() };
        return { epoch: "ep-2", seq: 1, snapshot: snap2, meta: makeMeta() };
      }
      return null;
    });

    const store = getFrontStore("/proj/restart");
    const unsub = store.subscribe(() => {});
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().seq).toBe(10);

    // Desk restarted: new epoch `ep-2` and seq resets to 1 (lower than 10!).
    // Must NOT drop the event as stale; must re-fetch full state and adopt seq=1!
    emitFrontEvent({
      epoch: "ep-2",
      root: "/proj/restart",
      dir: "",
      seq: 1,
      events: [],
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(2);
    expect(store.getSnapshot().seq).toBe(1);
    expect(store.getSnapshot().state?.run?.checked).toBe(99);
    unsub();
  });

  describe("consent that expired after a change of the start command or config", () => {
    const change = {
      files: ["package.json", "apps/web/vite.config.ts"],
      diff: "-    port: 5173,\n+    port: 1420,",
      previousStart: "pnpm dev",
      currentStart: "pnpm dev --host",
    };
    function expired(withResults: boolean): FrontStateEnvelope {
      const snap = makeSnapshot("/proj/consent", "");
      return {
        seq: 1,
        snapshot: {
          ...snap,
          project: { ...snap.project, allowed: false },
          run: { ...snap.run!, phase: "failed", reason: "packages", log: "EPERM uv_cwd" },
          states: withResults ? snap.states : [],
          views: withResults ? snap.views : [],
        },
        meta: makeMeta({ consentChanged: change }),
      };
    }
    const flush = () =>
      act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
    const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

    it.each([false, true])("asks again after a failed run instead of only showing the failure (earlier results: %s)", async (withResults) => {
      const allowed: FrontStateEnvelope = { seq: 2, snapshot: makeSnapshot("/proj/consent", "", "run-2"), meta: makeMeta() };
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === "front_state") return expired(withResults);
        if (cmd === "front_allow") return allowed;
        return null;
      });
      act(() => root.render(<FrontConnectedView projectPath="/proj/consent" />));
      await flush();

      expect(host.textContent).toContain("Confirm consent again");
      expect(host.textContent).toContain("apps/web/vite.config.ts");
      expect(host.textContent).toContain("pnpm dev --host");
      expect(host.textContent).toContain("port: 1420");
      expect(host.textContent).not.toContain("Project frontend failed to start");
      expect(host.innerHTML.includes("Wall of views")).toBe(withResults);
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "front_allow")).toBe(false);

      act(() => button("Allow and run")!.click());
      await flush();
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "front_allow")).toHaveLength(1);
      expect(host.textContent).not.toContain("Confirm consent again");
    });

    it("shows the request when a check is refused because the config changed while the screen was open", async () => {
      let changed = false;
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === "front_state") {
          return changed
            ? { ...expired(true), seq: 1 }
            : { seq: 1, snapshot: makeSnapshot("/proj/consent", ""), meta: makeMeta() };
        }
        if (cmd === "front_run") {
          changed = true;
          throw new Error("potwierdź zgodę ponownie");
        }
        return null;
      });
      act(() => root.render(<FrontConnectedView projectPath="/proj/consent" />));
      await flush();
      expect(host.textContent).not.toContain("Confirm consent again");

      act(() => button("Check again")!.click());
      await flush();
      expect(host.textContent).toContain("Confirm consent again");
    });
  });
});
