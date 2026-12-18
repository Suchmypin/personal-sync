import Foundation
import Security

struct Connection: Decodable {
    let base: URL
    let token: String
    let pin: String?

    private enum CodingKeys: String, CodingKey {
        case base = "url"
        case token
        case pin = "tls_spki_sha256"
    }

    var displayEndpoint: String? {
        guard let parts = URLComponents(url: base, resolvingAgainstBaseURL: false),
              let host = parts.host, !host.isEmpty else { return nil }

        let address = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return "\(address):\(parts.port ?? 443)"
    }

    static var groups: [String] {
        let group = "group.app.personalsync.shared"
        let signingTeam = Bundle.main.bundleIdentifier?.split(separator: ".").first {
            $0.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil
        }
        return signingTeam.map { [group + "." + String($0), group] } ?? [group]
    }

    static func load() -> Self? {
        let key = Data("personal-sync-session".utf8)
        for accessGroup in groups {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccessGroup as String: accessGroup,
                kSecAttrService as String: "personalsync-shared-v1:no-auth",
                kSecAttrAccount as String: key,
                kSecAttrGeneric as String: key,
                kSecReturnData as String: true,
            ]
            var item: CFTypeRef?
            if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
               let data = item as? Data,
               let value = try? JSONDecoder().decode(Self.self, from: data),
               value.base.scheme == "https" {
                return value
            }
        }
        return nil
    }

    func network(configuration: URLSessionConfiguration = .ephemeral) throws -> URLSession {
        let trust = pin.flatMap { ServerTrust(url: base, pin: $0) }
        if pin != nil && trust == nil { throw URLError(.serverCertificateUntrusted) }
        return URLSession(configuration: configuration, delegate: ServerSessionDelegate(trust: trust), delegateQueue: nil)
    }
}
