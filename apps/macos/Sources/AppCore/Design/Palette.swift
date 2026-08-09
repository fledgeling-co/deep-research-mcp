import Foundation

/// Which colour scheme a surface is painted in.
///
/// DESIGN.md: light-first, "paper is the identity"; a full ink-inverted dark
/// scheme ships because these apps sit open for the 4–60 minutes a run takes.
/// On macOS the scheme follows the system by default and is overridable.
public enum ColorScheme: String, CaseIterable, Sendable, Codable {
    case light
    case dark
}

/// The four semantic washes. Named as a type because DESIGN.md's contrast rule is
/// that small text on a wash takes the matching `*-ink` token, never `--ink-muted`
/// — `SemanticInk.on(_:)` is what makes that unforgettable at the call site.
public enum SemanticWash: String, CaseIterable, Sendable {
    case ok
    case warning
    case error
    case info
}

/// Every colour token in `design/DESIGN.md` §2, both schemes.
///
/// Transcribed, not invented. `PaletteFidelityTests` re-derives DESIGN.md's own
/// measured contrast ratios from these values, so a transcription slip fails the
/// gate rather than shipping.
public struct Palette: Sendable {
    public let scheme: ColorScheme

    public init(scheme: ColorScheme) { self.scheme = scheme }

    private static func hex(_ s: String) -> TokenColor {
        // Every literal below is a compile-time-known six-digit hex from DESIGN.md.
        // A typo makes this nil, which PaletteFidelityTests catches by round-trip.
        TokenColor(hex: s) ?? TokenColor(red: 1, green: 0, blue: 1)
    }

    // MARK: - Paper

    public var paper: TokenColor { scheme == .light ? Self.hex("#FBFBF9") : Self.hex("#131416") }
    public var paperShade: TokenColor { scheme == .light ? Self.hex("#F4F4F1") : Self.hex("#1B1C1F") }
    public var paperDeep: TokenColor { scheme == .light ? Self.hex("#ECECE8") : Self.hex("#222327") }

    // MARK: - Ink

    public var ink: TokenColor { scheme == .light ? Self.hex("#17181A") : Self.hex("#ECEDEE") }
    public var inkSecondary: TokenColor { scheme == .light ? Self.hex("#43464B") : Self.hex("#B9BCC0") }

    /// DESIGN.md §2's most consequential value. The inherited `#6E7278` was AA on
    /// `--paper` only (4.67) and failed on shade, deep and all four washes. `#63676D`
    /// measures 4.80–5.49 everywhere — the smallest change that passes. Do not
    /// "restore" the lighter value; the first design review found it on all four mocks.
    public var inkMuted: TokenColor { scheme == .light ? Self.hex("#63676D") : Self.hex("#8B8F95") }

    /// DESIGN.md folded `--ink-faint` into `--ink-muted` in the light scheme: the two
    /// were within one percent of each other and the distinction did no work.
    ///
    /// **The dark value never received the 8 August dark repair, and this is the
    /// second token in this file to have missed it.** It read `#7C8085` — the
    /// value that repair replaced, and one of the two named causes of the 141
    /// contrast failures the first dark render found. On dark `--paper-shade` it
    /// measures **4.29** and on `--paper-deep` 3.95; `#8A8E94` measures 5.17 and
    /// 4.77. DESIGN.md §2, `packages/design-tokens/src/tokens.mjs` and
    /// `DossierKit.WidgetPalette` have all carried `#8A8E94` since the repair, so
    /// this file was the last holdout and disagreed with every other statement of
    /// the same token.
    ///
    /// Found by `ReportContrastTests`, which measures the pairs a screen actually
    /// paints rather than the pairs the palette advertises. `PaletteFidelityTests`
    /// did not catch it because it asserts transcription against DESIGN.md's
    /// *light* block and only checks the dark scheme's distinctness.
    public var inkFaint: TokenColor { scheme == .light ? Self.hex("#63676D") : Self.hex("#8A8E94") }

    // MARK: - Proof red — THE accent

    /// DESIGN.md states `--proof` in oklch and records its sRGB resolution as
    /// `#BE2323`, measured at 6.08:1 against white and 5.87:1 on `--paper`. The
    /// stylesheet's inline `≈ #C43A2B` comment is stale — that value measures 5.27
    /// against white, not 6.08 — so the measured statement governs and
    /// PaletteFidelityTests asserts both published ratios.
    ///
    /// **The dark value never received the 8 August dark repair.** It read
    /// `#E06A5B`, which is neither the current token nor the `#D9544B` that
    /// repair replaced — `--paper` on it measures **3.18** and white **3.29**,
    /// so the Mac's primary action failed AA in dark by a wider margin than the
    /// bug the repair was for. It survived because every published-ratio test in
    /// PaletteFidelityTests was a light-scheme test; the dark scheme only had to
    /// parse. `DossierKit`'s WidgetPalette had `#CB473F` at the same time, so the
    /// app and its own widgets were rendering two different reds.
    public var proof: TokenColor { scheme == .light ? Self.hex("#BE2323") : Self.hex("#C8433C") }
    public var proofDeep: TokenColor { scheme == .light ? Self.hex("#9C1C1C") : Self.hex("#C4574A") }

    /// The label ON a proof-red fill. **The same value in both schemes**, which is
    /// why it is its own token rather than `paper`: `--paper` flips to `#131416`
    /// in dark, and a red button whose label follows it is near-black on red.
    /// `tokens.mjs` has carried `--on-proof` since DOS-auth-billing measured that
    /// at 3.96:1; Swift had no counterpart, so `ShellButton` reached for a literal
    /// white instead — the pair §2 forbids, and the pair the dark accent was
    /// wrongly signed off against.
    public var onProof: TokenColor { Self.hex("#FBFBF9") }
    public var proofWash: TokenColor { scheme == .light ? Self.hex("#FBF0EE") : Self.hex("#3A1D1A") }

    // MARK: - Highlighter — annotation only, never a badge or a chart series

    public var highlight: TokenColor { scheme == .light ? Self.hex("#F6EBBC") : Self.hex("#4A3F16") }
    public var highlightEdge: TokenColor { scheme == .light ? Self.hex("#D3A63C") : Self.hex("#A8842E") }

    // MARK: - Hairlines (stated as rgba over the ground)

    public var rule: TokenColor {
        scheme == .light ? Self.hex("#17181A").opacity(0.10) : Self.hex("#ECEDEE").opacity(0.12)
    }
    public var ruleStrong: TokenColor {
        scheme == .light ? Self.hex("#17181A").opacity(0.22) : Self.hex("#ECEDEE").opacity(0.24)
    }

    // MARK: - Semantic. Always paired with an icon or a label, never colour alone.

    public func semantic(_ wash: SemanticWash) -> TokenColor {
        switch (wash, scheme) {
        case (.ok, .light): return Self.hex("#1F7A4D")
        case (.ok, .dark): return Self.hex("#4FB07E")
        case (.warning, .light): return Self.hex("#9A6A15")
        case (.warning, .dark): return Self.hex("#C79A45")
        case (.error, .light): return Self.hex("#B3261E")
        case (.error, .dark): return Self.hex("#D8695F")
        case (.info, .light): return Self.hex("#2B5A9E")
        case (.info, .dark): return Self.hex("#7CA6DE")
        }
    }

    public func wash(_ wash: SemanticWash) -> TokenColor {
        switch (wash, scheme) {
        case (.ok, .light): return Self.hex("#E8F3ED")
        case (.ok, .dark): return Self.hex("#17281F")
        case (.warning, .light): return Self.hex("#F8F0DD")
        case (.warning, .dark): return Self.hex("#2A2313")
        case (.error, .light): return Self.hex("#F9E9E7")
        case (.error, .dark): return Self.hex("#2C1614")
        case (.info, .light): return Self.hex("#E9EFF8")
        case (.info, .dark): return Self.hex("#16202E")
        }
    }

    /// The terminal block's ground. DESIGN.md §1: the one dark object, and it only
    /// appears where a run is actually executing — which the shell never does.
    public var terminalGround: TokenColor {
        scheme == .light ? Self.hex("#17181A") : Self.hex("#0D0E10")
    }

    /// The one dim tone legible inside the terminal block (5.47:1 on `#17181A`).
    /// `--ink-muted` measures 3.12 there in either scheme and must not be used.
    public var terminalDim: TokenColor { Self.hex("#8B8F95") }

    // The terminal block's own inks, taken from the mock's `.term` rules.
    //
    // Scheme-INDEPENDENT, like `terminalDim` and for the same reason: the block
    // is dark in both schemes, so a tone chosen for a paper ground is wrong
    // inside it. That is not a stylistic point. `semantic(.ok)` in the light
    // scheme is `#1F7A4D`, which measures **3.28:1** on `#17181A` and fails AA
    // as text — so a view that reached for the ordinary semantic colour to paint
    // `done` green inside the block would be unreadable in the default scheme,
    // and would look correct to anyone testing in dark.

    /// `.term` base text — `#C7C9CB`, 9.4:1 on the ground.
    public var terminalInk: TokenColor { Self.hex("#C7C9CB") }

    /// `.term .g` — the running/done green. 6.34:1.
    public var terminalGood: TokenColor { Self.hex("#4FB07E") }

    /// `.term .r` — retrying, and the worst-case cost. 4.99:1.
    public var terminalBad: TokenColor { Self.hex("#D8695F") }

    /// `.term .w` — emphasis. Bright rather than amber: the mock uses it for
    /// `panel reserved` and `merge pending`, which are structural lines rather
    /// than warnings.
    public var terminalEmphasis: TokenColor { Self.hex("#ECEDEE") }
}

/// Text tones for use *on* a semantic wash.
///
/// DESIGN.md §2: the base semantic colours are sized for borders, dots and icons
/// against paper; as small text on their own wash they fall under 4.5:1 (measured:
/// `--warn` on `--warn-wash` is 4.16). This type is the reason a call site cannot
/// reach for the base colour by accident — ask for the ink and you get the ink.
public enum SemanticInk {
    public static func on(_ wash: SemanticWash, scheme: ColorScheme) -> TokenColor {
        let light: [SemanticWash: String] = [
            .ok: "#15613B",       // on --ok-wash
            .warning: "#7C540C",  // 5.91 on --warn-wash, per DESIGN.md
            .error: "#94180F",    // on --error-wash, per DESIGN.md
            .info: "#1F4880",     // on --info-wash, per DESIGN.md
        ]
        let dark: [SemanticWash: String] = [
            .ok: "#7FCBA2",
            .warning: "#E0BC74",
            .error: "#F0968C",
            .info: "#A9C8EC",
        ]
        let table = scheme == .light ? light : dark
        return TokenColor(hex: table[wash] ?? "#000000") ?? TokenColor(red: 1, green: 0, blue: 1)
    }
}
