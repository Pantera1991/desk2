// Build the standalone GPL-3.0 desk-stt-helper sidecar from pinned source.
// Supports macOS, Windows, and Linux (x86_64 and arm64), including --target cross-builds.
// No model weights, credentials, or microphone access here.
// Always builds without `-C target-cpu=native` so tinyasr's runtime CPU dispatch
// works on older non-AVX2 CPUs without SIGILL.
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, copyFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export const TINYASR_PIN = "39021c5372df3d311c9968583c60331e03ab097b";
const FALLBACK_LICENSE_NOTICE = `desk-stt-helper
Licensed under the GNU General Public License v3.0 or later (GPL-3.0-or-later).

This program links tinyasr (commit ${TINYASR_PIN}):
  https://github.com/dkaraush/tinyasr
  License: GNU General Public License v3.0 or later (GPL-3.0-or-later)

Model weights (downloaded separately on demand, not embedded in this binary):
  - pl-cs-sk.tzf / en-es-it-pt.tzf (tinyasr): GPL-3.0-or-later; trained primarily on YODAS v3 (CC BY 3.0)
  - silero_vad.onnx (Silero VAD): MIT License (https://github.com/snakers4/silero-vad)

Full GNU GPL v3.0 license text: https://www.gnu.org/licenses/gpl-3.0.en.html
`;
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "../..");
const scratch = path.join(root, ".voice-work/stt-upstream");

export const SUPPORTED_TRIPLES = new Set([
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
]);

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

export function sttHelperBinaryNameForTriple(triple) {
  if (!triple) return null;
  const ext = triple.includes("windows") ? ".exe" : "";
  return `desk-stt-helper-${triple}${ext}`;
}

export function sttHelperBinaryName(platform = process.platform, arch = process.arch) {
  return sttHelperBinaryNameForTriple(resolveTargetTriple(platform, arch));
}

export function sttHelperPresentForTriple(tauriDir = path.join(desktop, "src-tauri"), triple) {
  const name = sttHelperBinaryNameForTriple(triple);
  if (!name) return false;
  return (
    existsSync(path.join(tauriDir, "binaries", name)) &&
    existsSync(path.join(tauriDir, "binaries", "stt-third-party.txt"))
  );
}

export function sttHelperPresent(tauriDir = path.join(desktop, "src-tauri"), platform = process.platform, arch = process.arch) {
  return sttHelperPresentForTriple(tauriDir, resolveTargetTriple(platform, arch));
}

/** Removes `-C target-cpu=native` so distributable binaries stay portable on CPUs without AVX2. */
export function stripNativeCpuFlags(rustflags = "") {
  return rustflags
    .replace(/(?:^|\s)-C\s+target-cpu=native(?=\s|$)/g, " ")
    .replace(/(?:^|\s)-Ctarget-cpu=native(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// On Windows "tar" can be the one of Git, which takes the "D:" of a path for the name of a computer.
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

function run(program, args, cwd = root, env = process.env) {
  const out = spawnSync(program, args, { stdio: "inherit", cwd, env });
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

export async function canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp, canExecute = true }) {
  const savedStamp = await readFile(stampPath, "utf8").catch(() => null);
  if (!savedStamp || savedStamp.trim() !== expectedStamp) return false;
  const notices = await readFile(licensePath, "utf8").catch(() => null);
  if (!notices || !notices.includes("GPL-3.0-or-later")) return false;
  if (!existsSync(destination)) return false;
  if (process.platform !== "win32") {
    await chmod(destination, 0o755).catch(() => {});
  }
  if (!canExecute) return true;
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
  run(TAR, ["-xzf", archive, "-C", extractDir, "--strip-components=1"]);
  return extractDir;
}

function parseTargetArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--target" && argv[i + 1]) return argv[i + 1].trim();
    if (argv[i].startsWith("--target=")) return argv[i].slice("--target=".length).trim();
  }
  return process.env.DESK_STT_TARGET?.trim() || null;
}

async function main() {
  const requireHelper = process.argv.includes("--require");
  const optional = !requireHelper && process.argv.includes("--optional");
  const force = process.argv.includes("--force");
  const hostTriple = resolveTargetTriple();
  const triple = parseTargetArg(process.argv.slice(2)) ?? hostTriple;
  if (!triple || !SUPPORTED_TRIPLES.has(triple)) {
    if (requireHelper) {
      throw new Error(`TinyASR sidecar is required for release builds, but target ${triple ?? `${process.platform}/${process.arch}`} is unsupported.`);
    }
    console.log(`TinyASR sidecar: unsupported target ${triple ?? `${process.platform}/${process.arch}`}; skipping.`);
    return;
  }

  const isCross = Boolean(hostTriple && triple !== hostTriple);
  const targetIsWindows = triple.includes("windows");
  const ext = targetIsWindows ? ".exe" : "";
  const destination = path.join(desktop, "src-tauri/binaries", sttHelperBinaryNameForTriple(triple));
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
  if (!force && (await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp, canExecute: !isCross }))) {
    console.log(`Reusing cached ${destination} (${expectedStamp.slice(0, 12)}); models are not bundled.`);
    return;
  }

  const jobs = String(Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : os.cpus().length)));
  const cargoArgs = ["build", "--release", "-j", jobs, "--manifest-path", path.join(srcDir, "Cargo.toml")];
  if (isCross) {
    cargoArgs.push("--target", triple);
  }
  const localTinyAsr = process.env.DESK_TINYASR_DIR?.trim();
  if (localTinyAsr) {
    cargoArgs.push(
      "--config",
      `patch."https://github.com/dkaraush/tinyasr.git".tinyasr.path="${path.resolve(localTinyAsr).replace(/\\/g, "/")}"`,
    );
  }
  const buildEnv = { ...process.env };
  if (buildEnv.RUSTFLAGS) {
    buildEnv.RUSTFLAGS = stripNativeCpuFlags(buildEnv.RUSTFLAGS);
  }
  if (process.platform !== "win32") {
    run("nice", ["-n", "10", "cargo", ...cargoArgs], srcDir, buildEnv);
  } else {
    run("cargo", cargoArgs, srcDir, buildEnv);
  }

  const built = isCross
    ? path.join(srcDir, "target", triple, "release", `desk-stt-helper${ext}`)
    : path.join(srcDir, "target/release", `desk-stt-helper${ext}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(built, destination);
  if (!targetIsWindows && process.platform !== "win32") {
    await chmod(destination, 0o755);
  }
  if (!isCross) {
    run(destination, ["--version"]);
    const notices = spawnSync(destination, ["--license"], { encoding: "utf8" });
    if (notices.status !== 0 || !notices.stdout.includes("GPL-3.0-or-later")) {
      throw new Error("STT helper license notices missing");
    }
    await writeFile(licensePath, notices.stdout);
  } else {
    await writeFile(licensePath, FALLBACK_LICENSE_NOTICE);
  }
  await mkdir(path.dirname(stampPath), { recursive: true });
  await writeFile(stampPath, `${expectedStamp}\n`);
  console.log(`Built ${destination}; models are not bundled.`);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  await main();
}
