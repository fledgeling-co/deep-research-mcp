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
        ]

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
}
