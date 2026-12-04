const { AndroidConfig, withAndroidManifest, withAppBuildGradle } = require('@expo/config-plugins');

const TAG = 'gebeta-apk-updater';
const INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES';

// self-update for the direct-download APK (gebeta.app/downloads). Only active when prebuilding with
// APK_BUILD=1. play/eas builds must never set it: Google Play restricts REQUEST_INSTALL_PACKAGES.
// Without the flag this plugin changes nothing, and the app keeps the Play update flow.
let warned = false;

module.exports = function withApkUpdater(config) {
  if (process.env.APK_BUILD !== '1') return config;

  if (!warned) {
    warned = true;
    console.warn(
      `\n[${TAG}] APK_BUILD=1: adding ${INSTALL_PERMISSION}, the update file provider and receiver.\n` +
        `[${TAG}] This android/ folder is for the direct-download APK ONLY. bundleRelease (AAB) is blocked.\n`
    );
  }

  const pkg = config.android?.package;
  if (!pkg) throw new Error(`[${TAG}] android.package is required`);

  config = withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] ?? [];
    if (!manifest['uses-permission'].some((p) => p.$['android:name'] === INSTALL_PERMISSION)) {
      manifest['uses-permission'].push({ $: { 'android:name': INSTALL_PERMISSION } });
    }

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);

    const providerName = 'expo.modules.apkupdater.ApkFileProvider';
    app.provider = (app.provider ?? []).filter((p) => p.$['android:name'] !== providerName);
    app.provider.push({
      $: {
        'android:name': providerName,
        'android:authorities': `${pkg}.apkupdater`,
        'android:exported': 'false',
        'android:grantUriPermissions': 'true',
      },
    });

    const receiverName = 'expo.modules.apkupdater.ApkUpdatedReceiver';
    app.receiver = (app.receiver ?? []).filter((r) => r.$['android:name'] !== receiverName);
    app.receiver.push({
      $: { 'android:name': receiverName, 'android:exported': 'false' },
      'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } }] }],
    });

    return config;
  });

  // an android/ folder prebuilt for the APK must never produce a Play AAB (it carries the restricted
  // permission). a clean prebuild without APK_BUILD removes this guard together with everything else.
  config = withAppBuildGradle(config, (config) => {
    if (!config.modResults.contents.includes(TAG)) {
      config.modResults.contents += `
// @generated ${TAG} guard
tasks.matching { it.name == "bundleRelease" }.configureEach {
    doFirst {
        throw new GradleException("This android/ folder was prebuilt with APK_BUILD=1 (direct-download APK). " +
            "It contains REQUEST_INSTALL_PACKAGES, which must not go to Google Play. " +
            "Run 'npx expo prebuild -p android --clean' WITHOUT APK_BUILD before building an AAB.")
    }
}
`;
    }
    return config;
  });

  return config;
};
