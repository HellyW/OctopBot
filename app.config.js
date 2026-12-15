'use strict';

/**
 * Dynamic Expo config overlay.
 *
 * `app.json` stays the static source of truth (including `expo.version` for
 * `pnpm run check:version`). Build-time signing paths and CI build numbers are
 * injected via environment variables so secrets never land in git.
 */
module.exports = ({ config }) => {
  const signingConfigFile = process.env.EXPO_HARMONY_SIGNING_CONFIG_FILE;
  const harmonyVersionCode = process.env.EXPO_HARMONY_VERSION_CODE;
  const iosBuildNumber = process.env.EXPO_IOS_BUILD_NUMBER;

  return {
    ...config,
    ...(iosBuildNumber
      ? {
          ios: {
            ...config.ios,
            buildNumber: String(iosBuildNumber),
          },
        }
      : {}),
    harmony: {
      ...config.harmony,
      ...(signingConfigFile ? { signingConfigFile } : {}),
      ...(harmonyVersionCode ? { versionCode: Number(harmonyVersionCode) } : {}),
    },
  };
};
