import Foundation

/// The window's seven sections, in the macOS mock's own sidebar order.
///
/// The shell builds the room; nine sibling features furnish it. Every section is
/// reachable from the first launch and every one renders the mock's own
/// empty/first-run state for content it does not own (R10). The copy below is
/// taken from the mock rather than written here — where the mock states an empty
/// state verbatim it is quoted, and where it does not, the wording is derived from
/// that section's own note and subtitle in the mock. Nothing invents a product
/// claim the design contract has not already made.
public enum ShellSection: String, CaseIterable, Identifiable, Sendable {
    case research
    case reports
    case fleet
    case keys
    case ledger
    case credits
    case settings

    public var id: String { rawValue }

    /// Sidebar label, verbatim from the mock's `.side` list.
    public var title: String {
        switch self {
        case .research: return "Research"
        case .reports: return "Reports"
        case .fleet: return "Fleet"
        case .keys: return "Keys & budgets"
        case .ledger: return "Ledger"
        case .credits: return "Credits"
        case .settings: return "Settings"
        }
    }

    /// SF Symbol for the sidebar row. DESIGN.md §10's shared rule: chrome the OS
    /// owns takes the OS's own material and glyphs; a sidebar row is OS chrome.
    /// (The mock's `◈ ▤ ◇ ⚿ ≡ ◎ ⚙` are stand-ins for exactly these.)
    public var symbol: String {
        switch self {
        case .research: return "magnifyingglass"
        case .reports: return "doc.text"
        case .fleet: return "desktopcomputer"
        case .keys: return "key"
        case .ledger: return "list.bullet.rectangle"
        case .credits: return "creditcard"
        case .settings: return "gearshape"
        }
    }

    /// The window title bar's label for this section, matching the mock's `.tbar`.
    public var windowSubtitle: String {
        switch self {
        case .research: return "New research"
        default: return title
        }
    }

    /// Which sibling feature fills this section in. Recorded so a reader of the
    /// shell knows an empty section is a scope boundary, not an unfinished screen.
    ///
    /// Nil where the section renders for real: Settings always did, and Reports
    /// does since `DOS-macos-reports`. A section that draws its own list, reader
    /// and states is not waiting on anybody, and the "this section is the shell"
    /// line under it would be false.
    public var ownedBy: String? {
        switch self {
        case .research: return "DOS-run-lifecycle"
        case .reports: return nil
        case .fleet: return "DOS-pairing"
        case .keys: return "DOS-keys-budgets"
        case .ledger: return "DOS-ledger"
        case .credits: return "DOS-auth-billing / DOS-credits"
        case .settings: return nil // this feature owns three of its rows
        }
    }

    /// Nil for Settings, which the shell renders for real.
    public var emptyState: EmptyStateCopy? {
        switch self {
        case .research:
            // The mock's `#firstrun` block. The action is the mock's own verb from
            // the popover and the Reports empty state; "Run the free setup check"
            // is `DOS-runners`' and is deliberately not offered by the shell.
            return EmptyStateCopy(
                label: "Research your AI can be held to",
                register: .heading,
                body: "You can start without an API key — Dossier will use a coding CLI you already pay for. Add keys later for the paid backends.",
                action: "Start research"
            )
        case .reports:
            // Verbatim from the mock's `#loading` empty card.
            return EmptyStateCopy(
                label: "No reports yet",
                body: "Your first run lands here with a title and a one-line summary, and stays readable offline.",
                action: "Start research"
            )
        case .fleet:
            // Derived from the mock's Fleet aside ("Pair a device", QR + spoken
            // code) and its note about a dimmed, never hidden machine.
            return EmptyStateCopy(
                label: "Only this Mac",
                body: "Pair an iPhone, an iPad or another Mac by QR or a spoken code, and it appears here — dimmed when it cannot be reached, never hidden.",
                action: nil
            )
        case .keys:
            // Derived from the section's own subtitle in the mock.
            return EmptyStateCopy(
                label: "No keys set",
                body: "Every key carries its own budget. Four keys is four independent budgets, each with its own spend, limit and period.",
                action: nil
            )
        case .ledger:
            // Derived from the section's note: a bare amount and a timestamp is
            // not an acceptable row.
            return EmptyStateCopy(
                label: "No transactions yet",
                body: "Every run that costs anything lands here, labelled with its title and its one-line summary, so a row says what you bought.",
                action: nil
            )
        case .credits:
            // Verbatim from the mock's "Not subscribed" card.
            return EmptyStateCopy(
                label: "Not subscribed",
                body: "Credits need a cloud subscription, because they spend our provider accounts rather than yours.",
                action: nil
            )
        case .settings:
            return nil
        }
    }
}

public struct EmptyStateCopy: Equatable, Sendable {
    /// How the first line is set. The mock uses both registers and they are not
    /// interchangeable: the empty *list* cards head with a mono `.lab`, while the
    /// first-run screen heads with a 25px heading. Rendering the heading as a
    /// tracked, upper-cased mono label is the mistake this distinction prevents.
    public enum Register: Sendable, Equatable {
        /// Mono, 11pt, upper, tracked — the mock's `.lab`.
        case label
        /// Chrome, 25pt — the mock's first-run `<h3>`.
        case heading
    }

    public let label: String
    public let register: Register
    public let body: String
    /// The one action the shell can actually honour — it records an intent. Nil
    /// where the only useful action belongs to a sibling feature, because a button
    /// that does nothing is worse than no button.
    public let action: String?

    public init(label: String, register: Register = .label, body: String, action: String?) {
        self.label = label
        self.register = register
        self.body = body
        self.action = action
    }
}

public enum SectionCatalog {
    /// The mock's sidebar order, which is also the order of use.
    public static let all: [ShellSection] = ShellSection.allCases

    public static let `default`: ShellSection = .research
}
