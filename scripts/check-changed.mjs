#!/usr/bin/env node
// Fast local verification gate for changed files relative to public/main (or --base=<ref>).
//
//   pnpm check:changed                   check changed files since public/main (committed, unstaged, untracked)
//   pnpm check:changed --base=<ref>      compare against another git ref
//   pnpm check:changed --maxWorkers=<n>  cap test workers (default: 2)
//   pnpm check:changed --force           ignore cached passing result
//   pnpm check:changed --list            print planned checks without running them
//
// Runs at low OS priority, serializes runs per machine across all worktrees via a stale-safe lock,
// caches green runs keyed by base + changed file contents + config, cleans up full process trees
// on SIGINT/SIGTERM, and never compiles Rust locally (reporting changed Rust modules instead).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_BASE = "public/main";
const DEFAULT_MAX_WORKERS = 2;
const CACHE_VERSION = 1;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_POLL_MS = 150;
const LOCK_HEARTBEAT_MS = 5_000;
const LOCK_STALE_FALLBACK_MS = 60_000;
const LOCK_PARTIAL_GRACE_MS = 2_000;
const REAP_LOCK_STALE_MS = 5_000;
const WAIT_LOG_INTERVAL_MS = 15_000;
const TERM_GRACE_MS = 1_500;
const KILL_GRACE_MS = 500;

const TS_OR_TYPED_RE = /\.(?:[cm]?tsx?|d\.[cm]?ts)$/;
const VITEST_CODE_RE = /\.(?:[cm]?[jt]sx?|css|json|tpl\.html)$/;
const NODE_TEST_RE = /\.test\.[cm]?js$/;
const ROOT_LOCK_RE = /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|patches\/.*)$/;
const ROOT_MANIFEST_RE = /^package\.json$/;
const ROOT_TSCONFIG_RE = /^tsconfig[^/]*\.json$/;
const PKG_TSCONFIG_RE = /^tsconfig[^/]*\.json$/;
const PKG_VITE_CONFIG_RE = /^vite(?:st)?\.config\.[^/]+$/;
const MANIFEST_RE =
  /(?:^|\/)package\.json$|^apps\/desktop\/src-tauri\/(?:tauri\.conf\.json|Cargo\.toml)$|^apps\/mobile\/app\.json$|^apps\/desktop\/src\/whats-new\/[^/]+\.json$|^scripts\/(?:check-versions|whats-new)\.mjs$/;

const RUST_CRATES = [
  "apps/desktop/src-tauri/front-check",
  "apps/desktop/src-tauri/fans-helper",
  "apps/desktop/src-tauri/reverb-helper",
  "apps/desktop/src-tauri/zonos3-helper",
  "apps/desktop/src-tauri",
  "apps/serve",
  "apps/mobile/native/desk-iroh",
];

const RUNS =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

const activeChildren = new Set();
let activeLockHandle = null;
let terminating = false;

function toPosix(filePath) {
  return filePath.replaceAll("\\", "/");
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tryUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

export function parseArgs(argv) {
  const options = {
    base: null,
    maxWorkers: DEFAULT_MAX_WORKERS,
    force: false,
    list: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--force") {
      options.force = true;
    } else if (arg === "--list" || arg === "--dry-run") {
      options.list = true;
    } else if (arg.startsWith("--base=")) {
      options.base = arg.slice("--base=".length);
      if (!options.base) throw new Error("--base requires a git ref");
    } else if (arg === "--base") {
      const next = argv[++i];
      if (!next) throw new Error("--base requires a git ref");
      options.base = next;
    } else if (/^--max-?workers=/i.test(arg)) {
      options.maxWorkers = Number(arg.slice(arg.indexOf("=") + 1));
    } else if (/^--max-?workers$/i.test(arg)) {
      options.maxWorkers = Number(argv[++i]);
    } else {
      throw new Error(
        `Unknown option: ${arg}. Supported: --base=<ref>, --maxWorkers=<n>, --force, --list`,
      );
    }
  }
  if (!Number.isInteger(options.maxWorkers) || options.maxWorkers < 1) {
    throw new Error("--maxWorkers must be a positive integer");
  }
  return options;
}

// --- Process priority & identity -----------------------------------------------------------------

export function applyLowPriority() {
  try {
    const low = os.constants?.priority?.PRIORITY_LOW ?? 19;
    os.setPriority(low);
    return true;
  } catch {
    return false;
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * Returns an OS-specific process start identity string so recycled PIDs are detected
 * across macOS, Linux, and Windows. Returns null if unavailable.
 */
export function readProcessStart(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const open = stat.indexOf("(");
      const close = stat.lastIndexOf(")");
      if (open === -1 || close === -1) return null;
      const comm = stat.slice(open + 1, close);
      const fields = stat.slice(close + 2).trim().split(/\s+/);
      const startTicks = fields[19];
      return startTicks && /^\d+$/.test(startTicks) ? `${startTicks}:${comm}` : null;
    } catch {
      return null;
    }
  }
  if (platform === "darwin") {
    try {
      const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart=,comm="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return out || null;
    } catch {
      return null;
    }
  }
  if (platform === "win32") {
    try {
      const out = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$p = Get-Process -Id ${pid} -ErrorAction Stop; "$($p.StartTime.ToFileTimeUtc()):$($p.ProcessName)"`,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
      ).trim();
      return out || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function isLockHolderAlive(
  record,
  fileMtimeMs,
  nowMs = Date.now(),
  {
    staleFallbackMs = LOCK_STALE_FALLBACK_MS,
    checkAlive = isProcessAlive,
    getStart = readProcessStart,
  } = {},
) {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return false;
  if (!checkAlive(record.pid)) return false;
  if (typeof record.processStart === "string" && record.processStart.length > 0) {
    const currentStart = getStart(record.pid);
    if (currentStart !== null) {
      return currentStart === record.processStart;
    }
    if (!checkAlive(record.pid)) return false;
  }
  const lastSeen = Math.max(Number(record.startedAtMs) || 0, Number(fileMtimeMs) || 0);
  return nowMs - lastSeen <= staleFallbackMs;
}

// --- Per-machine shared queue --------------------------------------------------------------------

function resolveUserKey() {
  if (typeof process.getuid === "function") return `uid-${process.getuid()}`;
  let raw = process.env.USERNAME || process.env.USER || "";
  if (!raw) {
    try {
      raw = os.userInfo().username;
    } catch {
      raw = "default";
    }
  }
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_") || "default";
}

/** Shared across all worktrees & agents on this machine (avoids per-agent TMPDIR splits on POSIX). */
export function defaultQueueDir(platform = process.platform) {
  if (process.env.DESK_CHECK_CHANGED_QUEUE_DIR) {
    return process.env.DESK_CHECK_CHANGED_QUEUE_DIR;
  }
  const parent =
    platform === "win32" ? process.env.LOCALAPPDATA || process.env.TEMP || os.tmpdir() : "/tmp";
  return path.join(parent, `desk-check-changed-queue-${resolveUserKey()}`);
}

function tryAtomicCreateLock(lockPath, payload) {
  const json = `${JSON.stringify(payload)}\n`;
  if (process.platform !== "win32") {
    const tmpPath = `${lockPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, { flag: "wx" });
      fs.linkSync(tmpPath, lockPath);
      tryUnlink(tmpPath);
      return "acquired";
    } catch (error) {
      tryUnlink(tmpPath);
      if (error?.code === "EEXIST") return "exists";
      if (!["EPERM", "ENOSYS", "EXDEV"].includes(error?.code)) throw error;
    }
  }
  try {
    fs.writeFileSync(lockPath, json, { flag: "wx" });
    return "acquired";
  } catch (error) {
    if (error?.code === "EEXIST") return "exists";
    throw error;
  }
}

function writeAtomicJson(filePath, payload) {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(payload)}\n`, { flag: "wx" });
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    tryUnlink(tmpPath);
    throw error;
  }
}

function readLockInfo(lockPath) {
  try {
    const stat = fs.statSync(lockPath);
    const raw = fs.readFileSync(lockPath, "utf8");
    if (!raw.trim()) return { state: "partial", mtimeMs: stat.mtimeMs };
    const record = JSON.parse(raw);
    return { state: "ok", record, mtimeMs: stat.mtimeMs };
  } catch (error) {
    if (error?.code === "ENOENT") return { state: "missing" };
    if (error instanceof SyntaxError) {
      try {
        return { state: "partial", mtimeMs: fs.statSync(lockPath).mtimeMs };
      } catch {
        return { state: "missing" };
      }
    }
    return { state: "busy" };
  }
}

function tryReapStaleLock(queueDir, lockPath, expectedToken, nowMs, staleCheckOpts) {
  const reapPath = path.join(queueDir, "reap.lock");
  try {
    fs.writeFileSync(reapPath, `${process.pid}\n`, { flag: "wx" });
  } catch (error) {
    if (error?.code === "EEXIST") {
      try {
        const st = fs.statSync(reapPath);
        if (nowMs - st.mtimeMs > REAP_LOCK_STALE_MS) tryUnlink(reapPath);
      } catch {
        // Ignore concurrent removal.
      }
    }
    return false;
  }
  try {
    const info = readLockInfo(lockPath);
    if (info.state === "missing") return true;
    if (info.state === "partial") {
      if (nowMs - info.mtimeMs > LOCK_PARTIAL_GRACE_MS) {
        tryUnlink(lockPath);
        return true;
      }
      return false;
    }
    if (info.state !== "ok") return false;
    if (expectedToken && info.record.token !== expectedToken) return false;
    if (!isLockHolderAlive(info.record, info.mtimeMs, nowMs, staleCheckOpts)) {
      tryUnlink(lockPath);
      return true;
    }
    return false;
  } finally {
    tryUnlink(reapPath);
  }
}

function scanWaiters(queueDir, nowMs, staleCheckOpts) {
  let entries;
  try {
    entries = fs.readdirSync(queueDir);
  } catch {
    return [];
  }
  const waiters = [];
  for (const name of entries) {
    if (!/^wait-\d+-\d+-[0-9a-f]+\.json$/.test(name)) continue;
    const filePath = path.join(queueDir, name);
    const info = readLockInfo(filePath);
    if (info.state === "missing") continue;
    if (info.state === "partial") {
      if (nowMs - info.mtimeMs > LOCK_PARTIAL_GRACE_MS) tryUnlink(filePath);
      continue;
    }
    if (info.state !== "ok") continue;
    if (!isLockHolderAlive(info.record, info.mtimeMs, nowMs, staleCheckOpts)) {
      tryUnlink(filePath);
      continue;
    }
    waiters.push({ name, filePath, record: info.record });
  }
  waiters.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return waiters;
}

function formatHolder(record, nowMs) {
  const parts = [`PID ${record.pid}`];
  if (record.branch) parts.push(`branch ${record.branch}`);
  if (record.worktree) parts.push(`in ${record.worktree}`);
  const elapsed = record.startedAtMs ? Math.max(0, nowMs - record.startedAtMs) : null;
  if (elapsed !== null) parts.push(`running ${seconds(elapsed)}`);
  return parts.join(", ");
}

export async function acquireQueueLock({
  queueDir = defaultQueueDir(),
  worktree = process.cwd(),
  branch = "",
  pollMs = LOCK_POLL_MS,
  heartbeatMs = LOCK_HEARTBEAT_MS,
  staleFallbackMs = LOCK_STALE_FALLBACK_MS,
  waitLogIntervalMs = WAIT_LOG_INTERVAL_MS,
  onWait = (msg) => console.log(msg),
  checkAlive = isProcessAlive,
  getStart = readProcessStart,
} = {}) {
  fs.mkdirSync(queueDir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(queueDir, "lock.json");
  const token = randomUUID().slice(0, 12);
  const processStart = getStart(process.pid);
  const staleCheckOpts = { staleFallbackMs, checkAlive, getStart };

  let waiterName = null;
  let waiterPath = null;
  let waitingSince = null;
  let lastLoggedHolder = null;
  let nextLogAt = 0;

  const removeWaiter = () => {
    if (!waiterPath) return;
    tryUnlink(waiterPath);
    waiterPath = null;
    waiterName = null;
  };

  const ensureWaiter = (nowMs) => {
    if (waiterPath) {
      try {
        const now = new Date(nowMs);
        fs.utimesSync(waiterPath, now, now);
      } catch {
        waiterPath = null;
        waiterName = null;
      }
      if (waiterPath) return;
    }
    const name = `wait-${String(nowMs).padStart(15, "0")}-${process.pid}-${token}.json`;
    const filePath = path.join(queueDir, name);
    try {
      writeAtomicJson(filePath, {
        pid: process.pid,
        processStart,
        token,
        startedAtMs: nowMs,
        worktree,
        branch,
      });
      waiterName = name;
      waiterPath = filePath;
    } catch {
      // Fairness ticket is best-effort.
    }
  };

  const makeHandle = () => {
    let released = false;
    const timer = setInterval(() => {
      try {
        const now = new Date();
        fs.utimesSync(lockPath, now, now);
      } catch {
        // Ignore transient utimes errors.
      }
    }, heartbeatMs);
    timer.unref?.();

    const release = () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      removeWaiter();
      const info = readLockInfo(lockPath);
      if (info.state === "ok" && info.record.token === token) {
        tryUnlink(lockPath);
      }
      if (activeLockHandle === handle) activeLockHandle = null;
    };

    const handle = {
      lockPath,
      token,
      waitedMs: waitingSince === null ? 0 : Date.now() - waitingSince,
      release,
    };
    activeLockHandle = handle;
    return handle;
  };

  // Ensure waiter ticket is removed if interrupted while waiting.
  const waitingCleanup = {
    release() {
      removeWaiter();
      if (activeLockHandle === waitingCleanup) activeLockHandle = null;
    },
  };
  activeLockHandle = waitingCleanup;

  try {
    for (;;) {
      if (terminating) {
        removeWaiter();
        throw new Error("Aborted while waiting for check:changed queue");
      }
      const nowMs = Date.now();
      const waiters = scanWaiters(queueDir, nowMs, staleCheckOpts);
      const earlierWaiters = waiters.filter((w) => !waiterName || w.name < waiterName);

      if (earlierWaiters.length === 0) {
        const payload = {
          pid: process.pid,
          processStart,
          token,
          startedAtMs: nowMs,
          startedAt: new Date(nowMs).toISOString(),
          worktree,
          branch,
        };
        const status = tryAtomicCreateLock(lockPath, payload);
        if (status === "acquired") {
          removeWaiter();
          const handle = makeHandle();
          if (waitingSince !== null) {
            onWait(`check:changed: queue turn acquired after ${seconds(handle.waitedMs)}.`);
          }
          return handle;
        }
      }

      const info = readLockInfo(lockPath);
      if (info.state === "missing") {
        // Lock just vanished; ensure our waiter ticket exists if earlier waiters exist, else retry immediately.
        if (earlierWaiters.length > 0) {
          ensureWaiter(nowMs);
          await delay(pollMs);
        }
        continue;
      }
      if (info.state === "partial") {
        if (nowMs - info.mtimeMs > LOCK_PARTIAL_GRACE_MS) {
          tryReapStaleLock(queueDir, lockPath, null, nowMs, staleCheckOpts);
          continue;
        }
        await delay(Math.min(50, pollMs));
        continue;
      }
      if (info.state === "ok" && !isLockHolderAlive(info.record, info.mtimeMs, nowMs, staleCheckOpts)) {
        const reaped = tryReapStaleLock(queueDir, lockPath, info.record.token, nowMs, staleCheckOpts);
        if (reaped) {
          onWait(
            `check:changed: reclaimed abandoned lock from PID ${info.record.pid}` +
              (info.record.worktree ? ` (${info.record.worktree})` : "") +
              ".",
          );
        }
        continue;
      }

      if (waitingSince === null) waitingSince = nowMs;
      ensureWaiter(nowMs);
      const updatedWaiters = scanWaiters(queueDir, nowMs, staleCheckOpts);
      const pos = waiterName
        ? updatedWaiters.findIndex((w) => w.name === waiterName) + 1
        : updatedWaiters.length;

      const holderKey = info.state === "ok" ? `${info.record.pid}:${info.record.token}` : "busy";
      if (holderKey !== lastLoggedHolder || nowMs >= nextLogAt) {
        const who = info.state === "ok" ? formatHolder(info.record, nowMs) : "another run";
        const place = pos > 0 ? `; queue position ${pos}` : "";
        onWait(`check:changed: waiting for ${who}${place}...`);
        lastLoggedHolder = holderKey;
        nextLogAt = nowMs + waitLogIntervalMs;
      }
      await delay(pollMs);
    }
  } catch (error) {
    removeWaiter();
    if (activeLockHandle === waitingCleanup) activeLockHandle = null;
    throw error;
  }
}

// --- Git helpers ---------------------------------------------------------------------------------

function git(root, args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(root, args) {
  try {
    return git(root, args).trim();
  } catch {
    return "";
  }
}

export function resolveBaseRef(root, requestedBase) {
  const candidates = requestedBase ? [requestedBase] : [DEFAULT_BASE, "origin/main", "main"];
  for (const ref of candidates) {
    const verify = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: root,
      stdio: "ignore",
    });
    if (verify.status !== 0) continue;
    const mergeBase = tryGit(root, ["merge-base", "HEAD", ref]);
    if (mergeBase) return { ref, mergeBase };
  }
  const tried = candidates.join(", ");
  throw new Error(
    `Could not resolve merge-base against ${tried}. Fetch ${DEFAULT_BASE} or pass --base=<ref>.`,
  );
}

export function collectChangedFiles(root, mergeBase) {
  const tracked = git(root, ["diff", "--name-only", "--no-renames", "-z", mergeBase, "--"])
    .split("\0")
    .filter(Boolean)
    .map(toPosix);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean)
    .map(toPosix);
  return [...new Set([...tracked, ...untracked])].sort();
}

// --- Workspace discovery & planning --------------------------------------------------------------

export function discoverWorkspace(root) {
  const patterns = [];
  const wsPath = path.join(root, "pnpm-workspace.yaml");
  if (fs.existsSync(wsPath)) {
    const text = fs.readFileSync(wsPath, "utf8");
    let inPackages = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "");
      if (/^packages\s*:/.test(line)) {
        inPackages = true;
        continue;
      }
      if (inPackages && /^\S/.test(line) && line.trim()) {
        inPackages = false;
        continue;
      }
      if (inPackages) {
        const m = line.match(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/);
        if (m) patterns.push(m[1]);
      }
    }
  }
  if (patterns.length === 0) patterns.push("apps/*", "packages/*");

  const pkgDirs = new Set();
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const baseDir = pattern.slice(0, -2);
      const absBase = path.join(root, baseDir);
      if (!fs.existsSync(absBase)) continue;
      for (const entry of fs.readdirSync(absBase, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = toPosix(path.posix.join(baseDir, entry.name));
        if (fs.existsSync(path.join(root, rel, "package.json"))) pkgDirs.add(rel);
      }
    } else if (fs.existsSync(path.join(root, pattern, "package.json"))) {
      pkgDirs.add(toPosix(pattern));
    }
  }

  const rawPackages = [];
  for (const dir of [...pkgDirs].sort()) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8"));
    const allDeps = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    rawPackages.push({
      name: manifest.name || dir,
      dir,
      allDeps,
      hasTypecheck: Boolean(manifest.scripts?.typecheck),
      hasVitest: Boolean(
        manifest.devDependencies?.vitest ||
          manifest.dependencies?.vitest ||
          (manifest.scripts?.test ?? "").includes("vitest"),
      ),
    });
  }

  const knownNames = new Set(rawPackages.map((p) => p.name));
  return rawPackages.map(({ allDeps, ...pkg }) => ({
    ...pkg,
    workspaceDeps: Object.keys(allDeps).filter((dep) => knownNames.has(dep)).sort(),
  }));
}

export function rustCrateOf(file) {
  const sorted = [...RUST_CRATES].sort((a, b) => b.length - a.length);
  return sorted.find((crate) => file === crate || file.startsWith(`${crate}/`)) ?? null;
}

export function classifyRustChanges(files) {
  const byCrate = new Map();
  for (const file of files) {
    const crate = rustCrateOf(file);
    if (!crate || file.endsWith(".md")) continue;
    const rel = file.slice(crate.length + 1);
    let mod;
    if (rel.startsWith("src/")) {
      const sub = rel.slice("src/".length);
      mod = sub.includes("/") ? sub.split("/")[0] : sub.replace(/\.rs$/, "");
    } else if (rel.startsWith("tests/")) {
      mod = `tests/${rel.slice("tests/".length).replace(/\.rs$/, "")}`;
    } else {
      mod = rel.split("/")[0] || rel;
    }
    if (!byCrate.has(crate)) byCrate.set(crate, new Set());
    byCrate.get(crate).add(mod);
  }
  return [...byCrate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([crate, mods]) => ({ crate, modules: [...mods].sort() }));
}

function transitiveDependents(packages, startName) {
  const reverse = new Map();
  for (const pkg of packages) {
    for (const dep of pkg.workspaceDeps) {
      if (!reverse.has(dep)) reverse.set(dep, []);
      reverse.get(dep).push(pkg.name);
    }
  }
  const seen = new Set([startName]);
  const queue = [startName];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const dependent of reverse.get(current) ?? []) {
      if (!seen.has(dependent)) {
        seen.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return seen;
}

function topologicalOrder(packages) {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const visited = new Set();
  const ordered = [];
  const visit = (pkg) => {
    if (visited.has(pkg.name)) return;
    visited.add(pkg.name);
    for (const depName of pkg.workspaceDeps) {
      const dep = byName.get(depName);
      if (dep) visit(dep);
    }
    ordered.push(pkg);
  };
  for (const pkg of packages) visit(pkg);
  return ordered;
}

/**
 * Pure planner mapping changed files + workspace topology to exact checks.
 */
export function planChecks(
  files,
  {
    packages,
    exists = () => true,
    listDir = () => [],
  },
) {
  const expansions = [];
  const rustModules = classifyRustChanges(files);
  const typecheckReasons = new Map();
  const vitestPlans = new Map(); // pkg.name -> { pkg, mode: "related"|"full", files: Set<string>, reasons: Set<string> }
  const nodeTestReasons = new Map();
  const versionReasons = [];

  const byDir = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  const byName = new Map(packages.map((p) => [p.name, p]));
  const pkgOf = (file) => {
    if (rustCrateOf(file)) return null;
    return byDir.find((p) => file.startsWith(`${p.dir}/`)) ?? null;
  };

  const addTypecheck = (pkgName, reason) => {
    const pkg = byName.get(pkgName);
    if (!pkg || !pkg.hasTypecheck) return;
    if (!typecheckReasons.has(pkgName)) typecheckReasons.set(pkgName, new Set());
    typecheckReasons.get(pkgName).add(reason);
  };

  const addTypecheckWithDependents = (pkgName, reason) => {
    for (const affectedName of transitiveDependents(packages, pkgName)) {
      addTypecheck(affectedName, affectedName === pkgName ? reason : `${reason} (depends on ${pkgName})`);
    }
  };

  const ensureVitest = (pkg) => {
    if (!pkg.hasVitest) return null;
    if (!vitestPlans.has(pkg.name)) {
      vitestPlans.set(pkg.name, { pkg, mode: "related", files: new Set(), reasons: new Set() });
    }
    return vitestPlans.get(pkg.name);
  };

  const expandVitestFull = (pkgName, reason) => {
    const pkg = byName.get(pkgName);
    if (!pkg || !pkg.hasVitest) return;
    const plan = ensureVitest(pkg);
    plan.mode = "full";
    plan.reasons.add(reason);
  };

  const addNodeTest = (file, reason) => {
    if (!exists(file)) return;
    if (!nodeTestReasons.has(file)) nodeTestReasons.set(file, new Set());
    nodeTestReasons.get(file).add(reason);
  };

  for (const file of files) {
    if (MANIFEST_RE.test(file)) {
      versionReasons.push(file);
    }

    if (ROOT_LOCK_RE.test(file)) {
      expansions.push({
        file,
        reason:
          "workspace lockfile/config changed: expanding typecheck to all workspace packages (full test suites run on GitHub CI)",
      });
      for (const pkg of packages) {
        addTypecheck(pkg.name, file);
      }
      continue;
    }

    if (ROOT_MANIFEST_RE.test(file)) {
      expansions.push({
        file,
        reason: "root package.json changed: expanding typecheck to all workspace packages",
      });
      for (const pkg of packages) {
        addTypecheck(pkg.name, file);
      }
      continue;
    }

    if (ROOT_TSCONFIG_RE.test(file)) {
      expansions.push({
        file,
        reason: "root TypeScript config changed: expanding typecheck to all workspace packages",
      });
      for (const pkg of packages) addTypecheck(pkg.name, file);
      continue;
    }

    const pkg = pkgOf(file);
    if (pkg) {
      const rel = file.slice(pkg.dir.length + 1);
      if (rel === "package.json") {
        const affected = [...transitiveDependents(packages, pkg.name)].filter(
          (n) => byName.get(n)?.hasTypecheck,
        );
        expansions.push({
          file,
          reason: `package manifest changed: expanding typecheck to ${affected.join(", ") || pkg.name}`,
        });
        addTypecheckWithDependents(pkg.name, file);
        continue;
      }
      if (PKG_TSCONFIG_RE.test(rel)) {
        const affected = [...transitiveDependents(packages, pkg.name)].filter(
          (n) => byName.get(n)?.hasTypecheck,
        );
        expansions.push({
          file,
          reason: `TypeScript config changed: expanding typecheck to ${affected.join(", ") || pkg.name}`,
        });
        addTypecheckWithDependents(pkg.name, file);
        continue;
      }
      if (PKG_VITE_CONFIG_RE.test(rel)) {
        expansions.push({
          file,
          reason: `Vite/Vitest config changed: expanding vitest to full suite and typecheck for ${pkg.name}`,
        });
        expandVitestFull(pkg.name, file);
        addTypecheckWithDependents(pkg.name, file);
        continue;
      }

      if (file === "apps/desktop/src/routes/managerModel.ts") {
        addNodeTest("scripts/check-manager.mjs", file);
      }

      // Exclude browser-only selftest that requires a full build and Chrome.
      if (file === "apps/desktop/screens/selftest.mjs") continue;

      if (TS_OR_TYPED_RE.test(rel) || (rel.startsWith("src/") && rel.endsWith(".json"))) {
        addTypecheckWithDependents(pkg.name, file);
      }
      if (pkg.hasVitest && VITEST_CODE_RE.test(rel) && exists(file)) {
        const vPlan = ensureVitest(pkg);
        vPlan.files.add(rel);
        vPlan.reasons.add(file);
      }
      continue;
    }

    // Scripts & site node:test files.
    if (file.startsWith("scripts/") || file.startsWith("site/")) {
      if (NODE_TEST_RE.test(file) || file === "scripts/check-manager.mjs") {
        addNodeTest(file, file);
      } else if (/\.(?:[cm]?js|d\.[cm]?ts)$/.test(file)) {
        const dir = path.posix.dirname(file);
        const base = path.posix.basename(file).replace(/\.(?:d\.[cm]?ts|[cm]?js)$/, "");
        for (const entry of listDir(dir)) {
          if (NODE_TEST_RE.test(entry) && (entry === `${base}.test.mjs` || entry.startsWith(`${base}.`))) {
            addNodeTest(path.posix.join(dir, entry), file);
          }
        }
        if (file.startsWith("site/")) {
          addNodeTest("site/build.test.mjs", file);
        }
      }
      if (file.endsWith(".d.mts") || file.endsWith(".d.ts")) {
        for (const p of packages) {
          if (p.hasTypecheck) addTypecheck(p.name, file);
        }
      }
    }
  }

  const orderedPackages = topologicalOrder(packages);
  const typecheck = orderedPackages
    .filter((pkg) => typecheckReasons.has(pkg.name))
    .map((pkg) => ({ pkg, reasons: [...typecheckReasons.get(pkg.name)] }));

  const vitest = orderedPackages
    .filter((pkg) => vitestPlans.has(pkg.name))
    .map((pkg) => {
      const entry = vitestPlans.get(pkg.name);
      return {
        pkg,
        mode: entry.mode,
        files: entry.mode === "full" ? [] : [...entry.files].sort(),
        reasons: [...entry.reasons],
      };
    })
    .filter((v) => v.mode === "full" || v.files.length > 0);

  const nodeTests = [...nodeTestReasons.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, reasons]) => ({ file, reasons: [...reasons] }));

  return {
    expansions,
    rustModules,
    checkVersions: versionReasons.length > 0,
    versionReasons,
    typecheck,
    vitest,
    nodeTests,
  };
}

// --- Result cache --------------------------------------------------------------------------------

function defaultCacheDir(root) {
  if (process.env.DESK_CHECK_CHANGED_CACHE_DIR) {
    return process.env.DESK_CHECK_CHANGED_CACHE_DIR;
  }
  const common = tryGit(root, ["rev-parse", "--git-common-dir"]);
  if (common) return path.join(path.resolve(root, common), "desk-check-changed");
  return path.join(root, "node_modules", ".cache", "desk-check-changed");
}

function readFileBytesOrNull(absPath) {
  try {
    const stat = fs.statSync(absPath);
    return stat.isFile() ? fs.readFileSync(absPath) : null;
  } catch {
    return null;
  }
}

export function collectConfigPaths(root, packages) {
  const candidates = new Set([
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    "node_modules/.pnpm/lock.yaml",
    "scripts/check-changed.mjs",
  ]);
  const addConfigMatches = (relDir) => {
    const absDir = relDir ? path.join(root, relDir) : root;
    try {
      for (const entry of fs.readdirSync(absDir)) {
        if (
          entry === "package.json" ||
          PKG_TSCONFIG_RE.test(entry) ||
          PKG_VITE_CONFIG_RE.test(entry)
        ) {
          candidates.add(relDir ? `${relDir}/${entry}` : entry);
        }
      }
    } catch {
      // Directory may not exist in synthetic tests.
    }
  };
  addConfigMatches("");
  for (const pkg of packages) addConfigMatches(pkg.dir);
  return [...candidates].filter((rel) => fs.existsSync(path.join(root, rel))).sort();
}

export function computePassKey(root, { mergeBase, changedFiles, packages }) {
  const hash = createHash("sha256");
  const add = (label, value) => {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    hash.update(`${label}\0${buf.length}\0`);
    hash.update(buf);
  };
  add("version", CACHE_VERSION);
  add("runtime", `${process.platform}|${process.arch}|${process.version}`);
  add("base", mergeBase);
  for (const file of changedFiles) {
    add("changed", file);
    const bytes = readFileBytesOrNull(path.join(root, file));
    add("bytes", bytes ?? "\0DELETED");
  }
  for (const cfg of collectConfigPaths(root, packages)) {
    add("config", cfg);
    const bytes = readFileBytesOrNull(path.join(root, cfg));
    add("bytes", bytes ?? "\0MISSING");
  }
  return hash.digest("hex");
}

export function readPassCache(cacheDir, key, nowMs = Date.now()) {
  try {
    const entry = JSON.parse(fs.readFileSync(path.join(cacheDir, `${key}.json`), "utf8"));
    if (entry.version !== CACHE_VERSION || entry.key !== key) return null;
    const passedAtMs = Date.parse(entry.passedAt);
    if (!Number.isFinite(passedAtMs) || nowMs - passedAtMs > CACHE_TTL_MS) return null;
    return entry;
  } catch {
    return null;
  }
}

export function writePassCache(cacheDir, key, entry, nowMs = Date.now()) {
  fs.mkdirSync(cacheDir, { recursive: true });
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith(".json")) continue;
      const full = path.join(cacheDir, name);
      try {
        if (nowMs - fs.statSync(full).mtimeMs > CACHE_TTL_MS) tryUnlink(full);
      } catch {
        // Ignore racing cleanup.
      }
    }
  } catch {
    // Best-effort pruning.
  }
  writeAtomicJson(path.join(cacheDir, `${key}.json`), {
    version: CACHE_VERSION,
    key,
    ...entry,
  });
}

// --- Process tree execution & cleanup ------------------------------------------------------------

export function killProcessTree(child, signal = "SIGTERM") {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Fallback below.
    }
    try {
      child.kill();
    } catch {
      // Already exited.
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already exited.
    }
  }
}

async function waitForChildrenExit(children, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = children.some(
      (child) =>
        child.exitCode === null &&
        child.signalCode === null &&
        (!child.pid || isProcessAlive(child.pid)),
    );
    if (!alive) return true;
    await delay(25);
  }
  return false;
}

async function handleSignal(signal) {
  const code = signal === "SIGINT" ? 130 : 143;
  if (terminating) {
    for (const child of activeChildren) killProcessTree(child, "SIGKILL");
    activeLockHandle?.release();
    process.exit(code);
  }
  terminating = true;
  const children = [...activeChildren];
  for (const child of children) killProcessTree(child, signal);
  if (children.length > 0) {
    const exited = await waitForChildrenExit(children, TERM_GRACE_MS);
    if (!exited) {
      for (const child of children) killProcessTree(child, "SIGKILL");
      await waitForChildrenExit(children, KILL_GRACE_MS);
    }
  }
  activeChildren.clear();
  activeLockHandle?.release();
  process.exit(code);
}

function registerSignalHandlers() {
  process.on("SIGINT", () => {
    void handleSignal("SIGINT");
  });
  process.on("SIGTERM", () => {
    void handleSignal("SIGTERM");
  });
  process.once("exit", () => {
    for (const child of activeChildren) killProcessTree(child, "SIGKILL");
    activeChildren.clear();
    activeLockHandle?.release();
  });
}

function resolvePackageBin(root, pkgDir, pkgName, binName) {
  try {
    const req = createRequire(path.join(root, pkgDir, "package.json"));
    const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
    const meta = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    const relBin = typeof meta.bin === "string" ? meta.bin : meta.bin?.[binName];
    if (!relBin) return null;
    const absBin = path.resolve(path.dirname(pkgJsonPath), relBin);
    return fs.existsSync(absBin) ? absBin : null;
  } catch {
    return null;
  }
}

function buildCommands(root, plan, { maxWorkers }) {
  const steps = [];
  const hasConfigExpansion = plan.expansions.length > 0;
  const hasNodeModules = fs.existsSync(path.join(root, "node_modules"));

  if (plan.checkVersions) {
    steps.push({
      id: "check:versions",
      cmd: process.execPath,
      args: [path.join(root, "scripts", "check-versions.mjs")],
      cwd: root,
      display: "node scripts/check-versions.mjs",
    });
  }

  for (const { pkg } of plan.typecheck) {
    const cwd = path.join(root, pkg.dir);
    const tscBin = resolvePackageBin(root, pkg.dir, "typescript", "tsc");
    const incrementalArgs = [];
    if (tscBin && hasNodeModules && !hasConfigExpansion) {
      const infoDir = path.join(root, "node_modules", ".cache", "check-changed");
      fs.mkdirSync(infoDir, { recursive: true });
      const safeName = pkg.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      incrementalArgs.push(
        "--incremental",
        "--tsBuildInfoFile",
        path.join(infoDir, `${safeName}.tsbuildinfo`),
      );
    }
    if (tscBin) {
      steps.push({
        id: `typecheck:${pkg.name}`,
        cmd: process.execPath,
        args: [tscBin, "--noEmit", ...incrementalArgs],
        cwd,
        display: `tsc --noEmit (${pkg.dir})`,
      });
    } else {
      steps.push({
        id: `typecheck:${pkg.name}`,
        cmd: "pnpm",
        args: ["exec", "tsc", "--noEmit"],
        cwd,
        shell: process.platform === "win32",
        display: `pnpm --dir ${pkg.dir} exec tsc --noEmit`,
      });
    }
  }

  for (const v of plan.vitest) {
    const cwd = path.join(root, v.pkg.dir);
    const vitestBin = resolvePackageBin(root, v.pkg.dir, "vitest", "vitest");
    const vitestArgs =
      v.mode === "full"
        ? ["run", "--passWithNoTests", `--maxWorkers=${maxWorkers}`]
        : ["related", "--run", "--passWithNoTests", `--maxWorkers=${maxWorkers}`, ...v.files];
    if (vitestBin) {
      steps.push({
        id: `vitest:${v.pkg.name}`,
        cmd: process.execPath,
        args: [vitestBin, ...vitestArgs],
        cwd,
        display: `vitest ${vitestArgs[0]} (${v.pkg.dir}, maxWorkers=${maxWorkers}${v.mode === "related" ? `, ${v.files.length} file(s)` : ", full"})`,
      });
    } else {
      steps.push({
        id: `vitest:${v.pkg.name}`,
        cmd: "pnpm",
        args: ["exec", "vitest", ...vitestArgs],
        cwd,
        shell: process.platform === "win32",
        display: `pnpm --dir ${v.pkg.dir} exec vitest ${vitestArgs[0]} (maxWorkers=${maxWorkers})`,
      });
    }
  }

  if (plan.nodeTests.length > 0) {
    const files = plan.nodeTests.map((t) => t.file);
    steps.push({
      id: "node:test",
      cmd: process.execPath,
      args: ["--test", `--test-concurrency=${maxWorkers}`, ...files],
      cwd: root,
      display: `node --test --test-concurrency=${maxWorkers} ${files.join(" ")}`,
    });
  }

  return steps;
}

function runStep(step) {
  return new Promise((resolve) => {
    if (terminating) {
      resolve({ code: 130, ms: 0, output: "" });
      return;
    }
    const startedAt = Date.now();
    const env = { ...process.env };
    if (process.stdout.isTTY) env.FORCE_COLOR = "1";
    const child = spawn(step.cmd, step.args, {
      cwd: step.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      shell: Boolean(step.shell),
      windowsHide: true,
    });
    activeChildren.add(child);
    const chunks = [];
    child.stdout?.on("data", (d) => chunks.push(d));
    child.stderr?.on("data", (d) => chunks.push(d));
    const finish = (code, extra = "") => {
      activeChildren.delete(child);
      resolve({
        code,
        ms: Date.now() - startedAt,
        output: Buffer.concat(chunks).toString("utf8") + extra,
      });
    };
    child.once("error", (error) => finish(127, `${error.message}\n`));
    child.once("close", (code, signal) =>
      finish(code ?? 1, signal ? `terminated by ${signal}\n` : ""),
    );
  });
}

// --- Main entry point ----------------------------------------------------------------------------

export async function runCheckChanged(root, argv) {
  const startedAt = Date.now();
  const options = parseArgs(argv);
  applyLowPriority();

  const { ref, mergeBase } = resolveBaseRef(root, options.base);
  const initialFiles = collectChangedFiles(root, mergeBase);
  if (initialFiles.length === 0) {
    console.log(`check:changed: no changes against ${ref} (${mergeBase.slice(0, 8)}).`);
    return 0;
  }

  const packages = discoverWorkspace(root);
  const cacheDir = defaultCacheDir(root);
  const initialKey = computePassKey(root, { mergeBase, changedFiles: initialFiles, packages });

  if (!options.force && !options.list) {
    const cached = readPassCache(cacheDir, initialKey);
    if (cached) {
      console.log(
        `check:changed: cached pass from ${cached.passedAt} (base ${mergeBase.slice(0, 8)}, ` +
          `${initialFiles.length} changed file(s)); skipping. Use --force to re-run.`,
      );
      return 0;
    }
  }

  const buildPlanFor = (files) =>
    planChecks(files, {
      packages,
      exists: (rel) => fs.existsSync(path.join(root, rel)),
      listDir: (rel) => {
        try {
          return fs.readdirSync(path.join(root, rel));
        } catch {
          return [];
        }
      },
    });

  if (options.list) {
    const plan = buildPlanFor(initialFiles);
    const steps = buildCommands(root, plan, { maxWorkers: options.maxWorkers });
    console.log(
      `check:changed: ${initialFiles.length} changed file(s) against ${ref} (${mergeBase.slice(0, 8)}).`,
    );
    for (const exp of plan.expansions) {
      console.log(`  scope expanded: ${exp.file} -> ${exp.reason}`);
    }
    if (plan.rustModules.length > 0) {
      console.log(
        "  Rust changes (not compiled locally; checked by the manager session or GitHub CI):",
      );
      for (const r of plan.rustModules) {
        console.log(`    - ${r.crate}: ${r.modules.join(", ")}`);
      }
    }
    if (steps.length === 0) {
      console.log("  no JS/TS/script checks needed.");
    } else {
      for (const s of steps) console.log(`  step: ${s.id} -> ${s.display}`);
    }
    return 0;
  }

  const branch = tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const lock = await acquireQueueLock({ worktree: root, branch });
  try {
    // Re-read after waiting in queue: tree may have changed or another run may have just passed.
    const files = collectChangedFiles(root, mergeBase);
    if (files.length === 0) {
      console.log(`check:changed: no changes against ${ref} (${mergeBase.slice(0, 8)}).`);
      return 0;
    }
    const passKey = computePassKey(root, { mergeBase, changedFiles: files, packages });
    if (!options.force) {
      const cached = readPassCache(cacheDir, passKey);
      if (cached) {
        console.log(
          `check:changed: cached pass from ${cached.passedAt} (base ${mergeBase.slice(0, 8)}, ` +
            `${files.length} changed file(s)); skipping. Use --force to re-run.`,
        );
        return 0;
      }
    }

    const plan = buildPlanFor(files);
    const steps = buildCommands(root, plan, { maxWorkers: options.maxWorkers });
    console.log(
      `check:changed: ${files.length} changed file(s) against ${ref} (${mergeBase.slice(0, 8)}), ` +
        `${steps.length} check(s), maxWorkers=${options.maxWorkers}.`,
    );
    for (const exp of plan.expansions) {
      console.log(`  scope expanded: ${exp.file} -> ${exp.reason}`);
    }
    if (plan.rustModules.length > 0) {
      console.log(
        "  Rust changes detected (not compiled locally; checked by the manager session or GitHub CI):",
      );
      for (const r of plan.rustModules) {
        console.log(`    - ${r.crate}: ${r.modules.join(", ")}`);
      }
    }

    const failed = [];
    const summarySteps = [];
    for (const step of steps) {
      if (terminating) return 130;
      const result = await runStep(step);
      summarySteps.push({ id: step.id, code: result.code, ms: result.ms });
      if (result.code === 0) {
        console.log(`  PASS  ${step.id}  ${seconds(result.ms)}`);
      } else {
        failed.push(step.id);
        console.error(`  FAIL  ${step.id}  (exit ${result.code}, ${seconds(result.ms)})`);
        if (result.output.trim()) console.error(result.output.trimEnd());
      }
    }

    if (failed.length > 0) {
      console.error(
        `check:changed: FAILED (${failed.join(", ")}) in ${seconds(Date.now() - startedAt)}.`,
      );
      return 1;
    }

    // Re-hash before caching so edits made while checks ran are never recorded as passing.
    const afterFiles = collectChangedFiles(root, mergeBase);
    const afterKey = computePassKey(root, { mergeBase, changedFiles: afterFiles, packages });
    if (afterKey === passKey) {
      try {
        writePassCache(cacheDir, passKey, {
          passedAt: new Date().toISOString(),
          base: mergeBase,
          ref,
          changedCount: files.length,
          steps: summarySteps,
        });
      } catch (error) {
        console.warn(`check:changed: could not save cache (${error?.message ?? error}).`);
      }
    } else {
      console.log("check:changed: files changed during run; result not cached.");
    }

    console.log(`check:changed: OK in ${seconds(Date.now() - startedAt)}.`);
    return 0;
  } finally {
    lock.release();
  }
}

if (RUNS) {
  registerSignalHandlers();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  runCheckChanged(root, process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`check:changed: ${error?.message ?? error}`);
      process.exitCode = 1;
    },
  );
}
