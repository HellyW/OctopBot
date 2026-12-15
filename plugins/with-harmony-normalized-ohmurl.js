'use strict';

const { withProjectBuildProfile, withRootHvigor } = require('@expo-harmony/config-plugins');

const PATCH_MARKER = '// @generated octopbot-expo-image-concurrent-fix';

const INLINE_UNPREMULTIPLY_HOOK = `${PATCH_MARKER}
require('@ohos/hvigor').hvigor.nodesEvaluated(() => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ohpmDir = path.join(__dirname, 'oh_modules', '.ohpm');
  if (!fs.existsSync(ohpmDir)) return;
  for (const entry of fs.readdirSync(ohpmDir)) {
    if (!entry.startsWith('@expo-harmony+expo-image')) continue;
    const target = path.join(ohpmDir, entry, 'oh_modules/@expo-harmony/expo-image/src/main/ets/ExpoImageHash.ets');
    if (!fs.existsSync(target)) continue;
    const src = fs.readFileSync(target, 'utf8');
    if (!src.includes('if (premultiplied) unpremultiply(rgba);')) continue;
    const inlineLoop = 'if (premultiplied) { for (let offset = 0; offset < rgba.length; offset += 4) { const alpha = rgba[offset + 3]; if (alpha > 0 && alpha < 255) { for (let channel = 0; channel < 3; channel += 1) rgba[offset + channel] = Math.min(255, Math.round((rgba[offset + channel] * 255) / alpha)); } } }';
    fs.writeFileSync(target, src.replaceAll('if (premultiplied) unpremultiply(rgba);', inlineLoop));
  }
});
`;

/**
 * HarmonyOS build-profile & ArkTS compatibility fixes:
 * 1. Enable `strictMode.useNormalizedOHMUrl` (required by bytecode HARs such as `@candies/image_cropper`).
 * 2. Inline `unpremultiply` inside `@Concurrent` functions in `@expo-harmony/expo-image` so ArkTS strict mode compiles.
 */
module.exports = function withHarmonyNormalizedOhmUrl(config) {
  config = withProjectBuildProfile(config, mod => {
    const profile = mod.modResults;
    if (profile?.app?.products && Array.isArray(profile.app.products)) {
      for (const product of profile.app.products) {
        product.buildOption = product.buildOption || {};
        product.buildOption.strictMode = product.buildOption.strictMode || {};
        product.buildOption.strictMode.useNormalizedOHMUrl = true;
      }
    }
    return mod;
  });

  config = withRootHvigor(config, mod => {
    if (typeof mod.modResults === 'string' && !mod.modResults.includes(PATCH_MARKER)) {
      mod.modResults = `${mod.modResults.trimEnd()}\n\n${INLINE_UNPREMULTIPLY_HOOK}`;
    }
    return mod;
  });

  return config;
};
