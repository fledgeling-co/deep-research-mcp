import XCTest
@testable import AppCore

/// Contrast for the pairs the Reports list and the report reader actually paint,
/// in both schemes.
///
/// **Measured against the element's own painted ground, not the page's.** The
/// neutral `Chip` has a transparent background, so on the sources rail its ground
/// is `--paper-shade` rather than `--paper` — which is precisely the class of bug
/// that made the HTML sweep report sixteen phantom failures in light and zero in
/// dark before it learned to sample the real ground.
///
/// **And it carries a negative control.** A clean pass from a check that cannot
/// fail is worth nothing; this repo has the receipt — a filter that excluded
/// white-on-`oklch()` by name let a genuine 3.95:1 survive two sweeps.
final class ReportContrastTests: XCTestCase {

    private struct Pair {
        let name: String
        let ink: (Palette) -> TokenColor
        let ground: (Palette) -> TokenColor
    }

    /// Every text pair the two screens draw. The list sits on `--paper`; the
    /// toolbar and the sources rail sit on `--paper-shade`.
    private let pairs: [Pair] = [
        // Reports list, on paper
        .init(name: "row title", ink: { $0.ink }, ground: { $0.paper }),
        .init(name: "row summary", ink: { $0.inkMuted }, ground: { $0.paper }),
        .init(name: "row date", ink: { $0.inkFaint }, ground: { $0.paper }),
        .init(name: "not-saved note", ink: { $0.inkFaint }, ground: { $0.paper }),
        // Reader toolbar, on paper-shade
        .init(name: "toolbar title", ink: { $0.ink }, ground: { $0.paperShade }),
        .init(name: "back button (.text)", ink: { $0.inkSecondary }, ground: { $0.paperShade }),
        // The reading column, on paper
        .init(name: "report title", ink: { $0.ink }, ground: { $0.paper }),
        .init(name: "prose", ink: { $0.ink }, ground: { $0.paper }),
        .init(name: "eyebrow (Lab)", ink: { $0.inkFaint }, ground: { $0.paper }),
        // The citation numeral, inline in the prose. `--info` is provenance here,
        // and DESIGN.md scopes it to exactly that.
        .init(name: "citation numeral", ink: { $0.semantic(.info) }, ground: { $0.paper }),
        // The sources rail, on paper-shade
        .init(name: "rail heading", ink: { $0.inkFaint }, ground: { $0.paperShade }),
        .init(name: "rail numeral", ink: { $0.semantic(.info) }, ground: { $0.paperShade }),
        .init(name: "rail label", ink: { $0.inkSecondary }, ground: { $0.paperShade }),
        .init(name: "live caveat", ink: { $0.inkFaint }, ground: { $0.paperShade }),
        .init(name: "corroboration note", ink: { $0.inkFaint }, ground: { $0.paperShade }),
        // The neutral chip is TRANSPARENT, so the rail's ground is its ground.
        .init(name: "neutral chip on the rail", ink: { $0.inkSecondary }, ground: { $0.paperShade }),
    ]

    func testEveryTextPairInTheReportsSurfacesClearsAAInBothSchemes() {
        var examined = 0
        for scheme in [AppCore.ColorScheme.light, .dark] {
            let palette = Palette(scheme: scheme)
            for pair in pairs {
                let ratio = pair.ink(palette).contrastRatio(against: pair.ground(palette))
                XCTAssertGreaterThanOrEqual(
                    ratio, TokenColor.aaNormalText,
                    "\(pair.name) measures \(String(format: "%.2f", ratio)) in \(scheme)"
                )
                examined += 1
            }
        }
        // The examined count is asserted for the reason the fleet learned the
        // hard way: a probe pointed at nothing reports zero failures.
        XCTAssertEqual(examined, pairs.count * 2)
        XCTAssertGreaterThan(examined, 30)
    }

    func testTheNegativeControlFails() {
        // A pair this suite must be able to catch. `--ink-muted` inside the dark
        // terminal block is forbidden by DESIGN.md §2 by name; if this passes,
        // the measurement above is not measuring anything.
        //
        // 3.12, not the 3.67 DESIGN.md quotes: that figure is for the INHERITED
        // `#6E7278`, and §2's own repair moved the token to `#63676D`. The
        // sentence stayed with the old number. The conclusion is unchanged — it
        // fails either way, and by more than the document says.
        let terminalGround = TokenColor(hex: "#17181A")!
        let ratio = Palette(scheme: .light).inkMuted.contrastRatio(against: terminalGround)
        XCTAssertLessThan(ratio, TokenColor.aaNormalText, "the control passed; the check is broken")
        XCTAssertEqual(ratio, 3.12, accuracy: 0.05)
    }

    /// The value this suite found wrong, pinned so it cannot drift back.
    func testDarkInkFaintCarriesTheEightAugustRepair() {
        let dark = Palette(scheme: .dark)
        XCTAssertEqual(dark.inkFaint.hexString.uppercased(), "#8A8E94")
        XCTAssertGreaterThanOrEqual(
            dark.inkFaint.contrastRatio(against: dark.paperShade), TokenColor.aaNormalText
        )
        XCTAssertGreaterThanOrEqual(
            dark.inkFaint.contrastRatio(against: dark.paperDeep), TokenColor.aaNonText,
            "the value it replaced measured 3.95 here"
        )
    }

    func testTheSecondControlCatchesAGroundMixUp() {
        // Measuring the rail's ink against the wrong ground is the exact mistake
        // the transparent chip invites. `--ink-faint` on the dark terminal block
        // must fail too, so a pair that quietly took the page's ground instead of
        // the rail's could not sail through.
        let terminalGround = TokenColor(hex: "#17181A")!
        XCTAssertLessThan(
            Palette(scheme: .light).inkFaint.contrastRatio(against: terminalGround),
            TokenColor.aaNormalText
        )
    }

    func testNoProofRedIsUsedAsTextOnTheReadingSurfaces() {
        // Not a contrast assertion: DESIGN.md §2 bans proof-red from a report's
        // reading column outright, whatever it measures. The pair list above is
        // the enumeration, and `--proof` appears nowhere in it.
        for scheme in [AppCore.ColorScheme.light, .dark] {
            let palette = Palette(scheme: scheme)
            let proofs = [palette.proof, palette.proofDeep]
            for pair in pairs {
                XCTAssertFalse(
                    proofs.contains(pair.ink(palette)),
                    "\(pair.name) paints proof-red on a reading surface"
                )
            }
        }
    }
}
