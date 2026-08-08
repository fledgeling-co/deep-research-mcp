import Foundation

/// DESIGN.md §3: three faces, strict roles. No serif in chrome; no grotesk in the
/// reading column. That separation is what keeps the two registers legible.
public enum TypeRegister: String, CaseIterable, Sendable {
    /// Bricolage Grotesque. App chrome: labels, buttons, titles, section names.
    case chrome
    /// Space Mono. "The utility voice" — costs, balances, budgets, token counts,
    /// durations, run ids, timestamps, model names, citation counts, pairing codes.
    case numeric
    /// Newsreader. Report prose only, at a 68ch measure.
    case reading
}

/// Which brand families are actually installed or bundled.
///
/// DESIGN.md instructs bundling all three in the app targets rather than relying on
/// them being installed. `packages/typefaces` now does that, and `DossierUI`'s
/// `BundledFontAvailability` registers those files before answering — but this
/// protocol stays injected rather than querying the system directly, because the
/// missing-font path has to be a unit test rather than a manual check on one
/// machine. `NoBrandFontsAvailable` is that test's oracle.
public protocol FontAvailability: Sendable {
    func isAvailable(family: String) -> Bool
}

public struct AllFontsAvailable: FontAvailability {
    public init() {}
    public func isAvailable(family: String) -> Bool { true }
}

public struct NoBrandFontsAvailable: FontAvailability {
    public init() {}
    public func isAvailable(family: String) -> Bool { false }
}

public enum Typography {
    /// DESIGN.md §3, verbatim.
    public static let brandFamily: [TypeRegister: String] = [
        .chrome: "Bricolage Grotesque",
        .numeric: "Space Mono",
        .reading: "Newsreader",
    ]

    /// The fallback chains DESIGN.md declares alongside each family. The first
    /// entry is the brand face; everything after it ships with macOS.
    public static let stack: [TypeRegister: [String]] = [
        .chrome: ["Bricolage Grotesque", "Albert Sans", "SF Pro Text", "Helvetica Neue"],
        .numeric: ["Space Mono", "SF Mono", "Menlo"],
        .reading: ["Newsreader", "New York", "Georgia"],
    ]

    /// DESIGN.md §3 scale, in points.
    public static let scale: [Double] = [12, 13.5, 15, 17, 20, 25, 32, 44]

    /// Chrome UI sits at 13.5–15 with line-height 1.45; reading at 17 with 1.6.
    public static let chromeBody: Double = 13.5
    public static let chromeEmphasis: Double = 15
    public static let readingBody: Double = 17
    public static let chromeLineHeight: Double = 1.45
    public static let readingLineHeight: Double = 1.6
    /// ALL-CAPS mono labels at 11–12px, tracked +0.08em (DESIGN.md §3).
    public static let monoLabelSize: Double = 11
    public static let monoLabelTracking: Double = 0.08
    /// A pairing code is read aloud across a room: mono, 25–32, tracked +0.12em.
    public static let pairingCodeTracking: Double = 0.12
    /// Reading measure, in characters.
    public static let readingMeasure: Int = 68
}

/// Picks the first family in a register's stack that is actually present.
public struct FontResolver: Sendable {
    private let availability: FontAvailability

    public init(availability: FontAvailability = AllFontsAvailable()) {
        self.availability = availability
    }

    /// Never returns nil: the last entry in every stack ships with macOS, and if
    /// even that were absent the caller gets it anyway and the system substitutes.
    public func family(for register: TypeRegister) -> String {
        let stack = Typography.stack[register] ?? []
        for family in stack where availability.isAvailable(family: family) {
            return family
        }
        return stack.last ?? "Helvetica Neue"
    }

    /// True when the register is rendering in its real brand face. The shell shows
    /// no UI for this; it exists so the deferred font-bundling work has an oracle.
    public func isBrandFace(for register: TypeRegister) -> Bool {
        guard let brand = Typography.brandFamily[register] else { return false }
        return family(for: register) == brand
    }
}
