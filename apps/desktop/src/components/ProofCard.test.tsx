import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProofView } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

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
  it("never shows green done mark when there are no checks or proof is stale/aborted", () => {
    expect(proofMark("notRun")).toBe("bez");
    expect(proofMark("stale")).toBe("bez");
    expect(proofMark("aborted")).toBe("bez");
    expect(proofMark("failed")).toBe("bad");
    expect(proofMark("running")).toBe("work");
    expect(proofMark("passed")).toBe("done");
  });

  it.each([
    ["shell stopped by the brake", "brakeBlocked", "zatrzymał hamulec bezpieczeństwa"],
    ["script changed in the queue", "scriptChanged", "Potwierdź zmienione i uruchom"],
    ["legacy large script", "scriptChanged", "Potwierdź zmienione i uruchom"],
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
        exitCode: reason ? null : 0, timedOut: false, durationMs: 0, output: "", finishedAtMs: 2,
      }],
    };
    const html = renderToStaticMarkup(<ProofCard cwd={view.cwd} initialView={view} />);
    expect(html).toContain(message);
    expect(html).not.toContain('data-stan="ok"');
    expect(proofMark(view.overall)).toBe("bez");
  });

  it("renders distinct states for passed, failed, stale, aborted, and script-changed", () => {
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
    const tamperedHtml = renderToStaticMarkup(<ProofCard cwd="/p" initialView={tampered} />);
    expect(tamperedHtml).toContain("Skrypt albo konfiguracja sprawdzenia zmieniły się");
    expect(tamperedHtml).toContain("Potwierdź zmienione i uruchom");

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
});
