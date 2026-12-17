import CryptoKit
import Foundation
import Security

struct ServerTrust {
    let host: String
    let port: Int
    let digest: Data

    init?(url: URL, pin: String) {
        guard url.scheme == "https", let host = url.host, url.user == nil, url.password == nil,
              pin.utf8.count == 43,
              let digest = Data(base64Encoded: pin.replacingOccurrences(of: "-", with: "+")
                  .replacingOccurrences(of: "_", with: "/") + "="), digest.count == 32 else { return nil }
        self.host = host.lowercased()
        self.port = url.port ?? 443
        self.digest = digest
    }

    func matches(_ url: URL) -> Bool {
        url.scheme == "https" && url.host?.lowercased() == host && (url.port ?? 443) == port
    }

    func credential(for space: URLProtectionSpace) -> URLCredential? {
        guard space.host.lowercased() == host, space.port == port,
              let trust = space.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              let key = SecCertificateCopyKey(leaf),
              let attributes = SecKeyCopyAttributes(key) as? [String: Any],
              attributes[kSecAttrKeyType as String] as? String == kSecAttrKeyTypeECSECPrimeRandom as String,
              attributes[kSecAttrKeySizeInBits as String] as? Int == 256,
              let point = SecKeyCopyExternalRepresentation(key, nil) as Data?,
              point.count == 65, point.first == 4 else { return nil }
        // DER SubjectPublicKeyInfo header for an uncompressed P-256 public key.
        let prefix: [UInt8] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce,
                               0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
                               0x01, 0x07, 0x03, 0x42, 0x00]
        guard Data(SHA256.hash(data: Data(prefix) + point)) == digest,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else { return nil }
        return URLCredential(trust: trust)
    }
}

class ServerSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let trust: ServerTrust?

    init(trust: ServerTrust?) { self.trust = trust }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard let credential = trust.credential(for: challenge.protectionSpace) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, credential)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
