const fs = require('node:fs');
const path = require('node:path');
const plist = require('@expo/plist').default;
const { withDangerousMod, withEntitlementsPlist } = require('@expo/config-plugins');
const { withShareExtensionXcodeProject } = require(
  'expo-sharing/plugin/build/ios/withShareExtensionXcodeProject',
);

module.exports = function withIosFileShare(config) {
  const targetName = 'PersonalSyncShare';
  const source = 'FileShareController.swift';
  const groups = 'com.apple.security.application-groups';
  const group = 'group.app.personalsync.shared';
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[groups] = [...new Set([...(mod.modResults[groups] ?? []), group])];
    return mod;
  });
  const settings = config.ios?.infoPlist ?? {};
  const lan = process.env.EXPO_PUBLIC_PERSONAL_SYNC_LAN_HOST;
  const xml = {
    CFBundleDisplayName: 'Personal Sync',
    CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
    CFBundleExecutable: '$(EXECUTABLE_NAME)',
    CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: '$(PRODUCT_NAME)',
    CFBundlePackageType: 'XPC!',
    CFBundleShortVersionString: '$(MARKETING_VERSION)',
    CFBundleVersion: '$(CURRENT_PROJECT_VERSION)',
    NSExtension: {
      NSExtensionPointIdentifier: 'com.apple.share-services',
      NSExtensionPrincipalClass: '$(PRODUCT_MODULE_NAME).FileShareController',
      NSExtensionAttributes: {
        NSExtensionActivationRule: {
          NSExtensionActivationDictionaryVersion: 2,
          NSExtensionActivationSupportsImageWithMaxCount: 10,
          NSExtensionActivationSupportsMovieWithMaxCount: 10,
          NSExtensionActivationSupportsFileWithMaxCount: 10,
          NSExtensionActivationSupportsAttachmentsWithMaxCount: 10,
          NSExtensionActivationSupportsText: true,
          NSExtensionActivationSupportsWebURLWithMaxCount: 1,
        },
      },
    },
  };
  if (lan && settings.NSAppTransportSecurity) {
    Object.assign(xml, {
      PersonalSyncLanHost: lan,
      NSAppTransportSecurity: settings.NSAppTransportSecurity,
      NSLocalNetworkUsageDescription: settings.NSLocalNetworkUsageDescription,
    });
  }
  config = withDangerousMod(config, ['ios', (mod) => {
    const target = path.join(mod.modRequest.platformProjectRoot, targetName);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'Info.plist'), plist.build(xml));
    fs.writeFileSync(path.join(target, targetName + '.entitlements'), plist.build({ [groups]: [group] }));
    fs.copyFileSync(path.join(__dirname, source), path.join(target, source));
    return mod;
  }]);
  return withShareExtensionXcodeProject(config, {
    targetName,
    bundleIdentifier: config.ios.bundleIdentifier + '.share',
    deploymentTarget: '16.4',
    shareExtensionFiles: {
      swiftFiles: [source], intentFiles: [], assetDirectories: [],
    },
  });
};
