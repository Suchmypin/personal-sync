import AppIntents
import Foundation
import UIKit

private enum Feedback: String {
    case copied = "Скопировано"
    case sent = "Отправлено"
    case emptyFeed = "В ленте пока нет текста"
    case emptyClipboard = "Буфер пуст или вставка запрещена"
    case textTooLarge = "Текст превышает 256 КиБ"
    case disconnected = "Подключи LocalSync"
    case revoked = "Доступ отозван"
    case failed = "Сбой связи · повтори"
}

enum ClipboardWidgetStatus {
    private static let key = "localsync.widget.status"
    private static let expiryKey = "localsync.widget.expiry"

    private static var defaults: UserDefaults? {
        for group in Connection.groups where
            FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil {
            return UserDefaults(suiteName: group)
        }
        return nil
    }

    enum Tone { case success, warning, error }

    static var recent: (label: String, expires: Date, tone: Tone)? {
        guard let defaults, let label = defaults.string(forKey: key),
              let feedback = Feedback(rawValue: label) else { return nil }
        let expires = Date(timeIntervalSince1970: defaults.double(forKey: expiryKey))
        guard expires > .now else { return nil }
        let tone: Tone
        switch feedback {
        case .copied, .sent: tone = .success
        case .emptyFeed, .emptyClipboard, .textTooLarge, .disconnected: tone = .warning
        case .revoked, .failed: tone = .error
        }
        return (label, expires, tone)
    }

    fileprivate static func set(_ feedback: Feedback) {
        guard let defaults else { return }
        defaults.set(feedback.rawValue, forKey: key)
        defaults.set(Date().timeIntervalSince1970 + 120, forKey: expiryKey)
    }
}

private struct WidgetAPI {
    let source: Connection
    let network: URLSession

    init(_ source: Connection) throws {
        self.source = source
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 8
        self.network = try source.network(configuration: config)
    }

    private func request(_ path: String, query: [URLQueryItem] = [], body: Data? = nil) async throws -> (Data, Int) {
        let endpoint = source.base.appendingPathComponent(path)
        guard var parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else {
            throw URLError(.badURL)
        }
        if !query.isEmpty { parts.queryItems = query }
        guard let url = parts.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + source.token, forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await network.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if response.statusCode == 401 { throw URLError(.userAuthenticationRequired) }
        return (data, response.statusCode)
    }

    private struct Entry: Decodable { let text: String }
    private struct Page: Decodable {
        struct Event: Decodable { let entry: Entry }
        let events: [Event]
        let next_cursor: String
        let history_revision: String
        let has_more: Bool
    }

    func latest() async throws -> String? {
        let decoder = JSONDecoder()
        let (data, status) = try await request("v1/entries/latest")
        switch status {
        case 200: return try decoder.decode(Entry.self, from: data).text
        case 204: return nil
        case 404: break
        default: throw URLError(.badServerResponse)
        }

        // Compatibility with a server installed before the latest-entry endpoint.
        let deadline = ContinuousClock.now + .seconds(8)
        var after = "0"
        var latest: String?
        var revision: String?
        while ContinuousClock.now < deadline {
            let (data, status) = try await request("v1/changes", query: [.init(name: "after", value: after)])
            guard status == 200 else { throw URLError(.badServerResponse) }
            let page = try decoder.decode(Page.self, from: data)
            if let revision, revision != page.history_revision {
                throw URLError(.dataNotAllowed)
            }
            revision = page.history_revision
            latest = page.events.last?.entry.text ?? latest
            if !page.has_more { return latest }
            guard page.next_cursor != after else { throw URLError(.badServerResponse) }
            after = page.next_cursor
        }
        throw URLError(.timedOut)
    }

    func send(_ text: String) async throws {
        let payload = try JSONSerialization.data(withJSONObject: [
            "id": UUID().uuidString.lowercased(), "kind": "text", "text": text,
        ])
        let (_, status) = try await request("v1/entries", body: payload)
        guard status == 200 || status == 201 else { throw URLError(.badServerResponse) }
    }
}

private func showFailure(_ error: Error) {
    ClipboardWidgetStatus.set((error as? URLError)?.code == .userAuthenticationRequired ? .revoked : .failed)
}

struct CopyLatestIntent: AppIntent {
    static var title: LocalizedStringResource = "Копировать последнее"
    static var openAppWhenRun: Bool = false

    @MainActor
    func perform() async throws -> some IntentResult {
        guard let connection = Connection.load() else {
            ClipboardWidgetStatus.set(.disconnected)
            return .result()
        }
        do {
            let api = try WidgetAPI(connection)
            defer { api.network.finishTasksAndInvalidate() }
            if let text = try await api.latest() {
                UIPasteboard.general.string = text
                ClipboardWidgetStatus.set(.copied)
            } else {
                ClipboardWidgetStatus.set(.emptyFeed)
            }
        } catch { showFailure(error) }
        return .result()
    }
}

struct SendClipboardIntent: AppIntent {
    static var title: LocalizedStringResource = "Отправить из буфера"
    static var openAppWhenRun: Bool = false

    @MainActor
    func perform() async throws -> some IntentResult {
        guard let connection = Connection.load() else {
            ClipboardWidgetStatus.set(.disconnected)
            return .result()
        }
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            ClipboardWidgetStatus.set(.emptyClipboard)
            return .result()
        }
        guard text.utf8.count <= 256 * 1024 else {
            ClipboardWidgetStatus.set(.textTooLarge)
            return .result()
        }
        do {
            let api = try WidgetAPI(connection)
            defer { api.network.finishTasksAndInvalidate() }
            try await api.send(text)
            ClipboardWidgetStatus.set(.sent)
        } catch { showFailure(error) }
        return .result()
    }
}
