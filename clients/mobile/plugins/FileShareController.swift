import Foundation
import ImageIO
import OSLog
import QuickLook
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
    let size: Int
}

private func imagePreview(_ url: URL, maxPixels: Int) -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixels,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
}

private func isImage(_ file: Attachment) -> Bool {
    UTType(filenameExtension: file.url.pathExtension)?.conforms(to: .image) == true
}

private enum SharedItem {
    case file(Attachment)
    case text(id: UUID, value: String)

    func removeTemporaryFile() {
        if case .file(let attachment) = self {
            try? FileManager.default.removeItem(at: attachment.url.deletingLastPathComponent())
        }
    }
}

final class FileShareController: UIViewController, QLPreviewControllerDataSource {
    private let serverStatus = UILabel()
    private let serverStatusIcon = UIImageView()
    private let serverBadge = UIStackView()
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
    private var preparation: Task<Void, Never>?
    private var previewFiles: [Attachment] = []
    private static let surface = adaptive(light: 0xf3f3f3, dark: 0x121213)
    private static let panel = adaptive(light: 0xffffff, dark: 0x1e1e20)
    private static let control = adaptive(light: 0xf1f1f1, dark: 0x2a2a2d)
    private static let ink = adaptive(light: 0x181819, dark: 0xf4f4f5)
    private static let muted = adaptive(light: 0x5f5f61, dark: 0xb7b7bd)
    private static let onPrimary = adaptive(light: 0xffffff, dark: 0x18181a)
    private static let success = adaptive(light: 0x116442, dark: 0xa3e6ba)
    private static let successFill = adaptive(light: 0xe1f6e9, dark: 0x20372b)
    private static let errorFill = adaptive(light: 0xfbe7e7, dark: 0x43272d)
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
        serverStatus.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: 13, weight: .semibold))
        serverStatus.accessibilityTraits.insert(.header)
        serverStatus.adjustsFontForContentSizeCategory = true
        serverStatus.numberOfLines = 0
        serverEndpoint.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .monospacedDigitSystemFont(ofSize: 15, weight: .medium))
        serverEndpoint.adjustsFontForContentSizeCategory = true
        serverEndpoint.numberOfLines = 0
        serverEndpoint.lineBreakMode = .byCharWrapping
        serverEndpoint.textColor = Self.muted
        serverStatusIcon.contentMode = .center
        serverStatusIcon.widthAnchor.constraint(equalToConstant: 16).isActive = true
        serverStatusIcon.accessibilityElementsHidden = true
        serverBadge.addArrangedSubview(serverStatusIcon)
        serverBadge.addArrangedSubview(serverStatus)
        serverBadge.alignment = .center
        serverBadge.spacing = 6
        serverBadge.isLayoutMarginsRelativeArrangement = true
        serverBadge.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 5, leading: 9, bottom: 5, trailing: 9)
        serverBadge.layer.cornerRadius = 13
        updateServerStatus(Connection.load())
        status.numberOfLines = 0
        status.textColor = Self.muted
        status.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 14, weight: .medium))
        status.adjustsFontForContentSizeCategory = true
        var sendStyle = UIButton.Configuration.filled()
        sendStyle.title = "Отправить"
        sendStyle.cornerStyle = .fixed
        sendStyle.background.cornerRadius = 12
        sendStyle.baseBackgroundColor = Self.ink
        sendStyle.baseForegroundColor = Self.onPrimary
        sendStyle.image = UIImage(systemName: "tray.and.arrow.up", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold))
        let semibold = UIConfigurationTextAttributesTransformer { incoming in
            var attributes = incoming
            attributes.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15, weight: .semibold))
            return attributes
        }
        sendStyle.titleTextAttributesTransformer = semibold
        sendStyle.imagePadding = 8
        sendStyle.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
        send.configuration = sendStyle
        var cancelStyle = UIButton.Configuration.filled()
        cancelStyle.title = "Отмена"
        cancelStyle.titleTextAttributesTransformer = semibold
        cancelStyle.cornerStyle = .fixed
        cancelStyle.background.cornerRadius = 12
        cancelStyle.baseBackgroundColor = Self.control
        cancelStyle.baseForegroundColor = Self.ink
        cancelStyle.contentInsets = sendStyle.contentInsets
        cancel.configuration = cancelStyle
        preview.axis = .vertical
        preview.spacing = 8
        preview.isHidden = true
        indicator.progressTintColor = Self.ink
        indicator.trackTintColor = Self.control
        indicator.isHidden = true
        send.addTarget(self, action: #selector(startUpload), for: .touchUpInside)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let serverCard = UIStackView(arrangedSubviews: [serverBadge, serverEndpoint])
        serverCard.axis = .vertical
        serverCard.alignment = .leading
        serverCard.spacing = 8
        serverCard.isLayoutMarginsRelativeArrangement = true
        serverCard.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        serverCard.backgroundColor = Self.panel
        serverCard.layer.cornerRadius = 24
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
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            content.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 16),
            content.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -16),
            content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40),
            footer.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            footer.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            footer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
        send.isEnabled = false
    }

    private func setServerBadge(_ label: String, icon: String, ink: UIColor, fill: UIColor) {
        serverStatus.text = label
        serverStatus.textColor = ink
        serverStatusIcon.image = UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        serverStatusIcon.tintColor = ink
        serverBadge.backgroundColor = fill
    }

    private func updateServerStatus(_ connection: Connection?) {
        if connection == nil {
            setServerBadge("Не подключено", icon: "info.circle", ink: Self.muted, fill: Self.control)
        } else {
            setServerBadge("Сервер настроен", icon: "checkmark.circle", ink: Self.success, fill: Self.successFill)
        }
        serverEndpoint.text = connection?.displayEndpoint
        serverEndpoint.isHidden = serverEndpoint.text == nil
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didPrepare else { return }
        didPrepare = true
        launchLog.notice("Share controller appeared")
        prepareAttachments()
    }

    private func prepareAttachments() {
        send.isEnabled = false
        status.textColor = Self.muted
        status.text = "Подготавливаем вложения…"
        activity.startAnimating()
        preparation = Task {
            defer {
                activity.stopAnimating()
                preparation = nil
            }
            do {
                try await loadItems()
                try Task.checkCancellation()
                renderPreview()
                status.text = nil
                send.isEnabled = true
            } catch is CancellationError {
                return
            } catch {
                status.textColor = Self.errorInk
                status.text = error.localizedDescription
            }
        }
    }

    private func renderPreview() {
        preview.arrangedSubviews.forEach { $0.removeFromSuperview() }
        previewFiles = items.compactMap { item in
            guard case .file(let attachment) = item,
                  isImage(attachment) || QLPreviewController.canPreview(attachment.url as NSURL) else { return nil }
            return attachment
        }
        preview.isHidden = items.isEmpty

        for item in items {
            switch item {
            case .text(_, let value):
                let label = UILabel()
                label.font = .preferredFont(forTextStyle: .subheadline)
                label.adjustsFontForContentSizeCategory = true
                label.textColor = Self.ink
                label.numberOfLines = 4
                label.text = value
                preview.addArrangedSubview(label)
            case .file(let file):
                let index = previewFiles.firstIndex { $0.id == file.id }
                let canPreview = index != nil
                let row = UIButton(type: .system)
                var appearance = UIButton.Configuration.filled()
                appearance.baseForegroundColor = Self.ink
                appearance.baseBackgroundColor = Self.panel
                appearance.cornerStyle = .fixed
                appearance.background.cornerRadius = 12
                appearance.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8)
                row.configuration = appearance
                row.contentHorizontalAlignment = .leading
                row.isEnabled = canPreview
                if let index {
                    row.addAction(UIAction { [weak self] _ in self?.showPreview(at: index) }, for: .touchUpInside)
                }

                let photo = isImage(file) ? imagePreview(file.url, maxPixels: 160) : nil
                let symbol = UIImage(systemName: "doc.text", withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold))
                let visual = UIImageView(image: photo ?? symbol)
                visual.tintColor = Self.muted
                visual.backgroundColor = Self.control
                visual.contentMode = photo == nil ? .center : .scaleAspectFill
                visual.layer.cornerRadius = 8
                visual.clipsToBounds = true
                visual.widthAnchor.constraint(equalToConstant: 48).isActive = true
                visual.heightAnchor.constraint(equalToConstant: 48).isActive = true

                let name = UILabel()
                name.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: 15, weight: .semibold))
                name.adjustsFontForContentSizeCategory = true
                name.textColor = Self.ink
                name.numberOfLines = 0
                name.text = file.name
                let size = UILabel()
                size.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: 12, weight: .medium))
                size.adjustsFontForContentSizeCategory = true
                size.textColor = Self.muted
                size.text = ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file)
                let labels = UIStackView(arrangedSubviews: [name, size])
                labels.axis = .vertical
                labels.spacing = 2
                let content = UIStackView(arrangedSubviews: [visual, labels])
                content.alignment = .center
                content.spacing = 10
                if canPreview {
                    let chevron = UIImageView(image: UIImage(systemName: "chevron.right", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold)))
                    chevron.tintColor = Self.muted
                    chevron.setContentHuggingPriority(.required, for: .horizontal)
                    chevron.setContentCompressionResistancePriority(.required, for: .horizontal)
                    content.addArrangedSubview(chevron)
                }
                content.isUserInteractionEnabled = false
                content.accessibilityElementsHidden = true

                let background = UIView()
                background.addSubview(row)
                background.addSubview(content)
                row.translatesAutoresizingMaskIntoConstraints = false
                content.translatesAutoresizingMaskIntoConstraints = false
                NSLayoutConstraint.activate([
                    row.topAnchor.constraint(equalTo: background.topAnchor),
                    row.bottomAnchor.constraint(equalTo: background.bottomAnchor),
                    row.leadingAnchor.constraint(equalTo: background.leadingAnchor),
                    row.trailingAnchor.constraint(equalTo: background.trailingAnchor),
                    content.topAnchor.constraint(equalTo: background.topAnchor, constant: 8),
                    content.bottomAnchor.constraint(equalTo: background.bottomAnchor, constant: -8),
                    content.leadingAnchor.constraint(equalTo: background.leadingAnchor, constant: 8),
                    content.trailingAnchor.constraint(equalTo: background.trailingAnchor, constant: -8),
                ])
                row.accessibilityLabel = [file.name, size.text ?? ""].joined(separator: ", ")
                row.accessibilityHint = canPreview ? "Открывает предпросмотр" : nil
                if !canPreview { row.accessibilityTraits = .staticText }
                preview.addArrangedSubview(background)
            }
        }
    }

    private func showPreview(at index: Int) {
        guard progress == nil, previewFiles.indices.contains(index) else { return }
        let file = previewFiles[index]
        if isImage(file) {
            let photos = previewFiles.filter(isImage)
            if let photoIndex = photos.firstIndex(where: { $0.id == file.id }) {
                let controller = AttachmentPhotoViewController(files: photos, initialIndex: photoIndex)
                controller.modalPresentationStyle = .fullScreen
                present(controller, animated: !UIAccessibility.isReduceMotionEnabled)
            }
        } else {
            let controller = QLPreviewController()
            controller.dataSource = self
            controller.currentPreviewItemIndex = index
            present(controller, animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { previewFiles.count }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
        previewFiles[index].url as NSURL
    }

    @objc private func close() {
        preparation?.cancel()
        progress?.cancel()
        items.forEach { $0.removeTemporaryFile() }
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func startUpload() {
        guard progress == nil, preparation == nil, !items.isEmpty else { return }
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
                renderPreview()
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
        var ready: [SharedItem] = []
        do {
            for provider in providers {
                try Task.checkCancellation()
                ready.append(try await readItem(provider))
            }
            try Task.checkCancellation()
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
                    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(id.uuidString, isDirectory: true)
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                    do {
                        let local = directory.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? "Вложение" : name)
                        try FileManager.default.copyItem(at: url, to: local)
                        continuation.resume(returning: Attachment(id: id, url: local, name: name, size: size))
                    } catch {
                        try? FileManager.default.removeItem(at: directory)
                        throw error
                    }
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
            setServerBadge("Доступ отозван", icon: "exclamationmark.circle", ink: Self.errorInk, fill: Self.errorFill)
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

private final class AttachmentPhotoViewController: UIViewController, UIScrollViewDelegate {
    private let files: [Attachment]
    private var index: Int
    private let titleLabel = UILabel()
    private let countLabel = UILabel()
    private let imageScroll = UIScrollView()
    private let imageView = UIImageView()
    private let missingPhoto = UILabel()
    private lazy var previous = control("chevron.left", label: "Предыдущая фотография") { [weak self] in self?.move(-1) }
    private lazy var nextPhotoButton = control("chevron.right", label: "Следующая фотография") { [weak self] in self?.move(1) }

    init(files: [Attachment], initialIndex: Int) {
        self.files = files
        self.index = initialIndex
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(white: 0.09, alpha: 1)
        titleLabel.textColor = .white
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 2
        titleLabel.lineBreakMode = .byTruncatingMiddle
        titleLabel.accessibilityTraits.insert(.header)
        countLabel.textColor = UIColor(white: 0.8, alpha: 1)
        countLabel.font = .preferredFont(forTextStyle: .footnote)
        countLabel.adjustsFontForContentSizeCategory = true
        let titles = UIStackView(arrangedSubviews: [titleLabel, countLabel])
        titles.axis = .vertical
        titles.spacing = 3
        let close = control("xmark", label: "Закрыть фото") { [weak self] in
            self?.dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
        }
        let header = UIStackView(arrangedSubviews: [titles, close])
        header.alignment = .center
        header.spacing = 12

        imageScroll.delegate = self
        imageScroll.maximumZoomScale = 4
        imageScroll.showsHorizontalScrollIndicator = false
        imageScroll.showsVerticalScrollIndicator = false
        imageView.contentMode = .scaleAspectFit
        imageView.isAccessibilityElement = true
        missingPhoto.text = "Не удалось открыть фото"
        missingPhoto.textColor = .white
        missingPhoto.font = .preferredFont(forTextStyle: .body)
        missingPhoto.adjustsFontForContentSizeCategory = true
        missingPhoto.numberOfLines = 0
        missingPhoto.textAlignment = .center
        imageScroll.addSubview(imageView)

        let footer = UIStackView(arrangedSubviews: [previous, nextPhotoButton])
        footer.spacing = 12
        footer.isHidden = files.count <= 1

        for child in [header, imageScroll, missingPhoto, footer] {
            view.addSubview(child)
            child.translatesAutoresizingMaskIntoConstraints = false
        }
        imageView.translatesAutoresizingMaskIntoConstraints = false
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: safe.topAnchor, constant: 8),
            header.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
            header.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
            imageScroll.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 8),
            imageScroll.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -8),
            imageScroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            imageScroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            imageView.leadingAnchor.constraint(equalTo: imageScroll.contentLayoutGuide.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: imageScroll.contentLayoutGuide.trailingAnchor),
            imageView.topAnchor.constraint(equalTo: imageScroll.contentLayoutGuide.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: imageScroll.contentLayoutGuide.bottomAnchor),
            imageView.widthAnchor.constraint(equalTo: imageScroll.frameLayoutGuide.widthAnchor),
            imageView.heightAnchor.constraint(equalTo: imageScroll.frameLayoutGuide.heightAnchor),
            missingPhoto.centerXAnchor.constraint(equalTo: imageScroll.centerXAnchor),
            missingPhoto.centerYAnchor.constraint(equalTo: imageScroll.centerYAnchor),
            missingPhoto.widthAnchor.constraint(lessThanOrEqualTo: imageScroll.widthAnchor, constant: -32),
            footer.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            footer.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
        ])
        for direction in [UISwipeGestureRecognizer.Direction.left, .right] {
            let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swipePhoto(_:)))
            swipe.direction = direction
            imageScroll.panGestureRecognizer.require(toFail: swipe)
            swipe.delegate = self
            imageScroll.addGestureRecognizer(swipe)
        }
        showPhoto()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    @objc private func swipePhoto(_ gesture: UISwipeGestureRecognizer) {
        move(gesture.direction == .left ? 1 : -1)
    }

    private func move(_ step: Int) {
        guard files.indices.contains(index + step) else { return }
        index += step
        showPhoto()
    }

    private func showPhoto() {
        let file = files[index]
        imageScroll.setZoomScale(1, animated: false)
        titleLabel.text = file.name
        countLabel.text = "Фото \(index + 1) из \(files.count)"
        imageView.accessibilityLabel = file.name
        imageView.image = imagePreview(file.url, maxPixels: 2400)
        missingPhoto.isHidden = imageView.image != nil
        previous.isEnabled = index > 0
        nextPhotoButton.isEnabled = index + 1 < files.count
    }

    private func control(_ symbol: String, label: String, action: @escaping () -> Void) -> UIButton {
        let button = UIButton(type: .system)
        var style = UIButton.Configuration.filled()
        style.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold))
        style.baseForegroundColor = .white
        style.baseBackgroundColor = UIColor(white: 0.17, alpha: 1)
        style.cornerStyle = .fixed
        style.background.cornerRadius = 12
        button.configuration = style
        button.accessibilityLabel = label
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        button.widthAnchor.constraint(equalToConstant: 48).isActive = true
        button.heightAnchor.constraint(equalToConstant: 48).isActive = true
        return button
    }
}

extension AttachmentPhotoViewController: UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        imageScroll.zoomScale <= 1.01 && files.count > 1
    }
}
