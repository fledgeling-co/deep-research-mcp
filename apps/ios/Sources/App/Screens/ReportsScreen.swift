import SwiftUI
import DossierKit

/// Title plus one-line summary on every row — the same pair the ledger reuses.
///
/// The rows are runs that produced a report: `Run` already carries the
/// AI-generated title, the one-line summary and the slug, which is exactly what
/// the mock draws. There is no separate reports endpoint to read, and inventing
/// a second list from a second source would be two answers to "what did I run".
struct ReportsScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    @State private var composing = false

    var body: some View {
        Screen(.reports, eyebrow: eyebrow, refresh: { await store.refreshRuns() }) {
            switch store.runs {
            case .idle, .loading:
                LoadableState(isLoading: true, error: nil)
            case let .failed(error):
                LoadableState(isLoading: false, error: error)
            case .loaded, .offline:
                if case .offline = store.runs {
                    Notice(chip: "Offline", title: "Showing what is saved here",
                           detail: "Reports you have already opened stay readable. New ones arrive when you are back.")
                }
                if store.reports.isEmpty {
                    EmptyBlock(
                        label: "No reports yet",
                        body: "Your first run lands here with a title and a summary, and stays readable offline.",
                        actionTitle: "Start research",
                        action: { composing = true }
                    )
                } else {
                    ForEach(store.reports) { run in
                        NavigationLink { ReportReader(run: run) } label: { ReportRow(run: run) }
                            .buttonStyle(.plain)
                    }
                }
            }
        }
        .sheet(isPresented: $composing) {
            NavigationStack { NewResearchScreen(store: store) }
        }
    }

    private var eyebrow: String {
        store.reports.isEmpty ? "Nothing yet" : "\(store.reports.count) saved"
    }
}

struct ReportRow: View {
    @Environment(\.theme) private var theme
    let run: WireRun

    var body: some View {
        HairlineRow {
            VStack(alignment: .leading, spacing: 2) {
                Text(run.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                    .multilineTextAlignment(.leading)
                // Never dropped for width. A row without it is the bare entry
                // this product exists to abolish.
                Text(run.summary ?? RunLabelText.provisionalSummary)
                    .font(theme.chromeSmall)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Spacing.xxs) {
                    Text(dateLabel).font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                }
                .padding(.top, 3)
            }
            Spacer(minLength: 0)
        }
    }

    private var dateLabel: String {
        formatPairedDate(Date(timeIntervalSince1970: Double(run.finishedAt ?? run.startedAt) / 1000))
    }
}

/// The reading register, on a phone.
///
/// Serif prose, `--info` citation numerals, one highlighted quote — and **no
/// proof-red anywhere in the column**, which is DESIGN.md §2's rule about a
/// report's reading surface rather than a stylistic preference.
struct ReportReader: View {
    @Environment(\.theme) private var theme
    let run: WireRun

    var body: some View {
        Screen(.reportReader, eyebrow: eyebrow) {
            Text(run.title)
                .font(theme.font(.reading, size: TypeScale.navTitle, weight: .medium))
                .foregroundStyle(theme.ink)

            switch body_ {
            case let .some(report):
                ForEach(Array(report.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                    Text(paragraph)
                        .font(theme.reading)
                        .lineSpacing(TypeScale.reading * (TypeScale.readingLineHeight - 1))
                        .foregroundStyle(theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case .none:
                // Honest rather than blank: `apps/api` serves no report body, so
                // one that has not been saved to this device has to be opened
                // where it is published.
                Notice(
                    chip: "Not saved here",
                    title: "This report has not been downloaded",
                    detail: "Open it on the web to read it, or export it once and it stays readable offline.",
                    tone: .info
                )
            }

            exportCard
        }
    }

    private var eyebrow: String {
        "\(run.tier.rawValue) · \(formatPairedDate(Date(timeIntervalSince1970: Double(run.finishedAt ?? run.startedAt) / 1000)))"
    }

    /// The locally-cached bundle, if this device has one.
    private var body_: ReadableReport? {
        run.reportSlug.flatMap { ReadableReport.cached(slug: $0) }
    }

    private var exportCard: some View {
        Card {
            Lab("Export")
            HStack(spacing: Spacing.xxs) {
                ForEach(BundleEntry.allCases, id: \.rawValue) { entry in
                    Chip(entry.rawValue)
                }
            }
            .padding(.top, Spacing.xxs)
            Text(ReportExport.corroborationNote)
                .font(theme.monoLabel)
                .foregroundStyle(theme.inkFaint)
                .padding(.top, Spacing.xxs)
        }
    }
}

/// A report the phone can actually read.
///
/// **The seam this feature does not close.** `apps/api` has no report-body
/// route: reports are published by `apps/web` at a slug, and `DOS-reports` owns
/// that surface. So the reader's source is a protocol, and the shipped
/// conformance is the on-device bundle a previous export wrote — which is what
/// makes the offline frame's promise ("14 saved reports · Readable") true rather
/// than aspirational. Fetching a body over the API is a named gap, not a silent
/// one.
struct ReadableReport: Equatable {
    let slug: String
    let paragraphs: [String]

    static func cached(slug: String, in directory: URL? = ReportExport.cacheDirectory) -> ReadableReport? {
        guard let directory,
              let path = try? ReportExport.entryPath(.distilled, for: slug),
              let text = try? String(
                  contentsOf: directory.appendingPathComponent(path), encoding: .utf8
              )
        else { return nil }
        let paragraphs = text
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return paragraphs.isEmpty ? nil : ReadableReport(slug: slug, paragraphs: paragraphs)
    }
}

extension ReportExport {
    /// Where an exported bundle lands on this device. Application Support rather
    /// than Caches: a report the user chose to keep must not be evicted by the
    /// system the next time storage is tight.
    static var cacheDirectory: URL? {
        try? FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true
        ).appendingPathComponent("Reports", isDirectory: true)
    }
}
