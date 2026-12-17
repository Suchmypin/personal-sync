import Foundation

final class PinnedFetch: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var trust: ServerTrust?
    private var connection: URLSession?

    static func setTrust(_ value: ServerTrust?) {
        lock.lock()
        trust = value
        lock.unlock()
    }

    static func trust(for url: URL?) -> ServerTrust? {
        lock.lock()
        defer { lock.unlock() }
        guard let url, let trust, trust.matches(url) else { return nil }
        return trust
    }

    override class func canInit(with request: URLRequest) -> Bool {
        trust(for: request.url) != nil
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let trust = Self.trust(for: request.url) else {
            client?.urlProtocol(self, didFailWithError: URLError(.serverCertificateUntrusted))
            return
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = []
        let session = URLSession(configuration: configuration, delegate: Stream(owner: self, trust: trust), delegateQueue: nil)
        connection = session
        session.dataTask(with: request).resume()
        session.finishTasksAndInvalidate()
    }

    override func stopLoading() {
        connection?.invalidateAndCancel()
        connection = nil
    }

    private final class Stream: ServerSessionDelegate, URLSessionDataDelegate, @unchecked Sendable {
        private weak var owner: PinnedFetch?

        init(owner: PinnedFetch, trust: ServerTrust) {
            self.owner = owner
            super.init(trust: trust)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            guard let owner else { completionHandler(.cancel); return }
            owner.client?.urlProtocol(owner, didReceive: response, cacheStoragePolicy: .notAllowed)
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            guard let owner else { return }
            owner.client?.urlProtocol(owner, didLoad: data)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            guard let owner else { return }
            if let error { owner.client?.urlProtocol(owner, didFailWithError: error) }
            else { owner.client?.urlProtocolDidFinishLoading(owner) }
        }
    }
}
