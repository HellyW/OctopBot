#!/usr/bin/env bash
set -euo pipefail

# Build a HarmonyOS .hap locally or in CI using @expo-harmony/cli.
#
# Requires HarmonyOS Command Line Tools (ohpm, hvigorw) and HarmonyOS SDK.
# Signing is controlled via EXPO_HARMONY_SIGNING_CONFIG_FILE (read by app.config.js);
# when unset, an unsigned .hap is produced.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ "$(uname -s)" == "Darwin" && -d "/Applications/DevEco-Studio.app/Contents" ]]; then
  DEVECO_CONTENTS="/Applications/DevEco-Studio.app/Contents"
  if [[ -z "${DEVECO_SDK_HOME:-}" && -d "$DEVECO_CONTENTS/sdk" ]]; then
    export DEVECO_SDK_HOME="$DEVECO_CONTENTS/sdk"
  fi
  if [[ -z "${JAVA_HOME:-}" && -d "$DEVECO_CONTENTS/jbr/Contents/Home" ]]; then
    export JAVA_HOME="$DEVECO_CONTENTS/jbr/Contents/Home"
  fi
  for bin_dir in \
    "$DEVECO_CONTENTS/jbr/Contents/Home/bin" \
    "$DEVECO_CONTENTS/tools/ohpm/bin" \
    "$DEVECO_CONTENTS/tools/hvigor/bin" \
    "$DEVECO_CONTENTS/sdk/default/openharmony/toolchains"; do
    if [[ -d "$bin_dir" && ":$PATH:" != *":$bin_dir:"* ]]; then
      export PATH="$bin_dir:$PATH"
    fi
  done
fi

for tool in ohpm hvigorw; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: '$tool' not found in PATH. Install HarmonyOS Command Line Tools / DevEco Studio first." >&2
    exit 1
  fi
done

VERSION="$(node -p 'require("./app.json").expo.version')"
OUTPUT_DIR="${OUTPUT_DIR:-"$ROOT_DIR/dist"}"
VARIANT="${HARMONY_VARIANT:-release}"
PREBUILD_CLEAN="${PREBUILD_CLEAN:-0}"

mkdir -p "$OUTPUT_DIR"

if [[ ! -d "$ROOT_DIR/harmony" || "$PREBUILD_CLEAN" == "1" ]]; then
  echo "==> Running expo-harmony prebuild..."
  npx expo-harmony prebuild --no-install $([[ "$PREBUILD_CLEAN" == "1" ]] && echo "--clean" || true)
fi

echo "==> Building HarmonyOS HAP ($VARIANT)..."
npx expo-harmony build --variant "$VARIANT" --sync

SIGNED_HAP="$(find "$ROOT_DIR/harmony" -path '*/build/*/outputs/*' -name '*-signed.hap' | head -n 1 || true)"
UNSIGNED_HAP="$(find "$ROOT_DIR/harmony" -path '*/build/*/outputs/*' -name '*-unsigned.hap' | head -n 1 || true)"
ANY_HAP="$(find "$ROOT_DIR/harmony" -path '*/build/*/outputs/*' -name '*.hap' | head -n 1 || true)"

if [[ -n "$SIGNED_HAP" && -f "$SIGNED_HAP" ]]; then
  OUT_HAP="$OUTPUT_DIR/octopbot-${VERSION}-harmony.hap"
  cp "$SIGNED_HAP" "$OUT_HAP"
  echo "==> Built signed HAP: $OUT_HAP"
elif [[ -n "$UNSIGNED_HAP" && -f "$UNSIGNED_HAP" ]]; then
  OUT_HAP="$OUTPUT_DIR/octopbot-${VERSION}-harmony-unsigned.hap"
  cp "$UNSIGNED_HAP" "$OUT_HAP"
  echo "==> Built unsigned HAP: $OUT_HAP"
elif [[ -n "$ANY_HAP" && -f "$ANY_HAP" ]]; then
  OUT_HAP="$OUTPUT_DIR/octopbot-${VERSION}-harmony.hap"
  cp "$ANY_HAP" "$OUT_HAP"
  echo "==> Built HAP: $OUT_HAP"
else
  echo "error: no .hap artifact found under harmony/" >&2
  exit 1
fi
