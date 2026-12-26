#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

/**
 * Fail the release if it needs Metro or lacks a promised native ABI.
 * @param {string[]} entries APK archive entry names.
 * @param {{ arm64Only?: boolean }} [options] Development phones need arm64 only.
 */
export function verifyApkEntries(entries, { arm64Only = false } = {}) {
  const names = new Set(entries.map((name) => name.trim()));
  const abis = arm64Only ? ['arm64-v8a'] : ['arm64-v8a', 'x86_64'];
  const required = ['assets/index.android.bundle', ...abis.map(
    (abi) => `lib/${abi}/libdesk_iroh_android.so`
  )];
  const missing = required.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`Incomplete Android APK: ${missing.join(', ')}`);
}
if (process.argv[1]?.endsWith('/verify-android-apk.mjs')) {
  const apk = process.argv[2];
  const arm64Only = process.argv[3] === '--arm64-only';
  if (!apk || !statSync(apk).isFile()) throw new Error('Pass the built APK path');
  verifyApkEntries(execFileSync('unzip', ['-Z1', apk], {encoding:'utf8'}).split('\n'), { arm64Only });
  console.log(`APK contains the bundled JS and ${arm64Only ? 'the arm64-v8a' : 'both native iroh ABIs'}.`);
}
