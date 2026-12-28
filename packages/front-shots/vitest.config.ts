import { defineConfig } from "vitest/config";
import { vitestWorkerLimit } from "../../scripts/vitest-workers.mjs";

export default defineConfig({
  test: {
    ...vitestWorkerLimit(),
  },
});
