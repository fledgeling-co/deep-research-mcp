import AppKit
import SwiftUI
import AppCore
import DossierTypefaces

// The only place in the UI layer that turns a design token into a SwiftUI value.
// Views ask the environment; none of them reaches for a literal, which is what
// keeps `PaletteFidelityTests`' authority over the palette real rather than nominal.

public extension Color {
    /// A token, as SwiftUI sees it. Extended sRGB so the values match the ones
    /// `PaletteFidelityTests` measures.
    init(_ token: TokenColor) {
        self.init(.sRGB, red: token.red, green: token.green, blue: token.blue, opacity: token.alpha)
    }
}

/// Everything a view needs to paint itself, resolved once at the scene root.
public struct Theme: Sendable {
    public let palette: Palette
    public let appearance: AccessibilityAppearance
    public let motion: MotionSettings
    public let fonts: FontResolver

    public init(
        scheme: AppCore.ColorScheme,
        appearance: AccessibilityAppearance,
        motion: MotionSettings,
        fonts: FontResolver = FontResolver(availability: BundledFontAvailability())
    ) {
        self.palette = Palette(scheme: scheme)
        self.appearance = appearance
        self.motion = motion
        self.fonts = fonts
    }

    public static let fallback = Theme(
        scheme: .light,
        appearance: VibrancyPolicy.resolve(reduceTransparency: false, increaseContrast: false),
        motion: MotionPolicy.resolve(reduceMotion: false)
    )

    // MARK: - Colour

    public var paper: Color { Color(palette.paper) }
    public var paperShade: Color { Color(palette.paperShade) }
    public var paperDeep: Color { Color(palette.paperDeep) }
    public var ink: Color { Color(palette.ink) }
    public var inkSecondary: Color { Color(palette.inkSecondary) }
    public var inkMuted: Color { Color(palette.inkMuted) }
    public var inkFaint: Color { Color(palette.inkFaint) }
    public var proof: Color { Color(palette.proof) }
    public var proofDeep: Color { Color(palette.proofDeep) }
    public var onProof: Color { Color(palette.onProof) }

    /// Promoted to `--rule-strong` under Increase Contrast or Reduce Transparency
    /// (R6). Views ask for `rule` and get the right one; there is no call site that
    /// has to remember the promotion.
    public var rule: Color {
        Color(appearance.ruleWeight == .strong ? palette.ruleStrong : palette.rule)
    }
    public var ruleStrong: Color { Color(palette.ruleStrong) }

    public func semantic(_ wash: SemanticWash) -> Color { Color(palette.semantic(wash)) }
    public func wash(_ wash: SemanticWash) -> Color { Color(palette.wash(wash)) }

    /// Text sitting **on** a semantic wash. DESIGN.md §2: the base semantic colour
    /// is sized for borders and dots and falls under 4.5:1 as small text on its own
    /// wash, so a call site that asks for ink gets ink.
    public func ink(on wash: SemanticWash) -> Color {
        Color(SemanticInk.on(wash, scheme: palette.scheme))
    }

    /// The sidebar's material. Vibrancy is the window sidebar only, and drops to a
    /// flat `--paper-shade` under either accessibility switch.
    public var sidebarIsVibrant: Bool { appearance.material == .vibrant }

    // MARK: - Type

    /// A face for a register, at a size and weight.
    ///
    /// Routed through `BundledTypefaces` rather than straight to
    /// `Font.custom(_:size:)`, for one measured reason: CoreText tracks the `opsz`
    /// axis for Newsreader and does **not** for Bricolage Grotesque, which pins
    /// itself at the optical size of a 14pt label however large you ask for it. The
    /// chrome face is the one DESIGN.md §3 runs from 11px labels to 44px headlines,
    /// so leaving that to CoreText would render every headline at label
    /// proportions. `ctFont` sets the variation where it is needed and nowhere
    /// else — `packages/typefaces/PROVENANCE.md` has the measurements.
    ///
    /// The `.custom` line stays as the fallback: `ctFont` returns nil rather than a
    /// substituted face when a family is unresolvable, and a system stack drawn
    /// deliberately is better than a brand face drawn by accident.
    public func font(_ register: TypeRegister, size: Double, weight: Font.Weight = .regular) -> Font {
        let family = fonts.family(for: register)
        if let ctFont = BundledTypefaces.ctFont(
            family: family,
            size: size,
            weightTrait: Self.weightTrait(weight)
        ) {
            return Font(ctFont)
        }
        return .custom(family, size: size).weight(weight)
    }

    /// SwiftUI's weights on CoreText's normalised scale, which is what
    /// `kCTFontWeightTrait` takes. Only the weights DESIGN.md §3 uses are named
    /// exactly — regular, medium and semibold for chrome, bold for mono — and
    /// anything else lands on the nearest of them.
    static func weightTrait(_ weight: Font.Weight) -> Double {
        switch weight {
        case .ultraLight: return -0.8
        case .thin: return -0.6
        case .light: return -0.4
        case .regular: return 0.0
        case .medium: return 0.23
        case .semibold: return 0.3
        case .bold: return 0.4
        case .heavy: return 0.56
        case .black: return 0.62
        default: return 0.0
        }
    }

    /// Chrome body, 13.5pt — the mock's `.sm`.
    public var chrome: Font { font(.chrome, size: Typography.chromeBody) }
    public var chromeEmphasis: Font { font(.chrome, size: Typography.chromeBody, weight: .medium) }
    public var chromeTitle: Font { font(.chrome, size: Typography.chromeEmphasis, weight: .semibold) }
    /// The mock's `.mono.xs`, 12pt.
    public var mono: Font { font(.numeric, size: 12) }
    public var monoSmall: Font { font(.numeric, size: Typography.chromeBody) }
    /// The mock's `.lab` — mono 11pt, tracked, upper-cased at the call site.
    public var monoLabel: Font { font(.numeric, size: Typography.monoLabelSize) }
}

/// Which brand families the running app can actually see.
///
/// The bundled faces are registered before the first answer, so the ordering
/// between "the app asked which fonts exist" and "the app installed its own" cannot
/// go wrong — `register()` is idempotent and cached, so asking repeatedly costs
/// nothing. `NSFontManager` is still the oracle rather than `BundledTypefaces`,
/// because `FontResolver` walks a whole stack and the entries after the brand face
/// are system families this package knows nothing about.
public struct BundledFontAvailability: FontAvailability {
    public init() {}

    public func isAvailable(family: String) -> Bool {
        BundledTypefaces.register()
        return NSFontManager.shared.availableFontFamilies.contains(family)
    }
}

// MARK: - Environment

private struct ThemeKey: EnvironmentKey {
    static let defaultValue = Theme.fallback
}

public extension EnvironmentValues {
    var theme: Theme {
        get { self[ThemeKey.self] }
        set { self[ThemeKey.self] = newValue }
    }
}

public extension View {
    func theme(_ theme: Theme) -> some View {
        environment(\.theme, theme)
    }
}

/// Resolves the theme from the live environment — the system's colour scheme, the
/// two accessibility switches and Reduce Motion — plus the user's own override.
public struct ThemedContainer<Content: View>: View {
    @Environment(\.colorScheme) private var systemScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast

    private let preference: AppearancePreference
    private let content: () -> Content

    public init(preference: AppearancePreference, @ViewBuilder content: @escaping () -> Content) {
        self.preference = preference
        self.content = content
    }

    public var body: some View {
        let scheme = preference.resolve(systemScheme: systemScheme == .dark ? .dark : .light)
        let appearance = VibrancyPolicy.resolve(
            reduceTransparency: reduceTransparency,
            increaseContrast: contrast == .increased
        )
        let resolved = Theme(
            scheme: scheme,
            appearance: appearance,
            motion: MotionPolicy.resolve(reduceMotion: reduceMotion)
        )
        return content()
            .theme(resolved)
            .preferredColorScheme(preference == .system ? nil : (scheme == .dark ? .dark : .light))
    }
}
