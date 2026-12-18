import AppIntents
import Foundation
import UIKit

enum WidgetCopyFeedback: String {
    case copied = "Скопировано"
    case empty = "В ленте нет текста"
    case disconnected = "Подключи LocalSync"
    case revoked = "Доступ отозван"
    case failed = "Сбой связи"
    case clipboardUnavailable = "Буфер недоступен"

    private static let key = "widget.copyResult"
    private static var defaults: UserDefaults {
        SharedAppGroup.identifiers.first.flatMap { UserDefaults(suiteName: $0) } ?? .standard
    }
    private struct Result: Codable {
        let value: String
        let validUntil: Date
    }

    static var recent: (feedback: Self, validUntil: Date)? {
        guard let data = defaults.data(forKey: key),
              let result = try? JSONDecoder().decode(Result.self, from: data),
              result.validUntil > .now, let feedback = Self(rawValue: result.value) else { return nil }
        return (feedback, result.validUntil)
    }

    func record() {
        let result = Result(value: rawValue, validUntil: .now.addingTimeInterval(30))
        if let data = try? JSONEncoder().encode(result) {
            Self.defaults.set(data, forKey: Self.key)
        }
    }
}

@available(iOS 17.0, *)
struct CopyLatestIntent: AppIntent {
    static let title: LocalizedStringResource = "Копировать последнее"
    static let openAppWhenRun = false
    static let isDiscoverable = false

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground(.dynamic) }

    private struct TextEntry: Decodable {
        let text: String
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let outcome = await copyLatest()
        outcome.record()
        return .result()
    }

    @MainActor
    private func copyLatest() async -> WidgetCopyFeedback {
        guard let connection = Connection.load() else { return .disconnected }

        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5
        configuration.timeoutIntervalForResource = 8

        do {
            let session = try connection.network(configuration: configuration)
            defer { session.finishTasksAndInvalidate() }
            let url = connection.base.appendingPathComponent("v1/entries/latest")
            var request = URLRequest(url: url)
            request.setValue("Bearer " + connection.token, forHTTPHeaderField: "Authorization")
            let (data, response) = try await session.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200:
                let entry = try JSONDecoder().decode(TextEntry.self, from: data)
                guard !entry.text.isEmpty else { return .empty }
                let pasteboard = UIPasteboard.general
                let before = pasteboard.changeCount
                pasteboard.string = entry.text
                // UIKit can defer the change count update until the end of the run loop.
                try await Task.sleep(for: .milliseconds(150))
                return pasteboard.changeCount != before ? .copied : .clipboardUnavailable
            case 204: return .empty
            case 401: return .revoked
            default: return .failed
            }
        } catch {
            return .failed
        }
    }
}


#if LOCALSYNC_APP
// Allows WidgetKit to dispatch to the app process in the background on older iOS releases.
@available(iOS 17.0, *)
@available(*, deprecated)
extension CopyLatestIntent: ForegroundContinuableIntent {}
#endif
