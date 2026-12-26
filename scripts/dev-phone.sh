#!/usr/bin/env bash
# Build a local development APK beside the store app, then install it on one phone.
# Usage: scripts/dev-phone.sh [--build-only] [--serial <adb-device-id>]
# DESK_BUILD_NUMBER can be set to choose the Android version code; DESK_VARIANT is always dev here.
# Uses adb from the environment (ADB or PATH, falling back to $ANDROID_HOME/platform-tools/adb)
# and respects ANDROID_ADB_SERVER_PORT without ever starting, killing, or restarting an adb server.
set -euo pipefail

ROOT="$(builtin cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
ANDROID="$MOBILE/android"
OUT="$MOBILE/build/dev"
APK="$ANDROID/app/build/outputs/apk/release/app-release.apk"
MANIFEST="$ANDROID/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml"
DEV_APK="$OUT/desk-dev-android.apk"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/27.1.12297006}"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 DESK_VARIANT=dev EXPO_PUBLIC_DESK_CHANNEL=dev
GRADLE_MAX_WORKERS="${GRADLE_MAX_WORKERS:-4}"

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
      [ -n "$2" ] || usage
      requested_serial="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

[ -x "$JAVA_HOME/bin/java" ] || { echo "A JDK was not found in $JAVA_HOME" >&2; exit 1; }

resolve_adb() {
  if [ -n "${ADB:-}" ]; then
    [ -x "$ADB" ] || { echo "ADB is set to '$ADB', which is not executable" >&2; exit 1; }
    printf '%s\n' "$ADB"
    return
  fi
  if command -v adb >/dev/null 2>&1; then
    command -v adb
    return
  fi
  if [ -x "$ANDROID_HOME/platform-tools/adb" ]; then
    printf '%s\n' "$ANDROID_HOME/platform-tools/adb"
    return
  fi
  echo "adb was not found in PATH or $ANDROID_HOME/platform-tools/adb" >&2
  exit 1
}

adb=""
if [ "$build_only" -eq 0 ]; then
  adb="$(resolve_adb)"
fi

list_adb_devices() {
  "$adb" devices | awk 'NR > 1 && NF >= 2 { sub(/\r$/, "", $2); print $1 "\t" $2 }'
}

select_device() {
  local all ready count list state
  all="$(list_adb_devices)"
  if [ -n "$requested_serial" ]; then
    state="$(printf '%s\n' "$all" | awk -F '\t' -v id="$requested_serial" '$1 == id { print $2; exit }')"
    if [ "$state" != "device" ]; then
      echo "ADB device '$requested_serial' is not connected and ready (state: ${state:-not found})." >&2
      exit 1
    fi
    serial="$requested_serial"
    return
  fi
  ready="$(printf '%s\n' "$all" | awk -F '\t' '$2 == "device" { print $1 }')"
  count="$(printf '%s\n' "$ready" | awk 'NF { n++ } END { print n + 0 }')"
  if [ "$count" -eq 0 ]; then
    echo "No ready Android phone found via adb. Connect one phone or pass --serial <adb-device-id>." >&2
    exit 1
  fi
  if [ "$count" -gt 1 ]; then
    list="$(printf '%s\n' "$ready" | paste -sd ', ' -)"
    echo "Multiple ready Android devices found ($count: $list). Pass --serial <adb-device-id>." >&2
    exit 1
  fi
  serial="$ready"
}

# Build-only works without a phone or adb; installation checks device selection before and after building.
if [ "$build_only" -eq 0 ]; then select_device; fi

prebuild_args=(--platform android --no-install)
if [ -f "$ANDROID/app/build.gradle" ] && ! grep -q "applicationId 'app.desk2.mobile.dev'" "$ANDROID/app/build.gradle"; then
  prebuild_args+=(--clean)
elif [ -f "$ANDROID/app/src/main/AndroidManifest.xml" ]; then
  dev_scheme_hits="$(grep -c 'android:scheme="desk-dev"' "$ANDROID/app/src/main/AndroidManifest.xml" || true)"
  if [ "$dev_scheme_hits" -gt 1 ]; then
    prebuild_args+=(--clean)
  fi
fi

(builtin cd "$MOBILE" && pnpm exec expo prebuild "${prebuild_args[@]}")

[ -x "$ANDROID/gradlew" ] || { echo "expo prebuild did not generate $ANDROID/gradlew" >&2; exit 1; }

# Release includes the JS bundle; the template's debug signing config is intentional for a local test app.
(builtin cd "$ANDROID" && ./gradlew :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease \
  -PreactNativeArchitectures=arm64-v8a --max-workers="$GRADLE_MAX_WORKERS" --console=plain)

[ -s "$APK" ] || { echo "The release APK was not produced at $APK" >&2; exit 1; }
if [ -f "$MANIFEST" ]; then
  node "$ROOT/scripts/verify-android-manifest.mjs" "$MANIFEST"
fi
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
