#!/usr/bin/env bash
# Build a local development APK beside the store app, then install it on one phone.
# Usage: scripts/dev-phone.sh [--build-only] [--serial <adb-device-id>]
# DESK_BUILD_NUMBER can be set to choose the Android version code; DESK_VARIANT is always dev here.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
ANDROID="$MOBILE/android"
OUT="$MOBILE/build/dev"
APK="$ANDROID/app/build/outputs/apk/release/app-release.apk"
DEV_APK="$OUT/desk-dev-android.apk"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 DESK_VARIANT=dev EXPO_PUBLIC_DESK_CHANNEL=dev

usage() {
  echo "Use: dev-phone.sh [--build-only] [--serial <adb-device-id>]" >&2
  exit 2
}

build_only=0
requested_serial=""
serial=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --build-only) build_only=1; shift ;;
    --serial)
      [ "$#" -ge 2 ] || usage
      requested_serial="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

adb="$ANDROID_HOME/platform-tools/adb"
[ -x "$adb" ] || { echo "Android SDK platform-tools/adb was not found in $ANDROID_HOME" >&2; exit 1; }
[ -x "$JAVA_HOME/bin/java" ] || { echo "A JDK was not found in $JAVA_HOME" >&2; exit 1; }
[ -x "$ANDROID/gradlew" ] || { echo "Generate apps/mobile/android first with expo prebuild --platform android" >&2; exit 1; }

ready_devices() {
  "$adb" devices | awk 'NR > 1 && $2 == "device" { print $1 }'
}

select_device() {
  if [ -n "$requested_serial" ]; then
    state="$("$adb" -s "$requested_serial" get-state 2>/dev/null || true)"
    [ "$state" = device ] || { echo "ADB device '$requested_serial' is not connected and ready (state: ${state:-unknown})" >&2; exit 1; }
    serial="$requested_serial"
    return
  fi
  devices="$(ready_devices)"
  count="$(printf '%s\n' "$devices" | awk 'NF { n++ } END { print n + 0 }')"
  if [ "$count" -ne 1 ]; then
    echo "Connect exactly one Android phone, or pass --serial <adb-device-id>; found $count ready device(s)." >&2
    exit 1
  fi
  serial="$devices"
}

# Build-only must work without a phone; installation always checks the selection again.
if [ "$build_only" -eq 0 ]; then select_device; fi

(cd "$MOBILE" && pnpm exec expo prebuild --platform android --no-install)

# Release includes the JS bundle; the template's debug signing config is intentional for a local test app.
(cd "$ANDROID" && ./gradlew :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease \
  -PreactNativeArchitectures=arm64-v8a --console=plain)

[ -s "$APK" ] || { echo "The release APK was not produced at $APK" >&2; exit 1; }
node "$ROOT/scripts/verify-android-apk.mjs" "$APK" --arm64-only
mkdir -p "$OUT"
cp "$APK" "$DEV_APK"

if [ "$build_only" -eq 1 ]; then
  echo "Built $DEV_APK"
  exit 0
fi

select_device
"$adb" -s "$serial" install -r "$DEV_APK"
echo "Installed $DEV_APK on $serial"
