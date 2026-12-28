import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Legacy test files that still wait on real timers (`new Promise(...setTimeout...)`,
 * `timers/promises`, or `await sleep/delay(...)`).
 *
 * This list may ONLY shrink:
 * - New test files must wait on an event/condition (`vi.waitFor`) or fake timers, never on a clock.
 * - Existing files may not add new clock waits.
 * - When you remove a clock wait from a file below, lower its count (or delete its entry).
 */
const LEGACY_CLOCK_WAIT_ALLOWLIST = {
  "apps/desktop/scripts/reverb-helper.test.mjs": 1,
  "apps/desktop/src/components/BackgroundPanel.test.tsx": 1,
  "apps/desktop/src/components/CallVoiceConsentNotice.test.tsx": 1,
  "apps/desktop/src/components/CloudSettings.test.tsx": 1,
  "apps/desktop/src/components/WorkPanel.test.tsx": 1,
  "apps/desktop/src/components/askFirst.test.tsx": 1,
  "apps/desktop/src/components/chat/ContextPanel.test.tsx": 1,
  "apps/desktop/src/components/chat/chat.logic.test.ts": 1,
  "apps/desktop/src/components/chat/chatMotion.test.tsx": 1,
  "apps/desktop/src/components/chat/rewriteKey.test.ts": 1,
  "apps/desktop/src/components/chat/sessionLinks.test.tsx": 1,
  "apps/desktop/src/components/cloudUi.test.tsx": 1,
  "apps/desktop/src/components/file-panel/browserToggle.test.tsx": 1,
  "apps/desktop/src/components/file-panel/git.test.tsx": 1,
  "apps/desktop/src/components/history/SessionHistory.test.tsx": 1,
  "apps/desktop/src/components/links/SessionBrowser.test.tsx": 2,
  "apps/desktop/src/components/newProject.test.tsx": 1,
  "apps/desktop/src/lib/autocorrect.test.tsx": 1,
  "apps/desktop/src/lib/botLostChat.test.ts": 1,
  "apps/desktop/src/lib/botPermission.test.ts": 1,
  "apps/desktop/src/lib/callEngine.test.ts": 6,
  "apps/desktop/src/lib/chatCarryOver.test.ts": 2,
  "apps/desktop/src/lib/chatHistory.test.ts": 7,
  "apps/desktop/src/lib/chatHistoryMigration.test.ts": 1,
  "apps/desktop/src/lib/chatHistoryRecovery.test.ts": 2,
  "apps/desktop/src/lib/chatRichStore.test.ts": 1,
  "apps/desktop/src/lib/chatStore.test.ts": 8,
  "apps/desktop/src/lib/diskPauses.test.ts": 1,
  "apps/desktop/src/lib/keptChats.test.ts": 1,
  "apps/desktop/src/lib/liveSession.test.ts": 1,
  "apps/desktop/src/lib/messageQueue.test.ts": 1,
  "apps/desktop/src/phone/bridge.test.ts": 3,
  "apps/desktop/src/routes/BrowserComputerSection.test.tsx": 1,
  "apps/desktop/src/routes/WorktreeDiskSection.test.tsx": 1,
  "apps/desktop/src/routes/artifacts/artifacts.test.tsx": 3,
  "apps/desktop/src/routes/artifacts/mockups.test.tsx": 2,
  "apps/desktop/src/routes/botDelete.test.tsx": 1,
  "apps/desktop/src/routes/botForm.test.tsx": 1,
  "apps/desktop/src/routes/dc/sessions.logic.test.ts": 6,
  "apps/desktop/src/routes/flow/flowCard.test.tsx": 2,
  "apps/desktop/src/routes/flow/flowScreen.test.tsx": 1,
  "apps/desktop/src/routes/flow/swarmScreen.test.tsx": 1,
  "apps/desktop/src/routes/installAgentFlow.test.tsx": 1,
  "apps/desktop/src/routes/remoteApple.test.tsx": 1,
  "apps/desktop/src/routes/sessions.handoff.test.tsx": 1,
  "apps/desktop/src/routes/sessions.keys.test.tsx": 1,
  "apps/desktop/src/routes/sessions.swarm.test.tsx": 1,
  "apps/desktop/src/routes/sessions.tree.test.tsx": 1,
  "apps/desktop/src/routes/settings.test.tsx": 1,
  "apps/desktop/src/routes/whatsNew.test.tsx": 1,
  "apps/desktop/src/state/bar.test.tsx": 1,
  "apps/desktop/src/state/live.test.tsx": 1,
  "apps/desktop/src/state/sleepingSessions.test.tsx": 1,
  "scripts/check-changed.test.mjs": 1,
};

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

export function countClockWaits(raw) {
  const src = stripComments(raw);
  let count = 0;

  // 1. `new Promise((r) => setTimeout(r, ms))` or `new Promise(setTimeout)`
  const promiseRe = /\bnew\s+Promise(?:\s*<[^>]*>)?\s*\(/g;
  let match;
  while ((match = promiseRe.exec(src))) {
    let depth = 1;
    let i = match.index + match[0].length;
    for (; i < src.length && depth > 0; i++) {
      const ch = src[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === '"' || ch === "'" || ch === "`") {
        const quote = ch;
        i++;
        while (i < src.length && src[i] !== quote) {
          if (src[i] === "\\") i++;
          i++;
        }
      }
    }
    const body = src.slice(match.index + match[0].length, i - 1);
    if (/\b(?:setTimeout|setInterval)\b/.test(body)) count++;
  }

  // 2. `import ... from "timers/promises"` / `"node:timers/promises"`
  const timersPromises = src.match(/from\s+["'](?:node:)?timers\/promises["']/g);
  if (timersPromises) count += timersPromises.length;

  // 3. `await sleep(...)` / `await delay(...)`
  const sleepCalls = src.match(/\bawait\s+(?:sleep|delay)\s*\(/g);
  if (sleepCalls) count += sleepCalls.length;

  return count;
}

const SKIP_DIRS = new Set(["node_modules", "src-tauri", "dist", "build", ".git", "android", "ios"]);

function collectTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTestFiles(full, out);
    else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("clock-wait detector catches timer waits and ignores non-wait timer injection", () => {
  assert.equal(countClockWaits("await new Promise((r) => setTimeout(r, 20));"), 1);
  assert.equal(countClockWaits("await new Promise(setTimeout);"), 1);
  assert.equal(countClockWaits('import { setTimeout as delay } from "node:timers/promises";'), 1);
  assert.equal(countClockWaits("await sleep(50); await delay(10);"), 2);
  assert.equal(countClockWaits("// await new Promise((r) => setTimeout(r, 20));"), 0);
  assert.equal(countClockWaits("const clock = { setTimer: (fn, ms) => setTimeout(fn, ms) };"), 0);
  assert.equal(countClockWaits("const bot = { wakes: sleep({ woken: 0 }) };"), 0);
});

test("no new test waits on the real clock and legacy allowlist only shrinks", () => {
  const files = ["apps", "packages", "scripts"]
    .flatMap((d) => collectTestFiles(path.join(ROOT, d)))
    .map((full) => path.relative(ROOT, full).replaceAll("\\", "/"))
    .filter((rel) => rel !== "scripts/test-waits.test.mjs")
    .sort();

  const violations = [];
  const stale = [];
  const seen = new Set(files);

  for (const rel of files) {
    const actual = countClockWaits(fs.readFileSync(path.join(ROOT, rel), "utf8"));
    const allowed = LEGACY_CLOCK_WAIT_ALLOWLIST[rel] ?? 0;
    if (actual > allowed) {
      violations.push(
        allowed === 0
          ? `${rel}: ${actual} clock wait(s) — wait on vi.waitFor/events or fake timers instead of setTimeout/sleep`
          : `${rel}: ${actual} clock wait(s) (legacy limit is ${allowed}) — do not add new clock waits`,
      );
    } else if (actual < allowed) {
      stale.push(
        actual === 0
          ? `${rel}: has 0 clock waits now — remove it from LEGACY_CLOCK_WAIT_ALLOWLIST in scripts/test-waits.test.mjs`
          : `${rel}: dropped from ${allowed} to ${actual} — lower its count in LEGACY_CLOCK_WAIT_ALLOWLIST`,
      );
    }
  }

  for (const rel of Object.keys(LEGACY_CLOCK_WAIT_ALLOWLIST)) {
    if (!seen.has(rel)) {
      stale.push(`${rel}: file no longer exists — remove it from LEGACY_CLOCK_WAIT_ALLOWLIST`);
    }
  }

  assert.deepEqual(violations, [], `New clock waits found in tests:\n${violations.join("\n")}`);
  assert.deepEqual(stale, [], `Shrink LEGACY_CLOCK_WAIT_ALLOWLIST:\n${stale.join("\n")}`);
});
