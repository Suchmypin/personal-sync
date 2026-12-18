const fs = require('node:fs');
const path = require('node:path');
const plist = require('@expo/plist').default;
const design = require('../ios-design.json');
const { withDangerousMod, withEntitlementsPlist, withXcodeProject } = require('@expo/config-plugins');
const { withShareExtensionXcodeProject } = require(
  'expo-sharing/plugin/build/ios/withShareExtensionXcodeProject',
);

function nativeDesignSource() {
  const colors = Object.entries(design.light).map(([name, light]) =>
    `    static let ${name} = adaptive(0x${light.slice(1)}, 0x${design.dark[name].slice(1)})`
  );
  const metrics = Object.entries(design.size).map(([name, value]) => `    static let ${name}: CGFloat = ${value}`);
  const icons = Object.entries(design.icons).map(([name, value]) =>
    `    static let ${name}Icon: CGFloat = ${value}`
  );
  return `// Generated from ios-design.json by the Expo config plugin.
import UIKit

enum LocalSyncDesign {
${[...colors, ...metrics, ...icons].join('\n')}

    private static func adaptive(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((rgb >> 16) & 255) / 255,
                green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255,
                alpha: 1
            )
        }
    }
}
`;
}

module.exports = function withIosFileShare(config) {
  const targetName = 'PersonalSyncShare';
  const trustSource = 'ServerTrust.swift';
  const sharedAppGroup = 'SharedAppGroup.swift';
  const shareDesign = 'ShareDesign.swift';
  const shareSources = ['FileShareController.swift', 'Connection.swift', trustSource, sharedAppGroup, shareDesign, 'LocalSyncIcon.swift'];

  const groups = 'com.apple.security.application-groups';
  const group = 'group.app.personalsync.shared';
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[groups] = [...new Set([...(mod.modResults[groups] ?? []), group])];
    return mod;
  });
  const settings = config.ios?.infoPlist ?? {};
  const xml = {
    CFBundleDisplayName: 'LocalSync',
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
  if (settings.NSLocalNetworkUsageDescription) {
    xml.NSLocalNetworkUsageDescription = settings.NSLocalNetworkUsageDescription;
  }
  config = withDangerousMod(config, ['ios', (mod) => {
    const target = path.join(mod.modRequest.platformProjectRoot, targetName);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'Info.plist'), plist.build(xml));
    fs.writeFileSync(path.join(target, targetName + '.entitlements'), plist.build({ [groups]: [group] }));
    fs.writeFileSync(path.join(target, shareDesign), nativeDesignSource());
    for (const file of shareSources) {
      if (file === shareDesign) continue;
      const source = [trustSource, sharedAppGroup].includes(file) ? '../modules/attachment-clipboard/ios' : '.';
      fs.copyFileSync(path.join(__dirname, source, file), path.join(target, file));
    }
    return mod;
  }]);
  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const app = project.getFirstTarget();
    const uuid = project.findTargetKey(targetName);
    if (!uuid) throw new Error(`Missing iOS extension target ${targetName}`);
    const objects = project.hash.project.objects;
    const dependencies = objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const linked = app.firstTarget.dependencies.some(({ value }) => dependencies[value]?.target === uuid);
    if (!linked) project.addTargetDependency(app.uuid, [uuid]);
    return mod;
  });
  return withShareExtensionXcodeProject(config, {
    targetName,
    bundleIdentifier: config.ios.bundleIdentifier + '.share',
    deploymentTarget: '16.4',
    shareExtensionFiles: {
      swiftFiles: shareSources, intentFiles: [], assetDirectories: [],
    },
  });
};
