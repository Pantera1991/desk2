import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { nativeBundleConfig, releaseConfig, requireSttHelper } from "./release-tauri.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));

test("Windows prerelease uses NSIS and preserves signing settings", () => {
  const { bundle } = releaseConfig({
    platform: "win32",
    version: "2.0.0-alpha.2",
    updaterEnabled: true,
    thumbprint: "test-thumbprint",
  });
  assert.deepEqual(bundle.targets, ["nsis"]);
  assert.equal(bundle.createUpdaterArtifacts, true);
  assert.equal(bundle.windows.certificateThumbprint, "test-thumbprint");
});

test("Windows stable releases keep both Windows installers", () => {
  const { bundle } = releaseConfig({
    platform: "win32",
    version: "2.0.0",
    updaterEnabled: false,
  });
  assert.deepEqual(bundle, { createUpdaterArtifacts: false, targets: ["nsis", "msi"] });
});

test("Linux and macOS keep their configured release targets", () => {
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(releaseConfig({ platform, version: "2.0.0-alpha.2", updaterEnabled: false }), {
      bundle: { createUpdaterArtifacts: false },
    });
  }
});

test("Linux ships each shared library in both bundle layouts", () => {
  const source = "target/release/libsherpa-onnx-c-api.so";
  const config = nativeBundleConfig("linux", new Map([["libsherpa-onnx-c-api.so", source]]));
  assert.deepEqual(config.bundle.linux, {
    deb: { files: { "usr/lib/desk2/libsherpa-onnx-c-api.so": source } },
    appimage: { files: { "usr/lib/libsherpa-onnx-c-api.so": source } },
  });
});

test("Windows puts the DLL in the installer root alongside the executable", () => {
  const source = "target/release/sherpa-bundle/sherpa-onnx-c-api.dll";
  const config = nativeBundleConfig("win32", new Map([["sherpa-onnx-c-api.dll", source]]));
  assert.deepEqual(config.bundle, {
    resources: { [source]: "sherpa-onnx-c-api.dll" },
    windows: { bundleVCRuntime: true },
  });
});

test("Linux .deb config recommends tmux and has no unused tauri.deb.conf.json", () => {
  const confPath = path.join(rootDir, "apps/desktop/src-tauri/tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
  const deb = conf.bundle?.linux?.deb ?? {};
  assert.ok(
    Array.isArray(deb.recommends) && deb.recommends.includes("tmux"),
    "tauri.conf.json bundle.linux.deb.recommends must include tmux",
  );
  assert.equal(
    fs.existsSync(path.join(rootDir, "apps/desktop/src-tauri/tauri.deb.conf.json")),
    false,
    "unused tauri.deb.conf.json should be removed",
  );
});

test("release workflow lists build-essential and pkg-config for Linux builds", () => {
  const workflow = fs.readFileSync(path.join(rootDir, ".github/workflows/release.yml"), "utf8");
  const installLine = workflow.split("\n").find((line) => line.includes("libwebkit2gtk-4.1-dev"));
  assert.ok(installLine, "Linux apt-get install step should exist in release.yml");
  assert.match(installLine, /\bbuild-essential\b/);
  assert.match(installLine, /\bpkg-config\b/);
});

test("release build fails with a clear message when desk-stt-helper sidecar is missing", () => {
  const emptyDir = fs.mkdtempSync(path.join(rootDir, ".voice-work-release-test-"));
  try {
    assert.throws(
      () => requireSttHelper(emptyDir, "darwin", "arm64"),
      /Release build requires the TinyASR sidecar.*desk-stt-helper-aarch64-apple-darwin/,
    );
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
