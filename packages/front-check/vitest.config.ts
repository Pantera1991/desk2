import { defineConfig } from "vitest/config";
import { vitestWorkerLimit } from "../../scripts/vitest-workers.mjs";

export default defineConfig({
  test: {
    ...vitestWorkerLimit(),
    // A page usually takes 20 ms here, but on a busy Mac one waited over 5 s, the default limit.
    // A test that runs out of time also breaks the next one, which uses the same tab.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
