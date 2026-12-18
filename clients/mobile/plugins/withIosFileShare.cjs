const fs = require('node:fs');
const path = require('node:path');
const plist = require('@expo/plist').default;
const design = require('../ios-design.json');
const { IOSConfig, withDangerousMod, withEntitlementsPlist, withXcodeProject } = require('@expo/config-plugins');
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
  const widgetTarget = 'PersonalSyncWidget';
  const source = 'FileShareController.swift';
  const trustSource = 'ServerTrust.swift';
  const sharedAppGroup = 'SharedAppGroup.swift';
  const connection = 'Connection.swift';
  const icons = 'LocalSyncIcon.swift';
  const widgetIcons = 'WidgetIcon.swift';
  const widgetCopies = { [widgetIcons]: icons, 'WidgetConnection.swift': connection, 'WidgetServerTrust.swift': trustSource, 'WidgetAppGroup.swift': sharedAppGroup };
  const shareDesign = 'ShareDesign.swift';
  const widgetDesign = 'WidgetDesign.swift';
  const shareSources = [source, connection, trustSource, sharedAppGroup, shareDesign, icons];
  const widgetSources = ['ClipboardWidget.swift', 'CopyLatestIntent.swift', ...Object.keys(widgetCopies), widgetDesign];
  const hostSources = {
    'HostCopyLatestIntent.swift': 'CopyLatestIntent.swift',
    'HostWidgetConnection.swift': connection,
    'HostWidgetServerTrust.swift': trustSource,
    'HostWidgetAppGroup.swift': sharedAppGroup,
  };
  const pathToSource = (file) => path.join(__dirname,
    [trustSource, sharedAppGroup].includes(file) ? '../modules/attachment-clipboard/ios' : '.', file);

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
  const widgetPlist = {
    ...xml,
    NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: false },
  };
  config = withDangerousMod(config, ['ios', (mod) => {
    for (const [name, info, sources] of [
      [targetName, xml, shareSources],
      [widgetTarget, widgetPlist, widgetSources],
    ]) {
      const target = path.join(mod.modRequest.platformProjectRoot, name);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'Info.plist'), plist.build(info));
      fs.writeFileSync(path.join(target, name + '.entitlements'), plist.build({ [groups]: [group] }));
      for (const file of sources) {
        if (file === shareDesign || file === widgetDesign) {
          fs.writeFileSync(path.join(target, file), nativeDesignSource());
          continue;
        }
        const shared = widgetCopies[file] ?? file;
        fs.copyFileSync(pathToSource(shared), path.join(target, file));
      }
    }
    return mod;
  }]);
  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const app = project.getFirstTarget();
    const hostGroup = mod.modRequest.projectName;
    for (const [file, source] of Object.entries(hostSources)) {
      fs.copyFileSync(pathToSource(source), path.join(mod.modRequest.platformProjectRoot, hostGroup, file));
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: `${hostGroup}/${file}`, groupName: hostGroup, project, targetUuid: app.uuid,
      });
    }

    const objects = project.hash.project.objects;
    const hostConfigurations = objects.XCConfigurationList[app.firstTarget.buildConfigurationList];
    for (const { value } of hostConfigurations.buildConfigurations) {
      const settings = objects.XCBuildConfiguration[value].buildSettings;
      const previous = settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS ?? '$(inherited)';
      const conditions = Array.isArray(previous) ? previous : previous.replace(/^"|"$/g, '').split(/\s+/);
      settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS = '"' + [...new Set([...conditions, 'LOCALSYNC_APP'])].join(' ') + '"';
    }
    const dependencies = objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const linked = new Set(app.firstTarget.dependencies.map(({ value }) => dependencies[value]?.target));
    for (const name of [targetName, widgetTarget]) {
      const uuid = project.findTargetKey(name);
      if (!uuid) throw new Error(`Missing iOS extension target ${name}`);
      if (!linked.has(uuid)) project.addTargetDependency(app.uuid, [uuid]);
    }
    return mod;
  });
  config = withShareExtensionXcodeProject(config, {
    targetName,
    bundleIdentifier: config.ios.bundleIdentifier + '.share',
    deploymentTarget: '16.4',
    shareExtensionFiles: {
      swiftFiles: shareSources, intentFiles: [], assetDirectories: [],
    },
  });
  return withShareExtensionXcodeProject(config, {
    targetName: widgetTarget,
    bundleIdentifier: config.ios.bundleIdentifier + '.widget',
    deploymentTarget: '17.0',
    shareExtensionFiles: { swiftFiles: widgetSources, intentFiles: [], assetDirectories: [] },
  });
};
