#!/usr/bin/env node
// Runs the desktop Vitest suite in two sequential forks lanes when running the full suite:
// 1. `shared`: clean node-environment test files with `isolate: false` (no DOM, no vi.mock, no global/env mutation)
// 2. `isolated`: remaining test files (DOM, vi.mock, global/env mutation) with `isolate: true`
// Running sequentially keeps peak worker count <= maxWorkers (at most 4 on 12+ core Macs) and avoids
// doubling RAM or spawning duplicate pools in Vitest 3.2.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(desktopDir, "package.json"));
const vitestBin = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");

const args = process.argv.slice(2);

// Options that take a separate value argument (so their value isn't mistaken for a file filter).
const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "-r",
  "--root",
  "-t",
  "--testNamePattern",
  "--pool",
  "--environment",
  "--reporter",
  "--outputFile",
  "--maxWorkers",
  "--minWorkers",
  "--maxConcurrency",
  "--shard",
  "--project",
  "--dir",
  "--sequence.seed",
  "--testTimeout",
  "--hookTimeout",
]);

function hasFileFilters(argv) {
  let skipNext = false;
  for (const arg of argv) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (arg === "--") continue;
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && VALUE_FLAGS.has(arg)) skipNext = true;
      continue;
    }
    return true;
  }
  return false;
}

function runLane(lane) {
  const env = { ...process.env };
  if (lane) env.DESK_VITEST_LANE = lane;
  else delete env.DESK_VITEST_LANE;

  const res = spawnSync(process.execPath, [vitestBin, "run", ...args], {
    cwd: desktopDir,
    env,
    stdio: "inherit",
  });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

if (hasFileFilters(args) || process.env.DESK_VITEST_LANE) {
  process.exit(runLane(process.env.DESK_VITEST_LANE));
}

// Both lanes run even when the first fails, so one run shows every failure.
const sharedStatus = runLane("shared");
const isolatedStatus = runLane("isolated");
process.exit(sharedStatus || isolatedStatus);
