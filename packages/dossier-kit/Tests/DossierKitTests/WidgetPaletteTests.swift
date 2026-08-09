import XCTest
@testable import DossierKit

/// The widget palette must be the token source, not a copy of it.
///
/// `packages/design-tokens/src/tokens.mjs` is the repo's declared single source
/// ("every downstream copy is GENERATED from this file — never hand-edit
/// those"). `WidgetPalette` is a hand-written Swift transcription because Swift
/// cannot import a `.mjs`; this suite closes that gap by parsing the token file
/// and asserting every value matches. A transcription slip fails here rather
/// than shipping a widget painted in a colour nothing else in the product uses.
final class WidgetPaletteTests: XCTestCase {

    /// The token file's two exported blocks, as `token -> value`.
    static func loadTokens() throws -> (light: [String: String], dark: [String: String]) {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let source = try String(
            contentsOf: repoRoot.appendingPathComponent("packages/design-tokens/src/tokens.mjs"),
            encoding: .utf8
        )

        func block(named name: String) -> [String: String] {
            guard let start = source.range(of: "export const \(name) = {") else { return [:] }
            let rest = source[start.upperBound...]
            guard let end = rest.range(of: "\n};") else { return [:] }
            var out: [String: String] = [:]
            for line in rest[..<end.lowerBound].split(separator: "\n") {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                guard !trimmed.hasPrefix("//"), let colon = trimmed.firstIndex(of: ":") else { continue }
                let key = trimmed[..<colon]
                    .trimmingCharacters(in: CharacterSet(charactersIn: " '\""))
                var value = trimmed[trimmed.index(after: colon)...]
                    .trimmingCharacters(in: .whitespaces)
                if value.hasSuffix(",") { value.removeLast() }
                value = value.trimmingCharacters(in: CharacterSet(charactersIn: "'\""))
                if !key.isEmpty, !value.isEmpty { out[key] = value }
            }
            return out
        }

        return (block(named: "light"), block(named: "dark"))
    }

    func testTokenFileIsReachableAndParsed() throws {
        let tokens = try Self.loadTokens()
        XCTAssertEqual(tokens.light["paper"], "#FBFBF9")
        XCTAssertFalse(tokens.dark.isEmpty)
    }

    func testEveryHexTokenMatchesTheSingleSource() throws {
        let tokens = try Self.loadTokens()
        let light = WidgetPalette(scheme: .light)
        let dark = WidgetPalette(scheme: .dark)

        let pairs: [(String, WidgetColor, WidgetColor)] = [
            ("paper", light.paper, dark.paper),
            ("paper-shade", light.paperShade, dark.paperShade),
            ("paper-deep", light.paperDeep, dark.paperDeep),
            ("ink", light.ink, dark.ink),
            ("ink-secondary", light.inkSecondary, dark.inkSecondary),
            ("ink-muted", light.inkMuted, dark.inkMuted),
            ("ink-faint", light.inkFaint, dark.inkFaint),
            ("ok", light.ok, dark.ok),
            ("warn", light.warn, dark.warn),
            ("error", light.error, dark.error),
            ("warn-ink", light.warnInk, dark.warnInk),
            ("error-ink", light.errorInk, dark.errorInk),
            ("ok-wash", light.okWash, dark.okWash),
            ("warn-wash", light.warnWash, dark.warnWash),
            ("error-wash", light.errorWash, dark.errorWash),
            // Added by DOS-ios-shell: the phone's reader, spend and run surfaces
            // need these, and they were already in the token file.
            ("on-proof", light.onProof, dark.onProof),
            ("info", light.info, dark.info),
            ("info-wash", light.infoWash, dark.infoWash),
            ("info-ink", light.infoInk, dark.infoInk),
            ("term-dim", light.terminalDim, dark.terminalDim),
        ]

        XCTAssertEqual(pairs.count, 20, "a token dropped out of the drift check without failing it")

        for (token, lightValue, darkValue) in pairs {
            guard let expectedLight = tokens.light[token] else {
                return XCTFail("token \(token) is missing from tokens.mjs")
            }
            XCTAssertEqual(lightValue.hex.uppercased(), expectedLight.uppercased(),
                           "light \(token) drifted from the token source")
            // Dark overrides only what it changes; an absent key inherits light.
            let expectedDark = tokens.dark[token] ?? expectedLight
            XCTAssertEqual(darkValue.hex.uppercased(), expectedDark.uppercased(),
                           "dark \(token) drifted from the token source")
        }
    }

    /// The one token that cannot be compared as hex, asserted as the exception
    /// it is rather than quietly skipped.
    func testProofIsTheRasterisedOklchAndTheSourceStillSaysSo() throws {
        let tokens = try Self.loadTokens()
        XCTAssertEqual(tokens.light["proof"], "oklch(52% 0.19 27)",
                       "if the token changed, the rasterised sRGB below must be re-derived")
        XCTAssertEqual(tokens.dark["proof"], "oklch(57% 0.17 27)",
                       "if the token changed, the rasterised sRGB below must be re-derived")
        XCTAssertEqual(WidgetPalette(scheme: .light).proof.hex, "#BE2323")
        XCTAssertEqual(WidgetPalette(scheme: .dark).proof.hex, "#C8433C")
    }

    // MARK: - Contrast, measured rather than assumed

    /// Every text pair a widget can paint, in both schemes.
    ///
    /// The instruction that governs this: rasterise the colour and resolve the
    /// element's own painted background — never exclude a pair by name. Alpha is
    /// composited before measuring, because a hairline read as if opaque is a
    /// number about nothing.
    func testEveryTextPairMeetsAAInBothSchemes() {
        for scheme in WidgetPalette.Scheme.allCases {
            let p = WidgetPalette(scheme: scheme)
            let grounds: [(String, WidgetColor)] = [
                ("paper", p.paper), ("paper-shade", p.paperShade), ("paper-deep", p.paperDeep),
            ]
            let inks: [(String, WidgetColor)] = [
                ("ink", p.ink), ("ink-secondary", p.inkSecondary),
                ("ink-muted", p.inkMuted), ("ink-faint", p.inkFaint),
            ]
            for (groundName, ground) in grounds {
                for (inkName, ink) in inks {
                    let ratio = ink.contrast(on: ground)
                    XCTAssertGreaterThanOrEqual(
                        ratio, 4.5,
                        "\(scheme) \(inkName) on \(groundName) measured \(String(format: "%.2f", ratio))"
                    )
                }
            }
            // Text on its own semantic wash takes the matching *-ink token.
            XCTAssertGreaterThanOrEqual(p.warnInk.contrast(on: p.warnWash), 4.5, "\(scheme) warn-ink")
            XCTAssertGreaterThanOrEqual(p.errorInk.contrast(on: p.errorWash), 4.5, "\(scheme) error-ink")
        }
    }

    /// White on proof, which is the pair a probe that cannot parse `oklch()`
    /// reports as 1.04:1 white-on-paper. Measured from the rasterised value, in
    /// both schemes, because the dark one was genuinely failing at 3.95 until
    /// August and survived two sweeps that excluded it by name.
    func testWhiteOnProofMeetsAAInBothSchemes() {
        let white = WidgetColor(red: 1, green: 1, blue: 1)
        let lightRatio = white.contrast(on: WidgetPalette(scheme: .light).proof)
        let darkRatio = white.contrast(on: WidgetPalette(scheme: .dark).proof)
        XCTAssertGreaterThanOrEqual(lightRatio, 4.5, "light: \(lightRatio)")
        XCTAssertGreaterThanOrEqual(darkRatio, 4.5, "dark: \(darkRatio)")
    }

    /// The negative control: a probe that cannot fail is not a check. This feeds
    /// the measurement a pair that is definitely bad and requires it to say so.
    func testTheContrastProbeCanActuallyFail() {
        let knownBad = WidgetColor(hex: "#D9544B")   // the dark proof value that measured 3.95
        let white = WidgetColor(red: 1, green: 1, blue: 1)
        let ratio = white.contrast(on: knownBad)
        XCTAssertLessThan(ratio, 4.5, "the probe passed a pair known to fail — it is not a check")
        XCTAssertEqual(ratio, 3.95, accuracy: 0.05, "and it reproduces the measured number")
    }

    /// Alpha compositing is not decoration: a rule at 10% measured as if opaque
    /// would report a ratio it does not have.
    func testHairlinesAreMeasuredComposited() {
        let p = WidgetPalette(scheme: .light)
        let composited = p.rule.contrast(on: p.paper)
        let asIfOpaque = WidgetColor(red: p.rule.red, green: p.rule.green, blue: p.rule.blue)
            .contrast(on: p.paper)
        XCTAssertLessThan(composited, asIfOpaque)
        // A hairline is a non-text separator; it is not held to 4.5, but it must
        // be visible at all.
        XCTAssertGreaterThan(composited, 1.05)
    }

    // MARK: - The tokens DOS-ios-shell added

    /// Every oklch token is **re-derived from the token file**, not compared to a
    /// literal somebody typed twice.
    ///
    /// The conversion here is the same one CSS specifies, and the reason it is
    /// written out rather than approximated is dark `hilite`: `oklch(38% 0.09
    /// 95)` falls outside sRGB, and the obvious implementation — clamp each
    /// channel — shifts the hue, because clipping blue alone moves the colour
    /// sideways rather than towards the gamut. CSS Color 4 reduces chroma at
    /// constant lightness and hue instead. Both paths agree on every in-gamut
    /// value, which is why the bug is invisible until it is not: `proof` round
    /// trips to DESIGN.md's stated `#BE2323` and `#C8433C` under either.
    func testTheOklchTokensAreDerivedFromTheSourceRatherThanTranscribed() throws {
        let tokens = try Self.loadTokens()
        let cases: [(token: String, scheme: WidgetPalette.Scheme, actual: WidgetColor)] = [
            ("proof", .light, WidgetPalette(scheme: .light).proof),
            ("proof", .dark, WidgetPalette(scheme: .dark).proof),
            ("hilite", .light, WidgetPalette(scheme: .light).hilite),
            ("hilite", .dark, WidgetPalette(scheme: .dark).hilite),
            ("hilite-edge", .light, WidgetPalette(scheme: .light).hiliteEdge),
            ("hilite-edge", .dark, WidgetPalette(scheme: .dark).hiliteEdge),
        ]

        var examined = 0
        for (token, scheme, actual) in cases {
            let block = scheme == .light ? tokens.light : tokens.dark
            guard let source = block[token] ?? tokens.light[token] else {
                return XCTFail("\(token) is missing from tokens.mjs")
            }
            guard let derived = Oklch.parse(source)?.srgb else {
                return XCTFail("\(scheme) \(token) is not an oklch() the test can read: \(source)")
            }
            XCTAssertEqual(actual.hex, derived.hex,
                           "\(scheme) \(token): the palette says \(actual.hex), oklch says \(derived.hex)")
            examined += 1
        }
        // A probe pointed at nothing reports zero failures and looks identical to
        // a clean sweep. This is what stops that reading as a pass.
        XCTAssertEqual(examined, 6, "the derivation ran over fewer tokens than it claims to cover")
    }

    /// The pair actually painted, not the pair that is easy to look up.
    ///
    /// DESIGN.md §2 records dark `--proof` being signed off at 4.65 — white on
    /// the fill — while the product paints `--on-proof` on it at 4.49. The fix
    /// was to darken the fill; the lesson was to measure the pair that renders.
    /// Both schemes are asserted against the numbers DESIGN.md now quotes.
    func testOnProofIsMeasuredAgainstTheFillItActuallySitsOn() {
        let light = WidgetPalette(scheme: .light)
        let dark = WidgetPalette(scheme: .dark)
        XCTAssertEqual(light.onProof.contrast(on: light.proof), 5.87, accuracy: 0.05)
        XCTAssertEqual(dark.onProof.contrast(on: dark.proof), 4.69, accuracy: 0.05)
        XCTAssertGreaterThanOrEqual(dark.onProof.contrast(on: dark.proof), 4.5)
    }

    /// Provenance text, and the ground it is small text on.
    func testTheProvenanceTokensClearTheirFloors() {
        for scheme in WidgetPalette.Scheme.allCases {
            let p = WidgetPalette(scheme: scheme)
            XCTAssertGreaterThanOrEqual(p.infoInk.contrast(on: p.infoWash), 4.5,
                                        "\(scheme) info-ink on its own wash")
            // A citation numeral is set in `--info` on paper, at superscript size.
            XCTAssertGreaterThanOrEqual(p.info.contrast(on: p.paper), 3.0,
                                        "\(scheme) info on paper")
        }
    }

    /// The terminal block is dark in both schemes, so its ramp is measured
    /// against its own ground rather than against the page's.
    ///
    /// `--ink-muted` is the trap here: on `#17181A` it measures 3.67 in light
    /// and would be the natural token to reach for. The assertion below is what
    /// makes reaching for it fail.
    func testTheTerminalRampIsLegibleOnItsOwnGround() {
        let p = WidgetPalette(scheme: .light)
        let ground = p.terminalGround
        XCTAssertEqual(p.terminalDim.contrast(on: ground), 5.47, accuracy: 0.05)
        for (name, colour) in [("ink", p.terminalInk), ("good", p.terminalGood),
                               ("bad", p.terminalBad), ("emphasis", p.terminalEmphasis)] {
            XCTAssertGreaterThanOrEqual(colour.contrast(on: ground), 4.5, "terminal \(name)")
        }
        XCTAssertLessThan(p.inkMuted.contrast(on: ground), 4.5,
                          "--ink-muted must still fail here, or the reason term-dim exists is gone")
        XCTAssertEqual(WidgetPalette(scheme: .dark).terminalGround.hex, ground.hex,
                       "the terminal block does not follow the scheme")
    }

    /// The annotated quote: ink on the highlighter, in both schemes.
    func testTheHighlighterCarriesReadingText() {
        for scheme in WidgetPalette.Scheme.allCases {
            let p = WidgetPalette(scheme: scheme)
            XCTAssertGreaterThanOrEqual(p.ink.contrast(on: p.hilite), 4.5,
                                        "\(scheme) ink on the highlighter")
            // The edge is the underline beneath it — a non-text mark on paper.
            XCTAssertGreaterThanOrEqual(p.hiliteEdge.contrast(on: p.paper), 1.5,
                                        "\(scheme) highlighter edge")
        }
    }

    /// `DossierPalette` is the same type, so app code and widget code cannot end
    /// up holding two.
    func testTheAppAliasIsNotASecondPalette() {
        XCTAssertEqual(DossierPalette(scheme: .dark).proof.hex,
                       WidgetPalette(scheme: .dark).proof.hex)
    }
}

/// The oklch → sRGB conversion CSS Color 4 specifies, used only by the tests.
///
/// It lives here rather than in the library because nothing in the product needs
/// to convert a colour at runtime — the palette holds sRGB. What the product
/// needs is proof that its sRGB literals are what the token file's oklch means,
/// and that is a test's job.
private enum Oklch {
    struct Value { let l: Double, c: Double, h: Double }

    /// `oklch(52% 0.19 27)`. Returns nil for anything else, so a token that
    /// stops being an oklch fails loudly instead of being skipped.
    static func parse(_ text: String) -> Value? {
        guard text.hasPrefix("oklch("), text.hasSuffix(")") else { return nil }
        let inner = text.dropFirst("oklch(".count).dropLast()
        let parts = inner.split(separator: " ").map(String.init)
        guard parts.count == 3 else { return nil }
        guard let l = percentOrNumber(parts[0]),
              let c = Double(parts[1]),
              let h = Double(parts[2]) else { return nil }
        return Value(l: l, c: c, h: h)
    }

    private static func percentOrNumber(_ text: String) -> Double? {
        if text.hasSuffix("%") { return Double(text.dropLast()).map { $0 / 100 } }
        return Double(text)
    }
}

private extension Oklch.Value {
    /// Chroma-reduced at constant lightness and hue until it fits sRGB, which is
    /// what a browser does and what per-channel clipping does not.
    var srgb: WidgetColor {
        if Self.inSRGB(linear(chroma: c)) { return Self.encode(linear(chroma: c)) }
        var low = 0.0
        var high = c
        for _ in 0..<60 {
            let mid = (low + high) / 2
            if Self.inSRGB(linear(chroma: mid)) { low = mid } else { high = mid }
        }
        return Self.encode(linear(chroma: low))
    }

    private func linear(chroma: Double) -> (Double, Double, Double) {
        let radians = h * .pi / 180
        let a = chroma * cos(radians)
        let b = chroma * sin(radians)
        let lCube = pow(l + 0.3963377774 * a + 0.2158037573 * b, 3)
        let mCube = pow(l - 0.1055613458 * a - 0.0638541728 * b, 3)
        let sCube = pow(l - 0.0894841775 * a - 1.2914855480 * b, 3)
        return (
            4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube,
            -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube,
            -0.0041960863 * lCube - 0.7034186147 * mCube + 1.7076147010 * sCube
        )
    }

    private static func inSRGB(_ rgb: (Double, Double, Double)) -> Bool {
        let epsilon = 1e-6
        return [rgb.0, rgb.1, rgb.2].allSatisfy { $0 >= -epsilon && $0 <= 1 + epsilon }
    }

    private static func encode(_ rgb: (Double, Double, Double)) -> WidgetColor {
        func gamma(_ value: Double) -> Double {
            let clamped = min(1, max(0, value))
            return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * pow(clamped, 1 / 2.4) - 0.055
        }
        return WidgetColor(red: gamma(rgb.0), green: gamma(rgb.1), blue: gamma(rgb.2))
    }
}
