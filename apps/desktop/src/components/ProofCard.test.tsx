import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProofView } from "@desk2/protocol";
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
  });
});
