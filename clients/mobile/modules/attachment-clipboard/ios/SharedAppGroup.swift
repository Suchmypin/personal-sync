import Foundation

enum SharedAppGroup {
    private static let base = "group.app.personalsync.shared"

    static let identifiers: [String] = {
        let bundle = Bundle.main
        let teams = bundle.bundleIdentifier?.split(separator: ".").filter {
            $0.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil
        } ?? []
        let candidates = provisionedGroups(in: bundle) + teams.map { base + "." + String($0) } + [base]
        var seen = Set<String>()
        return candidates.filter {
            ($0 == base || $0.hasPrefix(base + ".")) && seen.insert($0).inserted &&
                FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) != nil
        }
    }()

    // A re-signer can suffix the group even when the bundle identifier has no team suffix.
    // The profile provides candidates. iOS checks actual access when resolving the container.
    private static func provisionedGroups(in bundle: Bundle) -> [String] {
        let profileURL = bundle.bundleURL.appendingPathComponent("embedded.mobileprovision")
        guard let profile = try? Data(contentsOf: profileURL),
              let start = profile.range(of: Data("<?xml".utf8)),
              let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex),
              let plist = try? PropertyListSerialization.propertyList(
                from: profile.subdata(in: start.lowerBound..<end.upperBound), format: nil
              ) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any] else { return [] }
        return entitlements["com.apple.security.application-groups"] as? [String] ?? []
    }
}
