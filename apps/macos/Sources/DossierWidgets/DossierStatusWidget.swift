import SwiftUI
import WidgetKit
import DossierKit

/// The Mac's Notification Centre and Desktop widget.
///
/// It holds **no timeline logic**. Every entry it renders comes from
/// `DossierKit.WidgetTimeline` and `WidgetEntries`, which is the same code the
/// iPhone's extension calls — that is what the acceptance criterion "Mac and
/// iPhone widgets are driven by shared timeline code, not two implementations
/// that drift" asks for, and keeping this file thin is how it stays true.
///
/// The reduction it asks for is `.macNotificationCentre`: the run and the two
/// tightest budgets, dropping the report block, because the Mac has the window
/// three inches away.
public struct DossierStatusWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.dossier.widget.status", provider: StatusProvider()) { entry in
            DossierWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Dossier")
        .description("What is running, and the budgets closest to refusing a run.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

/// One entry, carrying the family it was reduced for so the view does not have
/// to reduce anything itself.
public struct StatusEntry: TimelineEntry {
    public let date: Date
    public let paper: PaperEntry
    public let family: PaperFamily

    public init(date: Date, paper: PaperEntry, family: PaperFamily) {
        self.date = date
        self.paper = paper
        self.family = family
    }
}

public struct StatusProvider: TimelineProvider {
    private let reader: WidgetSnapshotReader

    public init(reader: WidgetSnapshotReader = WidgetSnapshotReader()) {
        self.reader = reader
    }

    public func placeholder(in context: Context) -> StatusEntry {
        entry(for: .never, family: family(for: context), at: Date())
    }

    public func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        let now = Date()
        completion(entry(for: reader.load().snapshot, family: family(for: context), at: now))
    }

    /// The whole timeline comes from one read.
    ///
    /// Everything these surfaces render is derivable from `startedAt` and
    /// `updatedAt`, so the plan below is already correct for the next half hour
    /// — including the moment it should stop claiming the run is live. A widget
    /// whose writer has died turns itself into the stopped state on schedule.
    public func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        let now = Date()
        let snapshot = reader.load().snapshot
        let resolved = family(for: context)
        let (entries, reload) = WidgetTimeline.paperEntries(
            for: snapshot, family: resolved, now: now
        )
        completion(
            Timeline(
                entries: entries.map { StatusEntry(date: $0.date, paper: $0, family: resolved) },
                policy: .after(reload)
            )
        )
    }

    private func entry(for snapshot: WidgetSnapshot, family: PaperFamily, at date: Date) -> StatusEntry {
        StatusEntry(
            date: date,
            paper: WidgetEntries.paper(snapshot, family: family, at: date),
            family: family
        )
    }

    /// The Mac's Notification Centre reduction is used for the medium and large
    /// slots; the small slot is the phone's small, because at that size there is
    /// only room for the run either way.
    private func family(for context: Context) -> PaperFamily {
        switch context.family {
        case .systemSmall: return .small
        case .systemMedium: return .macNotificationCentre
        case .systemLarge: return .large
        default: return .macNotificationCentre
        }
    }
}

public struct DossierWidgetEntryView: View {
    @Environment(\.colorScheme) private var colorScheme

    private let entry: StatusEntry

    public init(entry: StatusEntry) { self.entry = entry }

    public var body: some View {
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
