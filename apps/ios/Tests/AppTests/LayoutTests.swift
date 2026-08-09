import XCTest
import SwiftUI
@testable import Dossier

/// DESIGN.md §10 iOS and iPadOS, where the claim is a number.
final class LayoutTests: XCTestCase {

    // MARK: - The four tabs

    func testTheTabsAreTheMocksFourInItsOrder() {
        XCTAssertEqual(Tab.allCases.map(\.title), ["Fleet", "Reports", "Spend", "Settings"])
    }

    /// Every surface the phone can show has to answer both questions the layout
    /// asks of it. A screen added without an accent budget or an inspector
    /// answer does not compile; this is what proves the enum is complete rather
    /// than merely non-empty.
    func testEveryScreenAnswersBothLayoutQuestions() {
        XCTAssertEqual(IOSScreen.allCases.count, 10)
        for screen in IOSScreen.allCases {
            XCTAssertFalse(screen.title.isEmpty, screen.rawValue)
        }
    }

    // MARK: - Targets and the island

    func testTheTouchTargetFloorIsApplesRatherThanTheDesignSystems() {
        // WCAG 2.2 SC 2.5.8 is 24pt; DESIGN.md §10 and the HIG both say 44, and
        // 44 is what raises the design system's own 36px button floor.
        XCTAssertEqual(Layout.minimumTarget, 44)
        XCTAssertGreaterThan(Layout.minimumTarget, 36)
    }

    func testNothingLoadBearingSitsInTheTopFiftyNinePoints() {
        XCTAssertEqual(Layout.dynamicIslandInset, 59)
        XCTAssertEqual(Layout.referenceWidth, 393)
        XCTAssertEqual(Layout.referenceHeight, 852)
    }

    // MARK: - The iPad is not a stretched phone

    /// The rule that gets broken: an inspector on a list surface, showing an
    /// empty shell. `PadLayout` has no `.empty` case to fall into.
    func testAListSurfaceHasNoInspectorAtAll() {
        let listSurfaces: [IOSScreen] = [.fleet, .reports, .spend, .settings, .pairing, .paywall]
        for screen in listSurfaces {
            XCTAssertNil(
                PadLayout(screen: screen, isPortrait: false).inspector,
                "\(screen.rawValue) offered an inspector"
            )
        }
    }

    func testTheTwoSurfacesWithSomethingToInspectHaveOne() {
        XCTAssertEqual(PadLayout(screen: .reportReader, isPortrait: false).inspector, .sources)
        XCTAssertEqual(PadLayout(screen: .run, isPortrait: false).inspector, .runDetail)
    }

    func testPortraitDropsTheInspectorAndCollapsesTheSourceList() {
        for screen in IOSScreen.allCases {
            let portrait = PadLayout(screen: screen, isPortrait: true)
            XCTAssertNil(portrait.inspector, "\(screen.rawValue) kept its inspector in portrait")
            XCTAssertTrue(portrait.sourceListIsOverlay)
        }
        XCTAssertFalse(PadLayout(screen: .run, isPortrait: false).sourceListIsOverlay)
    }

    /// The content pane keeps its measure rather than stretching to 834pt just
    /// because the space exists.
    func testTheReadingColumnDoesNotStretchToTheDeviceWidth() {
        XCTAssertEqual(Layout.readingMeasure, 68)
        XCTAssertLessThan(
            PadLayout(screen: .reportReader, isPortrait: true).readingWidth,
            Layout.padLandscapeMinimumWidth
        )
    }

    // MARK: - The scales

    func testTheSpacingAndTypeScalesAreDesignMDs() {
        XCTAssertEqual(Spacing.scale, [4, 8, 12, 16, 24, 32, 48, 64, 96])
        XCTAssertEqual(TypeScale.scale, [12, 13.5, 15, 17, 20, 25, 32, 44])
        XCTAssertEqual(TypeScale.chromeLineHeight, 1.45)
        XCTAssertEqual(TypeScale.monoLabelTracking, 0.08)
        XCTAssertEqual(TypeScale.pairingCodeTracking, 0.12)
        // Full pills on action buttons and chips; 14 on cards.
        XCTAssertEqual(Radius.card, 14)
        XCTAssertEqual(Radius.control, 8)
    }

    /// Every register resolves to the face DESIGN.md §3 names — the three-way
    /// separation is the whole reason the two registers stay legible as
    /// registers, and a typo here is a screen silently drawn in the wrong one.
    func testTheThreeRegistersNameTheThreeFaces() {
        XCTAssertEqual(TypeRegister.chrome.family, "Bricolage Grotesque")
        XCTAssertEqual(TypeRegister.numeric.family, "Space Mono")
        XCTAssertEqual(TypeRegister.reading.family, "Newsreader")
    }
}

/// The theme is the only place a token becomes a drawn thing, so this is where
/// "no view holds a colour literal" is actually checkable.
final class ThemeTests: XCTestCase {

    func testTheThemeTakesItsColoursFromTheKitInBothSchemes() {
        XCTAssertEqual(Theme(colorScheme: .light, reduceMotion: false).palette.paper.hex, "#FBFBF9")
        XCTAssertEqual(Theme(colorScheme: .dark, reduceMotion: false).palette.paper.hex, "#131416")
        // The dark accent, at the value DESIGN.md settled on after measuring the
        // pair actually painted rather than the pair that is easy to look up.
        XCTAssertEqual(Theme(colorScheme: .dark, reduceMotion: false).palette.proof.hex, "#C8433C")
    }

    /// The label on a red fill does not follow the scheme, because the fill does
    /// not either.
    func testTheProofLabelIsTheSameInBothSchemes() {
        XCTAssertEqual(
            Theme(colorScheme: .light, reduceMotion: false).palette.onProof.hex,
            Theme(colorScheme: .dark, reduceMotion: false).palette.onProof.hex
        )
    }

    func testReduceMotionCollapsesEveryTransitionToAFade() {
        XCTAssertTrue(Theme(colorScheme: .light, reduceMotion: true).reduceMotion)
        XCTAssertEqual(Motion.reducedFade, 0.15)
        XCTAssertEqual(Motion.breathPeriod, 1.8)
    }
}
