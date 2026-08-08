import XCTest
@testable import AppCore

/// DESIGN.md §2 states measured contrast ratios for its own tokens. This suite
/// re-derives them from `Palette`, so a transcription slip in a hex literal fails
/// the gate instead of shipping. The numbers below are quoted from DESIGN.md.
final class PaletteFidelityTests: XCTestCase {
    private let light = Palette(scheme: .light)
    private let dark = Palette(scheme: .dark)

    // MARK: - Hex round-trip: every token parsed

    func testEveryLightTokenParsedFromItsHex() {
        // The magenta sentinel is what `Palette.hex` returns for a malformed literal.
        let sentinel = TokenColor(red: 1, green: 0, blue: 1)
        let tokens: [TokenColor] = [
            light.paper, light.paperShade, light.paperDeep,
            light.ink, light.inkSecondary, light.inkMuted, light.inkFaint,
            light.proof, light.proofDeep, light.proofWash,
            light.highlight, light.highlightEdge,
            light.terminalGround, light.terminalDim,
        ] + SemanticWash.allCases.flatMap { [light.semantic($0), light.wash($0)] }
            + SemanticWash.allCases.map { SemanticInk.on($0, scheme: .light) }

        for token in tokens {
            XCTAssertNotEqual(token, sentinel, "a token failed to parse from its hex literal")
        }
    }

    func testEveryDarkTokenParsedFromItsHex() {
        let sentinel = TokenColor(red: 1, green: 0, blue: 1)
        let tokens: [TokenColor] = [
            dark.paper, dark.paperShade, dark.paperDeep,
            dark.ink, dark.inkSecondary, dark.inkMuted, dark.inkFaint,
            dark.proof, dark.proofDeep, dark.proofWash,
            dark.highlight, dark.highlightEdge,
            dark.terminalGround, dark.terminalDim,
        ] + SemanticWash.allCases.flatMap { [dark.semantic($0), dark.wash($0)] }
            + SemanticWash.allCases.map { SemanticInk.on($0, scheme: .dark) }

        for token in tokens {
            XCTAssertNotEqual(token, sentinel, "a token failed to parse from its hex literal")
        }
    }

    // MARK: - The three ratios DESIGN.md publishes

    /// DESIGN.md §2: "white on `--proof` = 6.08:1". This is the check that settles
    /// which sRGB value `--proof` actually is — the stylesheet's `≈ #C43A2B`
    /// comment measures 5.27 and would fail here.
    func testWhiteOnProofMatchesThePublishedRatio() {
        let white = TokenColor(red: 1, green: 1, blue: 1)
        XCTAssertEqual(light.proof.contrastRatio(against: white), 6.08, accuracy: 0.01)
    }

    /// DESIGN.md §2: "`--proof` on `--paper` = 5.87:1".
    func testProofOnPaperMatchesThePublishedRatio() {
        XCTAssertEqual(light.proof.contrastRatio(against: light.paper), 5.87, accuracy: 0.01)
    }

    /// DESIGN.md §2: "`--term-dim` … 5.47 on the terminal ground".
    func testTerminalDimOnTerminalGroundMatchesThePublishedRatio() {
        let ratio = light.terminalDim.contrastRatio(against: light.terminalGround)
        XCTAssertEqual(ratio, 5.47, accuracy: 0.01)
    }

    // MARK: - The contrast rule that is easy to get wrong

    /// DESIGN.md §2: `--ink-muted` moved to `#63676D` because it "measures 4.80–5.49
    /// across paper, shade, deep and all four washes — the smallest change that
    /// passes everywhere". Assert the whole range, not one ground: the defect this
    /// replaced passed on `--paper` alone.
    func testInkMutedIsAAOnEveryLightGround() {
        var grounds: [(String, TokenColor)] = [
            ("paper", light.paper),
            ("paper-shade", light.paperShade),
            ("paper-deep", light.paperDeep),
        ]
        for wash in SemanticWash.allCases {
            grounds.append(("\(wash.rawValue)-wash", light.wash(wash)))
        }

        for (name, ground) in grounds {
            let ratio = light.inkMuted.contrastRatio(against: ground)
            XCTAssertGreaterThanOrEqual(
                ratio, TokenColor.aaNormalText,
                "--ink-muted on --\(name) measured \(ratio), below AA"
            )
            XCTAssertLessThanOrEqual(ratio, 5.5, "--ink-muted on --\(name) drifted above the published band")
        }
    }

    func testInkMutedIsAAOnEveryDarkGround() {
        var grounds: [(String, TokenColor)] = [
            ("paper", dark.paper), ("paper-shade", dark.paperShade), ("paper-deep", dark.paperDeep),
        ]
        for wash in SemanticWash.allCases {
            grounds.append(("\(wash.rawValue)-wash", dark.wash(wash)))
        }
        for (name, ground) in grounds {
            let ratio = dark.inkMuted.contrastRatio(against: ground)
            XCTAssertGreaterThanOrEqual(
                ratio, TokenColor.aaNormalText,
                "dark --ink-muted on --\(name) measured \(ratio), below AA"
            )
        }
    }

    /// The reason `--term-dim` exists at all: the *light* scheme's `--ink-muted` is
    /// illegible on the terminal ground, so the block needs its own tone.
    ///
    /// DESIGN.md states 3.67 for this, but that was measured against the retired
    /// `#6E7278`; the current `#63676D` measures lower still, so assert the rule
    /// rather than the stale number. The dark scheme is exempt and the reason is
    /// worth recording: dark `--ink-muted` already *is* `#8B8F95`, the same value as
    /// `--term-dim`, so the rule is self-satisfied there. Anyone tempted to
    /// "simplify" by making light `--ink-muted` match should read this test first.
    func testInkMutedIsIllegibleOnTheTerminalGroundInTheLightScheme() {
        let ratio = light.inkMuted.contrastRatio(against: light.terminalGround)
        XCTAssertLessThan(
            ratio, TokenColor.aaNormalText,
            "--ink-muted became legible on the terminal ground; --term-dim may have been dropped"
        )
    }

    /// The invariant that actually matters wherever the block is painted: the dim
    /// tone the block uses clears AA on the block's own ground, in either scheme.
    func testTerminalDimClearsAAOnTheTerminalGroundInBothSchemes() {
        for palette in [light, dark] {
            let ratio = palette.terminalDim.contrastRatio(against: palette.terminalGround)
            XCTAssertGreaterThanOrEqual(
                ratio, TokenColor.aaNormalText,
                "--term-dim measured \(ratio) on the \(palette.scheme.rawValue) terminal ground"
            )
        }
    }

    /// DESIGN.md §2: the base semantic colours are sized for borders, dots and
    /// icons; as small text on their own wash they fall under 4.5. The `*-ink`
    /// tones are the fix, so each must clear AA where its base colour does not.
    func testSemanticInkClearsAAOnItsOwnWash() {
        for scheme in ColorScheme.allCases {
            let palette = Palette(scheme: scheme)
            for wash in SemanticWash.allCases {
                let ground = palette.wash(wash)
                let ratio = SemanticInk.on(wash, scheme: scheme).contrastRatio(against: ground)
                XCTAssertGreaterThanOrEqual(
                    ratio, TokenColor.aaNormalText,
                    "\(scheme.rawValue) \(wash.rawValue)-ink on its wash measured \(ratio)"
                )
            }
        }
    }

    /// DESIGN.md §2 names the specific measurement that forced the `*-ink` tokens.
    func testWarnOnWarnWashIsTheUnderAAValueDesignMdRecords() {
        let ratio = light.semantic(.warning).contrastRatio(against: light.wash(.warning))
        XCTAssertEqual(ratio, 4.16, accuracy: 0.05)
        XCTAssertLessThan(ratio, TokenColor.aaNormalText)
    }

    /// DESIGN.md §2: "Pure `#FFF` / `#000` never, in either scheme."
    func testNoTokenIsPureWhiteOrPureBlack() {
        let white = TokenColor(red: 1, green: 1, blue: 1)
        let black = TokenColor(red: 0, green: 0, blue: 0)
        for scheme in ColorScheme.allCases {
            let palette = Palette(scheme: scheme)
            for token in [palette.paper, palette.paperShade, palette.paperDeep,
                          palette.ink, palette.inkSecondary, palette.inkMuted, palette.inkFaint,
                          palette.terminalGround] {
                XCTAssertNotEqual(token, white)
                XCTAssertNotEqual(token, black)
            }
        }
    }

    // MARK: - Body text

    func testInkOnPaperClearsAAAInBothSchemes() {
        for scheme in ColorScheme.allCases {
            let palette = Palette(scheme: scheme)
            XCTAssertGreaterThan(palette.ink.contrastRatio(against: palette.paper), 7.0)
        }
    }

    func testHairlinesCompositeOntoPaperRatherThanBeingOpaque() {
        XCTAssertLessThan(light.rule.alpha, 1)
        XCTAssertLessThan(light.ruleStrong.alpha, 1)
        // A hairline must remain visibly a hairline: composited over paper it is
        // nowhere near text contrast, which is the point of the token.
        let composited = light.rule.composited(over: light.paper)
        XCTAssertLessThan(composited.contrastRatio(against: light.paper), 1.5)
        XCTAssertGreaterThan(
            light.ruleStrong.composited(over: light.paper).contrastRatio(against: light.paper),
            composited.contrastRatio(against: light.paper)
        )
    }

    func testHexRoundTrips() {
        XCTAssertEqual(light.paper.hexString, "#FBFBF9")
        XCTAssertEqual(light.ink.hexString, "#17181A")
        XCTAssertEqual(light.inkMuted.hexString, "#63676D")
        XCTAssertEqual(light.proof.hexString, "#BE2323")
        XCTAssertEqual(light.terminalDim.hexString, "#8B8F95")
    }

    func testMalformedHexReturnsNilRatherThanTrapping() {
        XCTAssertNil(TokenColor(hex: "#FFF"))
        XCTAssertNil(TokenColor(hex: "not-a-colour"))
        XCTAssertNil(TokenColor(hex: ""))
        XCTAssertNotNil(TokenColor(hex: "FBFBF9"))
    }

    /// DESIGN.md §2: `--ink-faint` and `--ink-muted` were folded together in the
    /// light scheme because the distinction was doing no work.
    func testInkFaintEqualsInkMutedInTheLightScheme() {
        XCTAssertEqual(light.inkFaint, light.inkMuted)
    }
}
