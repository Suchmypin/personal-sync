import Foundation
import ImageIO
import OSLog
import UIKit
import UniformTypeIdentifiers

private let launchLog = Logger(subsystem: "app.personalsync.mobile", category: "ShareLaunch")

private let maxBytes = 64 * 1024 * 1024

private struct ShareFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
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
    private let serverStatus = UILabel()
    private let serverEndpoint = UILabel()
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
    private static let surface = adaptive(light: 0xf3f3f3, dark: 0x121213)
    private static let panel = adaptive(light: 0xffffff, dark: 0x1e1e20)
    private static let control = adaptive(light: 0xf1f1f1, dark: 0x2a2a2d)
    private static let ink = adaptive(light: 0x181819, dark: 0xf4f4f5)
    private static let muted = adaptive(light: 0x5f5f61, dark: 0xb7b7bd)
    private static let onPrimary = adaptive(light: 0xffffff, dark: 0x18181a)
    private static let success = adaptive(light: 0x116442, dark: 0xa3e6ba)
    private static let errorInk = adaptive(light: 0xa12c3c, dark: 0xffb2b9)

    private static func adaptive(light: UInt32, dark: UInt32) -> UIColor {
        UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((rgb >> 16) & 255) / 255,
                green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255,
                alpha: 1
            )
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        launchLog.notice("Share controller loaded")
        view.backgroundColor = Self.surface
        serverStatus.font = .preferredFont(forTextStyle: .headline)
        serverStatus.accessibilityTraits.insert(.header)
        serverStatus.adjustsFontForContentSizeCategory = true
        serverStatus.numberOfLines = 0
        serverEndpoint.font = .preferredFont(forTextStyle: .subheadline)
        serverEndpoint.adjustsFontForContentSizeCategory = true
        serverEndpoint.numberOfLines = 0
        serverEndpoint.lineBreakMode = .byCharWrapping
        serverEndpoint.textColor = Self.muted
        updateServerStatus(Connection.load())
        status.numberOfLines = 0
        status.textColor = Self.muted
        status.font = .preferredFont(forTextStyle: .footnote)
        status.adjustsFontForContentSizeCategory = true
        var sendStyle = UIButton.Configuration.filled()
        sendStyle.title = "Отправить"
        sendStyle.cornerStyle = .fixed
        sendStyle.background.cornerRadius = 12
        sendStyle.baseBackgroundColor = Self.ink
        sendStyle.baseForegroundColor = Self.onPrimary
        sendStyle.image = UIImage(systemName: "tray.and.arrow.up")
        sendStyle.imagePadding = 8
        sendStyle.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
        send.configuration = sendStyle
        var cancelStyle = UIButton.Configuration.filled()
        cancelStyle.title = "Отмена"
        cancelStyle.cornerStyle = .fixed
        cancelStyle.background.cornerRadius = 12
        cancelStyle.baseBackgroundColor = Self.control
        cancelStyle.baseForegroundColor = Self.ink
        cancelStyle.contentInsets = sendStyle.contentInsets
        cancel.configuration = cancelStyle
        preview.axis = .vertical
        preview.spacing = 8
        preview.isLayoutMarginsRelativeArrangement = true
        preview.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        preview.backgroundColor = Self.panel
        preview.layer.cornerRadius = 20
        preview.isHidden = true
        indicator.progressTintColor = Self.ink
        indicator.trackTintColor = Self.control
        indicator.isHidden = true
        send.addTarget(self, action: #selector(startUpload), for: .touchUpInside)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let serverCard = UIStackView(arrangedSubviews: [serverStatus, serverEndpoint])
        serverCard.axis = .vertical
        serverCard.spacing = 4
        serverCard.isLayoutMarginsRelativeArrangement = true
        serverCard.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        serverCard.backgroundColor = Self.panel
        serverCard.layer.cornerRadius = 16
        let content = UIStackView(arrangedSubviews: [serverCard, preview])
        content.axis = .vertical
        content.spacing = 12
        let statusRow = UIStackView(arrangedSubviews: [activity, status])
        statusRow.alignment = .center
        statusRow.spacing = 8
        let actions = UIStackView(arrangedSubviews: [cancel, send])
        actions.axis = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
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
            send.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
            cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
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
    }

    private func updateServerStatus(_ connection: Connection?) {
        serverStatus.text = connection == nil ? "Не подключено" : "Сервер настроен"
        serverStatus.textColor = connection == nil ? Self.muted : Self.success
        serverEndpoint.text = connection?.displayEndpoint
        serverEndpoint.isHidden = serverEndpoint.text == nil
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
            status.textColor = Self.errorInk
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
            image.backgroundColor = Self.control
            image.clipsToBounds = true
            image.layer.cornerRadius = 12
            image.isAccessibilityElement = true
            image.accessibilityLabel = "Предпросмотр фото"
            image.heightAnchor.constraint(equalToConstant: 188).isActive = true
            preview.addArrangedSubview(image)
        }
        for name in labels.prefix(3) {
            let label = UILabel()
            label.font = .preferredFont(forTextStyle: .subheadline)
            label.textColor = Self.ink
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 2
            label.lineBreakMode = .byTruncatingMiddle
            label.text = name
            preview.addArrangedSubview(label)
        }
        if labels.count > 3 {
            let more = UILabel()
            more.font = .preferredFont(forTextStyle: .footnote)
            more.textColor = Self.muted
            more.adjustsFontForContentSizeCategory = true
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
        status.textColor = Self.muted
        indicator.progress = 0
        indicator.isHidden = false
        progress = Task {
            defer {
                activity.stopAnimating()
                send.isEnabled = !send.isHidden
                progress = nil
            }
            do {
                let connection = Connection.load()
                updateServerStatus(connection)
                guard let target = connection else {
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
                    indicator.setProgress(Float(total - items.count) / Float(total), animated: !UIAccessibility.isReduceMotionEnabled)
                }
                status.textColor = Self.success
                status.text = "Отправлено"
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch is CancellationError {
                return
            } catch {
                status.textColor = Self.errorInk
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
            serverStatus.text = "Доступ отозван"
            serverStatus.textColor = Self.errorInk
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
