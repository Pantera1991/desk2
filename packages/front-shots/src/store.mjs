// Builds the photographed page of any commit and keeps it, with its pictures, outside the repository.
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = import.meta.dirname;
const KEEP = 12;
/** The files of the engine that decide what a picture looks like. */
const EYES = ["stage.mjs", "shoot.mjs", "browser.mjs", "still.js", "still.css", "pointer.js"];

const short = (text) => crypto.createHash("sha1").update(text).digest("hex").slice(0, 10);

/** Leaves the newest pages and lists of pictures, and only the pictures that these lists name. */
export function tidy(base) {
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

/** What is kept of `project`, whose files are in `root`. */
export function store(project, scenes, root) {
  const { source, cache } = project;
  const base = process.env[cache.env]
    ?? path.join(process.platform === "darwin" ? path.join(os.homedir(), "Library/Caches") : process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), cache.name);
  fs.mkdirSync(base, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();

  /** A mark of files: with other ones what was kept is of no use. */
  const mark = (dir, names) => {
    const out = [];
    const walk = (name) => {
      const file = path.join(dir, name);
      if (!fs.statSync(file).isDirectory()) out.push(`${name}\0${fs.readFileSync(file, "utf8")}`);
      else for (const entry of fs.readdirSync(file).sort()) walk(`${name}/${entry}`);
    };
    names.forEach(walk);
    return out.join("\0");
  };

  /** `name`: a commit, a branch or a tag; `.`: the files as they are now, committed or not. */
  function find(name) {
    const here = name === ".";
    const sha = git("rev-parse", "--verify", "--end-of-options", `${here ? "HEAD" : name}^{commit}`);
    let changed = "";
    if (here) {
      const fresh = git("ls-files", "--others", "--exclude-standard", "--", ...source.parts).split("\n").filter(Boolean);
      const text = git("diff", "HEAD", "--binary", "--", ...source.parts) + fresh.map((f) => f + fs.readFileSync(path.join(root, f), "base64")).join("\0");
      if (text) changed = short(text);
    }
    const code = sha.slice(0, 12) + (changed && `+${changed}`);
    const built = short((source.lay ? mark(path.join(root, source.lay), source.with) : "") + JSON.stringify(source));
    const seen = short(built + mark(HERE, EYES) + JSON.stringify([project, scenes]));
    return { name: here ? (changed ? "pliki robocze" : "HEAD") : name, sha, changed, code, page: `${code}-${built}`, key: `${code}-${seen}`, title: git("log", "-1", "--format=%s", sha) };
  }

  const command = ([name, ...args], cwd, env) => run(name === "node" ? process.execPath : name, args, { cwd, env: { ...process.env, ...env }, maxBuffer: 1 << 26 });
  const make = (dir, out) => command(source.build, path.join(dir, source.in), { [source.out]: out });

  /** The folder with the built page of `commit`; builds it when it is not there yet. */
  async function build(commit, say = () => {}) {
    const page = path.join(base, "pages", commit.page);
    if (fs.existsSync(path.join(page, project.entry))) return page;
    const making = `${page}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(page), { recursive: true });
    if (commit.changed || commit.sha === git("rev-parse", "HEAD") && !git("status", "--porcelain", "--", ...source.parts)) {
      say(`Buduję stronę: ${commit.name}`);
      await make(root, making);
    } else {
      say(`Buduję stronę: ${commit.name} (osobna kopia tego commita)`);
      const copy = path.join(base, "src", `${commit.code}.${process.pid}`);
      fs.mkdirSync(copy, { recursive: true });
      try {
        const tar = path.join(copy, "commit.tar");
        git("archive", "--format=tar", "-o", tar, commit.sha);
        await run("tar", ["-xf", tar, "-C", copy]);
        if (source.lay) {
          fs.rmSync(path.join(copy, source.lay), { recursive: true, force: true });
          fs.cpSync(path.join(root, source.lay), path.join(copy, source.lay), { recursive: true });
        }
        if (source.install) await command(source.install, copy, { CI: "1" });
        await make(copy, making);
      } finally {
        fs.rmSync(copy, { recursive: true, force: true });
      }
    }
    fs.renameSync(making, page);
    return page;
  }

  return { base, images: path.join(base, "images"), find, build, tidy: () => tidy(base) };
}
