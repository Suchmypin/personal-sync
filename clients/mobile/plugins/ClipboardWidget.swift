import SwiftUI
import UIKit
import WidgetKit

private struct ClipboardEntry: TimelineEntry {
    let date: Date
    let endpoint: String?
}

private struct ClipboardProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClipboardEntry {
        ClipboardEntry(date: .now, endpoint: "192.168.1.10:8787")
    }

    func getSnapshot(in context: Context, completion: @escaping (ClipboardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipboardEntry>) -> Void) {
        completion(Timeline(entries: [current()], policy: .after(.now.addingTimeInterval(900))))
    }

    private func current() -> ClipboardEntry {
        ClipboardEntry(date: .now, endpoint: Connection.load()?.displayEndpoint)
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
                    let ready = entry.endpoint != nil
                    let ink = Color(uiColor: ready ? LocalSyncDesign.success : LocalSyncDesign.muted)
                    Image(uiImage: LocalSyncIcon.image(ready ? .circleCheck : .info, size: LocalSyncDesign.statusIcon))
                        .renderingMode(.template)
                        .foregroundStyle(ink)
                        .accessibilityHidden(true)
                    Text(ready ? "Настроено" : "Открой LocalSync")
                        .font(.system(size: labelSize, weight: .semibold))
                        .foregroundStyle(ink)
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
            .background(Color(uiColor: entry.endpoint == nil ? LocalSyncDesign.control : LocalSyncDesign.copySuccessFill),
                        in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)

            HStack(spacing: LocalSyncDesign.gap) {
                action("send", icon: .upload, label: "Отправить из буфера", primary: true)
                action("copy", icon: .copy, label: "Копировать последнее", primary: false)
            }
        }
        .widgetURL(URL(string: "personal-sync://widget"))
        .containerBackground(Color(uiColor: LocalSyncDesign.background), for: .widget)
    }

    private func action(_ route: String, icon: LocalSyncIcon, label: String, primary: Bool) -> some View {
        Link(destination: URL(string: "personal-sync://widget/\(route)")!) {
            Image(uiImage: LocalSyncIcon.image(icon, size: LocalSyncDesign.actionIcon))
                .renderingMode(.template)
                .foregroundStyle(Color(uiColor: primary ? LocalSyncDesign.onPrimary : LocalSyncDesign.text))
                .frame(maxWidth: .infinity, minHeight: LocalSyncDesign.target)
                .background(Color(uiColor: primary ? LocalSyncDesign.primary : LocalSyncDesign.control),
                            in: RoundedRectangle(cornerRadius: LocalSyncDesign.controlRadius))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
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
