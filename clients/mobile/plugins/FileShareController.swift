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
    override func viewDidLoad() {
        super.viewDidLoad()
        launchLog.notice("Share controller loaded")
        view.backgroundColor = LocalSyncDesign.background
        serverStatus.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: LocalSyncDesign.labelText, weight: .semibold))
        serverStatus.accessibilityTraits.insert(.header)
        serverStatus.adjustsFontForContentSizeCategory = true
        serverStatus.numberOfLines = 0
        serverEndpoint.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .monospacedDigitSystemFont(ofSize: LocalSyncDesign.bodyText, weight: .medium))
        serverEndpoint.adjustsFontForContentSizeCategory = true
        serverEndpoint.numberOfLines = 0
        serverEndpoint.lineBreakMode = .byCharWrapping
        serverEndpoint.textColor = LocalSyncDesign.muted
        serverStatusIcon.contentMode = .center
        serverStatusIcon.widthAnchor.constraint(equalToConstant: LocalSyncDesign.statusIcon).isActive = true
        serverStatusIcon.accessibilityElementsHidden = true
        serverBadge.addArrangedSubview(serverStatusIcon)
        serverBadge.addArrangedSubview(serverStatus)
        serverBadge.alignment = .center
        serverBadge.spacing = 6
        serverBadge.isLayoutMarginsRelativeArrangement = true
        serverBadge.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 5, leading: 9, bottom: 5, trailing: 9)
        serverBadge.layer.cornerRadius = LocalSyncDesign.controlRadius
        updateServerStatus(Connection.load())
        status.numberOfLines = 0
        status.textColor = LocalSyncDesign.muted
        status.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 14, weight: .medium))
        status.adjustsFontForContentSizeCategory = true
        var sendStyle = UIButton.Configuration.filled()
        sendStyle.title = "Отправить"
        sendStyle.cornerStyle = .fixed
        sendStyle.background.cornerRadius = LocalSyncDesign.controlRadius
        sendStyle.baseBackgroundColor = LocalSyncDesign.primary
        sendStyle.baseForegroundColor = LocalSyncDesign.onPrimary
        sendStyle.image = LocalSyncIcon.image(.upload, size: LocalSyncDesign.actionIcon)
        let semibold = UIConfigurationTextAttributesTransformer { incoming in
            var attributes = incoming
            attributes.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: LocalSyncDesign.bodyText, weight: .semibold))
            return attributes
        }
        sendStyle.titleTextAttributesTransformer = semibold
        sendStyle.imagePadding = 8
        sendStyle.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
        send.configuration = sendStyle
        var cancelStyle = UIButton.Configuration.filled()
        cancelStyle.image = LocalSyncIcon.image(.close, size: LocalSyncDesign.actionIcon)
        cancel.accessibilityLabel = "Закрыть"
        cancelStyle.cornerStyle = .fixed
        cancelStyle.background.cornerRadius = LocalSyncDesign.controlRadius
        cancelStyle.baseBackgroundColor = LocalSyncDesign.control
        cancelStyle.baseForegroundColor = LocalSyncDesign.text
        cancelStyle.contentInsets = .zero
        cancel.configuration = cancelStyle
        preview.axis = .vertical
        preview.spacing = 8
        preview.isHidden = true
        indicator.progressTintColor = LocalSyncDesign.text
        indicator.trackTintColor = LocalSyncDesign.control
        indicator.isHidden = true
        send.addTarget(self, action: #selector(startUpload), for: .touchUpInside)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let serverCard = UIStackView(arrangedSubviews: [serverBadge, serverEndpoint])
        serverCard.axis = .vertical
        serverCard.alignment = .leading
        serverCard.spacing = 8
        serverCard.isLayoutMarginsRelativeArrangement = true
        serverCard.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        serverCard.backgroundColor = LocalSyncDesign.panel
        serverCard.layer.cornerRadius = LocalSyncDesign.panelRadius
        let content = UIStackView(arrangedSubviews: [serverCard, preview])
        content.axis = .vertical
        content.spacing = 12
        let statusRow = UIStackView(arrangedSubviews: [activity, status])
        statusRow.alignment = .center
        statusRow.spacing = 8
        let actions = UIStackView(arrangedSubviews: [cancel, send])
        actions.alignment = .center
        actions.spacing = LocalSyncDesign.gap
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
            send.heightAnchor.constraint(greaterThanOrEqualToConstant: LocalSyncDesign.target),
            cancel.widthAnchor.constraint(equalToConstant: LocalSyncDesign.target),
            cancel.heightAnchor.constraint(equalToConstant: LocalSyncDesign.target),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -12),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: LocalSyncDesign.gutter),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -LocalSyncDesign.gutter),
            content.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: LocalSyncDesign.gutter),
            content.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -LocalSyncDesign.gutter),
            content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -2 * LocalSyncDesign.gutter),
            footer.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: LocalSyncDesign.gutter),
            footer.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -LocalSyncDesign.gutter),
            footer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
        send.isEnabled = false
    }

    private func setServerBadge(_ label: String, icon: LocalSyncIcon, ink: UIColor, fill: UIColor) {
        serverStatus.text = label
        serverStatus.textColor = ink
        serverStatusIcon.image = LocalSyncIcon.image(icon, size: LocalSyncDesign.statusIcon)
        serverStatusIcon.tintColor = ink
        serverBadge.backgroundColor = fill
    }

    private func updateServerStatus(_ connection: Connection?) {
        if connection == nil {
            setServerBadge("Не подключено", icon: .info, ink: LocalSyncDesign.muted, fill: LocalSyncDesign.control)
        } else {
            setServerBadge("Настроено", icon: .circleCheck, ink: LocalSyncDesign.success, fill: LocalSyncDesign.copySuccessFill)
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
        status.textColor = LocalSyncDesign.muted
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
                status.textColor = LocalSyncDesign.error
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
                label.textColor = LocalSyncDesign.text
                label.numberOfLines = 4
                label.text = value
                preview.addArrangedSubview(label)
            case .file(let file):
                let index = previewFiles.firstIndex { $0.id == file.id }
                let canPreview = index != nil
                let row = UIButton(type: .system)
                var appearance = UIButton.Configuration.filled()
                appearance.baseForegroundColor = LocalSyncDesign.text
                appearance.baseBackgroundColor = LocalSyncDesign.panel
                appearance.background.strokeColor = LocalSyncDesign.border
                appearance.background.strokeWidth = 0.5
                appearance.cornerStyle = .fixed
                appearance.background.cornerRadius = LocalSyncDesign.rowRadius
                appearance.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8)
                row.configuration = appearance
                row.contentHorizontalAlignment = .leading
                row.isEnabled = canPreview
                if let index {
                    row.addAction(UIAction { [weak self] _ in self?.showPreview(at: index) }, for: .touchUpInside)
                }

                let photo = isImage(file) ? imagePreview(file.url, maxPixels: 160) : nil
                let symbol = UIImage(systemName: "doc.text", withConfiguration: UIImage.SymbolConfiguration(pointSize: LocalSyncDesign.objectIcon, weight: .semibold))
                let visual = UIImageView(image: photo ?? symbol)
                visual.tintColor = LocalSyncDesign.muted
                visual.backgroundColor = LocalSyncDesign.control
                visual.contentMode = photo == nil ? .center : .scaleAspectFill
                visual.layer.cornerRadius = LocalSyncDesign.controlRadius
                visual.clipsToBounds = true
                visual.widthAnchor.constraint(equalToConstant: LocalSyncDesign.target).isActive = true
                visual.heightAnchor.constraint(equalToConstant: LocalSyncDesign.target).isActive = true

                let name = UILabel()
                name.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: LocalSyncDesign.bodyText, weight: .semibold))
                name.adjustsFontForContentSizeCategory = true
                name.textColor = LocalSyncDesign.text
                name.numberOfLines = 0
                name.text = file.name
                let size = UILabel()
                size.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: LocalSyncDesign.detailText, weight: .medium))
                size.adjustsFontForContentSizeCategory = true
                size.textColor = LocalSyncDesign.muted
                size.text = ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file)
                let labels = UIStackView(arrangedSubviews: [name, size])
                labels.axis = .vertical
                labels.spacing = 2
                let content = UIStackView(arrangedSubviews: [visual, labels])
                content.alignment = .center
                content.spacing = 10
                if canPreview {
                    let chevron = UIImageView(image: UIImage(systemName: "chevron.right", withConfiguration: UIImage.SymbolConfiguration(pointSize: LocalSyncDesign.statusIcon, weight: .semibold)))
                    chevron.tintColor = LocalSyncDesign.muted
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
        status.textColor = LocalSyncDesign.muted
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
                status.textColor = LocalSyncDesign.success
                status.text = "Отправлено"
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch is CancellationError {
                return
            } catch {
                status.textColor = LocalSyncDesign.error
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
            setServerBadge("Доступ отозван", icon: "exclamationmark.circle", ink: LocalSyncDesign.error, fill: LocalSyncDesign.errorFill)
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
        view.backgroundColor = LocalSyncDesign.media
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
            header.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: LocalSyncDesign.gutter),
            header.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -LocalSyncDesign.gutter),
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
        style.image = symbol == "xmark" ? LocalSyncIcon.image(.close, size: LocalSyncDesign.actionIcon)
            : UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: LocalSyncDesign.actionIcon, weight: .semibold))
        style.baseForegroundColor = LocalSyncDesign.mediaInk
        style.baseBackgroundColor = LocalSyncDesign.mediaControl
        style.cornerStyle = .fixed
        style.background.cornerRadius = LocalSyncDesign.controlRadius
        button.configuration = style
        button.accessibilityLabel = label
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        button.widthAnchor.constraint(equalToConstant: LocalSyncDesign.target).isActive = true
        button.heightAnchor.constraint(equalToConstant: LocalSyncDesign.target).isActive = true
        return button
    }
}

extension AttachmentPhotoViewController: UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        imageScroll.zoomScale <= 1.01 && files.count > 1
    }
}
