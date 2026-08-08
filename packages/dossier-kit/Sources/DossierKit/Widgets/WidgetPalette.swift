import Foundation

/// The colour tokens the widget surfaces need, on both platforms.
///
/// **This is the third Swift transcription of the palette and it is the last
/// one.** `apps/macos/Sources/AppCore/Design/Palette.swift` holds the shell's,
/// and it is `.macOS(.v14)`-only so no iOS widget extension can reach it. Rather
/// than hand-copying and hoping, `WidgetPaletteTests` parses
/// `packages/design-tokens/src/tokens.mjs` — the repo's declared single source —
/// and asserts every value below matches it. A transcription slip fails the
/// gate; it does not ship.
///
/// Only the tokens these surfaces actually paint with are here. A palette that
/// carried the whole system would fail the drift check for tokens no widget can
/// display.
public struct WidgetPalette: Sendable, Equatable {
    public enum Scheme: String, Sendable, CaseIterable { case light, dark }

    public let scheme: Scheme

    public init(scheme: Scheme) { self.scheme = scheme }

    private func pick(_ light: String, _ dark: String) -> WidgetColor {
        WidgetColor(hex: scheme == .light ? light : dark)
    }

    public var paper: WidgetColor { pick("#FBFBF9", "#131416") }
    public var paperShade: WidgetColor { pick("#F4F4F1", "#1B1C1F") }
    public var paperDeep: WidgetColor { pick("#ECECE8", "#222327") }

    public var ink: WidgetColor { pick("#17181A", "#ECEDEE") }
    public var inkSecondary: WidgetColor { pick("#43464B", "#B9BCC0") }
    public var inkMuted: WidgetColor { pick("#63676D", "#8B8F95") }
    public var inkFaint: WidgetColor { pick("#63676D", "#8A8E94") }

    /// **Rasterised, and that is the exception worth naming.** `tokens.mjs`
    /// stores proof as `oklch(52% 0.19 27)` because CSS can evaluate it; Swift
    /// cannot, so the sRGB equivalents DESIGN.md §2 states — `#BE2323` light,
    /// `#C8433C` dark — are transcribed instead. The drift test asserts the
    /// token file still holds the oklch strings those correspond to, so a change
    /// there is not silently ignored here.
    public var proof: WidgetColor { pick("#BE2323", "#C8433C") }

    public var ok: WidgetColor { pick("#1F7A4D", "#4FB07E") }
    public var warn: WidgetColor { pick("#9A6A15", "#C79A45") }
    public var error: WidgetColor { pick("#B3261E", "#D8695F") }

    public var warnInk: WidgetColor { pick("#7C540C", "#C79A45") }
    public var errorInk: WidgetColor { pick("#94180F", "#D8695F") }

    public var okWash: WidgetColor { pick("#E8F3ED", "#17281F") }
    public var warnWash: WidgetColor { pick("#F8F0DD", "#2A2313") }
    public var errorWash: WidgetColor { pick("#F9E9E7", "#2C1614") }

    /// Hairlines are ink at low alpha, exactly as the CSS is written.
    public var rule: WidgetColor {
        scheme == .light
            ? WidgetColor(red: 23 / 255, green: 24 / 255, blue: 26 / 255, alpha: 0.10)
            : WidgetColor(red: 236 / 255, green: 237 / 255, blue: 238 / 255, alpha: 0.12)
    }

    public var ruleStrong: WidgetColor {
        scheme == .light
            ? WidgetColor(red: 23 / 255, green: 24 / 255, blue: 26 / 255, alpha: 0.22)
            : WidgetColor(red: 236 / 255, green: 237 / 255, blue: 238 / 255, alpha: 0.24)
    }
}

/// A colour as extended-sRGB components, so a widget view and a contrast test
/// read the same numbers.
public struct WidgetColor: Sendable, Equatable {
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

    /// `#RRGGBB`. A malformed literal becomes magenta rather than crashing a
    /// widget extension, and the drift test is what catches the typo.
    public init(hex: String) {
        let cleaned = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard cleaned.count == 6, let value = UInt32(cleaned, radix: 16) else {
            self.init(red: 1, green: 0, blue: 1)
            return
        }
        self.init(
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255
        )
    }

    public var hex: String {
        String(
            format: "#%02X%02X%02X",
            Int((red * 255).rounded()), Int((green * 255).rounded()), Int((blue * 255).rounded())
        )
    }

    /// WCAG relative luminance, for the contrast checks that follow.
    public var relativeLuminance: Double {
        func channel(_ c: Double) -> Double {
            c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
    }

    /// Contrast against an opaque background. Alpha is composited first, because
    /// a hairline at 10% measured as if opaque is a number about nothing.
    public func contrast(on background: WidgetColor) -> Double {
        let composited = alpha >= 1 ? self : WidgetColor(
            red: red * alpha + background.red * (1 - alpha),
            green: green * alpha + background.green * (1 - alpha),
            blue: blue * alpha + background.blue * (1 - alpha)
        )
        let a = composited.relativeLuminance
        let b = background.relativeLuminance
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}
