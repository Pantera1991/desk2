// Build the optional standalone GPL-3.0 desk-stt-helper sidecar from pinned source.
// No model weights, credentials, or microphone access here.
// When run with --optional and no helper source is configured, exits 0 so Desk
// still builds and runs cleanly using Whisper/Parakeet.
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, copyFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export const TINYASR_PIN = "39021c5372df3d311c9968583c60331e03ab097b";
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "../..");
const scratch = path.join(root, ".voice-work/stt-upstream");

export function resolveTargetTriple(platform = process.platform, arch = process.arch) {
  if (platform === "darwin") {
    return arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (platform === "win32") {
    return arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  if (platform === "linux") {
    return arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  return null;
}

export function sttHelperBinaryName(platform = process.platform, arch = process.arch) {
  const triple = resolveTargetTriple(platform, arch);
  if (!triple) return null;
  const ext = platform === "win32" ? ".exe" : "";
  return `desk-stt-helper-${triple}${ext}`;
}

export function sttHelperPresent(tauriDir = path.join(desktop, "src-tauri"), platform = process.platform, arch = process.arch) {
  const name = sttHelperBinaryName(platform, arch);
  if (!name) return false;
  return (
    existsSync(path.join(tauriDir, "binaries", name)) &&
    existsSync(path.join(tauriDir, "binaries", "stt-third-party.txt"))
  );
}

function run(program, args, cwd = root) {
  const out = spawnSync(program, args, { stdio: "inherit", cwd });
  if (out.error) throw out.error;
  if (out.status !== 0) throw new Error(`${program} failed (${out.status})`);
}

async function collectFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "target") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export async function computeHelperStamp(
  scriptPath = fileURLToPath(import.meta.url),
  srcDir,
) {
  const hash = createHash("sha256");
  hash.update(`tinyasr:${TINYASR_PIN}\n`);
  hash.update(await readFile(scriptPath));
  hash.update("\0");
  if (srcDir) {
    const files = await collectFiles(srcDir);
    for (const file of files) {
      hash.update(path.relative(srcDir, file).replace(/\\/g, "/"));
      hash.update("\0");
      hash.update(await readFile(file));
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

export async function canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp }) {
  const savedStamp = await readFile(stampPath, "utf8").catch(() => null);
  if (!savedStamp || savedStamp.trim() !== expectedStamp) return false;
  const notices = await readFile(licensePath, "utf8").catch(() => null);
  if (!notices || !notices.includes("GPL-3.0-or-later")) return false;
  if (process.platform !== "win32") {
    await chmod(destination, 0o755).catch(() => {});
  }
  const probe = spawnSync(destination, ["--version"], { encoding: "utf8", timeout: 5000 });
  return (
    probe.status === 0 &&
    typeof probe.stdout === "string" &&
    probe.stdout.includes("desk-stt-helper") &&
    probe.stdout.includes("39021c5")
  );
}

async function prepareHelperSource() {
  const localDir = process.env.DESK_STT_HELPER_DIR?.trim();
  if (localDir) {
    const resolved = path.resolve(localDir);
    if (!existsSync(path.join(resolved, "Cargo.toml"))) {
      throw new Error(`DESK_STT_HELPER_DIR has no Cargo.toml: ${resolved}`);
    }
    return resolved;
  }

  const url = process.env.DESK_STT_HELPER_URL?.trim();
  const sha256 = process.env.DESK_STT_HELPER_SHA256?.trim().toLowerCase();
  if (!url) return null;
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("DESK_STT_HELPER_URL requires a 64-hex DESK_STT_HELPER_SHA256 digest");
  }

  await mkdir(scratch, { recursive: true });
  const archive = path.join(scratch, `desk-stt-helper-${sha256.slice(0, 12)}.tar.gz`);
  const extractDir = path.join(scratch, `src-${sha256.slice(0, 12)}`);
  let bytes = await readFile(archive).catch(() => null);
  if (!bytes) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`STT helper source HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error("STT helper source SHA-256 mismatch");
  }
  await writeFile(archive, bytes);
  await mkdir(extractDir, { recursive: true });
  run("tar", ["-xzf", archive, "-C", extractDir, "--strip-components=1"]);
  return extractDir;
}

async function main() {
  const requireHelper = process.argv.includes("--require");
  const optional = !requireHelper && process.argv.includes("--optional");
  const force = process.argv.includes("--force");
  const triple = resolveTargetTriple();
  if (!triple) {
    if (requireHelper) {
      throw new Error(`TinyASR sidecar is required for release builds, but ${process.platform}/${process.arch} is unsupported.`);
    }
    console.log(`TinyASR sidecar: unsupported platform ${process.platform}/${process.arch}; skipping.`);
    return;
  }

  const ext = process.platform === "win32" ? ".exe" : "";
  const destination = path.join(desktop, "src-tauri/binaries", `desk-stt-helper-${triple}${ext}`);
  const licensePath = path.join(path.dirname(destination), "stt-third-party.txt");
  const stampPath = path.join(root, ".voice-work", `stt-helper-${triple}.stamp`);

  const srcDir = await prepareHelperSource();
  if (!srcDir) {
    if (existsSync(destination) && existsSync(licensePath)) {
      console.log(`Reusing prebuilt ${destination}; models are not bundled.`);
      return;
    }
    if (optional) {
      console.log("TinyASR sidecar: DESK_STT_HELPER_DIR/URL not set; building Desk without desk-stt-helper.");
      return;
    }
    throw new Error("Set DESK_STT_HELPER_DIR or DESK_STT_HELPER_URL + DESK_STT_HELPER_SHA256 to build desk-stt-helper.");
  }

  const expectedStamp = await computeHelperStamp(fileURLToPath(import.meta.url), srcDir);
  if (!force && (await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp }))) {
    console.log(`Reusing cached ${destination} (${expectedStamp.slice(0, 12)}); models are not bundled.`);
    return;
  }

  const jobs = String(Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : os.cpus().length)));
  const cargoArgs = ["build", "--release", "-j", jobs, "--manifest-path", path.join(srcDir, "Cargo.toml")];
  const localTinyAsr = process.env.DESK_TINYASR_DIR?.trim();
  if (localTinyAsr) {
    cargoArgs.push(
      "--config",
      `patch."https://github.com/dkaraush/tinyasr.git".tinyasr.path="${path.resolve(localTinyAsr).replace(/\\/g, "/")}"`,
    );
  }
  if (process.platform !== "win32") {
    run("nice", ["-n", "10", "cargo", ...cargoArgs], srcDir);
  } else {
    run("cargo", cargoArgs, srcDir);
  }

  const built = path.join(srcDir, "target/release", `desk-stt-helper${ext}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(built, destination);
  if (process.platform !== "win32") {
    await chmod(destination, 0o755);
  }
  run(destination, ["--version"]);
  const notices = spawnSync(destination, ["--license"], { encoding: "utf8" });
  if (notices.status !== 0 || !notices.stdout.includes("GPL-3.0-or-later")) {
    throw new Error("STT helper license notices missing");
  }
  await writeFile(licensePath, notices.stdout);
  await mkdir(path.dirname(stampPath), { recursive: true });
  await writeFile(stampPath, `${expectedStamp}\n`);
  console.log(`Built ${destination}; models are not bundled.`);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  await main();
}
