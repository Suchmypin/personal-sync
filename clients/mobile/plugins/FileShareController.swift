import Foundation
import ImageIO
import OSLog
import Security
import UIKit
import UniformTypeIdentifiers

private let launchLog = Logger(subsystem: "app.personalsync.mobile", category: "ShareLaunch")

private let maxBytes = 64 * 1024 * 1024

private struct ShareFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

private struct Connection: Decodable {
    let base: URL
    let token: String
    let pin: String?

    private enum CodingKeys: String, CodingKey {
        case base = "url"
        case token
        case pin = "tls_spki_sha256"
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
               let value = try? JSONDecoder().decode(Self.self, from: data),
               value.base.scheme == "https" {
                return value
            }
        }
        return nil
    }

    func network() throws -> URLSession {
        let trust = pin.flatMap { ServerTrust(url: base, pin: $0) }
        if pin != nil && trust == nil { throw URLError(.serverCertificateUntrusted) }
        return URLSession(configuration: .ephemeral, delegate: ServerSessionDelegate(trust: trust), delegateQueue: nil)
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

final class FileShareController: UIViewController {
    private let titleLabel = UILabel()
    private let status = UILabel()
    private let preview = UIStackView()
    private let activity = UIActivityIndicatorView(style: .medium)
    private let indicator = UIProgressView(progressViewStyle: .default)
    private let send = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private var items: [SharedItem] = []
    private var progress: Task<Void, Never>?
    private var didPrepare = false
    private var photoPreview: Progress?
    private var photo: UIImage?
    private let accent = UIColor(red: 0.09, green: 0.31, blue: 0.65, alpha: 1)
    private let surface = UIColor(red: 0.945, green: 0.957, blue: 0.976, alpha: 1)
    private let ink = UIColor(red: 0.08, green: 0.15, blue: 0.23, alpha: 1)
    private let muted = UIColor(red: 0.32, green: 0.38, blue: 0.47, alpha: 1)

    override func viewDidLoad() {
        super.viewDidLoad()
        launchLog.notice("Share controller loaded")
        view.backgroundColor = surface
        titleLabel.text = "LocalSync"
        titleLabel.font = .preferredFont(forTextStyle: .title2)
        titleLabel.textColor = ink
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 0
        status.numberOfLines = 0
        status.textColor = muted
        status.font = .preferredFont(forTextStyle: .footnote)
        status.adjustsFontForContentSizeCategory = true
        var sendStyle = UIButton.Configuration.filled()
        sendStyle.title = "Отправить"
        sendStyle.cornerStyle = .fixed
        sendStyle.background.cornerRadius = 12
        sendStyle.baseBackgroundColor = accent
        sendStyle.baseForegroundColor = .white
        sendStyle.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
        send.configuration = sendStyle
        var cancelStyle = UIButton.Configuration.filled()
        cancelStyle.title = "Отмена"
        cancelStyle.cornerStyle = .fixed
        cancelStyle.background.cornerRadius = 12
        cancelStyle.baseBackgroundColor = UIColor(red: 0.90, green: 0.93, blue: 0.97, alpha: 1)
        cancelStyle.baseForegroundColor = accent
        cancelStyle.contentInsets = sendStyle.contentInsets
        cancel.configuration = cancelStyle
        preview.axis = .vertical
        preview.spacing = 8
        preview.isLayoutMarginsRelativeArrangement = true
        preview.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        preview.backgroundColor = .white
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
        status.text = "В личное хранилище"
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didPrepare else { return }
        didPrepare = true
        launchLog.notice("Share controller appeared")
        let inputs = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = inputs.flatMap { $0.attachments ?? [] }
        let text = inputs.compactMap { $0.attributedContentText?.string }.first
        guard !providers.isEmpty || text?.isEmpty == false else {
            status.text = "Нет текста или файлов для отправки."
            return
        }
        let labels = providers.map { provider in
            provider.suggestedName ?? (provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ? "Фото" : "Вложение")
        }
        renderPreview(labels: labels.isEmpty ? [text ?? "Текст"] : labels)
        send.isEnabled = true
        loadPhotoPreview(providers, labels: labels)
    }

    private func renderPreview(labels: [String], photo: UIImage? = nil) {
        preview.arrangedSubviews.forEach { $0.removeFromSuperview() }
        preview.isHidden = labels.isEmpty
        if let photo {
            let image = UIImageView(image: photo)
            image.contentMode = .scaleAspectFit
            image.backgroundColor = surface
            image.clipsToBounds = true
            image.layer.cornerRadius = 10
            image.isAccessibilityElement = true
            image.accessibilityLabel = "Предпросмотр фото"
            image.heightAnchor.constraint(equalToConstant: 188).isActive = true
            preview.addArrangedSubview(image)
        }
        for name in labels.prefix(3) {
            let label = UILabel()
            label.font = .preferredFont(forTextStyle: .subheadline)
            label.textColor = ink
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 2
            label.lineBreakMode = .byTruncatingMiddle
            label.text = name
            preview.addArrangedSubview(label)
        }
        if labels.count > 3 {
            let more = UILabel()
            more.font = .preferredFont(forTextStyle: .footnote)
            more.textColor = muted
            more.text = "Ещё: \(labels.count - 3)"
            preview.addArrangedSubview(more)
        }
    }

    private func loadPhotoPreview(_ providers: [NSItemProvider], labels: [String]) {
        guard let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }),
              let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true }) else { return }
        photoPreview = provider.loadFileRepresentation(forTypeIdentifier: type) { [weak self] url, _ in
            guard let url, let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 700,
            ]
            guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.progress == nil else { return }
                let image = UIImage(cgImage: thumbnail)
                self.photo = image
                self.renderPreview(labels: labels, photo: image)
            }
        }
    }

    @objc private func close() {
        photoPreview?.cancel()
        progress?.cancel()
        items.forEach { $0.removeTemporaryFile() }
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func startUpload() {
        guard progress == nil else { return }
        photoPreview?.cancel()
        send.isEnabled = false
        activity.startAnimating()
        indicator.progress = 0
        indicator.isHidden = false
        progress = Task {
            defer {
                activity.stopAnimating()
                send.isEnabled = !send.isHidden
                progress = nil
            }
            do {
                guard let target = Connection.load() else {
                    send.isHidden = true
                    throw ShareFailure("Открой LocalSync и проверь подключение.")
                }
                if items.isEmpty { try await loadItems() }
                let total = items.count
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
                if !items.isEmpty {
                    let labels = items.map { item in
                        switch item {
                        case .file(let attachment): return attachment.name
                        case .text(_, let value): return value
                        }
                    }
                    renderPreview(labels: labels, photo: photo)
                }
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
        let network = try target.network()
        defer { network.finishTasksAndInvalidate() }
        let (data, response) = try await network.upload(for: request, fromFile: file.url)
        try checkUpload(response, data: data)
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
        let network = try target.network()
        defer { network.finishTasksAndInvalidate() }
        let (_, response) = try await network.data(for: request)
        try checkUpload(response)
    }

    private func checkUpload(_ response: URLResponse, data: Data? = nil) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200, 201: return
        case 401:
            send.isHidden = true
            throw ShareFailure("Подключение отозвано. Подключись заново в LocalSync.")
        case 413:
            if let data,
               let error = try? JSONSerialization.jsonObject(with: data) as? [String: String],
               error["code"] == "storage_quota_exceeded" {
                throw ShareFailure("Хранилище вложений LocalSync заполнено. Лимит — 5 ГБ.")
            }
            throw ShareFailure(data == nil ? "Текст превышает 256 КиБ." : "Файл превышает 64 МиБ.")
        default: throw ShareFailure("Сервер не подтвердил загрузку. Можно повторить.")
        }
    }
}
