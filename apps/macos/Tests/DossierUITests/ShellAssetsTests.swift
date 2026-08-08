import XCTest
@testable import DossierUI

/// DESIGN.md §10 / the widgets mock: "A template image, so it inverts on a dark
/// menu bar; the attention state adds a dot rather than a colour, because a
/// template image has no colour to give."
final class ShellAssetsTests: XCTestCase {
    func testEveryMenuBarSizeResolvesFromTheBundle() {
        XCTAssertTrue(
            ShellAssets.allMenuBarSizesResolve,
            "a menu bar template image is missing from DossierUI's resources"
        )
    }

    func testTheMenuBarMarkIsATemplateImage() throws {
        let image = try XCTUnwrap(ShellAssets.menuBarMark())
        XCTAssertTrue(image.isTemplate, "the menu bar mark must be a template image so it inverts")
    }

    func testTheMenuBarMarkCarriesAnAccessibilityDescription() throws {
        let image = try XCTUnwrap(ShellAssets.menuBarMark())
        XCTAssertEqual(image.accessibilityDescription, "Dossier")
    }
}
