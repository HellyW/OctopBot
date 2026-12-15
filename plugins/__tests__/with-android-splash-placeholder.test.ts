import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConfigPlugin, ExportedConfig, ExportedConfigWithProps } from 'expo/config-plugins';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withAndroidSplashPlaceholder = require('../with-android-splash-placeholder') as ConfigPlugin;

function runDangerousMod(config: ExportedConfig, projectRoot: string) {
  const mod = config.mods?.android?.dangerous;
  expect(mod).toBeDefined();
  const payload: ExportedConfigWithProps<unknown> = {
    ...config,
    modResults: undefined,
    modRequest: {
      projectRoot,
      platformProjectRoot: path.join(projectRoot, 'android'),
      modName: 'dangerous',
      platform: 'android',
      introspect: false,
    },
    modRawConfig: { name: 'Octop', slug: 'OctopBot' },
  };
  return mod!(payload);
}

describe('withAndroidSplashPlaceholder', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'octop-splash-test-'));
    fs.mkdirSync(path.join(tmpDir, 'android/app/src/main/res'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes a transparent placeholder drawable when no splashscreen_logo exists', async () => {
    const config = withAndroidSplashPlaceholder({ name: 'Octop', slug: 'OctopBot' });
    await runDangerousMod(config, tmpDir);

    const xmlPath = path.join(tmpDir, 'android/app/src/main/res/drawable/splashscreen_logo.xml');
    expect(fs.existsSync(xmlPath)).toBe(true);
    expect(fs.readFileSync(xmlPath, 'utf8')).toContain('@android:color/transparent');
  });

  it('does not write a placeholder when a splashscreen_logo PNG already exists', async () => {
    const mdpiDir = path.join(tmpDir, 'android/app/src/main/res/drawable-mdpi');
    fs.mkdirSync(mdpiDir, { recursive: true });
    fs.writeFileSync(path.join(mdpiDir, 'splashscreen_logo.png'), 'fake-png');

    const config = withAndroidSplashPlaceholder({ name: 'Octop', slug: 'OctopBot' });
    await runDangerousMod(config, tmpDir);

    const xmlPath = path.join(tmpDir, 'android/app/src/main/res/drawable/splashscreen_logo.xml');
    expect(fs.existsSync(xmlPath)).toBe(false);
  });
});
