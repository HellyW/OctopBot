const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const PLACEHOLDER_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <solid android:color="@android:color/transparent" />
</shape>
`;

/**
 * expo-splash-screen writes `@drawable/splashscreen_logo` into Android styles.xml
 * even when no splash image is configured (solid-color native splash). Ensure a
 * transparent placeholder drawable exists when prebuild did not emit a logo asset.
 */
function withAndroidSplashPlaceholder(config) {
  return withDangerousMod(config, [
    'android',
    async modConfig => {
      const resDir = path.join(modConfig.modRequest.platformProjectRoot, 'app/src/main/res');
      const hasAnyLogo = [
        'drawable/splashscreen_logo.xml',
        'drawable-mdpi/splashscreen_logo.png',
        'drawable-hdpi/splashscreen_logo.png',
        'drawable-xhdpi/splashscreen_logo.png',
        'drawable-xxhdpi/splashscreen_logo.png',
        'drawable-xxxhdpi/splashscreen_logo.png',
      ].some(rel => fs.existsSync(path.join(resDir, rel)));

      if (!hasAnyLogo) {
        const drawableDir = path.join(resDir, 'drawable');
        fs.mkdirSync(drawableDir, { recursive: true });
        fs.writeFileSync(path.join(drawableDir, 'splashscreen_logo.xml'), PLACEHOLDER_XML);
      }

      return modConfig;
    },
  ]);
}

module.exports = withAndroidSplashPlaceholder;
