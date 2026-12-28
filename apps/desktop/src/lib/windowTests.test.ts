import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ciRaw from "../../../../.github/workflows/ci.yml?raw";

const testsDir = resolve(import.meta.dirname, "../../src-tauri/tests");
const rustTests = Object.fromEntries(
  readdirSync(testsDir)
    .filter((f) => f.endsWith(".rs"))
    .map((f) => [`../../src-tauri/tests/${f}`, readFileSync(resolve(testsDir, f), "utf8")]),
);

describe("Rust tests that open a real window", () => {
  it("open none on the Mac of a person, where the window would take the keyboard", () => {
    const withWindow = Object.entries(rustTests).filter(([, code]) => code.includes("tauri::Builder::default()"));
    expect(withWindow.length).toBeGreaterThan(0);
    for (const [path, code] of withWindow) {
      const name = path.slice(path.lastIndexOf("/") + 1, -".rs".length);
      expect(code, `${name} starts its app without asking window::allowed`).toContain(`else if window::allowed("${name}")`);
    }
  });

  it("all run on CI", () => {
    const step = ciRaw.slice(ciRaw.indexOf("name: Rust check and tests"));
    expect(step).toContain("DESK_WINDOW_TESTS: '1'");
    expect(step).toContain("cargo test --no-fail-fast");
  });
});
