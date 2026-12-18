import type { AndroidManifest } from 'expo/config-plugins';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withWidgets = require('../with-widgets') as {
  APP_GROUP: string;
  ANDROID_PROVIDER: string;
  addWidgetReceiver: (manifest: AndroidManifest) => AndroidManifest;
  widgetEntitlements: () => string;
};

function manifest(): AndroidManifest {
  return {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      application: [{ $: { 'android:name': '.MainApplication' } }],
    },
  } as AndroidManifest;
}

describe('withWidgets', () => {
  it('adds the AppWidget receiver once', () => {
    const once = withWidgets.addWidgetReceiver(manifest());
    const twice = withWidgets.addWidgetReceiver(once);
    const receivers = twice.manifest.application?.[0].receiver ?? [];
    expect(receivers).toHaveLength(1);
    expect(receivers[0].$['android:name']).toBe(withWidgets.ANDROID_PROVIDER);
    const meta = (receivers[0] as unknown as Record<string, { $: Record<string, string> }[]>)[
      'meta-data'
    ];
    expect(meta?.[0].$['android:resource']).toBe('@xml/octop_widget_info');
  });

  it('entitlements carry the shared App Group', () => {
    expect(withWidgets.widgetEntitlements()).toContain(withWidgets.APP_GROUP);
    expect(withWidgets.APP_GROUP).toBe('group.com.tencent.octopbot');
  });
});
