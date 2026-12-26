import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function fixture(opts: { adbDevices?: string; includeAdb?: boolean } = {}) {
  const { adbDevices = 'List of devices attached\nphone-1\tdevice\n', includeAdb = true } = opts;
  const root = mkdtempSync(join(tmpdir(), 'desk-dev-phone-'));
  roots.push(root);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'apps/mobile'), { recursive: true });
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'jdk/bin'), { recursive: true });

  const script = join(root, 'scripts/dev-phone.sh');
  copyFileSync(resolve(repoRoot, 'scripts/dev-phone.sh'), script);
  copyFileSync(resolve(repoRoot, 'scripts/verify-android-apk.mjs'), join(root, 'scripts/verify-android-apk.mjs'));
  copyFileSync(resolve(repoRoot, 'scripts/verify-android-manifest.mjs'), join(root, 'scripts/verify-android-manifest.mjs'));

  writeFileSync(join(root, 'jdk/bin/java'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  // Fake pnpm creates apps/mobile/android/gradlew on `expo prebuild`.
  writeFileSync(
    join(root, 'bin/pnpm'),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'pnpm:%s|%s|%s|%s\\n' "$*" "$DESK_VARIANT" "$EXPO_PUBLIC_DESK_CHANNEL" "\${DESK_BUILD_NUMBER:-}" >> "$TRACE"
mkdir -p "$PWD/android/app/build/outputs/apk/release"
mkdir -p "$PWD/android/app/build/intermediates/merged_manifests/release/processReleaseManifest"
cat > "$PWD/android/gradlew" <<'GRADLE'
#!/usr/bin/env bash
set -euo pipefail
printf 'gradlew:%s\\n' "$*" >> "$TRACE"
mkdir -p app/build/outputs/apk/release
mkdir -p app/build/intermediates/merged_manifests/release/processReleaseManifest
cat > app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml <<'XML'
<?xml version="1.0"?><manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-permission android:name="android.permission.CAMERA"/></manifest>
XML
mkdir -p apk-stage/assets apk-stage/lib/arm64-v8a
printf 'bundle' > apk-stage/assets/index.android.bundle
printf 'so' > apk-stage/lib/arm64-v8a/libdesk_iroh_android.so
(builtin cd apk-stage && zip -q ../app/build/outputs/apk/release/app-release.apk assets/index.android.bundle lib/arm64-v8a/libdesk_iroh_android.so)
GRADLE
chmod +x "$PWD/android/gradlew"
`,
    { mode: 0o755 }
  );

  if (includeAdb) {
    writeFileSync(
      join(root, 'bin/adb'),
      `#!/usr/bin/env bash
set -euo pipefail
printf 'adb(port=%s):%s\\n' "\${ANDROID_ADB_SERVER_PORT:-}" "$*" >> "$TRACE"
if [ "\${1:-}" = "devices" ]; then
  printf '%s' "$FAKE_ADB_DEVICES"
  exit 0
fi
if [ "\${1:-}" = "-s" ] && [ "\${3:-}" = "install" ]; then
  exit 0
fi
echo "Unexpected adb invocation: $*" >&2
exit 99
`,
      { mode: 0o755 }
    );
  }

  const nodeBin = resolve(process.execPath, '..');
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    PATH: `${join(root, 'bin')}:${nodeBin}:/usr/bin:/bin`,
    HOME: root,
    ANDROID_HOME: join(root, 'sdk-missing'),
    JAVA_HOME: join(root, 'jdk'),
    TRACE: join(root, 'trace'),
    FAKE_ADB_DEVICES: adbDevices,
    ANDROID_ADB_SERVER_PORT: '5511',
  };
  return { root, script, env, trace: join(root, 'trace') };
}

describe.skipIf(process.platform === 'win32')('scripts/dev-phone.sh', () => {
  it('installs on the single ready phone using adb from PATH and preserves ANDROID_ADB_SERVER_PORT', () => {
    const { root, script, env, trace } = fixture();
    execFileSync('/bin/bash', [script], { env, stdio: 'pipe' });
    const lines = readFileSync(trace, 'utf8').trim().split('\n');

    expect(lines[0]).toBe('adb(port=5511):devices');
    expect(lines.some((l) => l.startsWith('pnpm:exec expo prebuild --platform android --no-install|dev|dev|'))).toBe(true);
    expect(lines.some((l) => l.includes('gradlew:') && l.includes('-PreactNativeArchitectures=arm64-v8a') && l.includes('--max-workers=4'))).toBe(true);
    const devApk = join(root, 'apps/mobile/build/dev/desk-dev-android.apk');
    expect(existsSync(devApk)).toBe(true);
    expect(lines.at(-1)).toBe(`adb(port=5511):-s phone-1 install -r ${devApk}`);
    // Never starts, kills, or restarts the adb server.
    for (const forbidden of ['start-server', 'kill-server', 'reconnect']) {
      expect(lines.join('\n')).not.toContain(forbidden);
    }
  });

  it('fails clearly with zero connected phones before building', () => {
    const { script, env, trace } = fixture({ adbDevices: 'List of devices attached\n\n' });
    const res = spawnSync('/bin/bash', [script], { env, encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/No ready Android phone/i);
    expect(readFileSync(trace, 'utf8')).not.toContain('pnpm:');
  });

  it('fails clearly with several connected phones unless --serial is passed', () => {
    const adbDevices = 'List of devices attached\nphone-1\tdevice\nphone-2\tdevice\n';
    const { root, script, env, trace } = fixture({ adbDevices });
    const fail = spawnSync('/bin/bash', [script], { env, encoding: 'utf8' });
    expect(fail.status).toBe(1);
    expect(fail.stderr).toContain('phone-1');
    expect(fail.stderr).toContain('phone-2');
    expect(fail.stderr).toContain('--serial');
    expect(readFileSync(trace, 'utf8')).not.toContain('pnpm:');

    execFileSync('/bin/bash', [script, '--serial', 'phone-2'], { env, stdio: 'pipe' });
    const devApk = join(root, 'apps/mobile/build/dev/desk-dev-android.apk');
    expect(readFileSync(trace, 'utf8').trim().split('\n').at(-1)).toBe(`adb(port=5511):-s phone-2 install -r ${devApk}`);
  });

  it('fails clearly when --serial is not connected or not ready', () => {
    const { script, env } = fixture({ adbDevices: 'List of devices attached\nphone-1\tunauthorized\n' });
    const res = spawnSync('/bin/bash', [script, '--serial', 'phone-1'], { env, encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('phone-1');
    expect(res.stderr).toContain('unauthorized');
  });

  it('builds with --build-only without needing adb or a phone and passes DESK_BUILD_NUMBER', () => {
    const { root, script, env, trace } = fixture({ includeAdb: false });
    execFileSync('/bin/bash', [script, '--build-only'], { env: { ...env, DESK_BUILD_NUMBER: '777' }, stdio: 'pipe' });
    const lines = readFileSync(trace, 'utf8').trim().split('\n');
    expect(lines.some((l) => l.includes('adb('))).toBe(false);
    expect(lines.some((l) => l.startsWith('pnpm:exec expo prebuild --platform android --no-install|dev|dev|777'))).toBe(true);
    expect(existsSync(join(root, 'apps/mobile/build/dev/desk-dev-android.apk'))).toBe(true);
  });
});
