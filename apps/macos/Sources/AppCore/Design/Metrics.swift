import Foundation

/// DESIGN.md §4: 4px base.
public enum Spacing {
    public static let xxs: Double = 4
    public static let xs: Double = 8
    public static let sm: Double = 12
    public static let md: Double = 16
    public static let lg: Double = 24
    public static let xl: Double = 32
    public static let xxl: Double = 48
    public static let xxxl: Double = 64
    public static let huge: Double = 96

    public static let scale: [Double] = [4, 8, 12, 16, 24, 32, 48, 64, 96]
}

/// DESIGN.md §4: soft-rounded. The divergence from the marketing site (0px buttons)
/// is deliberate — the site is a document and can be hard-edged; an app people sit
/// in all day reads cold that way. The precision lives in the hairlines and the
/// mono, not in sharp corners.
public enum Radius {
    public static let control: Double = 8   // inputs and small controls
    public static let menu: Double = 10
    public static let card: Double = 14     // cards and popovers
    public static let panel: Double = 20    // floating panels, 18–22
    /// Full pills on action buttons and chips.
    public static let pill: Double = 999
}

/// DESIGN.md §4: borders first. Rest state is a hairline; floating surfaces get
/// exactly one shadow token plus the hairline. No stacked shadow systems.
public struct Elevation: Sendable, Equatable {
    public let radius: Double
    public let yOffset: Double
    public let opacity: Double

    /// The single sanctioned shadow: `0 12px 32px rgba(23,24,26,.14)`.
    public static let floating = Elevation(radius: 32, yOffset: 12, opacity: 0.14)
    /// Resting elements get no shadow at all — DESIGN.md §11 "Don't".
    public static let resting = Elevation(radius: 0, yOffset: 0, opacity: 0)
}

/// DESIGN.md §5: quiet, with one spring. 160–220ms, state changes only.
public enum Motion {
    public static let fast: Double = 0.16
    public static let slow: Double = 0.22
    /// `cubic-bezier(.3,.7,.4,1)`
    public static let curve: (Double, Double, Double, Double) = (0.3, 0.7, 0.4, 1.0)
    /// The menu bar icon's breath — the only animation in the product.
    public static let breathPeriod: Double = 1.8
    /// Under Reduce Motion every transition collapses to a 150ms fade.
    public static let reducedFade: Double = 0.15
}

/// DESIGN.md §10 macOS: the popover is 360–420pt wide; the mock measures 396.
public enum WindowMetrics {
    public static let popoverWidth: Double = 396
    public static let popoverMinWidth: Double = 360
    public static let popoverMaxWidth: Double = 420

    public static let windowDefaultWidth: Double = 960
    public static let windowDefaultHeight: Double = 620
    public static let windowMinWidth: Double = 720
    public static let windowMinHeight: Double = 460
    public static let sidebarMinWidth: Double = 180
    public static let sidebarIdealWidth: Double = 210
}
