import Foundation
import ImageIO
import Security
import UIKit
import UniformTypeIdentifiers

private let maxBytes = 64 * 1024 * 1024

private struct ShareFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

private struct Connection: Decodable {
    let base: URL
    let token: String

    private enum CodingKeys: String, CodingKey {
        case base = "url"
        case token
    }

    static func load() -> Self? {
        let group = "group.app.personalsync.shared"
        let signingTeam = Bundle.main.bundleIdentifier?.split(separator: ".").first {
            $0.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil
        }
        let groups = signingTeam.map { [group + "." + String($0), group] } ?? [group]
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
               let value = try? JSONDecoder().decode(Self.self, from: data) {
                return value
            }
        }
        return nil
    }
}

private struct Attachment {
    let id: UUID
    let url: URL
    let name: String
}

private enum SharedItem {
    case file(Attachment)
    case text(id: UUID, value: String)

    func removeTemporaryFile() {
        if case .file(let attachment) = self {
            try? FileManager.default.removeItem(at: attachment.url)
        }
    }
}

private final class BlockRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class FileShareController: UIViewController {
    private let titleLabel = UILabel()
    private let status = UILabel()
    private let preview = UIStackView()
    private let activity = UIActivityIndicatorView(style: .medium)
    private let indicator = UIProgressView(progressViewStyle: .default)
    private let send = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private let network = URLSession(configuration: .ephemeral, delegate: BlockRedirects(), delegateQueue: nil)
    private var items: [SharedItem] = []
    private var progress: Task<Void, Never>?
    private var didPrepare = false

    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 380, height: 480)
        view.backgroundColor = .systemGroupedBackground
        titleLabel.text = "LocalSync"
        titleLabel.font = .preferredFont(forTextStyle: .title2)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 0
        status.numberOfLines = 0
        status.textColor = .secondaryLabel
        status.font = .preferredFont(forTextStyle: .footnote)
        status.adjustsFontForContentSizeCategory = true
        let accent = UIColor(red: 0.09, green: 0.31, blue: 0.65, alpha: 1)
        var sendStyle = UIButton.Configuration.filled()
        sendStyle.title = "Отправить"
        sendStyle.image = UIImage(systemName: "arrow.up")
        sendStyle.imagePadding = 8
        sendStyle.cornerStyle = .large
        sendStyle.baseBackgroundColor = accent
        sendStyle.baseForegroundColor = .white
        sendStyle.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
        send.configuration = sendStyle
        var cancelStyle = UIButton.Configuration.gray()
        cancelStyle.title = "Закрыть"
        cancelStyle.cornerStyle = .large
        cancelStyle.contentInsets = sendStyle.contentInsets
        cancel.configuration = cancelStyle
        preview.axis = .vertical
        preview.spacing = 8
        preview.isLayoutMarginsRelativeArrangement = true
        preview.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        preview.backgroundColor = .secondarySystemGroupedBackground
        preview.layer.cornerRadius = 14
        preview.isHidden = true
        indicator.progressTintColor = accent
        indicator.isHidden = true
        send.addTarget(self, action: #selector(startUpload), for: .touchUpInside)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let content = UIStackView(arrangedSubviews: [titleLabel, preview])
        content.axis = .vertical
        content.spacing = 12
        let statusRow = UIStackView(arrangedSubviews: [activity, status])
        statusRow.alignment = .center
        statusRow.spacing = 8
        let actions = UIStackView(arrangedSubviews: [cancel, send])
        actions.distribution = .fillEqually
        actions.spacing = 10
        let footer = UIStackView(arrangedSubviews: [statusRow, indicator, actions])
        footer.axis = .vertical
        footer.spacing = 12
        activity.hidesWhenStopped = true
        let scroll = UIScrollView()
        view.addSubview(scroll)
        view.addSubview(footer)
        scroll.addSubview(content)
        scroll.translatesAutoresizingMaskIntoConstraints = false
        content.translatesAutoresizingMaskIntoConstraints = false
        footer.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -12),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            content.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20),
            content.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40),
            footer.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            footer.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
            footer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
        send.isEnabled = false
        status.text = "Подготавливаем вложения…"
        activity.startAnimating()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didPrepare else { return }
        didPrepare = true
        guard Connection.load() != nil else {
            activity.stopAnimating()
            status.text = "Открой LocalSync и проверь подключение. Затем повтори отправку."
            return
        }
        prepare()
    }

    private func renderPreview(photo: UIImage? = nil) {
        preview.arrangedSubviews.forEach { $0.removeFromSuperview() }
        preview.isHidden = items.isEmpty
        if let photo {
            let image = UIImageView(image: photo)
            image.contentMode = .scaleAspectFit
            image.backgroundColor = .tertiarySystemGroupedBackground
            image.clipsToBounds = true
            image.layer.cornerRadius = 10
            image.isAccessibilityElement = true
            image.accessibilityLabel = "Предпросмотр фото"
            image.heightAnchor.constraint(equalToConstant: 188).isActive = true
            preview.addArrangedSubview(image)
        }
        for item in items.prefix(3) {
            let label = UILabel()
            label.font = .preferredFont(forTextStyle: .subheadline)
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 2
            label.lineBreakMode = .byTruncatingMiddle
            let symbol: String
            switch item {
            case .file(let file):
                symbol = "doc"
                label.text = file.name
            case .text(_, let value):
                symbol = "text.alignleft"
                label.text = value
            }
            let icon = UIImageView(image: UIImage(systemName: symbol))
            icon.tintColor = .secondaryLabel
            icon.contentMode = .scaleAspectFit
            icon.widthAnchor.constraint(equalToConstant: 22).isActive = true
            let row = UIStackView(arrangedSubviews: [icon, label])
            row.alignment = .center
            row.spacing = 10
            preview.addArrangedSubview(row)
        }
        if items.count > 3 {
            let more = UILabel()
            more.font = .preferredFont(forTextStyle: .footnote)
            more.textColor = .secondaryLabel
            more.text = "Ещё: \(items.count - 3)"
            preview.addArrangedSubview(more)
        }
    }

    private func prepare() {
        activity.startAnimating()
        progress = Task {
            defer {
                activity.stopAnimating()
                progress = nil
            }
            do {
                try await loadItems()
                let photo = await firstPhotoPreview()
                try Task.checkCancellation()
                renderPreview(photo: photo)
                status.text = "В личное хранилище"
                send.isEnabled = true
            } catch is CancellationError {
                items.forEach { $0.removeTemporaryFile() }
                items.removeAll()
            } catch {
                status.text = error.localizedDescription
            }
        }
    }

    private func firstPhotoPreview() async -> UIImage? {
        guard let file = items.compactMap({ item -> Attachment? in
            guard case .file(let file) = item,
                  let type = UTType(filenameExtension: URL(fileURLWithPath: file.name).pathExtension),
                  type.conforms(to: .image) else { return nil }
            return file
        }).first else { return nil }
        let url = file.url
        let thumbnail = await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil as CGImage? }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 700,
            ]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }.value
        return thumbnail.map { UIImage(cgImage: $0) }
    }

    @objc private func close() {
        progress?.cancel()
        items.forEach { $0.removeTemporaryFile() }
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func startUpload() {
        guard progress == nil, !items.isEmpty else { return }
        send.isEnabled = false
        activity.startAnimating()
        indicator.progress = 0
        indicator.isHidden = false
        let total = items.count
        progress = Task {
            defer {
                activity.stopAnimating()
                send.isEnabled = !items.isEmpty && Connection.load() != nil && !send.isHidden
                progress = nil
            }
            do {
                guard let target = Connection.load() else {
                    send.isHidden = true
                    throw ShareFailure("Открой LocalSync и проверь подключение.")
                }
                while let item = items.first {
                    try Task.checkCancellation()
                    switch item {
                    case .file(let file):
                        status.text = "Отправляем \(file.name)…"
                        try await upload(file, to: target)
                    case .text(let id, let value):
                        status.text = "Отправляем текст…"
                        try await uploadText(id, value: value, to: target)
                    }
                    items.removeFirst()
                    item.removeTemporaryFile()
                    indicator.setProgress(Float(total - items.count) / Float(total), animated: true)
                }
                status.text = "Отправлено"
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch is CancellationError {
                return
            } catch {
                status.text = error.localizedDescription
                renderPreview(photo: await firstPhotoPreview())
                indicator.isHidden = true
            }
        }
    }

    private func loadItems() async throws {
        let inputs = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = inputs.flatMap { $0.attachments ?? [] }
        if providers.isEmpty {
            let text = inputs.compactMap { $0.attributedContentText?.string }.joined(separator: "\n")
            guard !text.isEmpty else { throw ShareFailure("Нет текста или файлов для отправки.") }
            items = [.text(id: UUID(), value: text)]
            return
        }
        guard !providers.isEmpty, providers.count <= 10 else {
            throw ShareFailure("Выбери от одного до десяти файлов.")
        }
        status.text = "Подготавливаем отправку…"
        var ready: [SharedItem] = []
        do {
            for provider in providers {
                try Task.checkCancellation()
                ready.append(try await readItem(provider))
            }
            items = ready
        } catch {
            ready.forEach { $0.removeTemporaryFile() }
            throw error
        }
    }

    private func readItem(_ provider: NSItemProvider) async throws -> SharedItem {
        let fileURL = UTType.fileURL.identifier
        let realFile = provider.hasItemConformingToTypeIdentifier(fileURL) ||
            provider.registeredTypeIdentifiers.contains { identifier in
                guard let type = UTType(identifier) else { return false }
                return type.conforms(to: .data) && !type.conforms(to: .text) && !type.conforms(to: .url)
            }
        if realFile { return .file(try await copyAttachment(provider)) }
        let type = provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
            ? UTType.plainText.identifier : UTType.url.identifier
        guard provider.hasItemConformingToTypeIdentifier(type) else {
            return .file(try await copyAttachment(provider))
        }
        let text: String = try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type, options: nil) { item, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let value = item as? String, !value.isEmpty {
                    continuation.resume(returning: value)
                } else if let url = item as? URL, !url.isFileURL {
                    continuation.resume(returning: url.absoluteString)
                } else {
                    continuation.resume(throwing: ShareFailure("Не удалось получить текст."))
                }
            }
        }
        return .text(id: UUID(), value: text)
    }

    private func copyAttachment(_ provider: NSItemProvider) async throws -> Attachment {
        let suggestedName = provider.suggestedName
        let fileURL = UTType.fileURL.identifier
        let type = provider.registeredTypeIdentifiers.first { identifier in
            identifier != fileURL && UTType(identifier)?.conforms(to: .data) == true
        }
        return try await withCheckedThrowingContinuation { continuation in
            let finish: (URL?, Error?) -> Void = { url, error in
                do {
                    if let error { throw error }
                    guard let url, url.isFileURL else { throw ShareFailure("Не удалось прочитать файл.") }
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    let file = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                    guard file.isRegularFile == true, let size = file.fileSize else {
                        throw ShareFailure("Можно отправлять отдельные файлы.")
                    }
                    guard size <= maxBytes else { throw ShareFailure("Файл превышает 64 МиБ.") }
                    var name = suggestedName ?? url.lastPathComponent
                    if URL(fileURLWithPath: name).pathExtension.isEmpty && !url.pathExtension.isEmpty {
                        name += "." + url.pathExtension
                    }
                    name = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "\\", with: "_")
                    let id = UUID()
                    let local = FileManager.default.temporaryDirectory.appendingPathComponent(id.uuidString)
                    try FileManager.default.copyItem(at: url, to: local)
                    continuation.resume(returning: Attachment(id: id, url: local, name: name))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
            if let type {
                provider.loadFileRepresentation(forTypeIdentifier: type, completionHandler: finish)
            } else if provider.hasItemConformingToTypeIdentifier(fileURL) {
                provider.loadItem(forTypeIdentifier: fileURL, options: nil) { item, error in
                    finish(item as? URL, error)
                }
            } else {
                continuation.resume(throwing: ShareFailure("В выбранном наборе есть неподдерживаемый тип."))
            }
        }
    }

    private func upload(_ file: Attachment, to target: Connection) async throws {
        var request = URLRequest(url: target.base.appendingPathComponent("v1/files/\(file.id.uuidString)"))
        request.httpMethod = "PUT"
        request.timeoutInterval = 120
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.")
        request.setValue(file.name.addingPercentEncoding(withAllowedCharacters: safe), forHTTPHeaderField: "X-File-Name")
        let (_, response) = try await network.upload(for: request, fromFile: file.url)
        try checkUpload(response)
    }

    private func uploadText(_ id: UUID, value: String, to target: Connection) async throws {
        guard value.utf8.count <= 256 * 1024 else { throw ShareFailure("Текст превышает 256 КиБ.") }
        var request = URLRequest(url: target.base.appendingPathComponent("v1/entries"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "id": id.uuidString, "kind": "text", "text": value,
        ])
        let (_, response) = try await network.data(for: request)
        try checkUpload(response)
    }

    private func checkUpload(_ response: URLResponse) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200, 201: return
        case 401:
            send.isHidden = true
            throw ShareFailure("Подключение отозвано. Подключись заново в LocalSync.")
        case 413: throw ShareFailure("Файл превышает 64 МиБ.")
        default: throw ShareFailure("Сервер не подтвердил загрузку. Можно повторить.")
        }
    }
}
