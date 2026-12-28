// Build a standalone, statically linked ZONOS3-Mini sidecar from pinned, verified sources.
// Supports macOS (arm64/x86_64, Metal), Windows (x86_64/arm64, CPU), and Linux (x86_64/arm64, CPU).
// No weights, credentials, application installation or microphone access here.
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, copyFile, chmod, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export const ZONOS3_PIN = "9d9dfaae33f8b8303f22966e7b047fb976f261b2";
export const ZONOS3_SHA256 = "160a00f9389cceeac1d4e0d94fd63e5d53476233df73123907eb8f6d21a3da4e";
export const GGML_PIN = "a05c9922613c6a2230dbb1d0de679519ecafb4f0";
export const GGML_SHA256 = "c36f8ae9c99cf933839aff890db7af1ae73baf8d2b34d6cfb7b4c4b030b1be9e";
export const TEXTNORM_PIN = "bc3157c0e213bed7ee608c36c4e102f76994383b";
export const TEXTNORM_SHA256 = "eb48e6f54cbaa98c30b38ed38f1c86e787a2dde3e86a12e6dec7f70748fcae12";

// Short-text LACI threshold adjustment so 2-3 word Polish commands like "Sprawdzam logi."
// (15 tokens vs ~35 Polish filler tokens) trigger clean LACI cutting without repetition.
export const SHORT_TEXT_MAX_WORDS = 3;
export const SHORT_TEXT_MAX_RATIO = [3, 5];

export const SUPPORTED_TRIPLES = new Set([
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
]);

const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "../..");
const helperSrc = path.join(desktop, "src-tauri/zonos3-helper");
const scratch = path.join(root, ".voice-work/zonos3-upstream");
const buildDir = path.join(root, ".voice-work/zonos3-helper-build");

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

export function zonos3HelperBinaryNameForTriple(triple) {
  if (!triple) return null;
  const ext = triple.includes("windows") ? ".exe" : "";
  return `zonos3-tts-helper-${triple}${ext}`;
}

export function zonos3HelperPresentForTriple(tauriDir = path.join(desktop, "src-tauri"), triple) {
  const name = zonos3HelperBinaryNameForTriple(triple);
  if (!name) return false;
  return (
    existsSync(path.join(tauriDir, "binaries", name)) &&
    existsSync(path.join(tauriDir, "binaries", "zonos3-third-party.txt"))
  );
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
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export async function computeHelperStamp(scriptPath = fileURLToPath(import.meta.url), srcDir = helperSrc) {
  const hash = createHash("sha256");
  hash.update(
    `zonos3:${ZONOS3_PIN}:${ZONOS3_SHA256}\nggml:${GGML_PIN}:${GGML_SHA256}\ntextnorm:${TEXTNORM_PIN}:${TEXTNORM_SHA256}\nshort:${SHORT_TEXT_MAX_WORDS}:${SHORT_TEXT_MAX_RATIO.join("/")}\n`,
  );
  const files = [scriptPath, ...(await collectFiles(srcDir))];
  for (const file of files) {
    hash.update(path.relative(root, file).replace(/\\/g, "/"));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp, canExecute = true }) {
  const savedStamp = await readFile(stampPath, "utf8").catch(() => null);
  if (!savedStamp || savedStamp.trim() !== expectedStamp) return false;
  const notices = await readFile(licensePath, "utf8").catch(() => null);
  if (!notices || !notices.includes("MIT License") || !notices.includes("Apache License 2.0")) return false;
  if (!existsSync(destination)) return false;
  if (process.platform !== "win32") {
    await chmod(destination, 0o755).catch(() => {});
  }
  if (!canExecute) return true;
  const probe = spawnSync(destination, ["--version"], { encoding: "utf8", timeout: 5000 });
  return probe.status === 0 && typeof probe.stdout === "string" && probe.stdout.includes("desk-zonos3-helper");
}

async function fetchVerifiedArchive(name, url, expectedSha256) {
  await mkdir(scratch, { recursive: true });
  const archive = path.join(scratch, `${name}-${expectedSha256.slice(0, 12)}.tar.gz`);
  let bytes = await readFile(archive).catch(() => null);
  if (!bytes) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`${name} source HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expectedSha256) {
    throw new Error(`${name} source SHA-256 mismatch (expected ${expectedSha256}, got ${actual})`);
  }
  await writeFile(archive, bytes);
  return archive;
}

export async function patchShortTextRegistry(sourceRoot) {
  const registryPath = path.join(sourceRoot, "model/src/zonos3/registries/short_text.json");
  const raw = await readFile(registryPath, "utf8");
  const parsed = JSON.parse(raw);
  parsed.max_words = SHORT_TEXT_MAX_WORDS;
  parsed.max_ratio = SHORT_TEXT_MAX_RATIO;
  await writeFile(registryPath, `${JSON.stringify(parsed, null, 1)}\n`);
}

async function prepareSourceTree() {
  const sourceRoot = path.join(scratch, `ZONOS3-Mini-${ZONOS3_PIN}`);
  const ggmlDir = path.join(sourceRoot, "servers/ggml/ggml");
  const textnormDir = path.join(sourceRoot, "third_party/zyphra-textnorm");
  const marker = path.join(sourceRoot, ".desk-prepared-v1");

  if (!existsSync(marker)) {
    await rm(sourceRoot, { recursive: true, force: true });
    const [zonosArchive, ggmlArchive, textnormArchive] = await Promise.all([
      fetchVerifiedArchive("zonos3", `https://codeload.github.com/Zyphra/ZONOS3-Mini/tar.gz/${ZONOS3_PIN}`, ZONOS3_SHA256),
      fetchVerifiedArchive("ggml", `https://codeload.github.com/ggml-org/ggml/tar.gz/${GGML_PIN}`, GGML_SHA256),
      fetchVerifiedArchive("textnorm", `https://codeload.github.com/Zyphra/zyphra-textnorm/tar.gz/${TEXTNORM_PIN}`, TEXTNORM_SHA256),
    ]);

    run(TAR, ["-xzf", zonosArchive, "-C", scratch]);
    await rm(ggmlDir, { recursive: true, force: true });
    await mkdir(ggmlDir, { recursive: true });
    run(TAR, ["-xzf", ggmlArchive, "-C", ggmlDir, "--strip-components=1"]);
    // Keep git apply scoped inside ggmlDir instead of walking up to the Desk repo.
    run("git", ["init", "-q"], ggmlDir);

    await rm(textnormDir, { recursive: true, force: true });
    await mkdir(textnormDir, { recursive: true });
    run(TAR, ["-xzf", textnormArchive, "-C", textnormDir, "--strip-components=1"]);

    await patchShortTextRegistry(sourceRoot);
    await writeFile(marker, `${ZONOS3_PIN}\n`);
  }
  return sourceRoot;
}

function parseJobsArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] === "-j" || argv[i] === "--jobs") && argv[i + 1]) {
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(n) && n >= 1) return String(n);
    }
    if (argv[i].startsWith("--jobs=")) {
      const n = Number.parseInt(argv[i].slice("--jobs=".length), 10);
      if (Number.isInteger(n) && n >= 1) return String(n);
    }
  }
  const envJobs = Number.parseInt(process.env.DESK_ZONOS3_JOBS ?? "", 10);
  if (Number.isInteger(envJobs) && envJobs >= 1) return String(envJobs);
  return String(Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : os.cpus().length)));
}

function parseTargetArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--target" && argv[i + 1]) return argv[i + 1].trim();
    if (argv[i].startsWith("--target=")) return argv[i].slice("--target=".length).trim();
  }
  return process.env.DESK_ZONOS3_TARGET?.trim() || null;
}

function findBuiltBinary(buildRoot, targetIsWindows) {
  const name = targetIsWindows ? "zonos3-tts-helper.exe" : "zonos3-tts-helper";
  const candidates = [
    path.join(buildRoot, "Release", name),
    path.join(buildRoot, name),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function main() {
  const argv = process.argv.slice(2);
  const optional = argv.includes("--optional");
  const force = argv.includes("--force");
  const hostTriple = resolveTargetTriple();
  const triple = parseTargetArg(argv) ?? hostTriple;

  if (!triple || !SUPPORTED_TRIPLES.has(triple)) {
    if (optional) {
      console.log(`ZONOS3 sidecar: unsupported target ${triple ?? `${process.platform}/${process.arch}`}; skipping.`);
      return;
    }
    throw new Error(`Unsupported target triple for zonos3-tts-helper: ${triple ?? `${process.platform}/${process.arch}`}`);
  }

  const isCross = Boolean(hostTriple && triple !== hostTriple);
  const targetIsWindows = triple.includes("windows");
  const destination = path.join(desktop, "src-tauri/binaries", zonos3HelperBinaryNameForTriple(triple));
  const licensePath = path.join(path.dirname(destination), "zonos3-third-party.txt");
  const stampPath = path.join(root, ".voice-work", `zonos3-helper-${triple}.stamp`);
  const expectedStamp = await computeHelperStamp();

  if (!force && (await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp, canExecute: !isCross }))) {
    console.log(`Reusing cached ${destination} (${expectedStamp.slice(0, 12)}); models are not bundled.`);
    return;
  }

  if (optional) {
    const hasCmake = spawnSync("cmake", ["--version"], { stdio: "ignore" }).status === 0;
    const hasCargo = spawnSync("cargo", ["--version"], { stdio: "ignore" }).status === 0;
    if (!hasCmake || !hasCargo) {
      console.log("ZONOS3 sidecar: cmake or cargo missing; skipping optional build.");
      return;
    }
  }

  const sourceRoot = await prepareSourceTree();
  const jobs = parseJobsArg(argv);

  const cmakeArgs = [
    "-S", helperSrc,
    "-B", buildDir,
    `-DZONOS3_SOURCE=${sourceRoot}`,
    "-DCMAKE_BUILD_TYPE=Release",
  ];
  if (triple === "x86_64-apple-darwin") {
    cmakeArgs.push("-DCMAKE_OSX_ARCHITECTURES=x86_64");
  } else if (triple === "aarch64-apple-darwin") {
    cmakeArgs.push("-DCMAKE_OSX_ARCHITECTURES=arm64");
  }

  run("cmake", cmakeArgs);
  const buildArgs = ["--build", buildDir, "--config", "Release", "--target", "zonos3-tts-helper", "-j", jobs];
  if (process.platform !== "win32") {
    run("nice", ["-n", "10", "cmake", ...buildArgs]);
  } else {
    run("cmake", buildArgs);
  }

  const built = findBuiltBinary(buildDir, targetIsWindows);
  if (!built) {
    throw new Error(`Built zonos3-tts-helper binary not found in ${buildDir}`);
  }

  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(built, destination);
  if (!targetIsWindows && process.platform !== "win32") {
    await chmod(destination, 0o755);
  }

  if (!isCross) {
    run(destination, ["--version"]);
    const notices = spawnSync(destination, ["--license"], { encoding: "utf8", timeout: 5000 });
    if (notices.status !== 0 || !notices.stdout.includes("MIT License") || !notices.stdout.includes("Apache License 2.0")) {
      throw new Error("ZONOS3 helper license notices missing");
    }
    await writeFile(licensePath, notices.stdout);
  } else {
    const generatedNotice = path.join(buildDir, "zonos3-notices.txt");
    await copyFile(generatedNotice, licensePath);
  }

  await mkdir(path.dirname(stampPath), { recursive: true });
  await writeFile(stampPath, `${expectedStamp}\n`);
  console.log(`Built ${destination}; models are not bundled.`);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  await main();
}
