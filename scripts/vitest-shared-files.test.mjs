import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findSharedNodeTestFiles } from "./vitest-shared-files.mjs";

test("classifies clean node tests as shared and isolates DOM, vi.mock, global/env mutations and opt-out", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desk-shared-tests-"));
  const write = (rel, content) => {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  try {
    write("src/clean.test.ts", 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));');
    write("src/dom.test.tsx", '// @vitest-environment happy-dom\nimport { it } from "vitest";');
    write("src/mock.test.ts", 'import { vi } from "vitest"; vi.mock("./x");');
    write("src/global.test.ts", 'globalThis.foo = 1;');
    write("src/global-cast.test.ts", '(globalThis as unknown as { window: unknown }).window = {};');
    write("src/env.test.ts", 'process.env.TZ = "UTC";');
    write("src/optout.test.ts", '// @desk-isolated-worker\nimport { it } from "vitest";');
    write("src/helper.test-support.ts", 'import { vi } from "vitest"; vi.stubGlobal("x", 1);');
    write("src/via-helper.test.ts", 'import "./helper.test-support";');

    assert.deepEqual(findSharedNodeTestFiles(tmp), ["src/clean.test.ts"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
