import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private struct ClipboardEntry: TimelineEntry {
    let date: Date
    let status: String
    let endpoint: String?
    let tone: Color
}

private struct ClipboardProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClipboardEntry {
        ClipboardEntry(date: .now, status: "Сервер настроен", endpoint: "192.168.1.10:8787", tone: .green)
    }

    func getSnapshot(in context: Context, completion: @escaping (ClipboardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entries()[0])
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipboardEntry>) -> Void) {
        completion(Timeline(entries: entries(), policy: .never))
    }

    private func entries() -> [ClipboardEntry] {
        let now = Date.now
        guard let connection = Connection.load(),
              let parts = URLComponents(url: connection.base, resolvingAgainstBaseURL: false),
              let host = parts.host, !host.isEmpty else {
            return [ClipboardEntry(date: now, status: "Не подключено", endpoint: nil, tone: .secondary)]
        }

        let address = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        let endpoint = "\(address):\(parts.port ?? 443)"
        func ready(at date: Date) -> ClipboardEntry {
            ClipboardEntry(date: date, status: "Сервер настроен", endpoint: endpoint, tone: .green)
        }
        guard let feedback = ClipboardWidgetStatus.recent else { return [ready(at: now)] }

        let tone: Color
        switch feedback.tone {
        case .success: tone = .green
        case .warning: tone = .orange
        case .error: tone = .red
        }
        return [ClipboardEntry(date: now, status: feedback.label, endpoint: endpoint, tone: tone),
                ready(at: feedback.expires)]
    }
}

private struct ClipboardWidgetView: View {
    let entry: ClipboardEntry

    var body: some View {
        VStack(spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                Circle()
                    .fill(entry.tone)
                    .frame(width: 6, height: 6)
                    .padding(.top, 5)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.status)
                        .font(.caption.weight(.semibold))
                        .lineLimit(2)
                        .invalidatableContent()
                    if let endpoint = entry.endpoint {
                        Text(verbatim: endpoint)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .privacySensitive()
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 7)
            .padding(.horizontal, 8)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)

            HStack(spacing: 8) {
                Button(intent: SendClipboardIntent()) {
                    Image(systemName: "tray.and.arrow.up")
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color.primary, in: RoundedRectangle(cornerRadius: 12))
                }
                .accessibilityLabel("Отправить текст из буфера обмена")

                Button(intent: CopyLatestIntent()) {
                    Image(systemName: "doc.on.doc")
                        .foregroundStyle(Color.primary)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                }
                .accessibilityLabel("Скопировать последнее сообщение")
            }
            .font(.system(size: 18, weight: .medium))
            .symbolRenderingMode(.monochrome)
            .buttonStyle(.plain)
            .disabled(entry.endpoint == nil)
            .opacity(entry.endpoint == nil ? 0.45 : 1)
        }
        .containerBackground(.background, for: .widget)
    }
}

@main
struct ClipboardWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LocalSyncClipboard", provider: ClipboardProvider()) { entry in
            ClipboardWidgetView(entry: entry)
        }
        .configurationDisplayName("Буфер LocalSync")
        .description("Копирует последнее сообщение и отправляет текст из буфера.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
