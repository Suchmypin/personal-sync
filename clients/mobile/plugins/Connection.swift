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

    static func load() -> Self? {
        // The app process can read its primary session even if no shared group was granted.
        if Bundle.main.bundleURL.pathExtension == "app",
           let connection = read(service: "app:no-auth") {
            return connection
        }
        for group in SharedAppGroup.identifiers {
            if let connection = read(service: "personalsync-shared-v1:no-auth", group: group) {
                return connection
            }
        }
        return nil
    }

    private static func read(service: String, group: String? = nil) -> Self? {
        let key = Data("personal-sync-session".utf8)
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
        ]
        if let group { query[kSecAttrAccessGroup as String] = group }
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let value = try? JSONDecoder().decode(Self.self, from: data),
              value.base.scheme == "https" else { return nil }
        return value
    }

    func network(configuration: URLSessionConfiguration = .ephemeral) throws -> URLSession {
        let trust = pin.flatMap { ServerTrust(url: base, pin: $0) }
        if pin != nil && trust == nil { throw URLError(.serverCertificateUntrusted) }
        return URLSession(configuration: configuration, delegate: ServerSessionDelegate(trust: trust), delegateQueue: nil)
    }
}
