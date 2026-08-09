import AppCore
import SwiftUI

/// The report reader — the mock's `#reader`, at window scale.
///
/// DESIGN.md §4's reading layout: one left axis for eyebrow, title and prose;
/// the **sources rail sits right**, because the left margin is reserved for
/// annotation marks. The column is a measured 68ch of the face actually
/// resolved, not a guessed ratio (`ReadingColumn`).
///
/// **No proof-red anywhere on this viewport, filled or otherwise.** DESIGN.md §2
/// forbids it in a report's reading column; the mock's toolbar draws two ghost
/// controls and no primary, so the whole surface spends nothing.
/// `ReportReaderModel.accentBudget` is empty and a test asserts it.
///
/// **Citation numerals are `--info`, which here means provenance and nothing
/// else** — never a run status, never a success. The model can only hand this
/// view a numeral, so there is nothing else to paint.
public struct ReportReaderView: View {
    @Environment(\.theme) private var theme

    private let model: ReportReaderModel
    private let onBack: () -> Void
    private let onDownload: (String) -> Void
    private let onCopyURL: (String) -> Void

    public init(
        model: ReportReaderModel,
        onBack: @escaping () -> Void,
        onDownload: @escaping (String) -> Void,
        onCopyURL: @escaping (String) -> Void
    ) {
        self.model = model
        self.onBack = onBack
        self.onDownload = onDownload
        self.onCopyURL = onCopyURL
    }

    public var body: some View {
        VStack(spacing: 0) {
            toolbar
            HairlineDivider()
            HStack(alignment: .top, spacing: 0) {
                column
                sourcesRail
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    // MARK: - Toolbar

    /// The mock's title bar: the report's name, then `Download .md` and
    /// `Copy URL`. Both ghost — a filled primary here would be the red moment
    /// DESIGN.md §2 forbids on a reading surface, and neither of these is the
    /// page's main action anyway: reading is.
    private var toolbar: some View {
        HStack(spacing: Spacing.xs) {
            ShellButton("Reports", style: .text, action: onBack)
                .fixedSize()
                .accessibilityLabel("Back to reports")

            Text(model.title)
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)
                .lineLimit(1)
                .truncationMode(.tail)

            Spacer(minLength: Spacing.sm)

            ShellButton("Download .md", style: .ghost) { onDownload(model.slug) }
                .fixedSize()

            copyURL
        }
        .padding(.horizontal, Spacing.md)
        .padding(.vertical, Spacing.xs)
        .background(theme.paperShade)
    }

    /// Visible and disabled with the reason stated when the stored URL failed
    /// the scheme guard — DESIGN.md §7's discipline for an unavailable runner,
    /// applied to an unavailable action. Hiding it would leave a user wondering
    /// where the button went.
    @ViewBuilder
    private var copyURL: some View {
        if model.url != nil {
            ShellButton("Copy URL", style: .ghost) { onCopyURL(model.slug) }
                .fixedSize()
        } else {
            ShellButton("Copy URL", style: .ghost) {}
                .fixedSize()
                .disabled(true)
                .opacity(0.5)
                .help(Self.noURLReason)
                .accessibilityLabel("Copy URL. \(Self.noURLReason)")
        }
    }

    static let noURLReason = "This report has no published URL."

    // MARK: - The reading column

    private var column: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Lab(model.eyebrow)
                    .padding(.bottom, 10)

                Text(model.title)
                    .font(theme.readingTitle)
                    .foregroundStyle(theme.ink)
                    .padding(.bottom, 6)

                switch model.body {
                case let .prose(paragraphs):
                    ForEach(paragraphs) { paragraph in
                        ReadingParagraphView(paragraph: paragraph)
                            .padding(.bottom, 14)
                    }
                case let .notOnDevice(message):
                    ShellNotice(message, wash: .info)
                        .padding(.top, Spacing.sm)
                }
            }
            // The measure, not the pane. A 68ch column inside a window the user
            // widened is the point of the rule.
            .frame(maxWidth: theme.readingColumnWidth, alignment: .leading)
            .padding(.horizontal, Spacing.xl)
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: - The sources rail

    private var sourcesRail: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Lab(model.sourcesHeading)
                    .padding(.bottom, 10)

                ForEach(model.sources) { source in
                    HStack(alignment: .top, spacing: 7) {
                        Text(source.numeral)
                            .font(theme.monoLabel)
                            // Provenance. DESIGN.md §2's Dossier delta: --info
                            // marks where a claim came from and nothing else.
                            .foregroundStyle(theme.semantic(.info))
                        VStack(alignment: .leading, spacing: 3) {
                            Text(source.label)
                                .font(theme.chrome)
                                .foregroundStyle(theme.inkSecondary)
                                .lineLimit(2)
                                .truncationMode(.tail)
                            Chip(source.chip, tone: source.isLive ? .ok : .neutral)
                        }
                    }
                    .padding(.bottom, 9)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Source \(source.numeral). \(source.label). \(source.chip).")
                }

                if let checked = model.citationsCheckedNote {
                    Text(checked)
                        .font(theme.monoLabel)
                        .foregroundStyle(theme.inkFaint)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, Spacing.sm)
                }

                // Both carried verbatim from the engine. "Live" means the URL
                // resolves, not that the source supports the claim — a chip
                // without that sentence invites exactly the wrong reading.
                Text(model.liveCaveat)
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.xs)

                Text(model.corroborationNote)
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.md)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: ReportReaderMetrics.railWidth)
        .background(theme.paperShade)
        .overlay(alignment: .leading) { theme.rule.frame(width: 1) }
    }
}

public enum ReportReaderMetrics {
    /// The mock's `grid-template-columns:1fr 236px`.
    public static let railWidth: Double = 236
}

/// One paragraph of report prose, with its citation numerals set inline.
///
/// Built by concatenating `Text`, which is what keeps the numerals **in** the
/// line rather than in an `HStack` beside it: a citation that wraps to its own
/// row is not a citation, it is a footnote marker that lost its sentence.
struct ReadingParagraphView: View {
    @Environment(\.theme) private var theme

    let paragraph: ReadingParagraph

    var body: some View {
        composed
            .lineSpacing(theme.readingLineSpacing)
            .foregroundStyle(theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            // Screen readers get the sentence; the numerals are provenance a
            // reader can reach through the rail, and reading "bracket four" mid
            // sentence is worse than not hearing it.
            .accessibilityLabel(paragraph.plainText)
    }

    private var composed: Text {
        paragraph.runs.reduce(Text("")) { accumulated, run in
            switch run {
            case let .text(text):
                return accumulated + Text(text).font(theme.reading)
            case let .citation(n):
                return accumulated + Text(String(n))
                    .font(theme.monoLabel)
                    .foregroundColor(theme.semantic(.info))
                    .baselineOffset(6)
            }
        }
    }
}
