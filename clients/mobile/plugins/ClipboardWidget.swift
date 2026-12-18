import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private struct ClipboardEntry: TimelineEntry {
    let date: Date
    let status: String
}

private struct ClipboardProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClipboardEntry {
        ClipboardEntry(date: .now, status: "Буфер обмена")
    }

    func getSnapshot(in context: Context, completion: @escaping (ClipboardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entries()[0])
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipboardEntry>) -> Void) {
        completion(Timeline(entries: entries(), policy: .never))
    }

    private func entries() -> [ClipboardEntry] {
        guard ClipboardWidgetStatus.connected else {
            return [ClipboardEntry(date: .now, status: "Подключи LocalSync")]
        }
        guard let feedback = ClipboardWidgetStatus.recent else {
            return [ClipboardEntry(date: .now, status: "Буфер обмена")]
        }
        return [ClipboardEntry(date: .now, status: feedback.label),
                ClipboardEntry(date: feedback.expires, status: "Буфер обмена")]
    }
}

@main
struct ClipboardWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LocalSyncClipboard", provider: ClipboardProvider()) { entry in
            VStack(alignment: .leading, spacing: 5) {
                Label("LocalSync", systemImage: "doc.on.clipboard")
                    .font(.subheadline.weight(.semibold))
                    .labelStyle(.titleAndIcon)
                Text(entry.status)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .invalidatableContent()
                Spacer(minLength: 0)
                Button(intent: CopyLatestIntent()) {
                    Label("Копировать", systemImage: "doc.on.doc")
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .padding(.horizontal, 8)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .background(Color.primary, in: RoundedRectangle(cornerRadius: 10))
                }
                .accessibilityLabel("Копировать последнее сообщение")
                Button(intent: SendClipboardIntent()) {
                    Label("Из буфера", systemImage: "paperplane")
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .padding(.horizontal, 8)
                        .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                }
                .accessibilityLabel("Отправить текст из буфера")
            }
            .font(.caption.weight(.medium))
            .buttonStyle(.plain)
            .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Буфер LocalSync")
        .description("Копирует последнее сообщение и отправляет текст из буфера.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
