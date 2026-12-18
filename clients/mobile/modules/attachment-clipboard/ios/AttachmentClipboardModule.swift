import Expo
import ExpoModulesCore
import Foundation
import UIKit
import UniformTypeIdentifiers
import WidgetKit

public final class AttachmentClipboardModule: Module {
    @MainActor private var uploads: [String: Task<[String: Any], Error>] = [:]

    public func definition() -> ModuleDefinition {
        Name("AttachmentClipboard")

        AsyncFunction("sharedAppGroups") {
            SharedAppGroup.identifiers
        }

        AsyncFunction("reloadClipboardWidget") {
            WidgetCenter.shared.reloadTimelines(ofKind: "LocalSyncClipboard")
        }

        AsyncFunction("setServerTrust") { (address: String?, pin: String?) async throws in
            await ExpoFetchCustomExtension.setCustomURLSessionConfigurationProvider {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [PinnedFetch.self]
                return config
            }
            if let address, let pin {
                guard let url = URL(string: address), let trust = ServerTrust(url: url, pin: pin) else {
                    throw URLError(.serverCertificateUntrusted)
                }
                PinnedFetch.setTrust(trust)
            } else {
                PinnedFetch.setTrust(nil)
            }
        }

        AsyncFunction("uploadToPinnedServer") { (id: String, uri: URL, url: URL, headers: [String: String]) async throws in
            try await self.upload(id: id, file: uri, url: url, headers: headers)
        }

        AsyncFunction("cancelUpload") { (id: String) async in
            await self.cancelUpload(id)
        }

        AsyncFunction("copyFile") { (uri: String) in
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("received", isDirectory: true)
                .resolvingSymlinksInPath().standardizedFileURL
            guard let input = URL(string: uri), input.isFileURL else {
                throw ClipboardFileException()
            }
            let file = input.resolvingSymlinksInPath().standardizedFileURL
            guard file.path.hasPrefix(caches.path + "/"),
                  (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
                throw ClipboardFileException()
            }
            let type = UTType(filenameExtension: file.pathExtension) ?? .data
            let provider = NSItemProvider()
            provider.suggestedName = file.lastPathComponent
            provider.registerFileRepresentation(forTypeIdentifier: type.identifier,
                                                fileOptions: [], visibility: .all) { completion in
                completion(file, false, nil)
                return nil
            }
            UIPasteboard.general.setItemProviders([provider], localOnly: true, expirationDate: nil)
        }.runOnQueue(.main)
    }

    @MainActor private func upload(id: String, file: URL, url: URL, headers: [String: String]) async throws -> [String: Any] {
        guard file.isFileURL, let trust = PinnedFetch.trust(for: url) else {
            throw URLError(.serverCertificateUntrusted)
        }
        let task = Task {
            var request = URLRequest(url: url, timeoutInterval: 120)
            request.httpMethod = "PUT"
            request.allHTTPHeaderFields = headers
            let session = URLSession(configuration: .ephemeral, delegate: ServerSessionDelegate(trust: trust), delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }
            let (data, response) = try await session.upload(for: request, fromFile: file)
            guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            return ["status": response.statusCode, "body": String(decoding: data, as: UTF8.self)] as [String: Any]
        }
        uploads[id] = task
        defer { uploads[id] = nil }
        return try await task.value
    }

    @MainActor private func cancelUpload(_ id: String) { uploads[id]?.cancel() }
}

private final class ClipboardFileException: Exception {
    override var reason: String { "Не удалось открыть файл для копирования." }
}
