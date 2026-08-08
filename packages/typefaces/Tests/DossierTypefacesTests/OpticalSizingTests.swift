import CoreText
import XCTest

@testable import DossierTypefaces

/// AC5: optical sizing works where `DESIGN.md` relies on it.
///
/// The brief named `opsz` as a reason not to treat this as "download three fonts",
/// and it was right for a reason nobody had written down: the two variable families
/// behave differently. Newsreader tracks the point size on its own; Bricolage does
/// not, and pins itself at the optical size of a 14pt label whatever you ask for.
/// `BundledTypefaces.manualOpticalSizing` encodes that difference as a constant, and
/// this suite is the probe that keeps the constant honest — if a macOS release or an
/// upstream refresh changes either behaviour, these fail rather than the product
/// silently rendering headlines at label proportions.
final class OpticalSizingTests: XCTestCase {
    override func setUp() {
        super.setUp()
        BundledTypefaces.register()
    }

    private func opticalSize(of font: CTFont) -> Double? {
        guard let variation = CTFontCopyVariation(font) as? [CFNumber: Any] else { return nil }
        for (key, value) in variation {
            var tag: UInt32 = 0
            CFNumberGetValue(key, .sInt32Type, &tag)
            if tag == BundledTypefaces.opszAxisTag { return value as? Double }
        }
        // Absent means "at the axis default", which CoreText omits from the dict.
        return nil
    }

    private func weight(of font: CTFont) -> Double {
        ((CTFontCopyTraits(font) as? [CFString: Any])?[kCTFontWeightTrait] as? Double) ?? .nan
    }

    /// The advance of `H`, measured at a fixed 100pt so two optical sizes are
    /// comparable. This is what proves the axis moves outlines rather than only
    /// moving a number in a dictionary.
    private func advanceOfH(_ font: CTFont) -> Double {
        var character = UniChar(UnicodeScalar("H").value)
        var glyph = CGGlyph()
        XCTAssertTrue(CTFontGetGlyphsForCharacters(font, &character, &glyph, 1))
        return CTFontGetAdvancesForGlyphs(font, .horizontal, [glyph], nil, 1)
    }

    // MARK: - Newsreader: CoreText does it

    func testNewsreaderFollowsThePointSizeByItself() throws {
        XCTAssertTrue(BundledTypefaces.automaticOpticalSizing.contains("Newsreader"))
        // DESIGN.md §3's scale, restricted to what falls inside the 6–72 axis.
        for size in [12.0, 13.5, 15, 17, 20, 25, 32, 44] {
            let font = try XCTUnwrap(BundledTypefaces.ctFont(family: "Newsreader", size: size))
            XCTAssertEqual(
                try XCTUnwrap(opticalSize(of: font)), size, accuracy: 0.01,
                "Newsreader at \(size)pt did not take the matching optical size"
            )
        }
    }

    func testNewsreaderClampsToItsAxisBounds() throws {
        let range = try XCTUnwrap(BundledTypefaces.opticalSizeRange(for: "Newsreader"))
        XCTAssertEqual(range.lowerBound, 6, accuracy: 0.01)
        XCTAssertEqual(range.upperBound, 72, accuracy: 0.01)

        let tiny = try XCTUnwrap(BundledTypefaces.ctFont(family: "Newsreader", size: 4))
        XCTAssertEqual(try XCTUnwrap(opticalSize(of: tiny)), 6, accuracy: 0.01)
        let huge = try XCTUnwrap(BundledTypefaces.ctFont(family: "Newsreader", size: 96))
        XCTAssertEqual(try XCTUnwrap(opticalSize(of: huge)), 72, accuracy: 0.01)
    }

    // MARK: - Bricolage: CoreText does not, so we do

    /// The measurement the constant rests on. Left over from that, this is also the
    /// regression test for the day CoreText starts tracking Bricolage too: the
    /// constant would then be wrong in the harmless direction, but we would want to
    /// know.
    func testBricolageDoesNotFollowThePointSizeOnItsOwn() {
        XCTAssertTrue(BundledTypefaces.manualOpticalSizing.contains("Bricolage Grotesque"))
        let descriptor = CTFontDescriptorCreateWithAttributes(
            [kCTFontFamilyNameAttribute: "Bricolage Grotesque"] as CFDictionary
        )
        let small = CTFontCreateWithFontDescriptor(descriptor, 13.5, nil)
        let large = CTFontCreateWithFontDescriptor(descriptor, 44, nil)
        XCTAssertEqual(
            opticalSize(of: small), opticalSize(of: large),
            "Bricolage now tracks opsz unaided — manualOpticalSizing should drop it"
        )
    }

    func testBricolageTakesTheOpticalSizeWeGiveIt() throws {
        for size in [13.5, 15, 20, 25, 32, 44] {
            let font = try XCTUnwrap(BundledTypefaces.ctFont(family: "Bricolage Grotesque", size: size))
            XCTAssertEqual(
                try XCTUnwrap(opticalSize(of: font)), size, accuracy: 0.01,
                "Bricolage at \(size)pt did not take the optical size we set"
            )
        }
    }

    func testBricolageClampsToItsAxisBounds() throws {
        let range = try XCTUnwrap(BundledTypefaces.opticalSizeRange(for: "Bricolage Grotesque"))
        XCTAssertEqual(range.lowerBound, 12, accuracy: 0.01)
        XCTAssertEqual(range.upperBound, 96, accuracy: 0.01)
        XCTAssertEqual(BundledTypefaces.opticalSize(for: "Bricolage Grotesque", at: 11), 12)
        XCTAssertEqual(BundledTypefaces.opticalSize(for: "Bricolage Grotesque", at: 44), 44)
    }

    /// The axis changes outlines, not just metadata. Without this the two tests
    /// above would pass over a font whose `opsz` did nothing at all.
    func testTheOpticalSizeAxisChangesGlyphShapes() throws {
        func advance(atOpticalSize opsz: Double) -> Double {
            let descriptor = CTFontDescriptorCreateWithAttributes([
                kCTFontFamilyNameAttribute: "Bricolage Grotesque",
                kCTFontVariationAttribute: [BundledTypefaces.opszAxisTag: opsz],
            ] as CFDictionary)
            return advanceOfH(CTFontCreateWithFontDescriptor(descriptor, 100, nil))
        }
        let text = advance(atOpticalSize: 12)
        let display = advance(atOpticalSize: 96)
        XCTAssertGreaterThan(
            text - display, 1.0,
            "Bricolage's opsz axis moved no outlines: text \(text) vs display \(display) at 100pt"
        )
    }

    // MARK: - Weight

    /// Weight composes with the optical size rather than replacing it. Setting a
    /// variation and a trait on one descriptor is the arrangement `Theme` uses for
    /// every label in the app, so it is worth holding down.
    func testWeightComposesWithTheOpticalSize() throws {
        var weights: [Double] = []
        for trait in [0.0, 0.23, 0.3] {
            let font = try XCTUnwrap(
                BundledTypefaces.ctFont(family: "Bricolage Grotesque", size: 44, weightTrait: trait)
            )
            XCTAssertEqual(
                try XCTUnwrap(opticalSize(of: font)), 44, accuracy: 0.01,
                "asking for weight \(trait) discarded the optical size"
            )
            weights.append(weight(of: font))
        }
        XCTAssertEqual(weights, weights.sorted(), "weights did not increase: \(weights)")
        XCTAssertEqual(Set(weights).count, 3, "three weight requests gave \(Set(weights).count) distinct faces")
    }

    /// Space Mono has two weights and no axes at all. DESIGN.md asks the mono voice
    /// for 400 and 700 and nothing between, so a face that has only those is right —
    /// but it still has to answer the same call the variable families answer.
    func testSpaceMonoAnswersTheSameCallWithoutAnyAxes() throws {
        XCTAssertNil(BundledTypefaces.opticalSizeRange(for: "Space Mono"))
        let regular = try XCTUnwrap(BundledTypefaces.ctFont(family: "Space Mono", size: 11))
        let bold = try XCTUnwrap(BundledTypefaces.ctFont(family: "Space Mono", size: 11, weightTrait: 0.4))
        XCTAssertLessThan(weight(of: regular), weight(of: bold))
        XCTAssertNotEqual(
            CTFontCopyPostScriptName(regular) as String,
            CTFontCopyPostScriptName(bold) as String
        )
    }
}
