import SwiftUI
import WidgetKit
import DossierKit

// MARK: - Home Screen

/// The Home Screen families. The reduction is `DossierKit`'s — this file only
/// chooses which family to ask for and hands the entry to the shared view.
struct DossierHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.dossier.widget.home", provider: PaperProvider()) { entry in
            PaperEntryView(entry: entry)
        }
        .configurationDisplayName("Dossier")
        .description("What is running, how much is left, and what you last learned.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct PaperTimelineEntry: TimelineEntry {
    let date: Date
    let paper: PaperEntry
    let family: PaperFamily
}

struct PaperProvider: TimelineProvider {
    private let reader = WidgetSnapshotReader()

    func placeholder(in context: Context) -> PaperTimelineEntry {
        make(.never, context: context, at: Date())
    }

    func getSnapshot(in context: Context, completion: @escaping (PaperTimelineEntry) -> Void) {
        completion(make(reader.load().snapshot, context: context, at: Date()))
    }

    /// One read produces the next half hour, including the point at which the
    /// entries stop claiming the run is live. A widget whose writer has died
    /// turns itself into the stopped state on schedule.
    func getTimeline(in context: Context, completion: @escaping (Timeline<PaperTimelineEntry>) -> Void) {
        let now = Date()
        let snapshot = reader.load().snapshot
        let family = family(for: context)
        let (entries, reload) = WidgetTimeline.paperEntries(for: snapshot, family: family, now: now)
        completion(
            Timeline(
                entries: entries.map { PaperTimelineEntry(date: $0.date, paper: $0, family: family) },
                policy: .after(reload)
            )
        )
    }

    private func make(_ snapshot: WidgetSnapshot, context: Context, at date: Date) -> PaperTimelineEntry {
        let family = family(for: context)
        return PaperTimelineEntry(
            date: date,
            paper: WidgetEntries.paper(snapshot, family: family, at: date),
            family: family
        )
    }

    private func family(for context: Context) -> PaperFamily {
        switch context.family {
        case .systemSmall: return .small
        case .systemMedium: return .medium
        case .systemLarge: return .large
        default: return .small
        }
    }
}

struct PaperEntryView: View {
    @Environment(\.colorScheme) private var colorScheme
    let entry: PaperTimelineEntry

    var body: some View {
        PaperWidgetView(
            entry: entry.paper,
            family: entry.family,
            scheme: colorScheme == .dark ? .dark : .light
        )
        .widgetURL(entry.paper.link.url)
        .containerBackground(for: .widget) {
            Color(WidgetPalette(scheme: colorScheme == .dark ? .dark : .light).paper)
        }
    }
}

// MARK: - Lock Screen accessories

/// The accessory families, drawn by the system in vibrant monochrome.
///
/// **Nothing here sets a colour.** `AccessoryEntry` has no field that could
/// carry one, so the state is legible from the glyph and the numbers alone —
/// which is the only way it can be, because the system will render whatever this
/// returns as a single tint.
struct DossierAccessoryWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.dossier.widget.accessory", provider: AccessoryProvider()) { entry in
            AccessoryEntryView(entry: entry)
                .widgetURL(entry.accessory.link.url)
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("Dossier")
        .description("The run, or the budget closest to refusing one.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct AccessoryTimelineEntry: TimelineEntry {
    let date: Date
    let accessory: AccessoryEntry
    let family: AccessoryFamily
}

struct AccessoryProvider: TimelineProvider {
    private let reader = WidgetSnapshotReader()

    func placeholder(in context: Context) -> AccessoryTimelineEntry {
        make(.never, context: context, at: Date())
    }

    func getSnapshot(in context: Context, completion: @escaping (AccessoryTimelineEntry) -> Void) {
        completion(make(reader.load().snapshot, context: context, at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<AccessoryTimelineEntry>) -> Void) {
        let now = Date()
        let snapshot = reader.load().snapshot
        let family = family(for: context)
        let (entries, reload) = WidgetTimeline.accessoryEntries(for: snapshot, family: family, now: now)
        completion(
            Timeline(
                entries: entries.map { AccessoryTimelineEntry(date: $0.date, accessory: $0, family: family) },
                policy: .after(reload)
            )
        )
    }

    private func make(_ snapshot: WidgetSnapshot, context: Context, at date: Date) -> AccessoryTimelineEntry {
        let family = family(for: context)
        return AccessoryTimelineEntry(
            date: date,
            accessory: WidgetEntries.accessory(snapshot, family: family, at: date),
            family: family
        )
    }

    private func family(for context: Context) -> AccessoryFamily {
        switch context.family {
        case .accessoryCircular: return .circular
        case .accessoryRectangular: return .rectangular
        default: return .inline
        }
    }
}

struct AccessoryEntryView: View {
    let entry: AccessoryTimelineEntry

    var body: some View {
        switch entry.family {
        case .circular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Text(entry.accessory.headline)
                        .font(.system(size: 13, weight: .bold, design: .monospaced))
                        .minimumScaleFactor(0.6)
                        .lineLimit(1)
                    if let caption = entry.accessory.caption {
                        Text(caption)
                            .font(.system(size: 8, design: .monospaced))
                            .opacity(0.8)
                    }
                }
                .padding(4)
            }
        case .rectangular:
            VStack(alignment: .leading, spacing: 2) {
                if let caption = entry.accessory.caption {
                    Text(caption)
                        .font(.system(size: 10, design: .monospaced))
                        .opacity(0.75)
                }
                Text(entry.accessory.headline)
                    .font(.system(size: 12, weight: .bold))
                    .lineLimit(1)
                if let detail = entry.accessory.detail {
                    Text(detail)
                        .font(.system(size: 10, design: .monospaced))
                        .opacity(0.8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .inline:
            Text(entry.accessory.inlineText)
        }
    }
}
