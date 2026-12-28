import assert from "node:assert/strict";
import test from "node:test";
import { resolveVitestMaxWorkers, vitestWorkerLimit } from "./vitest-workers.mjs";

test("caps local runs to 4 workers on 12+ core machines", () => {
  assert.deepEqual(vitestWorkerLimit({}, 12), { maxWorkers: 4 });
  assert.deepEqual(vitestWorkerLimit({}, 24), { maxWorkers: 4 });
  assert.deepEqual(vitestWorkerLimit({}, 8), {});
  assert.deepEqual(vitestWorkerLimit({}, 11), {});
});

test("leaves CI unchanged unless VITEST_MAX_WORKERS is explicitly set", () => {
  assert.deepEqual(vitestWorkerLimit({ CI: "1" }, 16), {});
  assert.deepEqual(vitestWorkerLimit({ CI: "true" }, 32), {});
  assert.deepEqual(vitestWorkerLimit({ CI: "1", VITEST_MAX_WORKERS: "6" }, 16), { maxWorkers: 6 });
});

test("VITEST_MAX_WORKERS always wins over the local cap", () => {
  assert.equal(resolveVitestMaxWorkers({ VITEST_MAX_WORKERS: "8" }, 16), 8);
  assert.equal(resolveVitestMaxWorkers({ VITEST_MAX_WORKERS: "2" }, 4), 2);
  assert.equal(resolveVitestMaxWorkers({ VITEST_MAX_WORKERS: "50%" }, 16), "50%");
  assert.equal(resolveVitestMaxWorkers({ VITEST_MAX_WORKERS: "  " }, 16), 4);
});
