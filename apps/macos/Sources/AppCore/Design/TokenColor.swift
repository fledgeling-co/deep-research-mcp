import Foundation

/// A colour token, stored as extended-sRGB components so a value can be compared,
/// asserted and contrast-tested without importing a UI framework.
///
/// `design/DESIGN.md` §2 is the authority for every value in `Palette`; this type
/// exists so that authority is *checkable* rather than merely transcribed. The
/// WCAG relative-luminance implementation below is what lets `PaletteFidelityTests`
/// re-derive DESIGN.md's own measured ratios (white on `--proof` = 6.08:1,
/// `--proof` on `--paper` = 5.87:1, `--term-dim` on the terminal ground = 5.47:1)
/// rather than take them on trust.
public struct TokenColor: Equatable, Hashable, Sendable {
    /// sRGB components in 0...1.
    public let red: Double
    public let green: Double
    public let blue: Double
    public let alpha: Double

    public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    /// Six-digit hex, with or without a leading `#`. Returns nil rather than
    /// trapping so a malformed token is a test failure, not a crash at launch.
    public init?(hex: String) {
        var s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        s = s.uppercased()
        guard s.count == 6, let value = UInt32(s, radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255
        )
    }

    /// The same colour at a different opacity. Used for the hairline tokens, which
    /// DESIGN.md expresses as `rgba(...)` over the ground rather than as a solid.
    public func opacity(_ alpha: Double) -> TokenColor {
        TokenColor(red: red, green: green, blue: blue, alpha: alpha)
    }

    /// Uppercase `#RRGGBB`. Round-trips `init(hex:)` for any opaque token.
    public var hexString: String {
        func channel(_ v: Double) -> Int { Int((v * 255).rounded()) }
        return String(format: "#%02X%02X%02X", channel(red), channel(green), channel(blue))
    }

    // MARK: - Contrast

    /// WCAG 2.1 relative luminance.
    public var relativeLuminance: Double {
        func linear(_ c: Double) -> Double {
            c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    /// WCAG 2.1 contrast ratio, 1...21. Both colours are treated as opaque; a
    /// translucent token must be composited over its ground first (see `composited`).
    public func contrastRatio(against other: TokenColor) -> Double {
        let a = relativeLuminance
        let b = other.relativeLuminance
        let lighter = max(a, b)
        let darker = min(a, b)
        return (lighter + 0.05) / (darker + 0.05)
    }

    /// Source-over composite of this colour onto an opaque ground. The hairline
    /// tokens are the reason this exists — DESIGN.md states them as rgba over paper.
    public func composited(over ground: TokenColor) -> TokenColor {
        TokenColor(
            red: red * alpha + ground.red * (1 - alpha),
            green: green * alpha + ground.green * (1 - alpha),
            blue: blue * alpha + ground.blue * (1 - alpha)
        )
    }

    /// WCAG AA for normal-size text.
    public static let aaNormalText: Double = 4.5

    /// WCAG 2.2 SC 1.4.11, non-text contrast: a fill, a meter, a state dot or a
    /// hairline that carries meaning. Named because `--proof` is judged against
    /// BOTH floors at once — 4.5 for the label it carries, 3.0 for the fill it is
    /// — and a change made for one silently spends the other's margin.
    public static let aaNonText: Double = 3.0
}
