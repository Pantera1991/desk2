// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProofView } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { api } from "@/lib/api";
import { ProofCard, proofMark, proofSummaryText } from "./ProofCard";

const tr = (s: string) => s;

function baseView(over: Partial<ProofView> = {}): ProofView {
  return {
    projectRoot: "/p",
    cwd: "/p",
    codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
    discovered: [{ id: "pkg-test", name: "pnpm test", command: "pnpm test", source: "package.json", cwd: "." }],
    confirmed: [{ id: "pkg-test", name: "pnpm test", command: "pnpm test", source: "package.json", cwd: ".", confirmedAtMs: 1, baseline: {} }],
    needsConfirmation: false,
    scriptChanges: {},
    run: null,
    stale: false,
    overall: "notRun",
    testAudit: { baseRef: null, warnings: [] },
    ...over,
  };
}

describe("ProofCard", () => {
  it("says nothing under an answer that changed no files, unless there is a proof or a decision to make", () => {
    const html = (over: Partial<ProofView>, answerOnly = true) =>
      renderToStaticMarkup(<ProofCard cwd="/p" initialView={baseView(over)} inChat answerOnly={answerOnly} />);
    expect(html({})).toBe("");
    expect(html({ needsConfirmation: true, confirmed: [] })).toBe("");
    // The conversation knows an edited file, or Desk saw that a command changed the code.
    expect(html({}, false)).toContain("Bez dowodu");
    expect(html({ turnChanged: true })).toContain("Bez dowodu");
    // A changed check waits for the owner, and a proof that is there stays.
    expect(html({ scriptChanges: { "pkg-test": { files: ["package.json"], diff: "-a\n+b" } } })).not.toBe("");
    expect(html({ overall: "stale", stale: true })).toBe("");
    expect(html({ overall: "stale", stale: true }, false)).toContain("Wynik nieaktualny");
    expect(html({ overall: "stale", stale: true, turnChanged: true })).toContain("Wynik nieaktualny");
    // The same for every state (M-40): what was checked in this folder or in a subsession is not about this answer.
    for (const overall of ["passed", "passedWithWarning", "failed", "running", "aborted", "noTests", "notRun", "stale"] as const) {
      expect(html({ overall }), overall).toBe("");
      expect(html({ overall, turnChanged: true }), overall).not.toBe("");
    }
  });

  it("says that a check without its program could not be done, not that the change is wrong (M-40)", () => {
    const view = baseView({ turnChanged: true });
    view.run = {
      runId: "run", projectRoot: "/p", cwd: "/p", codeState: view.codeState, startedAtMs: 1, finishedAtMs: 2,
      checks: [{ ...view.confirmed[0], status: "notRun", notRunReason: "toolMissing", exitCode: 127, timedOut: false, durationMs: 5, output: "sh: oxlint: command not found", finishedAtMs: 2 }],
    };
    const html = renderToStaticMarkup(<ProofCard cwd="/p" initialView={view} inChat answerOnly />);
    expect(html).toContain("Nie dało się sprawdzić");
    expect(html).toContain("brak programu albo zależności");
    expect(html).toContain("oxlint: command not found");
    expect(html).not.toContain("Sprawdzenie nie przeszło");
    expect(proofMark(view.overall)).toBe("bez");
  });

  it("never shows green done mark when there are no checks, script changed, or proof is stale/aborted", () => {
    expect(proofMark("notRun")).toBe("bez");
    expect(proofMark("stale")).toBe("bez");
    expect(proofMark("aborted")).toBe("bez");
    expect(proofMark("failed")).toBe("bad");
    expect(proofMark("running")).toBe("work");
    expect(proofMark("passedWithWarning")).toBe("wait");
    expect(proofMark("passed")).toBe("done");
  });

  it.each([
    ["shell stopped by the brake", "brakeBlocked", "zatrzymał hamulec bezpieczeństwa"],
    ["script changed in the queue", "scriptChanged", "Uruchom mimo zmiany"],
    ["legacy large script", "scriptChanged", "Uruchom mimo zmiany"],
    ["edited file in a subproject", undefined, "Wynik nieaktualny"],
  ] as const)("keeps proof non-green for %s", (scenario, reason, message) => {
    const view = baseView({ cwd: "/p/app", stale: !reason, overall: reason ? "notRun" : "stale" });
    const check = view.confirmed[0];
    if (scenario === "legacy large script") check.baseline["check.sh"] = "too-large";
    if (reason === "scriptChanged") view.scriptChanges[check.id] = { files: ["check.sh"], diff: "" };
    view.run = {
      runId: "run", projectRoot: view.projectRoot, cwd: view.cwd,
      codeState: { ...view.codeState, fingerprint: view.stale ? "previous" : view.codeState.fingerprint },
      startedAtMs: 1, finishedAtMs: 2,
      checks: [{
        ...check, status: reason ? "notRun" : "passed", notRunReason: reason,
        exitCode: reason ? null : 0, timedOut: false, durationMs: 0,
        output: reason === "brakeBlocked"
          ? "Hamulec bezpieczeństwa zatrzymał to polecenie: Pobranie i uruchomienie kodu w jednym kroku. Zmień polecenie w projekcie albo wyłącz to sprawdzenie na karcie."
          : "",
        finishedAtMs: 2,
      }],
    };
    const html = renderToStaticMarkup(<ProofCard cwd={view.cwd} initialView={view} />);
    expect(html).toContain(message);
    if (reason === "brakeBlocked") {
      expect(html).toContain("dw-brake-note");
      expect(html).toContain("Zmień polecenie w projekcie albo wyłącz to sprawdzenie na karcie.");
      expect(html).toContain("Zmień sprawdzenia");
    }
    expect(html).not.toContain('data-stan="ok"');
    expect(proofMark(view.overall)).toBe("bez");
  });

  it("renders distinct states for passed, passedWithWarning, failed, stale, aborted, and paused script-changed", () => {
    const passed = baseView({
      overall: "passed",
      run: {
        runId: "r1",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 2000,
        checks: [{
          id: "pkg-test",
          name: "pnpm test",
          command: "pnpm test",
          source: "package.json",
          cwd: ".",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          durationMs: 1000,
          output: "10 passed",
          finishedAtMs: 2000,
        }],
      },
    });
    expect(proofSummaryText(passed, tr)).toContain("1 sprawdzenie przeszło");
    const passedHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={passed} />);
    expect(passedHtml).toContain("Sprawdzone przez Desk");
    expect(passedHtml).toContain("pnpm test");

    const scriptChange = { files: ["package.json"], diff: "-vitest run\n+echo ok" };
    const passedWithWarning = baseView({
      overall: "passedWithWarning",
      scriptChanges: { "pkg-test": scriptChange },
      run: {
        runId: "r-warn",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: true, fingerprint: "fp-warn", label: "abcdef1 + zmiany robocze" },
        startedAtMs: 1000,
        finishedAtMs: 1500,
        checks: [{
          id: "pkg-test",
          name: "pnpm test",
          command: "pnpm test",
          source: "package.json",
          cwd: ".",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          durationMs: 500,
          output: "ok",
          scriptChange,
          finishedAtMs: 1500,
        }],
      },
    });
    expect(proofMark(passedWithWarning.overall)).toBe("wait");
    expect(proofSummaryText(passedWithWarning, tr)).toContain("uwaga: zmieniono sprawdzenie");
    const warnHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={passedWithWarning} />);
    expect(warnHtml).toContain('data-stan="uwaga"');
    expect(warnHtml).not.toContain('data-stan="ok"');
    expect(warnHtml).toContain("Sprawdzone z uwagą");
    expect(warnHtml).toContain("Sprawdzenie zmienione w tej pracy");
    expect(warnHtml).toContain("+echo ok");

    const stale = baseView({
      overall: "stale",
      stale: true,
      run: passed.run,
      codeState: { head: "abcdef123456", dirty: true, fingerprint: "fp2", label: "abcdef1 + zmiany robocze" },
    });
    expect(proofSummaryText(stale, tr)).toContain("nieaktualny");
    const staleHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={stale} />);
    expect(staleHtml).toContain("Wynik nieaktualny");
    expect(staleHtml).not.toContain('data-stan="ok"');

    const tampered = baseView({
      overall: "notRun",
      scriptChanges: { "pkg-test": { files: ["package.json"], diff: "-vitest\n+true" } },
    });
    const tamperedHtml = renderToStaticMarkup(<ProofCard cwd="/p" proofMode="ask" initialView={tampered} />);
    expect(tamperedHtml).toContain("Sprawdzenie zmienione w tej pracy");
    expect(tamperedHtml).toContain("Uruchom mimo zmiany");

    const timedOut = baseView({
      overall: "aborted",
      run: {
        runId: "r-timeout",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 1801000,
        checks: [{
          id: "pkg-test",
          name: "cargo test",
          command: "cargo test",
          source: "Cargo.toml",
          cwd: ".",
          status: "aborted",
          exitCode: null,
          timedOut: true,
          durationMs: 1800000,
          output: "Przerwane: sprawdzenie trwało za długo.",
          finishedAtMs: 1801000,
        }],
      },
    });
    expect(proofMark(timedOut.overall)).toBe("bez");
    expect(proofSummaryText(timedOut, tr)).toBe("przerwane: za długo");
    const timedOutHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={timedOut} />);
    expect(timedOutHtml).toContain("Przerwane: za długo");
    expect(timedOutHtml).toContain("przerwane: za długo");
    expect(timedOutHtml).not.toContain("Sprawdzenie nie przeszło");
  });

  it("proposes newly added project checks without blocking confirmed checks and shows covered checks cleanly", () => {
    const withProposed = baseView({
      overall: "passed",
      proposed: [
        { id: "pkg-e2e", name: "pnpm test:e2e", command: "pnpm test:e2e", source: "package.json", cwd: "." },
      ],
      run: {
        runId: "r-prop",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 2000,
        checks: [
          {
            id: "pkg-check-rust",
            name: "pnpm check:rust",
            command: "pnpm check:rust",
            source: "package.json",
            cwd: ".",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            durationMs: 900,
            output: "ok",
            finishedAtMs: 2000,
          },
          {
            id: "cargo-test",
            name: "cargo test",
            command: "cargo test",
            source: "Cargo.toml",
            cwd: "src-tauri",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            durationMs: 0,
            output: "Pominięto osobny bieg — pokryte przez: pnpm check:rust",
            coveredBy: "pnpm check:rust",
            finishedAtMs: 2000,
          },
        ],
      },
    });
    const html = renderToStaticMarkup(<ProofCard cwd="/p" initialView={withProposed} />);
    expect(html).toContain('data-stan="ok"');
    expect(html).toContain("Nowe sprawdzenie w projekcie");
    expect(html).toContain("pnpm test:e2e");
    expect(html).toContain("Dodaj i uruchom");
    expect(html).toContain("Pomiń");
    expect(html).toContain("zawarte w pnpm check:rust");
  });

  it("respects auto, ask, and manual proofMode settings when autoRun is enabled", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const viewWithChange = baseView({
      overall: "notRun",
      scriptChanges: { "pkg-test": { files: ["package.json"], diff: "-vitest\n+echo ok" } },
    });
    vi.spyOn(api, "onProofChanged").mockResolvedValue(() => {});
    const viewSpy = vi.spyOn(api, "proofView").mockResolvedValue(viewWithChange);
    const runSpy = vi.spyOn(api, "proofRun").mockResolvedValue(viewWithChange);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

    // 1. manual mode: never auto-runs
    await act(async () => root.render(<ProofCard cwd="/p" autoRun proofMode="manual" />));
    await flush();
    expect(viewSpy).toHaveBeenCalled();
    expect(runSpy).not.toHaveBeenCalled();

    // 2. ask mode with scriptChanges: pauses and does not auto-run
    await act(async () => root.render(<ProofCard cwd="/p" autoRun proofMode="ask" />));
    await flush();
    expect(runSpy).not.toHaveBeenCalled();

    // 3. auto mode with scriptChanges: still runs automatically
    await act(async () => root.render(<ProofCard cwd="/p" autoRun proofMode="auto" />));
    await flush();
    expect(runSpy).toHaveBeenCalledWith("/p", undefined, false);

    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("shows non-blocking warning when existing tests were modified, deleted, or disabled", () => {
    const warned = baseView({
      overall: "passed",
      testAudit: {
        baseRef: "abcdef1",
        warnings: [
          { path: "src/a.test.ts", kind: "disabled", detail: "Wyłączono test." },
          { path: "src/b.test.ts", kind: "deleted", detail: "Usunięto plik testowy." },
        ],
      },
      run: {
        runId: "r2",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef1", dirty: true, fingerprint: "fp1", label: "abcdef1 + zmiany robocze" },
        startedAtMs: 1000,
        finishedAtMs: 2000,
        checks: [{
          id: "pkg-test",
          name: "pnpm test",
          command: "pnpm test",
          source: "package.json",
          cwd: ".",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          durationMs: 500,
          output: "ok",
          finishedAtMs: 2000,
        }],
      },
    });
    expect(proofMark(warned.overall)).toBe("done");
    expect(proofSummaryText(warned, tr)).toContain("uwaga: zmienione testy");
    const html = renderToStaticMarkup(<ProofCard cwd="/p" initialView={warned} />);
    expect(html).toContain("Zmieniono istniejące testy (2)");
    expect(html).toContain("to nie jest blokada");
    expect(html).toContain("src/a.test.ts");
    expect(html).toContain("wyłączono");
    expect(html).toContain("src/b.test.ts");
    expect(html).toContain("usunięto");
  });

  it("renders dedicated noTests state that is neither green passed nor red failed", () => {
    expect(proofMark("noTests")).toBe("bez");
    const noTests = baseView({
      overall: "noTests",
      run: {
        runId: "r-empty",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 1500,
        checks: [{
          id: "pkg-test",
          name: "pnpm test",
          command: "pnpm test",
          source: "package.json",
          cwd: ".",
          status: "notRun",
          notRunReason: "noTests",
          exitCode: 1,
          timedOut: false,
          durationMs: 500,
          output: "No test files found, exiting with code 1",
          finishedAtMs: 1500,
        }],
      },
    });
    expect(proofSummaryText(noTests, tr)).toBe("brak testów");
    const html = renderToStaticMarkup(<ProofCard cwd="/p" initialView={noTests} />);
    expect(html).toContain('data-stan="brak"');
    expect(html).not.toContain('data-stan="ok"');
    expect(html).not.toContain('data-stan="blad"');
    expect(html).toContain("Brak testów");
    expect(html).toContain("nie znaleziono plików testów");
    expect(html).not.toContain("Sprawdzenie nie przeszło");
  });

  it("shows placeLabel for worktree proof and targets the redirected worktree on actions", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const redirected = baseView({
      projectRoot: "/p",
      cwd: "/p-worktrees/feat-a",
      placeLabel: "feat/a",
      overall: "passed",
      run: {
        runId: "r-wt",
        projectRoot: "/p",
        cwd: "/p-worktrees/feat-a",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp-wt", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 2000,
        checks: [{
          id: "pkg-test",
          name: "pnpm test",
          command: "pnpm test",
          source: "package.json",
          cwd: ".",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          durationMs: 1000,
          output: "ok",
          finishedAtMs: 2000,
        }],
      },
    });
    expect(proofSummaryText(redirected, tr)).toContain("feat/a");
    const headerHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={redirected} />);
    expect(headerHtml).toContain("feat/a");
    const noHeaderHtml = renderToStaticMarkup(<ProofCard cwd="/p" showHeader={false} initialView={redirected} />);
    expect(noHeaderHtml).toContain("Sprawdzono w: feat/a");

    vi.spyOn(api, "onProofChanged").mockResolvedValue(() => {});
    const viewSpy = vi.spyOn(api, "proofView").mockResolvedValue(redirected);
    const runSpy = vi.spyOn(api, "proofRun").mockResolvedValue(redirected);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

    await act(async () => root.render(<ProofCard cwd="/p" session="lead" />));
    await flush();
    expect(viewSpy).toHaveBeenCalledWith("/p", undefined, "lead");

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Sprawdź ponownie"));
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
    });
    await flush();
    expect(runSpy).toHaveBeenCalledWith("/p-worktrees/feat-a", undefined, true);

    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("explains a run interrupted by a new message plainly without looking like an error or green pass", () => {
    expect(proofMark("aborted")).toBe("bez");
    const interrupted = baseView({
      overall: "aborted",
      run: {
        runId: "r-new-msg",
        projectRoot: "/p",
        cwd: "/p",
        codeState: { head: "abcdef123456", dirty: false, fingerprint: "fp1", label: "abcdef1" },
        startedAtMs: 1000,
        finishedAtMs: 60000,
        abortReason: "newMessage",
        checks: [
          {
            id: "pkg-check",
            name: "pnpm check",
            command: "pnpm check",
            source: "package.json",
            cwd: ".",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            durationMs: 1200,
            output: "ok",
            finishedAtMs: 2200,
          },
          {
            id: "pkg-typecheck",
            name: "pnpm typecheck",
            command: "pnpm typecheck",
            source: "package.json",
            cwd: ".",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            durationMs: 2000,
            output: "ok",
            finishedAtMs: 4200,
          },
          {
            id: "pkg-test",
            name: "pnpm test",
            command: "pnpm test",
            source: "package.json",
            cwd: ".",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            durationMs: 3000,
            output: "ok",
            finishedAtMs: 7200,
          },
          {
            id: "pkg-rust",
            name: "pnpm check:rust",
            command: "pnpm check:rust",
            source: "package.json",
            cwd: ".",
            status: "aborted",
            exitCode: null,
            timedOut: false,
            durationMs: 52800,
            output: "",
            finishedAtMs: 60000,
          },
        ],
      },
    });
    const summary = proofSummaryText(interrupted, tr);
    expect(summary).toContain("wstrzymane przez nową wiadomość");
    expect(summary).toContain("3 sprawdzenia przeszły");

    const html = renderToStaticMarkup(<ProofCard cwd="/p" initialView={interrupted} />);
    expect(html).toContain('data-stan="przerwane"');
    expect(html).not.toContain('data-stan="ok"');
    expect(html).not.toContain('data-stan="blad"');
    expect(html).toContain("Wstrzymane przez nową wiadomość");
    expect(html).toContain("Sprawdzanie przerwała nowa wiadomość. Desk sprawdzi ponownie po tej turze.");
    expect(html).toContain("Przeszło już: pnpm check, pnpm typecheck, pnpm test.");
    expect(html).toContain("przerwane nową wiadomością");
    expect(html).not.toContain("Sprawdzenie nie przeszło");
  });
});
