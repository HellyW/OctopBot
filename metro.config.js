const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');
const { withHarmonyConfig } = require('@expo-harmony/metro-config');

const projectRoot = __dirname;
const isHarmony = process.env.EXPO_METRO_TARGET === 'harmony';
const config = getDefaultConfig(projectRoot);

// SVG as React Native components (design assets from the Ardot file).
config.transformer.babelTransformerPath = require.resolve('react-native-svg-transformer');
config.resolver.assetExts = config.resolver.assetExts.filter(ext => ext !== 'svg');
config.resolver.sourceExts.push('svg', 'mjs');

// @expo/ui jetpack-compose IconButton imports `../Button` as a bare directory.
// With package exports enabled, Metro fails to pick up Button/index.tsx and the
// Android bundle 500s — unblock by pointing that relative import at the index.
const expoUiButtonIndex = path.resolve(
  __dirname,
  'node_modules/@expo/ui/src/jetpack-compose/Button/index.tsx',
);
const priorResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    moduleName === '../Button' &&
    typeof context.originModulePath === 'string' &&
    context.originModulePath.includes(`${path.sep}@expo${path.sep}ui${path.sep}`) &&
    context.originModulePath.includes(`${path.sep}IconButton${path.sep}`)
  ) {
    return { type: 'sourceFile', filePath: expoUiButtonIndex };
  }
  if (typeof priorResolveRequest === 'function') {
    return priorResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

if (isHarmony) {
  const blockList = config.resolver.blockList;
  config.resolver.blockList = [
    ...(Array.isArray(blockList) ? blockList : blockList ? [blockList] : []),
    /[\\/]harmony[\\/]/,
  ];
}

module.exports = withHarmonyConfig(config, {
  enabled: isHarmony,
  projectRoot,
});
