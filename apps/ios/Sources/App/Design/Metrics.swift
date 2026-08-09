import Foundation

// DESIGN.md §3–§5 and §10 iOS, in points.
//
// These are re-stated rather than imported, and that is a decision with a reason.
// `apps/macos/Sources/AppCore/Design/Metrics.swift` holds the same numbers, but
// that package declares `platforms: [.macOS(.v14)]` and a phone cannot link it;
// moving them into `DossierKit` under the same names would make `Spacing`
// ambiguous in every macOS file that imports both modules, which breaks a merged
// app to save nine integers. Colour is what has actually drifted in this repo
// twice, and colour is centralised — every value the phone paints comes from
// `DossierKit.DossierPalette`. `MetricsTests` pins these against DESIGN.md's
// stated scales.

/// DESIGN.md §4: 4px base.
enum Spacing {
    static let xxs: Double = 4
    static let xs: Double = 8
    static let sm: Double = 12
    static let md: Double = 16
    static let lg: Double = 24
    static let xl: Double = 32
    static let xxl: Double = 48

    static let scale: [Double] = [4, 8, 12, 16, 24, 32, 48, 64, 96]
}

/// DESIGN.md §4: soft-rounded. The divergence from the marketing site's 0px
/// buttons is deliberate — a document can be hard-edged; an app somebody sits in
/// for the 4–60 minutes a run takes reads cold that way.
enum Radius {
    static let control: Double = 8
    static let menu: Double = 10
    static let card: Double = 14
    static let panel: Double = 20
    /// Full pills on action buttons and chips.
    static let pill: Double = 999
}

/// DESIGN.md §3, in points.
enum TypeScale {
    static let scale: [Double] = [12, 13.5, 15, 17, 20, 25, 32, 44]

    static let caption: Double = 11
    static let small: Double = 12.5
    static let chrome: Double = 13.5
    static let emphasis: Double = 15
    static let question: Double = 16
    /// Reading prose. The phone mock sets 15/1.62 rather than the desktop 17/1.6
    /// because a 68ch measure does not exist at 393pt; the register is the face
    /// and the leading, not the size.
    static let reading: Double = 15
    static let navTitle: Double = 20
    static let clock: Double = 17
    static let pairingCode: Double = 23
    static let display: Double = 25

    static let chromeLineHeight: Double = 1.45
    static let readingLineHeight: Double = 1.62

    /// ALL-CAPS mono labels at 11–12pt, tracked +0.08em; a chip is tracked less.
    static let monoLabelTracking: Double = 0.08
    static let chipTracking: Double = 0.04
    /// A pairing code is read aloud across a room. That is its whole job.
    static let pairingCodeTracking: Double = 0.12
}

/// DESIGN.md §5: quiet, with one spring. State changes only.
enum Motion {
    static let fast: Double = 0.16
    static let slow: Double = 0.22
    /// `cubic-bezier(.3,.7,.4,1)`
    static let curve: (Double, Double, Double, Double) = (0.3, 0.7, 0.4, 1.0)
    /// The pulsing dot's period. On the phone this is the only thing that moves.
    static let breathPeriod: Double = 1.8
    /// Under Reduce Motion every transition collapses to a fade and the pulse
    /// becomes a static filled dot — the state stays legible, it stops moving.
    static let reducedFade: Double = 0.15
}

/// DESIGN.md §10 iOS and iPadOS.
enum Layout {
    /// iPhone 16 Pro, 393×852pt.
    static let referenceWidth: Double = 393
    static let referenceHeight: Double = 852

    /// **Nothing load-bearing above this line.** The Dynamic Island is present on
    /// the reference frame and the mock draws it 24pt tall at `top:8px`; 59pt is
    /// the safe-area top the system reports there. Every screen's first content
    /// row sits below it, which on iOS means inside the safe area rather than at
    /// a hand-computed offset — `LayoutTests` asserts the constant so a future
    /// `ignoresSafeArea(.container, edges: .top)` has something to fail against.
    static let dynamicIslandInset: Double = 59

    /// WCAG 2.2 SC 2.5.8 is 24pt; Apple's HIG and DESIGN.md §10 both say 44, and
    /// 44 is what this app is held to. It raises the design system's 36px floor.
    static let minimumTarget: Double = 44

    /// Reading measure, in characters. Preserved in iPad portrait rather than
    /// stretched to 834pt just because the space exists.
    static let readingMeasure: Int = 68
    /// 68ch at the reading size, near enough for a `frame(maxWidth:)`.
    static let readingColumnWidth: Double = 620

    /// The persistent live row, above the tab bar.
    static let liveRowHeight: Double = 36

    /// iPad Pro 11", 834×1194pt, no Dynamic Island. Landscape is primary: three
    /// columns do not fit 834pt of portrait width.
    static let padSourceListWidth: Double = 250
    static let padInspectorWidth: Double = 300
    /// Below this the split view collapses and the phone's tab bar takes over.
    static let padLandscapeMinimumWidth: Double = 834
}

// MARK: - The accent budget, declared per screen

/// Every surface the phone can show.
///
/// It is an enum rather than a set of view types so that two rules can be asked
/// of the whole app at once instead of screen by screen: how many filled
/// proof-red moments a screen spends, and whether it has anything to inspect.
/// A screen added without answering both does not compile.
enum IOSScreen: String, CaseIterable {
    case fleet
    case newResearch
    case clarifyingQuestion
    case run
    case reports
    case reportReader
    case spend
    case settings
    case pairing
    case paywall

    /// DESIGN.md §2: one filled proof-red per viewport — the primary action *or*
    /// the active state, never both. Red **text**, rules and washes are exempt;
    /// only fills count. `DesignRuleTests` asserts none of these exceeds one.
    ///
    /// The three zeroes are each a decision the mock made. The interview spends
    /// nothing, so its `Next` is ink: offering a red primary on a screen whose
    /// whole claim is "nothing has spent" would contradict the copy. The run
    /// screen's red is already spent by the pulsing dot and the terminal block's
    /// `retrying`, and `Stop` is not the encouraged action. The reader has none
    /// because DESIGN.md §2 forbids proof-red in a report's reading column.
    var filledRedMoments: [String] {
        switch self {
        case .fleet: return ["Start research"]
        case .newResearch: return ["Start research"]
        case .clarifyingQuestion: return []
        case .run: return []
        case .reports: return ["Start research (empty state only)"]
        case .reportReader: return []
        case .spend: return []
        case .settings: return []
        case .pairing: return []
        case .paywall: return ["Subscribe"]
        }
    }

    var isWithinAccentBudget: Bool { filledRedMoments.count <= 1 }

    /// DESIGN.md §10 iPadOS: "The inspector is for surfaces that have something
    /// to inspect — a report, a run. On list surfaces it goes away rather than
    /// showing an empty shell."
    ///
    /// Expressed as a value the layout reads, so a list surface cannot be given
    /// an inspector by a view that forgot. There is deliberately no `.empty`
    /// case: an empty inspector is the failure this rule exists to prevent.
    var inspector: PadInspector? {
        switch self {
        case .reportReader: return .sources
        case .run: return .runDetail
        case .fleet, .newResearch, .clarifyingQuestion, .reports,
             .spend, .settings, .pairing, .paywall:
            return nil
        }
    }

    /// The mock's `.nav` eyebrow + title. Mono uppercase over a 20pt title.
    var title: String {
        switch self {
        case .fleet: return "Fleet"
        case .newResearch: return "New research"
        case .clarifyingQuestion: return "Before we spend"
        case .run: return "Running"
        case .reports: return "Reports"
        case .reportReader: return "Report"
        case .spend: return "Spend"
        case .settings: return "Settings"
        case .pairing: return "Pair a Mac"
        case .paywall: return "Run in the cloud"
        }
    }
}

/// What a trailing inspector can hold. Two cases, both earned.
enum PadInspector: String, Equatable {
    /// A report's source registry and the panel that produced it.
    case sources
    /// A run's target, depth, estimate band and the budget it draws against.
    case runDetail
}
