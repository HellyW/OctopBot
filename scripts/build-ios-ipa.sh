#!/usr/bin/env bash
set -euo pipefail

# Build an iOS .ipa locally or in CI.
#
# Signing behavior:
#   - Signed IPA: when IOS_TEAM_ID (and a signing identity/profile in the
#     keychain or via IOS_EXPORT_OPTIONS_PLIST) is available, exports a signed
#     .ipa via `xcodebuild -exportArchive`.
#   - Unsigned IPA fallback: when no Apple signing credentials are provided,
#     archives with CODE_SIGNING_ALLOWED=NO and packs Payload/*.app into an
#     unsigned .ipa for sideloading or external re-signing.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: iOS IPA builds require macOS with Xcode installed." >&2
  exit 1
fi

if [[ -z "${DEVELOPER_DIR:-}" ]] && ! xcodebuild -version >/dev/null 2>&1; then
  if [[ -d "/Applications/Xcode.app/Contents/Developer" ]]; then
    export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"
  fi
fi

if ! xcodebuild -version >/dev/null 2>&1; then
  echo "error: xcodebuild is unusable. Install Xcode and select it with xcode-select (or set DEVELOPER_DIR)." >&2
  exit 1
fi

VERSION="$(node -p 'require("./app.json").expo.version')"
OUTPUT_DIR="${OUTPUT_DIR:-"$ROOT_DIR/dist"}"
CONFIGURATION="${CONFIGURATION:-Release}"
EXPORT_METHOD="${IOS_EXPORT_METHOD:-ad-hoc}"
PREBUILD_CLEAN="${PREBUILD_CLEAN:-0}"

mkdir -p "$OUTPUT_DIR"

# Phase timing: CI bundles prebuild + pod install + archive into one step, so
# log each phase's wall time to tell a slow pod install from a slow compile.
BUILD_STARTED_AT=$SECONDS
phase_done() {
  echo "==> [$1] done in $((SECONDS - BUILD_STARTED_AT))s (cumulative)"
}

# ccache: the generated Podfile wires React Native's ccache support when
# USE_CCACHE=1. Only enable it when the caller opts in
# (OCTOPBOT_USE_CCACHE=1, set by CI after restoring the ccache directory) --
# a cold, unpersisted cache only adds hashing overhead to every compile.
if [[ "${OCTOPBOT_USE_CCACHE:-0}" == "1" ]] && command -v ccache >/dev/null 2>&1; then
  export USE_CCACHE=1
  export CCACHE_DIR="${CCACHE_DIR:-$HOME/.ccache}"
  ccache --max-size="${CCACHE_MAXSIZE:-5G}" >/dev/null
  echo "==> ccache enabled (dir: $CCACHE_DIR)"
  ccache --show-stats || true
fi

# Check for the Podfile, not the ios/ directory: CI may restore
# ios/build/DerivedData from cache before this script runs, which creates
# ios/ without a generated project inside it.
if [[ ! -f "$ROOT_DIR/ios/Podfile" || "$PREBUILD_CLEAN" == "1" ]]; then
  echo "==> Running expo prebuild for iOS..."
  CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 \
    npx expo prebuild --platform ios --no-install $([[ "$PREBUILD_CLEAN" == "1" ]] && echo "--clean" || true)
fi
phase_done "expo prebuild"

if [[ ! -d "$ROOT_DIR/ios/Pods" ]]; then
  echo "==> Installing CocoaPods..."
  # Skip the spec-repo update when a local repo already exists (CI restores
  # ~/.cocoapods from cache); a fresh machine still clones it on first run.
  if [[ -d "$HOME/.cocoapods/repos" ]]; then
    (cd "$ROOT_DIR/ios" && COCOAPODS_DISABLE_STATS=1 pod install --repo-update=false)
  else
    (cd "$ROOT_DIR/ios" && COCOAPODS_DISABLE_STATS=1 pod install)
  fi
fi
phase_done "pod install"

WORKSPACE="$(find "$ROOT_DIR/ios" -maxdepth 1 -name '*.xcworkspace' | head -n 1)"
if [[ -z "$WORKSPACE" ]]; then
  echo "error: no .xcworkspace found in ios/" >&2
  exit 1
fi

SCHEME="${IOS_SCHEME:-$(basename "$WORKSPACE" .xcworkspace)}"
BUILD_DIR="${IOS_BUILD_DIR:-"$ROOT_DIR/ios/build"}"
ARCHIVE_PATH="$BUILD_DIR/$SCHEME.xcarchive"
rm -rf "$ARCHIVE_PATH"

# Archive speed: skip the compiler index store (only useful in Xcode's editor)
# and product validation, parallelize targets, and keep DerivedData inside
# the build dir so CI can cache/restore it between runs.
XCODEBUILD_COMMON_ARGS=(
  -workspace "$WORKSPACE"
  -scheme "$SCHEME"
  -configuration "$CONFIGURATION"
  -sdk iphoneos
  -destination "generic/platform=iOS"
  -archivePath "$ARCHIVE_PATH"
  -derivedDataPath "$BUILD_DIR/DerivedData"
  -parallelizeTargets
  COMPILER_INDEX_STORE_ENABLE=NO
  VALIDATE_PRODUCT=NO
  ENABLE_PREVIEWS=NO
)
# Fork: dSYM generation is pure overhead for sideloaded daily builds
# (crash logs cannot be symbolicated without it — accepted tradeoff,
# Wilson 2026-12-20). CI sets OCTOPBOT_SKIP_DSYM=1; local/release
# builds keep dSYMs by default.
if [[ "${OCTOPBOT_SKIP_DSYM:-0}" == "1" ]]; then
  XCODEBUILD_COMMON_ARGS+=(DEBUG_INFORMATION_FORMAT=dwarf)
  echo "==> dSYM generation skipped (OCTOPBOT_SKIP_DSYM=1)"
fi

HAS_SIGNING=0
if [[ -n "${IOS_EXPORT_OPTIONS_PLIST:-}" && -f "${IOS_EXPORT_OPTIONS_PLIST}" ]]; then
  HAS_SIGNING=1
elif [[ -n "${IOS_TEAM_ID:-}" ]]; then
  HAS_SIGNING=1
fi

if [[ "$HAS_SIGNING" == "1" ]]; then
  echo "==> Archiving signed iOS build ($SCHEME, $CONFIGURATION)..."
  xcodebuild \
    "${XCODEBUILD_COMMON_ARGS[@]}" \
    archive \
    ${IOS_ARCHIVE_EXTRA_ARGS:-}
  phase_done "xcodebuild archive"

  EXPORT_DIR="$BUILD_DIR/export"
  rm -rf "$EXPORT_DIR"

  PLIST_PATH="${IOS_EXPORT_OPTIONS_PLIST:-"$BUILD_DIR/ExportOptions.plist"}"
  if [[ -z "${IOS_EXPORT_OPTIONS_PLIST:-}" ]]; then
    BUNDLE_ID="$(node -p 'require("./app.json").expo.ios.bundleIdentifier')"
    PROFILE_SPECIFIER="${IOS_PROVISIONING_PROFILE_SPECIFIER:-}"
    cat >"$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>${EXPORT_METHOD}</string>
  <key>teamID</key>
  <string>${IOS_TEAM_ID}</string>
  <key>signingStyle</key>
  <string>$([[ -n "$PROFILE_SPECIFIER" ]] && echo "manual" || echo "automatic")</string>
  <key>stripSwiftSymbols</key>
  <true/>
$(if [[ -n "$PROFILE_SPECIFIER" ]]; then
cat <<INNER
  <key>provisioningProfiles</key>
  <dict>
    <key>${BUNDLE_ID}</key>
    <string>${PROFILE_SPECIFIER}</string>
  </dict>
INNER
fi)
</dict>
</plist>
EOF
  fi

  echo "==> Exporting signed IPA ($EXPORT_METHOD)..."
  xcodebuild \
    -exportArchive \
    -archivePath "$ARCHIVE_PATH" \
    -exportOptionsPlist "$PLIST_PATH" \
    -exportPath "$EXPORT_DIR"

  BUILT_IPA="$(find "$EXPORT_DIR" -maxdepth 1 -name '*.ipa' | head -n 1)"
  if [[ -z "$BUILT_IPA" || ! -f "$BUILT_IPA" ]]; then
    echo "error: xcodebuild -exportArchive did not produce an .ipa" >&2
    exit 1
  fi

  OUT_IPA="$OUTPUT_DIR/octopbot-${VERSION}-ios.ipa"
  cp "$BUILT_IPA" "$OUT_IPA"
  echo "==> Built signed IPA: $OUT_IPA"
else
  echo "==> No Apple signing credentials configured; building unsigned IPA..."
  xcodebuild \
    "${XCODEBUILD_COMMON_ARGS[@]}" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY="" \
    archive
  phase_done "xcodebuild archive"

  APP_PATH="$(find "$ARCHIVE_PATH/Products/Applications" -maxdepth 1 -name '*.app' | head -n 1)"
  if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
    echo "error: archive did not produce a .app bundle" >&2
    exit 1
  fi

  PAYLOAD_STAGING="$BUILD_DIR/ipa-payload"
  rm -rf "$PAYLOAD_STAGING"
  mkdir -p "$PAYLOAD_STAGING/Payload"
  cp -R "$APP_PATH" "$PAYLOAD_STAGING/Payload/"

  OUT_IPA="$OUTPUT_DIR/octopbot-${VERSION}-ios-unsigned.ipa"
  rm -f "$OUT_IPA"
  (cd "$PAYLOAD_STAGING" && zip -qry -1 "$OUT_IPA" Payload)
  echo "==> Built unsigned IPA: $OUT_IPA"

  # Lite variant without app extensions: free Apple ID re-signing counts
  # each appex against the 3-app limit and cannot provision the App Group
  # entitlement the widget/share extension need, so installs fail with a
  # generic "unable to install" prompt. The lite package keeps every
  # in-app feature; only the widget and share extension are absent.
  APP_BUNDLE="$(find "$PAYLOAD_STAGING/Payload" -maxdepth 1 -name '*.app' | head -n 1)"
  if [[ -d "$APP_BUNDLE/PlugIns" ]]; then
    rm -rf "$APP_BUNDLE/PlugIns"
    LITE_IPA="$OUTPUT_DIR/octopbot-${VERSION}-ios-unsigned-lite.ipa"
    rm -f "$LITE_IPA"
    (cd "$PAYLOAD_STAGING" && zip -qry -1 "$LITE_IPA" Payload)
    echo "==> Built unsigned lite IPA (no extensions): $LITE_IPA"
  fi
fi

phase_done "total"
if [[ "${USE_CCACHE:-0}" == "1" ]] && command -v ccache >/dev/null 2>&1; then
  ccache --show-stats || true
fi
