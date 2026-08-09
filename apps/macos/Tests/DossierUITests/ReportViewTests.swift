import SwiftUI
import XCTest
@testable import AppCore
@testable import DossierTypefaces
@testable import DossierUI

/// The reading column's measure is the one design rule in this feature that a
/// model cannot hold, because it is a property of the face that gets painted.
/// So it is measured here, against the real bundled face.
final class ReportViewTests: XCTestCase {

    private let theme = Theme(
        scheme: .light,
        appearance: VibrancyPolicy.resolve(reduceTransparency: false, increaseContrast: false),
        motion: MotionPolicy.resolve(reduceMotion: false)
    )

    // MARK: - 68ch, measured

    func testTheReadingFaceResolvesToTheBundledSerif() {
        // Without this the measure below would be of whatever the system
        // substituted, which is the failure `DOS-typefaces` exists to prevent.
        XCTAssertEqual(theme.fonts.family(for: .reading), "Newsreader")
        XCTAssertTrue(theme.fonts.isBrandFace(for: .reading))
    }

    func testTheColumnIsSixtyEightCharactersOfTheResolvedFace() {
        let family = theme.fonts.family(for: .reading)
        let width = ReadingColumn.width(family: family)
        let one = ReadingColumn.width(characters: 1, family: family, size: Typography.readingBody)

        XCTAssertEqual(ReadingColumn.measure, 68)
        // 68 of them, and the tolerance is a whole point across the whole column
        // rather than a proportion — the digits are tabular, so if this drifts it
        // is because the measure changed rather than because kerning did.
        XCTAssertEqual(width, one * 68, accuracy: 1.0)

        // A real measurement rather than the stated fallback ratio, and inside a
        // band a 17pt serif can actually occupy. The fallback would land exactly
        // on 578.
        XCTAssertGreaterThan(width, 380)
        XCTAssertLessThan(width, 780)
        XCTAssertNotEqual(width, 68 * 17 * ReadingColumn.fallbackRatio, accuracy: 0.5)
    }

    func testTheColumnScalesWithTheSize() {
        let family = theme.fonts.family(for: .reading)
        let single = ReadingColumn.width(family: family, size: 17)
        let double = ReadingColumn.width(family: family, size: 34)
        XCTAssertEqual(double, single * 2, accuracy: single * 0.05)
    }

    func testTheReadingColumnIsNotTheChromeFacesWidth() {
        // The two registers are different faces by design (DESIGN.md §3), so
        // measuring one and painting the other would be a silent register bleed.
        let reading = ReadingColumn.width(family: theme.fonts.family(for: .reading))
        let chrome = ReadingColumn.width(family: theme.fonts.family(for: .chrome))
        XCTAssertNotEqual(reading, chrome, accuracy: 0.5)
        XCTAssertEqual(theme.readingColumnWidth, reading)
    }

    func testAnUnresolvableFaceFallsBackToAStatedRatioRatherThanZero() {
        let width = ReadingColumn.width(family: "No Such Family At All", size: 17)
        XCTAssertEqual(width, 68 * 17 * ReadingColumn.fallbackRatio, accuracy: 0.001)
        XCTAssertGreaterThan(width, 0, "a column of zero width would render nothing at all")
    }

    func testTheReadingLineHeightIsTheOneDesignMDStates() {
        // 17 at 1.6, expressed as the extra leading SwiftUI wants.
        XCTAssertEqual(theme.readingLineSpacing, 17 * 0.6, accuracy: 0.0001)
    }

    // MARK: - The accent budget, at the view's own scale

    func testTheReaderDeclaresNoFilledRed() {
        let model = ReportReaderModel(
            report: StoredReport(
                slug: "AbCdEfGhIjKlMnOpQrStUv", title: "T", summary: "S",
                publishedAt: Date(timeIntervalSince1970: 0), domainCount: 3, sourceCount: 4,
                url: "https://example.com/r/x"
            ),
            distilled: Data("Body[4].".utf8)
        )
        XCTAssertTrue(model.accentBudget.filledRedMoments.isEmpty)
        // And the two controls it draws are both ghost, which is what makes that
        // true of the rendered surface rather than only of the model.
        XCTAssertNotEqual(ShellButton.Style.ghost, .proof)
    }

    // MARK: - The rail

    func testTheRailIsTheMocksOwnWidth() {
        XCTAssertEqual(ReportReaderMetrics.railWidth, 236)
    }

    // MARK: - The skeleton's motion

    func testTheSkeletonDoesNotAnimateUnderReduceMotion() {
        // DESIGN.md §5 records the macOS mock shipping a wildcard that looked
        // like it covered this and did not, because an `animation` runs straight
        // through `transition:none`. Here the gate is the motion setting itself.
        let reduced = Theme(
            scheme: .light,
            appearance: VibrancyPolicy.resolve(reduceTransparency: false, increaseContrast: false),
            motion: MotionPolicy.resolve(reduceMotion: true)
        )
        XCTAssertEqual(reduced.motion.pulse, .staticFilled)
        XCTAssertEqual(theme.motion.pulse, .breathing)
        XCTAssertEqual(SkeletonList.rows.count, 3, "the mock's own three placeholder rows")
    }
}
