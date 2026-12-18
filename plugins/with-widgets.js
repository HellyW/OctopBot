const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withEntitlementsPlist,
  withXcodeProject,
} = require('expo/config-plugins');

/**
 * Home/lock-screen widgets (new conversation, pending approvals, recent
 * threads) for iOS WidgetKit and Android AppWidget.
 *
 * Native sources live in `plugins/widget-src/` and are copied into the
 * generated projects at prebuild; the app writes the snapshot they render
 * through the `octop-widget-data` local module. The App Group below is
 * shared with the share extension so one entitlement covers both.
 *
 * Signing note: the widget is a second app-extension target
 * (`<bundleId>.widget`) and needs its own provisioning profile with the
 * App Group entitlement. Re-signing flows that strip entitlements or
 * cannot sign extensions (some free-account / sideload routes) will drop
 * or break the widget while the main app still installs.
 */
const APP_GROUP = 'group.com.tencent.octopbot';
const WIDGET_NAME = 'OctopWidget';
const ANDROID_PROVIDER = 'com.tencent.octopbot.widget.OctopWidgetProvider';
// eslint-disable-next-line no-undef -- config plugins run in Node (CommonJS)
const SRC_DIR = path.join(__dirname, 'widget-src');

function readSource(name) {
  return fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
}

function widgetInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Octop</string>
	<key>CFBundleName</key>
	<string>$(PRODUCT_NAME)</string>
	<key>CFBundleIdentifier</key>
	<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
	<key>CFBundleVersion</key>
	<string>$(CURRENT_PROJECT_VERSION)</string>
	<key>CFBundleShortVersionString</key>
	<string>$(MARKETING_VERSION)</string>
	<key>CFBundlePackageType</key>
	<string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
	<key>NSExtension</key>
	<dict>
		<key>NSExtensionPointIdentifier</key>
		<string>com.apple.widgetkit-extension</string>
	</dict>
</dict>
</plist>
`;
}

function widgetEntitlements() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.security.application-groups</key>
	<array>
		<string>${APP_GROUP}</string>
	</array>
</dict>
</plist>
`;
}

/** Adds the AppWidget receiver to the main application (idempotent). */
function addWidgetReceiver(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.receiver = app.receiver ?? [];
  if (app.receiver.some(r => r.$?.['android:name'] === ANDROID_PROVIDER)) {
    return manifest;
  }
  app.receiver.push({
    $: {
      'android:name': ANDROID_PROVIDER,
      'android:exported': 'true',
      'android:label': 'Octop',
    },
    'intent-filter': [
      {
        action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
      },
    ],
    'meta-data': [
      {
        $: {
          'android:name': 'android.appwidget.provider',
          'android:resource': '@xml/octop_widget_info',
        },
      },
    ],
  });
  return manifest;
}

function writeFile(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function withAndroidWidgetFiles(config) {
  return withDangerousMod(config, [
    'android',
    modConfig => {
      const root = modConfig.modRequest.platformProjectRoot;
      const main = path.join(root, 'app', 'src', 'main');
      writeFile(
        path.join(main, 'java', 'com', 'tencent', 'octopbot', 'widget', 'OctopWidgetProvider.kt'),
        readSource('OctopWidgetProvider.kt'),
      );
      writeFile(
        path.join(main, 'res', 'layout', 'octop_widget.xml'),
        readSource('octop_widget.xml'),
      );
      writeFile(
        path.join(main, 'res', 'xml', 'octop_widget_info.xml'),
        readSource('octop_widget_info.xml'),
      );
      writeFile(
        path.join(main, 'res', 'values', 'octop_widget_strings.xml'),
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="octop_widget_description">New conversation, pending approvals and recent threads</string>
</resources>
`,
      );
      return modConfig;
    },
  ]);
}

function withIosWidgetTarget(config) {
  return withXcodeProject(config, modConfig => {
    const platformRoot = modConfig.modRequest.platformProjectRoot;
    const widgetDir = path.join(platformRoot, WIDGET_NAME);
    writeFile(path.join(widgetDir, 'OctopWidget.swift'), readSource('OctopWidget.swift'));
    writeFile(path.join(widgetDir, 'Info.plist'), widgetInfoPlist());
    writeFile(path.join(widgetDir, 'OctopWidget.entitlements'), widgetEntitlements());

    const project = modConfig.modResults;
    if (project.pbxTargetByName(WIDGET_NAME)) {
      return modConfig;
    }
    const bundleId = modConfig.ios?.bundleIdentifier ?? 'com.tencent.octopbot';
    const files = ['OctopWidget.swift', 'Info.plist', 'OctopWidget.entitlements'];
    const group = project.addPbxGroup(files, WIDGET_NAME, WIDGET_NAME);
    const groups = project.hash.project.objects.PBXGroup;
    for (const key of Object.keys(groups)) {
      if (typeof groups[key] === 'object' && !groups[key].name && !groups[key].path) {
        project.addToPbxGroup(group.uuid, key);
      }
    }
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency = objects.PBXTargetDependency || {};
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
    const target = project.addTarget(WIDGET_NAME, 'app_extension', WIDGET_NAME);
    project.addBuildPhase(['OctopWidget.swift'], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const settings = configurations[key].buildSettings;
      if (!settings || settings.PRODUCT_NAME !== `"${WIDGET_NAME}"`) {
        continue;
      }
      settings.CLANG_ENABLE_MODULES = 'YES';
      settings.INFOPLIST_FILE = `"${WIDGET_NAME}/Info.plist"`;
      settings.CODE_SIGN_ENTITLEMENTS = `"${WIDGET_NAME}/OctopWidget.entitlements"`;
      settings.CODE_SIGN_STYLE = 'Automatic';
      settings.CURRENT_PROJECT_VERSION = `"${modConfig.ios?.buildNumber || '1'}"`;
      settings.MARKETING_VERSION = `"${modConfig.version || '1.0.0'}"`;
      settings.PRODUCT_BUNDLE_IDENTIFIER = `"${bundleId}.widget"`;
      settings.SWIFT_VERSION = '5.0';
      settings.TARGETED_DEVICE_FAMILY = '"1,2"';
      settings.IPHONEOS_DEPLOYMENT_TARGET = '16.4';
    }
    return modConfig;
  });
}

function withWidgets(config) {
  // iOS widget target is opt-in: free Apple ID re-signing counts each
  // appex against the 3-app limit and cannot provision the App Group
  // entitlement, which made the unsigned IPA uninstallable. Set
  // OCTOPBOT_IOS_EXTENSIONS=1 at prebuild to bring the widget back.
  // eslint-disable-next-line no-undef -- config plugins run in Node
  if (process.env.OCTOPBOT_IOS_EXTENSIONS === '1') {
    config = withEntitlementsPlist(config, modConfig => {
      const key = 'com.apple.security.application-groups';
      const existing = modConfig.modResults[key];
      const groups = Array.isArray(existing) ? existing : [];
      if (!groups.includes(APP_GROUP)) {
        modConfig.modResults[key] = [...groups, APP_GROUP];
      }
      return modConfig;
    });
    config = withIosWidgetTarget(config);
  }
  config = withAndroidManifest(config, modConfig => {
    modConfig.modResults = addWidgetReceiver(modConfig.modResults);
    return modConfig;
  });
  config = withAndroidWidgetFiles(config);
  return config;
}

module.exports = withWidgets;
module.exports.APP_GROUP = APP_GROUP;
module.exports.ANDROID_PROVIDER = ANDROID_PROVIDER;
module.exports.addWidgetReceiver = addWidgetReceiver;
module.exports.widgetEntitlements = widgetEntitlements;
