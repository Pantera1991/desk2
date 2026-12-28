import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  acquireQueueLock,
  classifyRustChanges,
  isLockHolderAlive,
  isProcessAlive,
  parseArgs,
  planChecks,
  readProcessStart,
} from "./check-changed.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "check-changed.mjs");

const WORKSPACE_PACKAGES = [
  {
    name: "@desk2/protocol",
    dir: "packages/protocol",
    hasTypecheck: true,
    hasVitest: false,
    workspaceDeps: [],
  },
  {
    name: "@desk2/front-shots",
    dir: "packages/front-shots",
    hasTypecheck: false,
    hasVitest: true,
    workspaceDeps: [],
  },
  {
    name: "@desk2/front-check",
    dir: "packages/front-check",
    hasTypecheck: true,
    hasVitest: true,
    workspaceDeps: [],
  },
  {
    name: "@desk2/desktop",
    dir: "apps/desktop",
    hasTypecheck: true,
    hasVitest: true,
    workspaceDeps: ["@desk2/protocol", "@desk2/front-shots"],
  },
  {
    name: "@desk2/mobile",
    dir: "apps/mobile",
    hasTypecheck: true,
    hasVitest: true,
    workspaceDeps: ["@desk2/protocol"],
  },
];

async function waitFor(predicate, { timeoutMs = 8_000, intervalMs = 20, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function gitRun(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function createTempRepo(tmp) {
  const repo = path.join(tmp, "repo");
  const bin = path.join(tmp, "bin");
  const queueDir = path.join(tmp, "queue");
  const cacheDir = path.join(tmp, "cache");
  const runLog = path.join(tmp, "runs.log");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });

  writeFile(
    repo,
    "package.json",
    JSON.stringify({ name: "test-ws", version: "1.0.0", private: true }),
  );
  writeFile(repo, "pnpm-workspace.yaml", 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  writeFile(
    repo,
    "packages/protocol/package.json",
    JSON.stringify({
      name: "@desk2/protocol",
      version: "1.0.0",
      scripts: { typecheck: "tsc --noEmit" },
    }),
  );
  writeFile(repo, "packages/protocol/tsconfig.json", "{}");
  writeFile(repo, "packages/protocol/src/index.ts", "export const v = 1;\n");
  writeFile(
    repo,
    "apps/desktop/package.json",
    JSON.stringify({
      name: "@desk2/desktop",
      version: "1.0.0",
      dependencies: { "@desk2/protocol": "workspace:*" },
      devDependencies: { vitest: "^3.0.0" },
      scripts: { typecheck: "tsc --noEmit", test: "vitest run" },
    }),
  );
  writeFile(repo, "apps/desktop/tsconfig.json", "{}");
  writeFile(repo, "apps/desktop/vite.config.ts", "export default {};\n");
  writeFile(repo, "apps/desktop/src/a.ts", "export const a = 1;\n");
  writeFile(repo, "scripts/check-versions.mjs", 'console.log("versions ok");\n');
  writeFile(repo, "scripts/check-changed.mjs", fs.readFileSync(SCRIPT, "utf8"));

  // Fake pnpm binary (cross-platform on POSIX; skips win32 only for POSIX sh wrapper).
  const fakePnpm = path.join(bin, "pnpm");
  fs.writeFileSync(
    fakePnpm,
    `#!/bin/sh
echo "$PWD :: $*" >> "${runLog}"
if [ -f "${repo}/FAIL_NEXT" ]; then
  echo "forced failure" >&2
  exit 1
fi
if [ -f "${repo}/EDIT_DURING_RUN" ]; then
  echo "// mutated during run" >> "${repo}/apps/desktop/src/a.ts"
fi
exit 0
`,
    { mode: 0o755 },
  );

  gitRun(repo, "init", "-q", "-b", "main");
  gitRun(repo, "add", "-A");
  gitRun(repo, "commit", "-qm", "initial");
  gitRun(repo, "update-ref", "refs/remotes/public/main", "HEAD");
  gitRun(repo, "checkout", "-qb", "feat/test");

  return { repo, bin, queueDir, cacheDir, runLog };
}

// --- 1. Scope selection --------------------------------------------------------------------------

test("scope selection: ts/tsx picks package vitest related and package typecheck only", () => {
  const plan = planChecks(["apps/desktop/src/lib/strayKeys.ts"], {
    packages: WORKSPACE_PACKAGES,
  });
  assert.equal(plan.checkVersions, false);
  assert.deepEqual(plan.expansions, []);
  assert.deepEqual(plan.rustModules, []);
  assert.deepEqual(
    plan.typecheck.map((t) => t.pkg.name),
    ["@desk2/desktop"],
  );
  assert.deepEqual(
    plan.vitest.map((v) => ({ pkg: v.pkg.name, mode: v.mode, files: v.files })),
    [{ pkg: "@desk2/desktop", mode: "related", files: ["src/lib/strayKeys.ts"] }],
  );
  assert.deepEqual(plan.nodeTests, []);
});

test("scope selection: shared package change typechecks itself and dependent packages in order", () => {
  const plan = planChecks(["packages/protocol/src/front.ts"], {
    packages: WORKSPACE_PACKAGES,
  });
  assert.deepEqual(
    plan.typecheck.map((t) => t.pkg.name),
    ["@desk2/protocol", "@desk2/desktop", "@desk2/mobile"],
  );
  assert.deepEqual(plan.vitest, []);
  assert.equal(plan.checkVersions, false);
});

test("scope selection: scripts trigger node --test and manifests trigger check:versions", () => {
  const dirEntries = {
    scripts: ["release-mac.test.mjs", "check-changed.test.mjs", "check-manager.mjs"],
    site: ["build.test.mjs"],
  };
  const plan = planChecks(
    [
      "scripts/release-mac.mjs",
      "scripts/check-changed.mjs",
      "site/strings.mjs",
      "apps/desktop/src/routes/managerModel.ts",
      "apps/mobile/app.json",
    ],
    {
      packages: WORKSPACE_PACKAGES,
      listDir: (dir) => dirEntries[dir] ?? [],
    },
  );
  assert.equal(plan.checkVersions, true);
  assert.deepEqual(
    plan.nodeTests.map((t) => t.file),
    [
      "scripts/check-changed.test.mjs",
      "scripts/check-manager.mjs",
      "scripts/release-mac.test.mjs",
      "site/build.test.mjs",
    ],
  );
});

test("scope selection: config changes (lockfile, tsconfig, vite.config) expand scope and state why", () => {
  const lockPlan = planChecks(["pnpm-lock.yaml"], { packages: WORKSPACE_PACKAGES });
  assert.equal(lockPlan.expansions.length, 1);
  assert.match(lockPlan.expansions[0].reason, /lockfile|expanding typecheck/i);
  assert.deepEqual(
    lockPlan.typecheck.map((t) => t.pkg.name),
    ["@desk2/protocol", "@desk2/front-check", "@desk2/desktop", "@desk2/mobile"],
  );

  const tsPlan = planChecks(["packages/protocol/tsconfig.json"], {
    packages: WORKSPACE_PACKAGES,
  });
  assert.equal(tsPlan.expansions.length, 1);
  assert.match(tsPlan.expansions[0].reason, /TypeScript config/i);
  assert.deepEqual(
    tsPlan.typecheck.map((t) => t.pkg.name),
    ["@desk2/protocol", "@desk2/desktop", "@desk2/mobile"],
  );

  const vitePlan = planChecks(["apps/desktop/vite.config.ts"], {
    packages: WORKSPACE_PACKAGES,
  });
  assert.equal(vitePlan.expansions.length, 1);
  assert.match(vitePlan.expansions[0].reason, /Vite\/Vitest config/i);
  assert.deepEqual(
    vitePlan.vitest.map((v) => ({ pkg: v.pkg.name, mode: v.mode, files: v.files })),
    [{ pkg: "@desk2/desktop", mode: "full", files: [] }],
  );
  assert.deepEqual(
    vitePlan.typecheck.map((t) => t.pkg.name),
    ["@desk2/desktop"],
  );
});

test("scope selection: Rust changes list affected modules and schedule no Rust build or JS checks", () => {
  const plan = planChecks(
    [
      "apps/desktop/src-tauri/src/chat.rs",
      "apps/desktop/src-tauri/src/agent_browser/mcp.rs",
      "apps/serve/src/main.rs",
      "apps/serve/README.md",
    ],
    { packages: WORKSPACE_PACKAGES },
  );
  assert.deepEqual(plan.rustModules, [
    { crate: "apps/desktop/src-tauri", modules: ["agent_browser", "chat"] },
    { crate: "apps/serve", modules: ["main"] },
  ]);
  assert.deepEqual(plan.typecheck, []);
  assert.deepEqual(plan.vitest, []);
  assert.deepEqual(plan.nodeTests, []);
  assert.equal(plan.checkVersions, false);
  assert.deepEqual(classifyRustChanges(["apps/desktop/src-tauri/Cargo.toml"]), [
    { crate: "apps/desktop/src-tauri", modules: ["Cargo.toml"] },
  ]);
});

test("CLI argument parsing handles --base, --maxWorkers, --force, --list and rejects invalid values", () => {
  assert.deepEqual(parseArgs([]), { base: null, maxWorkers: 2, force: false, list: false });
  assert.deepEqual(parseArgs(["--base=origin/main", "--maxWorkers=4", "--force", "--list"]), {
    base: "origin/main",
    maxWorkers: 4,
    force: true,
    list: true,
  });
  assert.throws(() => parseArgs(["--maxWorkers=0"]), /positive integer/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
});

// --- 2. Queue & abandoned lock recovery ----------------------------------------------------------

test("queue: waits for live holder, reports holder identity, and recovers after SIGKILL", async () => {
  const tmp = makeTempDir("desk-cc-queue-");
  const queueDir = path.join(tmp, "queue");
  const readyFile = path.join(tmp, "holder-ready");
  let holderChild = null;
  try {
    // 2a. Spawn a real process that acquires the lock and stays alive until SIGKILLed.
    const holderScript = `
      import fs from "node:fs";
      import { acquireQueueLock } from ${JSON.stringify(new URL("./check-changed.mjs", import.meta.url).href)};
      const lock = await acquireQueueLock({
        queueDir: ${JSON.stringify(queueDir)},
        worktree: "/tmp/other-worktree",
        branch: "wf/other-agent",
        pollMs: 25,
      });
      fs.writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
      setInterval(() => {}, 60_000);
    `;
    holderChild = spawn(process.execPath, ["--input-type=module", "-e", holderScript], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitFor(() => fs.existsSync(readyFile), { label: "holder to acquire lock" });
    const holderPid = Number(fs.readFileSync(readyFile, "utf8").trim());
    assert.ok(isProcessAlive(holderPid));

    // 2b. Start a second acquisition while holder is live; verify it logs who holds the lock.
    const notices = [];
    const acquirePromise = acquireQueueLock({
      queueDir,
      worktree: "/tmp/my-worktree",
      branch: "wf/mine",
      pollMs: 30,
      waitLogIntervalMs: 5_000,
      onWait: (msg) => notices.push(msg),
    });

    await waitFor(
      () => notices.some((line) => line.includes(`PID ${holderPid}`) && line.includes("wf/other-agent")),
      { label: "waiter log naming lock holder" },
    );

    // 2c. Hard-kill the holder (SIGKILL -> its finally/exit handlers never run).
    holderChild.kill("SIGKILL");
    await waitFor(() => !isProcessAlive(holderPid), { label: "SIGKILLed holder to exit" });

    // 2d. The waiting caller must detect the dead PID, reclaim the abandoned lock, and succeed.
    const lock = await acquirePromise;
    try {
      assert.ok(
        notices.some((line) => line.includes(`reclaimed abandoned lock from PID ${holderPid}`)),
        `Expected abandoned lock notice, got: ${notices.join(" | ")}`,
      );
      assert.ok(fs.existsSync(path.join(queueDir, "lock.json")));
    } finally {
      lock.release();
    }
    assert.equal(fs.existsSync(path.join(queueDir, "lock.json")), false);

    // 2e. Recycled PID check: live PID with mismatched processStart must be treated as stale.
    const actualStart = readProcessStart(process.pid);
    if (actualStart) {
      assert.equal(
        isLockHolderAlive(
          { pid: process.pid, processStart: "Wed Jan  1 00:00:00 1999 fakeproc", startedAtMs: Date.now() },
          Date.now(),
        ),
        false,
      );
      assert.equal(
        isLockHolderAlive(
          { pid: process.pid, processStart: actualStart, startedAtMs: Date.now() },
          Date.now(),
        ),
        true,
      );
      // Write a lock owned by a LIVE pid (ours) with a wrong processStart -> must be reclaimed.
      fs.writeFileSync(
        path.join(queueDir, "lock.json"),
        JSON.stringify({
          pid: process.pid,
          processStart: "Wed Jan  1 00:00:00 1999 recycled",
          token: "oldtoken",
          startedAtMs: Date.now(),
          worktree: "/tmp/recycled",
        }),
      );
      const reclaimNotices = [];
      const lock2 = await acquireQueueLock({
        queueDir,
        pollMs: 25,
        onWait: (msg) => reclaimNotices.push(msg),
      });
      try {
        assert.ok(reclaimNotices.some((line) => line.includes("reclaimed abandoned lock")));
      } finally {
        lock2.release();
      }
    }
  } finally {
    if (holderChild && holderChild.exitCode === null) holderChild.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 3. Result cache -----------------------------------------------------------------------------

test(
  "pass cache: reuses green pass, respects --force, invalidates on edit/config/base, skips failures and mid-run edits",
  { skip: process.platform === "win32" },
  () => {
    const tmp = makeTempDir("desk-cc-cache-");
    try {
      const { repo, bin, queueDir, cacheDir, runLog } = createTempRepo(tmp);
      const run = (...args) => {
        fs.writeFileSync(runLog, "");
        const res = spawnSync(process.execPath, [path.join(repo, "scripts/check-changed.mjs"), ...args], {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            DESK_CHECK_CHANGED_QUEUE_DIR: queueDir,
            DESK_CHECK_CHANGED_CACHE_DIR: cacheDir,
          },
        });
        const calls = fs
          .readFileSync(runLog, "utf8")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        return { code: res.status, out: `${res.stdout}${res.stderr}`, calls };
      };

      // Clean tree -> nothing to run.
      const clean = run();
      assert.equal(clean.code, 0, clean.out);
      assert.match(clean.out, /no changes against public\/main/);
      assert.equal(clean.calls.length, 0);

      // Edit one TS file -> runs tsc + vitest related with --maxWorkers=2.
      writeFile(repo, "apps/desktop/src/a.ts", "export const a = 2;\n");
      const first = run();
      assert.equal(first.code, 0, first.out);
      assert.equal(first.calls.length, 2, first.calls.join("\n"));
      assert.ok(first.calls.some((c) => c.includes("exec tsc --noEmit")));
      assert.ok(first.calls.some((c) => c.includes("exec vitest related --run --passWithNoTests --maxWorkers=2 src/a.ts")));

      // Second run on identical state -> cache hit, 0 commands executed.
      const second = run();
      assert.equal(second.code, 0, second.out);
      assert.match(second.out, /cached pass/i);
      assert.equal(second.calls.length, 0);

      // --force bypasses cache and re-runs.
      const forced = run("--force");
      assert.equal(forced.code, 0, forced.out);
      assert.equal(forced.calls.length, 2);

      // Config change invalidates cache.
      writeFile(repo, "apps/desktop/tsconfig.json", '{"compilerOptions":{}}\n');
      const afterConfig = run();
      assert.equal(afterConfig.code, 0, afterConfig.out);
      assert.match(afterConfig.out, /scope expanded: apps\/desktop\/tsconfig\.json/);
      assert.ok(afterConfig.calls.length > 0);
      // Re-run after config change hits cache again.
      assert.equal(run().calls.length, 0);

      // Changing --base changes the merge-base and invalidates the cache.
      gitRun(repo, "add", "apps/desktop/src/a.ts");
      gitRun(repo, "commit", "-qm", "edit a");
      const vsHead = run("--base=HEAD");
      assert.equal(vsHead.code, 0, vsHead.out);
      assert.match(vsHead.out, /1 changed file\(s\) against HEAD/);
      assert.equal(vsHead.calls.length, 1);
      // Repeating with the same --base hits the cache.
      assert.equal(run("--base=HEAD").calls.length, 0);

      // Failed run is NEVER cached.
      writeFile(repo, "apps/desktop/src/a.ts", "export const a = 3;\n");
      writeFile(repo, "FAIL_NEXT", "1");
      const fail1 = run();
      assert.equal(fail1.code, 1, fail1.out);
      assert.ok(fail1.calls.length > 0);
      fs.unlinkSync(path.join(repo, "FAIL_NEXT"));
      const afterFail = run();
      assert.equal(afterFail.code, 0, afterFail.out);
      assert.equal(afterFail.calls.length, 2, "failed run must not be cached");

      // Mid-run edit must NOT cache the passing result.
      writeFile(repo, "apps/desktop/src/a.ts", "export const a = 4;\n");
      writeFile(repo, "EDIT_DURING_RUN", "1");
      const midEdit = run();
      assert.equal(midEdit.code, 0, midEdit.out);
      assert.match(midEdit.out, /files changed during run; result not cached/i);
      fs.unlinkSync(path.join(repo, "EDIT_DURING_RUN"));
      const afterMidEdit = run();
      assert.equal(afterMidEdit.code, 0, afterMidEdit.out);
      assert.equal(afterMidEdit.calls.length, 2, "mid-run mutation must not produce a cache hit");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

// --- 4. Signal cleanup (SIGTERM & SIGINT kill child + grandchild workers & release lock) ---------

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(
    `signal cleanup: ${signal} terminates child and grandchild worker processes and releases queue lock`,
    { skip: process.platform === "win32" },
    async () => {
      const tmp = makeTempDir(`desk-cc-${signal.toLowerCase()}-`);
      let mainProc = null;
      let childPid = null;
      let grandchildPid = null;
      try {
        const { repo, bin, queueDir, cacheDir } = createTempRepo(tmp);
        const childPidFile = path.join(tmp, "child.pid");
        const grandchildPidFile = path.join(tmp, "grandchild.pid");

        // Replace fake pnpm with a script that spawns a long-lived grandchild worker (like vitest).
        fs.writeFileSync(
          path.join(bin, "pnpm"),
          `#!/bin/sh
echo $$ > "${childPidFile}"
"${process.execPath}" -e '
  const fs = require("node:fs");
  fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid));
  setInterval(() => {}, 60000);
' &
wait
`,
          { mode: 0o755 },
        );

        writeFile(repo, "apps/desktop/src/a.ts", "export const a = 99;\n");

        mainProc = spawn(process.execPath, [path.join(repo, "scripts/check-changed.mjs")], {
          cwd: repo,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            DESK_CHECK_CHANGED_QUEUE_DIR: queueDir,
            DESK_CHECK_CHANGED_CACHE_DIR: cacheDir,
          },
        });

        await waitFor(
          () => fs.existsSync(childPidFile) && fs.existsSync(grandchildPidFile),
          { label: "child and grandchild worker PID files" },
        );
        childPid = Number(fs.readFileSync(childPidFile, "utf8").trim());
        grandchildPid = Number(fs.readFileSync(grandchildPidFile, "utf8").trim());
        assert.ok(isProcessAlive(childPid), "child should be alive before signal");
        assert.ok(isProcessAlive(grandchildPid), "grandchild worker should be alive before signal");
        assert.ok(fs.existsSync(path.join(queueDir, "lock.json")), "queue lock should exist");

        const exited = new Promise((resolve) => mainProc.once("close", (code, sig) => resolve({ code, sig })));
        mainProc.kill(signal);
        const result = await exited;
        assert.equal(result.code, signal === "SIGINT" ? 130 : 143);

        await waitFor(() => !isProcessAlive(childPid) && !isProcessAlive(grandchildPid), {
          label: "child and grandchild processes to terminate",
        });
        assert.equal(isProcessAlive(childPid), false, "direct child must be dead");
        assert.equal(isProcessAlive(grandchildPid), false, "grandchild worker must be dead");
        assert.equal(
          fs.existsSync(path.join(queueDir, "lock.json")),
          false,
          "queue lock must be removed on signal",
        );
      } finally {
        for (const pid of [grandchildPid, childPid]) {
          if (pid && isProcessAlive(pid)) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Already dead.
            }
          }
        }
        if (mainProc && mainProc.exitCode === null) mainProc.kill("SIGKILL");
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  );
}
