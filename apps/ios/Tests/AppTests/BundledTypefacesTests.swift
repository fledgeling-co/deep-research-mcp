import CoreText
import XCTest
import DossierTypefaces

/// AC3 on the phone. `packages/typefaces` proves the files register in a `swift
/// test` process on macOS; this proves the same files reach an **iOS app bundle**,
/// which is a different question — SPM resources travel as a nested bundle and
/// Xcode, not SwiftPM, decides where it lands inside the `.app`.
///
/// The failure this catches is specific and silent: the app builds, launches and
/// renders every screen in SF Pro because `Bundle.module` resolved to a directory
/// with no fonts in it. Nothing crashes, and it looks like a different application.
final class BundledTypefacesTests: XCTestCase {

    func testTheBundledFacesRegisterInsideTheAppBundle() {
        let outcome = BundledTypefaces.register()
        XCTAssertEqual(outcome.failures, [], "the phone could not register its own faces")
        XCTAssertTrue(outcome.isComplete, "resolvable: \(outcome.resolvableFamilies)")
    }

    func testEachFamilyResolvesToAFileTheAppShips() throws {
        BundledTypefaces.register()
        let bundled = Set(BundledTypefaces.registeredFontURLs().map { $0.standardizedFileURL.path })
        for family in BundledTypefaces.families {
            let descriptor = CTFontDescriptorCreateWithAttributes(
                [kCTFontFamilyNameAttribute: family] as CFDictionary
            )
            let font = CTFontCreateWithFontDescriptor(descriptor, 17, nil)
            XCTAssertEqual(CTFontCopyFamilyName(font) as String, family)
            let url = try XCTUnwrap(CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL)
            XCTAssertTrue(
                bundled.contains(url.standardizedFileURL.path),
                "\(family) resolved to \(url.path), which the app does not ship"
            )
        }
    }

    /// SIL OFL 1.1 §2: the licence travels with the font. On iOS that means inside
    /// the shipped `.app`, not only in the repository.
    func testTheLicencesShipInTheAppBundle() throws {
        let urls = BundledTypefaces.licenceURLs()
        XCTAssertEqual(urls.count, 3)
        for url in urls {
            let text = try String(contentsOf: url, encoding: .utf8)
            XCTAssertTrue(text.contains("SIL OPEN FONT LICENSE Version 1.1"), "\(url.lastPathComponent)")
        }
    }
}
