import Foundation
import Security
import UIKit
import UniformTypeIdentifiers

private let maxBytes = 64 * 1024 * 1024

private struct ShareFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

private struct Connection: Codable {
    let base: URL
    let token: String

    private static let key: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.personalsync.mobile.share",
        kSecAttrAccount as String: "server-connection",
    ]

    static func load() -> Self? {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        let data = try JSONEncoder().encode(self)
        let updated = SecItemUpdate(Self.key as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else { throw ShareFailure("Не удалось сохранить подключение.") }
        var item = Self.key
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
            throw ShareFailure("Не удалось сохранить подключение.")
        }
    }

    static func clear() { SecItemDelete(key as CFDictionary) }
}

private struct Attachment {
    let id: UUID
    let url: URL
    let name: String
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
    private let address = UITextField()
    private let code = UITextField()
    private let send = UIButton(type: .system)
    private let change = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private let network = URLSession(configuration: .ephemeral, delegate: BlockRedirects(), delegateQueue: nil)
    private let lanHost = Bundle.main.object(forInfoDictionaryKey: "PersonalSyncLanHost") as? String
    private var connection: Connection?
    private var attachments: [Attachment] = []
    private var progress: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        connection = Connection.load()
        view.backgroundColor = .systemBackground
        titleLabel.text = "Отправить в Personal Sync"
        titleLabel.font = .preferredFont(forTextStyle: .title2)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 0
        status.numberOfLines = 0
        status.textColor = .secondaryLabel
        address.placeholder = "Адрес сервера"
        address.keyboardType = .URL
        code.placeholder = "Одноразовый код с панели"
        for field in [address, code] {
            field.borderStyle = .roundedRect
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.clearButtonMode = .whileEditing
        }
        address.text = connection?.base.absoluteString ?? lanHost.map { "http://\($0):8787" }
        send.setTitle("Отправить", for: .normal)
        change.setTitle("Сменить подключение", for: .normal)
        cancel.setTitle("Отмена", for: .normal)
        send.addTarget(self, action: #selector(startUpload), for: .touchUpInside)
        change.addTarget(self, action: #selector(resetConnection), for: .touchUpInside)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let content = UIStackView(arrangedSubviews: [titleLabel, status, address, code, send, change, cancel])
        content.axis = .vertical
        content.spacing = 12
        let scroll = UIScrollView()
        view.addSubview(scroll)
        scroll.addSubview(content)
        scroll.translatesAutoresizingMaskIntoConstraints = false
        content.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            content.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20),
            content.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40),
        ])
        updateConnection()
    }

    private func updateConnection() {
        let connected = connection != nil
        address.isHidden = connected
        code.isHidden = connected
        change.isHidden = !connected
        status.text = connected ? "Файлы будут отправлены в твоё хранилище." :
            "При первом запуске введи адрес и новый код с панели сервера."
    }

    @objc private func resetConnection() {
        connection = nil
        Connection.clear()
        updateConnection()
    }

    @objc private func close() {
        progress?.cancel()
        attachments.forEach { try? FileManager.default.removeItem(at: $0.url) }
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func startUpload() {
        view.endEditing(true)
        send.isEnabled = false
        change.isEnabled = false
        progress = Task {
            defer {
                send.isEnabled = true
                change.isEnabled = true
                progress = nil
            }
            do {
                if connection == nil { try await connect() }
                guard let target = connection else { throw ShareFailure("Нет подключения.") }
                if attachments.isEmpty { try await loadAttachments() }
                while let file = attachments.first {
                    try Task.checkCancellation()
                    status.text = "Отправляем \(file.name)…"
                    try await upload(file, to: target)
                    attachments.removeFirst()
                    try? FileManager.default.removeItem(at: file.url)
                }
                status.text = "Отправлено"
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch is CancellationError {
                return
            } catch {
                status.text = error.localizedDescription
            }
        }
    }

    private func connect() async throws {
        let entered = address.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let inputCode = code.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard let url = URL(string: entered), let host = url.host, !host.isEmpty,
              (url.scheme == "https" || (url.scheme == "http" && host == lanHost)),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              !inputCode.isEmpty else { throw ShareFailure("Проверь адрес сервера и одноразовый код.") }
        var request = URLRequest(url: url.appendingPathComponent("v1/pairing/claim"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "code": inputCode, "name": "iPhone · Поделиться", "platform": "ios",
        ])
        let (data, response) = try await network.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 201,
              let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = json["token"] as? String else {
            throw ShareFailure("Подключение не подтверждено. Проверь адрес и создай свежий код.")
        }
        let target = Connection(base: url, token: token)
        try target.save()
        connection = target
        code.text = nil
        updateConnection()
    }

    private func loadAttachments() async throws {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        guard !providers.isEmpty, providers.count <= 10 else {
            throw ShareFailure("Выбери от одного до десяти файлов.")
        }
        status.text = "Подготавливаем файлы…"
        var ready: [Attachment] = []
        do {
            for provider in providers {
                try Task.checkCancellation()
                ready.append(try await copyAttachment(provider))
            }
            attachments = ready
        } catch {
            ready.forEach { try? FileManager.default.removeItem(at: $0.url) }
            throw error
        }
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
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200, 201: return
        case 401:
            resetConnection()
            throw ShareFailure("Подключение отозвано. Введи свежий код.")
        case 413: throw ShareFailure("Файл превышает 64 МиБ.")
        default: throw ShareFailure("Сервер не подтвердил загрузку. Можно повторить.")
        }
    }
}
