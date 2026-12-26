// Builds the photographed page of any commit and keeps it, with its pictures, outside the repository.
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
export const SCREENS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.dirname(SCREENS);
const ROOT = path.resolve(APP, "../..");
/** What the page is built from. Anything else in the repository cannot change how it looks. */
const SOURCES = ["apps/desktop", "packages", "package.json", "pnpm-lock.yaml", ":!apps/desktop/src-tauri", ":!apps/desktop/screens"];
const KEEP = 12;

export function cacheDir() {
  const base = process.env.DESK_SCREENS_DIR
    ?? path.join(process.platform === "darwin" ? path.join(os.homedir(), "Library/Caches") : process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "desk-screens");
  fs.mkdirSync(base, { recursive: true });
  return base;
}

const git = (...args) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const short = (text) => crypto.createHash("sha1").update(text).digest("hex").slice(0, 10);

/** A mark of the files of this folder that `wanted` names: with other ones what was kept is of no use. */
function harness(wanted) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (wanted.test(path.relative(SCREENS, file).split(path.sep).join("/"))) files.push(file);
    }
  };
  walk(SCREENS);
  return short(files.map((f) => `${path.relative(SCREENS, f)}\0${fs.readFileSync(f, "utf8")}`).join("\0"));
}

/** `name`: a commit, a branch or a tag; `.`: the files as they are now, committed or not. */
export function find(name) {
  const here = name === ".";
  const sha = git("rev-parse", "--verify", "--end-of-options", `${here ? "HEAD" : name}^{commit}`);
  let changed = "";
  if (here) {
    const fresh = git("ls-files", "--others", "--exclude-standard", "--", ...SOURCES).split("\n").filter(Boolean);
    const text = git("diff", "HEAD", "--binary", "--", ...SOURCES) + fresh.map((f) => f + fs.readFileSync(path.join(ROOT, f), "base64")).join("\0");
    if (text) changed = short(text);
  }
  const code = sha.slice(0, 12) + (changed && `+${changed}`);
  return { name: here ? (changed ? "pliki robocze" : "HEAD") : name, sha, changed, code, page: `${code}-${harness(/^(page\/(?!still\.js)|vite\.config\.mjs$)/)}`, key: `${code}-${harness(/^(page\/|scenes\/|vite\.config\.mjs$|lib\/shoot\.mjs$)/)}`, title: git("log", "-1", "--format=%s", sha) };
}

const vite = (app, out) => run(process.execPath, [path.join(app, "node_modules/vite/bin/vite.js"), "build", "--config", "screens/vite.config.mjs"], { cwd: app, env: { ...process.env, SCREENS_OUT: out }, maxBuffer: 1 << 26 });

/** The folder with the built page of `commit`; builds it when it is not there yet. */
export async function build(commit, say = () => {}) {
  const base = cacheDir();
  const page = path.join(base, "pages", commit.page);
  if (fs.existsSync(path.join(page, "screens/page/index.html"))) return page;
  const making = `${page}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(page), { recursive: true });
  if (commit.changed || commit.sha === git("rev-parse", "HEAD") && !git("status", "--porcelain", "--", ...SOURCES)) {
    say(`Buduję stronę: ${commit.name}`);
    await vite(APP, making);
  } else {
    say(`Buduję stronę: ${commit.name} (osobna kopia tego commita)`);
    const copy = path.join(base, "src", `${commit.code}.${process.pid}`);
    fs.mkdirSync(copy, { recursive: true });
    try {
      const tar = path.join(copy, "commit.tar");
      git("archive", "--format=tar", "-o", tar, commit.sha);
      await run("tar", ["-xf", tar, "-C", copy]);
      const app = path.join(copy, "apps/desktop");
      // The scenes of today go over every commit, so both sides are asked for the same things.
      fs.rmSync(path.join(app, "screens"), { recursive: true, force: true });
      fs.cpSync(SCREENS, path.join(app, "screens"), { recursive: true });
      await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline", "--filter", "@desk2/desktop..."], { cwd: copy, env: { ...process.env, CI: "1" }, maxBuffer: 1 << 26 });
      await vite(app, making);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }
  fs.renameSync(making, page);
  return page;
}

/** Leaves the newest pages and lists of pictures, and only the pictures that these lists name. */
export function tidy(base = cacheDir()) {
  const old = (dir, more = () => true) => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(more).map((f) => path.join(dir, f)).map((f) => [f, fs.statSync(f).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(KEEP).map(([f]) => f);
  };
  for (const f of old(path.join(base, "pages"), (f) => !f.endsWith(".tmp"))) fs.rmSync(f, { recursive: true, force: true });
  for (const f of old(path.join(base, "shots"))) fs.rmSync(f);
  const shots = path.join(base, "shots");
  const images = path.join(base, "images");
  if (!fs.existsSync(shots) || !fs.existsSync(images)) return;
  const used = new Set(fs.readdirSync(shots).flatMap((f) => Object.values(JSON.parse(fs.readFileSync(path.join(shots, f), "utf8")).states).flatMap((s) => Object.values(s.pictures))));
  // A picture younger than an hour may belong to a run that is still going.
  for (const f of fs.readdirSync(images)) if (!used.has(f.slice(0, -4)) && Date.now() - fs.statSync(path.join(images, f)).mtimeMs > 3600_000) fs.rmSync(path.join(images, f));
}
