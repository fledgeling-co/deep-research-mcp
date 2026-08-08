import CoreText
import XCTest

@testable import DossierTypefaces

/// AC3 and AC4: with the system's own copies irrelevant, the bundled files are what
/// the app draws with.
///
/// The trap this suite is written against: a developer's Mac may well have these
/// three families installed from a design tool, and then *every* naive check passes
/// for the wrong reason and the CI machine — which has none of them — ships SF Pro.
/// So each assertion goes through to the resolved font's own file URL rather than
/// stopping at "the name appears in a system list".
final class RegistrationTests: XCTestCase {
    /// `.process` registration lasts for the life of the test process and
    /// `register()` caches, so every test here observes the same post-condition
    /// regardless of order.
    override func setUp() {
        super.setUp()
        BundledTypefaces.register()
    }

    func testRegistrationCompletesWithNoFailures() {
        let outcome = BundledTypefaces.register()
        XCTAssertEqual(outcome.failures, [], "font registration reported failures")
        XCTAssertTrue(outcome.isComplete, "not every declared family came up: \(outcome.resolvableFamilies)")
        XCTAssertEqual(Set(outcome.resolvableFamilies), Set(BundledTypefaces.families))
    }

    func testRegistrationIsIdempotent() {
        XCTAssertEqual(BundledTypefaces.register(), BundledTypefaces.register())
    }

    /// The three families `DESIGN.md` §3 names resolve to a face whose file is one
    /// of ours. This is the assertion that a machine with the fonts pre-installed
    /// cannot pass by accident.
    func testEachFamilyResolvesToABundledFile() throws {
        let bundled = Set(BundledTypefaces.registeredFontURLs().map { $0.standardizedFileURL.path })
        XCTAssertEqual(bundled.count, 4)

        for family in BundledTypefaces.families {
            let descriptor = CTFontDescriptorCreateWithAttributes(
                [kCTFontFamilyNameAttribute: family] as CFDictionary
            )
            let font = CTFontCreateWithFontDescriptor(descriptor, 13.5, nil)
            XCTAssertEqual(CTFontCopyFamilyName(font) as String, family, "\(family) did not resolve to itself")

            let url = try XCTUnwrap(
                CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL,
                "\(family) resolved to a face with no file"
            )
            XCTAssertTrue(
                bundled.contains(url.standardizedFileURL.path),
                "\(family) resolved to \(url.path), which is not a file this package bundles"
            )
        }
    }

    /// The legacy family name in two of these files is the default instance's name,
    /// not the family's — Bricolage's is "Bricolage Grotesque 96pt ExtraBold" and
    /// Newsreader's is "Newsreader 16pt". CoreText reads the typographic name
    /// (`name` ID 16) instead, which is the entire reason the binaries ship
    /// unmodified. If an upstream refresh ever drops ID 16, this fails loudly rather
    /// than the app quietly falling back to SF Pro.
    func testTypographicFamilyNamesAreWhatResolves() {
        for legacy in ["Bricolage Grotesque 96pt ExtraBold", "Newsreader 16pt"] {
            XCTAssertFalse(
                BundledTypefaces.isResolvable(legacy),
                "\(legacy) resolves as a family; the naming assumption in PROVENANCE.md needs revisiting"
            )
        }
        for family in BundledTypefaces.families {
            XCTAssertTrue(BundledTypefaces.isResolvable(family))
        }
    }

    /// `isResolvable` must be able to say no. Font matching never fails — ask for a
    /// family that does not exist and CoreText substitutes one — so a check that
    /// cannot return false is not a check. This repo has already paid once for a
    /// filter that could not fail on the thing it filtered.
    func testResolvableRejectsAFamilyThatIsNotThere() {
        XCTAssertFalse(BundledTypefaces.isResolvable("Dossier Not A Real Family"))
    }

    /// `DESIGN.md` §3's three roles are three different faces. The mechanically
    /// checkable half of "no serif in chrome; no grotesk in the reading column" is
    /// that the numeric register is the only monospaced one and that no two
    /// registers share a file.
    func testTheThreeRegistersAreThreeDistinctFaces() throws {
        var seen: [String: String] = [:]
        for family in BundledTypefaces.families {
            let font = try XCTUnwrap(BundledTypefaces.ctFont(family: family, size: 13.5))
            let url = try XCTUnwrap(CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL)
            XCTAssertNil(seen[url.lastPathComponent], "\(family) shares a file with \(seen[url.lastPathComponent] ?? "")")
            seen[url.lastPathComponent] = family

            let isMonospaced = CTFontGetSymbolicTraits(font).contains(.traitMonoSpace)
            XCTAssertEqual(
                isMonospaced, family == "Space Mono",
                "\(family): monospaced=\(isMonospaced) — DESIGN.md §3 puts every number in the mono voice and nothing else in it"
            )
        }
        XCTAssertEqual(seen.count, 3)
    }

    func testUnknownFamilyReturnsNilRatherThanASubstitute() {
        XCTAssertNil(BundledTypefaces.ctFont(family: "Dossier Not A Real Family", size: 13.5))
    }

    /// The italic is vendored, licensed and hashed like everything else, and is
    /// deliberately NOT in the app bundle: it is the web build's input and no
    /// native surface renders report prose yet (`PROVENANCE.md`).
    ///
    /// Asserted both ways, because "not registered" is the weaker half — a file
    /// left in `Resources/` ships inside every app binary whether any code asks
    /// for it or not, and half a megabyte with no call site is the cost this
    /// arrangement exists to avoid.
    func testTheItalicIsVendoredAndIsNotInTheAppBundle() throws {
        XCTAssertEqual(BundledTypefaces.webOnlyFontFileNames, ["Newsreader-Italic[opsz,wght].ttf"])
        for name in BundledTypefaces.webOnlyFontFileNames {
            XCTAssertFalse(BundledTypefaces.registeredFontFileNames.contains(name))
        }

        let webOnly = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/DossierTypefaces/WebOnly")
        for name in BundledTypefaces.webOnlyFontFileNames {
            XCTAssertTrue(
                FileManager.default.fileExists(atPath: webOnly.appendingPathComponent(name).path),
                "\(name) is not vendored"
            )
        }

        // Nothing in the resource bundle's Fonts directory but the four we register.
        let bundledFonts = try XCTUnwrap(
            BundledTypefaces.registeredFontURLs().first?.deletingLastPathComponent()
        )
        let shipped = try FileManager.default
            .contentsOfDirectory(atPath: bundledFonts.path)
            .filter { !$0.hasPrefix(".") }
        XCTAssertEqual(Set(shipped), Set(BundledTypefaces.registeredFontFileNames))
    }
}
