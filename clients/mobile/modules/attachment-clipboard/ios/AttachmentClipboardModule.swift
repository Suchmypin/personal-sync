import ExpoModulesCore
import Foundation
import UIKit
import UniformTypeIdentifiers

public final class AttachmentClipboardModule: Module {
    public func definition() -> ModuleDefinition {
        Name("AttachmentClipboard")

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
}

private final class ClipboardFileException: Exception {
    override var reason: String { "Не удалось открыть файл для копирования." }
}
