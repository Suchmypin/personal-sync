import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private struct ClipboardEntry: TimelineEntry {
    let date: Date
    let endpoint: String?
    var feedback: WidgetCopyFeedback? = nil
}

private struct ClipboardProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClipboardEntry {
        ClipboardEntry(date: .now, endpoint: "192.168.1.10:8787")
    }

    func getSnapshot(in context: Context, completion: @escaping (ClipboardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entries()[0])
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipboardEntry>) -> Void) {
        completion(Timeline(entries: entries(), policy: .after(.now.addingTimeInterval(900))))
    }

    private func entries() -> [ClipboardEntry] {
        let endpoint = Connection.load()?.displayEndpoint
        if let result = WidgetCopyFeedback.recent {
            return [ClipboardEntry(date: .now, endpoint: endpoint, feedback: result.feedback),
                    ClipboardEntry(date: result.validUntil, endpoint: endpoint)]
        }
        return [ClipboardEntry(date: .now, endpoint: endpoint)]
    }
}

private struct ClipboardWidgetView: View {
    let entry: ClipboardEntry
    @ScaledMetric(relativeTo: .caption) private var labelSize = LocalSyncDesign.labelText
    @ScaledMetric(relativeTo: .caption2) private var detailSize = LocalSyncDesign.detailText

    var body: some View {
        VStack(spacing: LocalSyncDesign.gap) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    Image(uiImage: LocalSyncIcon.image(statusIcon, size: LocalSyncDesign.statusIcon))
                        .renderingMode(.template)
                        .foregroundStyle(Color(uiColor: statusInk))
                        .accessibilityHidden(true)
                    Text(entry.feedback?.rawValue ?? (entry.endpoint == nil ? "Открой LocalSync" : "Настроено"))
                        .invalidatableContent()
                        .font(.system(size: labelSize, weight: .semibold))
                        .foregroundStyle(Color(uiColor: statusInk))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
                if let endpoint = entry.endpoint {
                    Text(verbatim: endpoint)
                        .font(.system(size: detailSize, design: .monospaced))
                        .foregroundStyle(Color(uiColor: LocalSyncDesign.muted))
                        .lineLimit(1)
                        .minimumScaleFactor(0.65)
                        .truncationMode(.middle)
                        .privacySensitive()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(LocalSyncDesign.gap)
            .background(Color(uiColor: statusFill),
                        in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)

            HStack(spacing: LocalSyncDesign.gap) {
                Link(destination: URL(string: "personal-sync://widget/send")!) {
                    actionIcon(.upload, primary: true)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Отправить из буфера")

                Button(intent: CopyLatestIntent()) {
                    actionIcon(.copy, primary: false)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Копировать последнее")
            }
        }
        .widgetURL(URL(string: "personal-sync://widget"))
        .containerBackground(Color(uiColor: LocalSyncDesign.background), for: .widget)
    }

    private var statusIcon: LocalSyncIcon {
        switch entry.feedback {
        case .copied: .circleCheck
        case .failed, .revoked, .clipboardUnavailable: .circleAlert
        case .empty, .disconnected: .info
        case nil: entry.endpoint == nil ? .info : .circleCheck
        }
    }

    private var statusInk: UIColor {
        switch entry.feedback {
        case .copied: LocalSyncDesign.success
        case .failed, .revoked, .clipboardUnavailable: LocalSyncDesign.error
        case .empty, .disconnected: LocalSyncDesign.warning
        case nil: entry.endpoint == nil ? LocalSyncDesign.muted : LocalSyncDesign.success
        }
    }

    private var statusFill: UIColor {
        switch entry.feedback {
        case .copied: LocalSyncDesign.copySuccessFill
        case .failed, .revoked, .clipboardUnavailable: LocalSyncDesign.errorFill
        case .empty, .disconnected: LocalSyncDesign.warningFill
        case nil: entry.endpoint == nil ? LocalSyncDesign.control : LocalSyncDesign.copySuccessFill
        }
    }

    private func actionIcon(_ icon: LocalSyncIcon, primary: Bool) -> some View {
        Image(uiImage: LocalSyncIcon.image(icon, size: LocalSyncDesign.actionIcon))
            .renderingMode(.template)
            .foregroundStyle(Color(uiColor: primary ? LocalSyncDesign.onPrimary : LocalSyncDesign.text))
            .frame(maxWidth: .infinity, minHeight: LocalSyncDesign.target)
            .background(Color(uiColor: primary ? LocalSyncDesign.primary : LocalSyncDesign.control),
                        in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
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
