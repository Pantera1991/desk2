import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import {
  ZONOS3_PIN,
  ZONOS3_SHA256,
  GGML_PIN,
  GGML_SHA256,
  TEXTNORM_PIN,
  TEXTNORM_SHA256,
  SHORT_TEXT_MAX_WORDS,
  SHORT_TEXT_MAX_RATIO,
  computeHelperStamp,
  canReuseCachedHelper,
  patchShortTextRegistry,
  zonos3HelperBinaryNameForTriple,
} from "./zonos3-helper.mjs";

const root = new URL("../", import.meta.url);

test("zonos3 helper pins upstream revisions with SHA-256 digests and bundles resources without model weights", () => {
  for (const pin of [ZONOS3_PIN, GGML_PIN, TEXTNORM_PIN]) {
    assert.match(pin, /^[0-9a-f]{40}$/);
  }
  for (const digest of [ZONOS3_SHA256, GGML_SHA256, TEXTNORM_SHA256]) {
    assert.match(digest, /^[0-9a-f]{64}$/);
  }

  const baseConf = JSON.parse(readFileSync(new URL("src-tauri/tauri.conf.json", root), "utf8"));
  assert.match(baseConf.build.beforeBuildCommand, /scripts\/zonos3-helper\.mjs/);
  const baseResources = baseConf.bundle.resources ?? {};
  assert.equal(Array.isArray(baseResources), false);
  assert.equal(
    baseResources["zonos3/laci_heads/zonos3_mini_heads_pl.json"],
    "zonos3/laci_heads/zonos3_mini_heads_pl.json",
  );
  for (const voice of ["Piotr", "Marek", "Anna", "Kasia"]) {
    assert.equal(baseResources[`zonos3/voices/${voice}.npy`], `zonos3/voices/${voice}.npy`);
  }
  assert.equal(Object.keys(baseResources).some((p) => /\.gguf$/i.test(p)), false);

  for (const file of ["src-tauri/tauri.zonos3.conf.json", "src-tauri/tauri.stt.conf.json", "src-tauri/tauri.macos.stt.conf.json"]) {
    const conf = JSON.parse(readFileSync(new URL(file, root), "utf8"));
    assert.ok(conf.bundle.externalBin.includes("binaries/zonos3-tts-helper"), `${file} must bundle zonos3-tts-helper`);
    assert.equal(Array.isArray(conf.bundle.resources), false, `${file} must use object resources`);
    assert.equal(conf.bundle.resources["binaries/zonos3-third-party.txt"], "zonos3-third-party.txt");
  }

  assert.equal(zonos3HelperBinaryNameForTriple("aarch64-apple-darwin"), "zonos3-tts-helper-aarch64-apple-darwin");
  assert.equal(zonos3HelperBinaryNameForTriple("x86_64-pc-windows-msvc"), "zonos3-tts-helper-x86_64-pc-windows-msvc.exe");
  assert.equal(zonos3HelperBinaryNameForTriple("x86_64-unknown-linux-gnu"), "zonos3-tts-helper-x86_64-unknown-linux-gnu");
});

test("zonos3-helper cache reuse checks stamp, MIT+Apache-2.0 notices, and binary probe", async () => {
  const stamp = await computeHelperStamp();
  assert.match(stamp, /^[0-9a-f]{64}$/);
  if (process.platform === "win32") return;

  const dir = mkdtempSync(path.join(os.tmpdir(), "desk-zonos3-cache-"));
  try {
    const destination = path.join(dir, "zonos3-tts-helper");
    const licensePath = path.join(dir, "zonos3-third-party.txt");
    const stampPath = path.join(dir, "zonos3-helper.stamp");
    writeFileSync(destination, "#!/bin/sh\necho 'desk-zonos3-helper 1 (local ZONOS3-Mini, GGUF, Metal)'\n");
    chmodSync(destination, 0o755);
    writeFileSync(licensePath, "MIT License\nApache License 2.0\n");
    writeFileSync(stampPath, `${stamp}\n`);

    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: stamp }), true);
    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: "0".repeat(64) }), false);
    writeFileSync(licensePath, "MIT License only\n");
    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: stamp }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("short_text registry patch widens LACI cut threshold for 2-3 word Polish commands", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "desk-zonos3-short-"));
  try {
    const regDir = path.join(dir, "model/src/zonos3/registries");
    mkdirSync(regDir, { recursive: true });
    const regPath = path.join(regDir, "short_text.json");
    writeFileSync(regPath, JSON.stringify({ max_words: 2, max_ratio: [2, 5], fillers: { pl: " test" } }));
    await patchShortTextRegistry(dir);
    const updated = JSON.parse(readFileSync(regPath, "utf8"));
    assert.equal(updated.max_words, SHORT_TEXT_MAX_WORDS);
    assert.deepEqual(updated.max_ratio, SHORT_TEXT_MAX_RATIO);
    assert.equal(updated.fillers.pl, " test");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
