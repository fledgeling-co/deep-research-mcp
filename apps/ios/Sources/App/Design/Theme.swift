import SwiftUI
import DossierKit
import DossierTypefaces

// The only place in the phone's UI that turns a design token into a SwiftUI
// value. No view below reaches for a literal, which is what keeps the palette's
// authority real rather than nominal.

extension Color {
    /// A token, as SwiftUI sees it. sRGB so the components match the ones
    /// `WidgetPaletteTests` measures contrast on.
    init(_ token: WidgetColor) {
        self.init(.sRGB, red: token.red, green: token.green, blue: token.blue, opacity: token.alpha)
    }
}

/// Everything a view needs to paint itself, resolved once at the scene root.
struct Theme {
    let palette: DossierPalette
    /// Reduce Motion, read from the environment. The pulse becomes a static
    /// filled dot; the state stays legible and stops moving (DESIGN.md §5).
    let reduceMotion: Bool

    init(colorScheme: SwiftUI.ColorScheme, reduceMotion: Bool) {
        self.palette = DossierPalette(scheme: colorScheme == .dark ? .dark : .light)
        self.reduceMotion = reduceMotion
    }

    static let fallback = Theme(colorScheme: .light, reduceMotion: false)

    // MARK: - Colour

    var paper: Color { Color(palette.paper) }
    var paperShade: Color { Color(palette.paperShade) }
    var paperDeep: Color { Color(palette.paperDeep) }
    var ink: Color { Color(palette.ink) }
    var inkSecondary: Color { Color(palette.inkSecondary) }
    var inkMuted: Color { Color(palette.inkMuted) }
    var inkFaint: Color { Color(palette.inkFaint) }
    var proof: Color { Color(palette.proof) }
    /// The label on a proof-red fill. Not `--paper`, which flips to near-black.
    var onProof: Color { Color(palette.onProof) }
    var rule: Color { Color(palette.rule) }
    var ruleStrong: Color { Color(palette.ruleStrong) }
    var hilite: Color { Color(palette.hilite) }
    var hiliteEdge: Color { Color(palette.hiliteEdge) }

    /// Provenance, and nothing else — citation numerals, source chips, the
    /// independent-domain count. Never a run status.
    var info: Color { Color(palette.info) }

    func semantic(_ tone: SemanticTone) -> Color {
        switch tone {
        case .ok: return Color(palette.ok)
        case .warning: return Color(palette.warn)
        case .error: return Color(palette.error)
        case .info: return Color(palette.info)
        }
    }

    func wash(_ tone: SemanticTone) -> Color {
        switch tone {
        case .ok: return Color(palette.okWash)
        case .warning: return Color(palette.warnWash)
        case .error: return Color(palette.errorWash)
        case .info: return Color(palette.infoWash)
        }
    }

    /// Text sitting **on** a semantic wash. The base semantic colours are sized
    /// for borders, dots and icons and fall under 4.5:1 as small text on their
    /// own wash — a call site that asks for ink gets ink.
    func ink(on tone: SemanticTone) -> Color {
        switch tone {
        case .ok: return Color(palette.ok)
        case .warning: return Color(palette.warnInk)
        case .error: return Color(palette.errorInk)
        case .info: return Color(palette.infoInk)
        }
    }

    // MARK: - The terminal block

    var terminalGround: Color { Color(palette.terminalGround) }
    var terminalInk: Color { Color(palette.terminalInk) }
    var terminalDim: Color { Color(palette.terminalDim) }
    var terminalGood: Color { Color(palette.terminalGood) }
    var terminalBad: Color { Color(palette.terminalBad) }
    var terminalEmphasis: Color { Color(palette.terminalEmphasis) }

    // MARK: - Type

    /// A face for a register, at a size and weight.
    ///
    /// The families come from `BundledTypefaces`, which `DossierApp.init`
    /// registers before any scene is built. If registration ever failed, this
    /// falls through to the system face — which is exactly the silent failure
    /// `BundledTypefacesTests` exists to catch, so it is not papered over here.
    func font(_ register: TypeRegister, size: Double, weight: Font.Weight = .regular) -> Font {
        .custom(register.family, size: size).weight(weight)
    }

    /// Chrome body — Bricolage at 13.5.
    var chrome: Font { font(.chrome, size: TypeScale.chrome) }
    var chromeEmphasis: Font { font(.chrome, size: TypeScale.emphasis, weight: .medium) }
    var chromeSmall: Font { font(.chrome, size: TypeScale.small) }
    /// The mock's `.lab` — mono, 11, upper, tracked.
    var monoLabel: Font { font(.numeric, size: TypeScale.caption) }
    var mono: Font { font(.numeric, size: TypeScale.small) }
    var monoClock: Font { font(.numeric, size: TypeScale.clock) }
    /// Report prose — Newsreader. Never in chrome.
    var reading: Font { font(.reading, size: TypeScale.reading) }
    var navTitle: Font { font(.chrome, size: TypeScale.navTitle, weight: .semibold) }

    // MARK: - Motion

    /// Every state change on the phone uses this, and there is no entrance
    /// choreography anywhere.
    var transition: Animation {
        reduceMotion
            ? .easeInOut(duration: Motion.reducedFade)
            : .timingCurve(Motion.curve.0, Motion.curve.1, Motion.curve.2, Motion.curve.3,
                           duration: Motion.fast)
    }
}

/// The three faces, strict roles: no serif in chrome, no grotesk in the reading
/// column. That separation is what keeps the two registers legible as registers.
enum TypeRegister {
    /// Bricolage Grotesque — labels, buttons, titles, section names.
    case chrome
    /// Space Mono — costs, balances, durations, run ids, timestamps, model
    /// names, citation counts, pairing codes. "The utility voice", and it does
    /// more work here than anywhere because this app is mostly numbers.
    case numeric
    /// Newsreader — report prose only.
    case reading

    var family: String {
        switch self {
        case .chrome: return "Bricolage Grotesque"
        case .numeric: return "Space Mono"
        case .reading: return "Newsreader"
        }
    }
}

/// The four semantic roles. Always paired with an icon or a label, never colour
/// alone (DESIGN.md §2).
enum SemanticTone: String, CaseIterable {
    case ok
    case warning
    case error
    case info
}

// MARK: - Environment

private struct ThemeKey: EnvironmentKey {
    static let defaultValue = Theme.fallback
}

extension EnvironmentValues {
    var theme: Theme {
        get { self[ThemeKey.self] }
        set { self[ThemeKey.self] = newValue }
    }
}

/// Resolves the theme once, at the scene root, from the system scheme and the
/// accessibility settings — and paints the paper ground behind everything.
struct ThemedRoot<Content: View>: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    var body: some View {
        let theme = Theme(colorScheme: colorScheme, reduceMotion: reduceMotion)
        return content()
            .environment(\.theme, theme)
            .background(theme.paper.ignoresSafeArea())
            .tint(theme.proof)
    }
}
