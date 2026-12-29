import assert from "node:assert/strict";
import { test } from "node:test";
import { latestJson } from "./release-latest.mjs";

const at = (name) => `https://github.com/knehrybecki/desk2/releases/download/v2.0.21/${name}`;
const make = (...names) =>
  latestJson({ tag: "v2.0.21", notes: "n", date: "d", signatures: Object.fromEntries(names.map((n) => [n, `sig ${n}`])) });

test("every system gets its own file, and the two Linux processors never mix", () => {
  const { version, platforms } = make(
    "Desk.2_2.0.21_amd64.AppImage", "Desk.2_2.0.21_amd64.deb", "Desk.2_2.0.21_aarch64.AppImage", "Desk.2_2.0.21_arm64.deb",
    "Desk.2_2.0.21_x64-setup.exe", "Desk.2_2.0.21_x64_en-US.msi", "Desk.2_aarch64.app.tar.gz",
  );
  assert.equal(version, "2.0.21");
  assert.deepEqual(Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, v.url])), {
    "linux-x86_64": at("Desk.2_2.0.21_amd64.AppImage"),
    "linux-x86_64-appimage": at("Desk.2_2.0.21_amd64.AppImage"),
    "linux-x86_64-deb": at("Desk.2_2.0.21_amd64.deb"),
    "linux-aarch64": at("Desk.2_2.0.21_aarch64.AppImage"),
    "linux-aarch64-appimage": at("Desk.2_2.0.21_aarch64.AppImage"),
    "linux-aarch64-deb": at("Desk.2_2.0.21_arm64.deb"),
    "windows-x86_64": at("Desk.2_2.0.21_x64-setup.exe"),
    "windows-x86_64-nsis": at("Desk.2_2.0.21_x64-setup.exe"),
    "windows-x86_64-msi": at("Desk.2_2.0.21_x64_en-US.msi"),
    "darwin-aarch64": at("Desk.2_aarch64.app.tar.gz"),
    "darwin-aarch64-app": at("Desk.2_aarch64.app.tar.gz"),
  });
  assert.equal(platforms["linux-aarch64-deb"].signature, "sig Desk.2_2.0.21_arm64.deb");
});

test("an unknown file, a second file for one system and a release without signatures stop it", () => {
  assert.throws(() => make("Desk.2_2.0.21_riscv64.deb"), /No system/);
  assert.throws(() => make("a_arm64.deb", "b_arm64.deb"), /Two files for linux-aarch64-deb/);
  assert.throws(() => make(), /no signatures/);
});
