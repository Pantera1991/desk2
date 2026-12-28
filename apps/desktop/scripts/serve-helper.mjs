// Builds desk-serve (apps/serve), the session server that "Dodaj serwer" puts on another computer.
// build.rs embeds the files in Desk, so every Desk carries the server for every supported system.
//
//   node scripts/serve-helper.mjs             builds what is missing; fails without all four files
//   node scripts/serve-helper.mjs --optional  the same, but a failure only warns (local builds)
//   node scripts/serve-helper.mjs --check     builds nothing, only checks that the files are current
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const crate = path.resolve(desktop, "../serve");
const out = path.join(desktop, "src-tauri/binaries/serve");

/** File name (as `artifact_name` in serve.rs makes it from `uname -sm`) -> Rust target. */
export const SERVE_TARGETS = {
  "desk-serve-linux-x86_64": "x86_64-unknown-linux-musl",
  "desk-serve-linux-aarch64": "aarch64-unknown-linux-musl",
  "desk-serve-darwin-x86_64": "x86_64-apple-darwin",
  "desk-serve-darwin-aarch64": "aarch64-apple-darwin",
};

/** The same on every system: a checkout on Windows may have other line ends. */
export function serveStamp(dir = crate) {
  const files = ["Cargo.toml", "Cargo.lock", ...readdirSync(path.join(dir, "src")).sort().map((f) => `src/${f}`)];
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file}\0${readFileSync(path.join(dir, file), "utf8").replaceAll("\r\n", "\n")}\0`);
  return hash.digest("hex");
}

export function serveFilesCurrent(dir = out, stamp = serveStamp()) {
  const saved = path.join(dir, "stamp");
  return existsSync(saved) && readFileSync(saved, "utf8").trim() === stamp
    && Object.keys(SERVE_TARGETS).every((name) => existsSync(path.join(dir, name)));
}

/** The macOS servers on Linux need the libraries of macOS to link with: zig brings them (cargo-zigbuild). */
export function buildCommand(target, platform = process.platform) {
  return platform !== "darwin" && target.endsWith("-apple-darwin") ? "zigbuild" : "build";
}

/** Linux: static musl binaries, linked by the linker that comes with Rust, so no C tools are needed. */
export function targetEnv(target) {
  return target.endsWith("-musl") ? { [`CARGO_TARGET_${target.toUpperCase().replaceAll("-", "_")}_LINKER`]: "rust-lld" } : {};
}

function run(program, args, env = {}) {
  const result = spawnSync(program, args, { cwd: crate, stdio: "inherit", env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} ${args.join(" ")} failed (${result.status})`);
}

function build() {
  if (process.platform === "win32") throw new Error("Build the servers on a Mac or on Linux (in release.yml the job `serve` does it).");
  const targetDir = path.join(crate, "target");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  run("rustup", ["target", "add", ...Object.values(SERVE_TARGETS)]);
  for (const [name, target] of Object.entries(SERVE_TARGETS)) {
    run("cargo", [buildCommand(target), "--release", "--locked", "--target", target, "--target-dir", targetDir], targetEnv(target));
    copyFileSync(path.join(targetDir, target, "release/desk-serve"), path.join(out, name));
    chmodSync(path.join(out, name), 0o755);
  }
  // Last: a build that stopped half way is not taken for a complete one.
  writeFileSync(path.join(out, "stamp"), `${serveStamp()}\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (serveFilesCurrent()) {
    console.log("desk-serve: files are current.");
  } else if (process.argv.includes("--check")) {
    throw new Error("desk-serve files are missing or old in apps/desktop/src-tauri/binaries/serve. Build them on a Mac, or on Linux with cargo-zigbuild: node apps/desktop/scripts/serve-helper.mjs");
  } else {
    try {
      build();
    } catch (error) {
      if (!process.argv.includes("--optional")) throw error;
      console.warn(`desk-serve: not built, so this Desk cannot add servers. ${error.message}`);
    }
  }
}
