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
        ClipboardEntry(date: .now, status: "Сервер настроен", endpoint: "192.168.1.10:8787", tone: Color(uiColor: LocalSyncDesign.success))
    }

    func getSnapshot(in context: Context, completion: @escaping (ClipboardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entries()[0])
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipboardEntry>) -> Void) {
        completion(Timeline(entries: entries(), policy: .never))
    }

    private func entries() -> [ClipboardEntry] {
        let now = Date.now
        guard let endpoint = Connection.load()?.displayEndpoint else {
            return [ClipboardEntry(date: now, status: "Не подключено", endpoint: nil, tone: Color(uiColor: LocalSyncDesign.muted))]
        }

        func ready(at date: Date) -> ClipboardEntry {
            ClipboardEntry(date: date, status: "Сервер настроен", endpoint: endpoint, tone: Color(uiColor: LocalSyncDesign.success))
        }
        guard let feedback = ClipboardWidgetStatus.recent else { return [ready(at: now)] }

        let tone: Color
        switch feedback.tone {
        case .success: tone = Color(uiColor: LocalSyncDesign.success)
        case .warning: tone = Color(uiColor: LocalSyncDesign.warning)
        case .error: tone = Color(uiColor: LocalSyncDesign.error)
        }
        return [ClipboardEntry(date: now, status: feedback.label, endpoint: endpoint, tone: tone),
                ready(at: feedback.expires)]
    }
}

private struct ClipboardWidgetView: View {
    let entry: ClipboardEntry

    var body: some View {
        VStack(spacing: LocalSyncDesign.gap) {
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
            .background(Color(uiColor: LocalSyncDesign.control), in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)

            HStack(spacing: LocalSyncDesign.gap) {
                Button(intent: SendClipboardIntent()) {
                    Image(systemName: "tray.and.arrow.up")
                        .foregroundStyle(Color(uiColor: LocalSyncDesign.onPrimary))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color(uiColor: LocalSyncDesign.primary), in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
                }
                .accessibilityLabel("Отправить текст из буфера обмена")

                Button(intent: CopyLatestIntent()) {
                    Image(systemName: "doc.on.doc")
                        .foregroundStyle(Color(uiColor: LocalSyncDesign.text))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color(uiColor: LocalSyncDesign.control), in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
                }
                .accessibilityLabel("Скопировать последнее сообщение")
            }
            .font(.system(size: LocalSyncDesign.actionIcon, weight: .semibold))
            .symbolRenderingMode(.monochrome)
            .buttonStyle(.plain)
            .disabled(entry.endpoint == nil)
            .opacity(entry.endpoint == nil ? 0.45 : 1)
        }
        .containerBackground(Color(uiColor: LocalSyncDesign.background), for: .widget)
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
