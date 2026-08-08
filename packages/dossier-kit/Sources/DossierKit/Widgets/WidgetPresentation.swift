import Foundation

/// Where a tap lands.
///
/// Every widget surface deep-links (the mock: "Tapping the run opens the run,
/// the budget opens that key, the report opens the report"), so the link is part
/// of the entry rather than something a view remembers to attach.
///
/// One scheme for the Mac and the phone. They are not sibling apps competing for
/// a scheme on one device, and one scheme keeps the links identical across the
/// engine's two hosts — which is the property that lets the same reduction feed
/// both.
public enum DeepLink: Sendable, Equatable {
    case run(id: String)
    /// The provider's raw id — `gemini`, `perplexity` — never its display label.
    case budget(provider: String)
    case report(id: String)
    case fleet
    /// The Control Centre control and the empty widgets: start something.
    case newRun

    public static let scheme = "dossier"

    public var url: URL {
        var components = URLComponents()
        components.scheme = Self.scheme
        switch self {
        case let .run(id):
            components.host = "run"
            components.path = "/" + id
        case let .budget(provider):
            components.host = "budget"
            components.path = "/" + provider
        case let .report(id):
            components.host = "report"
            components.path = "/" + id
        case .fleet:
            components.host = "fleet"
        case .newRun:
            components.host = "new"
        }
        // Every case above sets a scheme and a host, so this cannot fail. The
        // crash is the assertion that says so, and it fires in a test rather
        // than in a shipped build.
        guard let url = components.url else {
            preconditionFailure("DeepLink produced no URL: \(self)")
        }
        return url
    }

    /// Untrusted input: a URL handed to the app by the system, which anything on
    /// the device can send. An unrecognised shape is nil, never a guess.
    public static func parse(_ url: URL) -> DeepLink? {
        guard url.scheme == scheme, let host = url.host else { return nil }
        let identifier = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path

        switch host {
        case "run": return identifier.isEmpty ? nil : .run(id: identifier)
        case "budget": return identifier.isEmpty ? nil : .budget(provider: identifier)
        case "report": return identifier.isEmpty ? nil : .report(id: identifier)
        case "fleet": return .fleet
        case "new": return .newRun
        default: return nil
        }
    }
}

/// The status dot, which is the only thing that carries run state.
///
/// **There is no `info` case, deliberately.** DESIGN.md §2 re-scopes `--info` to
/// provenance — citation numerals, source chips, the independent-domain count —
/// and says so explicitly: "It is never a run status, never a success, never a
/// CTA. Resist the pull to make 'running' blue." A dot type with no blue case
/// cannot express one.
public enum DotState: String, Sendable, Equatable {
    /// Proof-red, pulsing. The one moving thing on any of these surfaces.
    case live
    case ok
    case warn
    case none
}

/// The glyph an accessory family uses in place of a colour.
///
/// Lock Screen accessory widgets render in the system's vibrant monochrome. The
/// mock's rule: "the breached-budget and running states must differ by glyph and
/// number rather than by hue."
public enum AccessoryGlyph: String, Sendable, Equatable {
    case running = "◈"
    case idle = "◇"
    /// The hatch, matching the breached meter's hatched fill on the paper
    /// surfaces — the same idea rendered where there is no fill to hatch.
    case breached = "▨"
    case attention = "▲"
}

// MARK: - Blocks

public struct RunBlock: Sendable, Equatable {
    public let runId: String
    public let title: String
    public let machine: String
    public let runner: String
    public let progress: RunProgressView
    public let costBand: CostBand?
    public let dot: DotState
    /// Set once the run has stopped: the mock's "Stalled after 4m 12s — $0.90
    /// committed is not refunded". Absent while the run is live.
    public let terminalNote: String?

    public init(runId: String, title: String, machine: String, runner: String,
                progress: RunProgressView, costBand: CostBand?, dot: DotState,
                terminalNote: String? = nil) {
        self.runId = runId
        self.title = title
        self.machine = machine
        self.runner = runner
        self.progress = progress
        self.costBand = costBand
        self.dot = dot
        self.terminalNote = terminalNote
    }

    /// `on Studio Mac · ~$3–7` — the small widget's footer.
    public var machineAndCost: String {
        guard let band = costBand else { return "on \(machine)" }
        return "on \(machine) · \(band.formatted)"
    }
}

public struct BudgetRow: Sendable, Equatable {
    public let provider: String
    public let providerLabel: String
    /// `$41.20 / $60` — the compact form every widget uses.
    public let pair: String
    public let position: BudgetPosition
    public let link: DeepLink

    public init(provider: String, providerLabel: String, pair: String,
                position: BudgetPosition, link: DeepLink) {
        self.provider = provider
        self.providerLabel = providerLabel
        self.pair = pair
        self.position = position
        self.link = link
    }
}

public struct ReportBlock: Sendable, Equatable {
    public let reportId: String
    public let title: String
    /// The one-line summary. APPS-00: it is what makes a report worth a
    /// home-screen slot rather than an app icon.
    public let summary: String
    /// `31 domains` — support counted in independent registrable domains, never
    /// in how many backends agreed (DESIGN.md §9).
    public let domains: String

    public init(reportId: String, title: String, summary: String, domains: String) {
        self.reportId = reportId
        self.title = title
        self.summary = summary
        self.domains = domains
    }
}

// MARK: - Entries

/// What a paper surface renders: the Home Screen families and the Mac's
/// Notification Centre / Desktop widget.
public struct PaperEntry: Sendable, Equatable {
    public let date: Date
    public let staleness: ActivityLifecycle.Staleness
    public let eyebrow: String
    public let dot: DotState
    public let run: RunBlock?
    public let budgets: [BudgetRow]
    public let report: ReportBlock?
    /// The idle surfaces' second line: `Last landed 41m ago`, `Nothing running`.
    public let restingLines: [String]
    public let footerLeading: String?
    public let footerTrailing: String?
    public let link: DeepLink

    public init(date: Date, staleness: ActivityLifecycle.Staleness, eyebrow: String,
                dot: DotState, run: RunBlock? = nil, budgets: [BudgetRow] = [],
                report: ReportBlock? = nil, restingLines: [String] = [],
                footerLeading: String? = nil, footerTrailing: String? = nil,
                link: DeepLink) {
        self.date = date
        self.staleness = staleness
        self.eyebrow = eyebrow
        self.dot = dot
        self.run = run
        self.budgets = budgets
        self.report = report
        self.restingLines = restingLines
        self.footerLeading = footerLeading
        self.footerTrailing = footerTrailing
        self.link = link
    }

    /// A surface is never blank. Every family's empty state says what is true
    /// and what is available (the mock: "Says what is true and what is
    /// available, never a blank tile").
    public var isBlank: Bool {
        run == nil && budgets.isEmpty && report == nil && restingLines.isEmpty
    }
}

/// What an accessory family renders.
///
/// **This type has no colour field of any kind, and that is the point.** The
/// accessory families are drawn by the system in vibrant monochrome; a colour
/// cannot leak into one because the value that reaches the view has nowhere to
/// put it. The state is carried by `glyph` and by the numbers.
public struct AccessoryEntry: Sendable, Equatable {
    public let date: Date
    public let glyph: AccessoryGlyph
    /// The number that does the work at a glance: `12:04`, `$2.60 left`.
    public let headline: String
    public let caption: String?
    public let detail: String?
    public let link: DeepLink

    public init(date: Date, glyph: AccessoryGlyph, headline: String,
                caption: String? = nil, detail: String? = nil, link: DeepLink) {
        self.date = date
        self.glyph = glyph
        self.headline = headline
        self.caption = caption
        self.detail = detail
        self.link = link
    }

    /// `◈ 1 running · 12:04` — the inline family is one string.
    public var inlineText: String { "\(glyph.rawValue) \(headline)" }
}

/// The Live Activity's five presentations. StandBy is one of them rather than a
/// widget family, because that is what the system does: a Live Activity on a
/// charging phone laid on its side *is* StandBy.
public enum ActivityPresentation: String, Sendable, Equatable, CaseIterable {
    case lockScreen
    case standBy
    case islandCompact
    case islandMinimal
    case islandExpanded
}

public struct ActivityEntry: Sendable, Equatable {
    public let presentation: ActivityPresentation
    public let dot: DotState
    /// `Dossier · running on Studio Mac`, `Dossier · stopped`.
    public let eyebrow: String?
    /// **Nil on compact and minimal, deliberately** — the mock: "the compact
    /// form drops the title rather than truncating it to nothing".
    public let title: String?
    public let members: String?
    public let clock: String?
    public let costBand: String?
    public let terminalNote: String?
    public let link: DeepLink

    public init(presentation: ActivityPresentation, dot: DotState, eyebrow: String?,
                title: String?, members: String?, clock: String?, costBand: String?,
                terminalNote: String?, link: DeepLink) {
        self.presentation = presentation
        self.dot = dot
        self.eyebrow = eyebrow
        self.title = title
        self.members = members
        self.clock = clock
        self.costBand = costBand
        self.terminalNote = terminalNote
        self.link = link
    }
}
