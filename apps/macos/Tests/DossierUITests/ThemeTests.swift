import CoreText
import SwiftUI
import XCTest
@testable import AppCore
@testable import DossierTypefaces
@testable import DossierUI

/// The token → SwiftUI mapping. `AppCore` proves the palette is right; this proves
/// the views are given what `AppCore` proved.
final class ThemeTests: XCTestCase {

    private let normal = Theme(
        scheme: .light,
        appearance: VibrancyPolicy.resolve(reduceTransparency: false, increaseContrast: false),
        motion: MotionPolicy.resolve(reduceMotion: false)
    )

    private let degraded = Theme(
        scheme: .light,
        appearance: VibrancyPolicy.resolve(reduceTransparency: true, increaseContrast: false),
        motion: MotionPolicy.resolve(reduceMotion: true)
    )

    // MARK: - The accessibility promotion happens in ONE place

    func testTheHairlineIsPromotedToRuleStrongUnderEitherSwitch() {
        // R6. The promotion lives on `Theme.rule`, so no call site has to remember
        // it — asserting it here is asserting it everywhere.
        XCTAssertEqual(normal.rule, Color(normal.palette.rule))
        XCTAssertEqual(degraded.rule, Color(degraded.palette.ruleStrong))
    }

    func testVibrancyIsOffWhenTheUserHasAskedForLessOfIt() {
        XCTAssertTrue(normal.sidebarIsVibrant)
        XCTAssertFalse(degraded.sidebarIsVibrant)
    }

    func testIncreaseContrastAloneAlsoDropsVibrancy() {
        let contrasty = Theme(
            scheme: .light,
            appearance: VibrancyPolicy.resolve(reduceTransparency: false, increaseContrast: true),
            motion: MotionPolicy.resolve(reduceMotion: false)
        )
        XCTAssertFalse(contrasty.sidebarIsVibrant)
        XCTAssertEqual(contrasty.rule, Color(contrasty.palette.ruleStrong))
    }

    func testReduceMotionReachesTheThemeSoTheDotCanStopBreathing() {
        XCTAssertEqual(normal.motion.pulse, .breathing)
        XCTAssertEqual(degraded.motion.pulse, .staticFilled)
    }

    // MARK: - Text on a wash takes the wash's own ink

    func testSemanticTextOnAWashIsTheMatchingInkAndNeverInkMuted() {
        // The contrast rule DESIGN.md calls out by name: `--ink-muted` fails AA on
        // all four washes. `Theme.ink(on:)` is what makes that unreachable.
        for wash in SemanticWash.allCases {
            let ink = normal.ink(on: wash)
            XCTAssertNotEqual(ink, normal.inkMuted, "\(wash.rawValue) must not resolve to --ink-muted")
            XCTAssertEqual(ink, Color(SemanticInk.on(wash, scheme: .light)))
        }
    }

    func testEveryWashInkClearsAAAgainstItsOwnWashInBothSchemes() {
        for scheme in [AppCore.ColorScheme.light, .dark] {
            let palette = Palette(scheme: scheme)
            for wash in SemanticWash.allCases {
                let ratio = SemanticInk.on(wash, scheme: scheme).contrastRatio(against: palette.wash(wash))
                XCTAssertGreaterThanOrEqual(
                    ratio, TokenColor.aaNormalText,
                    "\(wash.rawValue) ink on its wash in \(scheme.rawValue) measures \(ratio)"
                )
            }
        }
    }

    // MARK: - The proof button's white text is the one correct literal

    func testWhiteOnProofClearsAAInTheLightScheme() {
        // `ShellButton(.proof)` hard-codes `.white`, which is only defensible because
        // DESIGN.md measures it at 6.08:1. If `--proof` ever moves, this fails.
        let white = TokenColor(red: 1, green: 1, blue: 1)
        let ratio = white.contrastRatio(against: normal.palette.proof)
        XCTAssertGreaterThanOrEqual(ratio, TokenColor.aaNormalText)
        XCTAssertEqual(ratio, 6.08, accuracy: 0.01, "DESIGN.md's published figure")
    }

    // MARK: - Colour conversion

    func testATokenSurvivesTheTripIntoSwiftUI() {
        let token = TokenColor(hex: "#BE2323")!
        XCTAssertEqual(Color(token), Color(.sRGB, red: token.red, green: token.green, blue: token.blue, opacity: 1))
    }

    func testATranslucentTokenKeepsItsAlpha() {
        // The hairlines are stated as rgba over the ground, not as solids; flattening
        // one to opaque would make every rule too heavy.
        let hairline = normal.palette.rule
        XCTAssertLessThan(hairline.alpha, 1)
        XCTAssertEqual(Color(hairline), Color(.sRGB, red: hairline.red, green: hairline.green, blue: hairline.blue, opacity: hairline.alpha))
    }

    // MARK: - Type

    func testTheThreeRegistersResolveToThreeDistinctFamilies() {
        let families = TypeRegister.allCases.map { normal.fonts.family(for: $0) }
        XCTAssertEqual(Set(families).count, 3, "serif in chrome or grotesk in the reading column is the failure this prevents")
    }

    func testChromeSitsAtDesignMdsBodySize() {
        XCTAssertEqual(Typography.chromeBody, 13.5)
        XCTAssertEqual(Typography.monoLabelSize, 11)
    }

    func testTheBundledAvailabilityProbeAnswersForEveryFamilyInEveryStack() {
        // The probe must answer for the system families further down each stack, not
        // only for the three we bundle, because `FontResolver` walks the whole stack.
        let availability = BundledFontAvailability()
        for register in TypeRegister.allCases {
            for family in Typography.stack[register] ?? [] {
                _ = availability.isAvailable(family: family)
            }
        }
        let resolver = FontResolver(availability: availability)
        for register in TypeRegister.allCases {
            XCTAssertFalse(resolver.family(for: register).isEmpty)
        }
    }

    /// AC3 and AC4, on the surface that actually draws. `packages/typefaces` proves
    /// the files register; this proves the shell's own resolver reaches them, which
    /// is the difference between a bundled font and a used one.
    func testEveryRegisterResolvesToItsBrandFaceOnceTheBundledFacesAreRegistered() {
        let resolver = FontResolver(availability: BundledFontAvailability())
        for register in TypeRegister.allCases {
            XCTAssertTrue(
                resolver.isBrandFace(for: register),
                "\(register.rawValue) fell back to \(resolver.family(for: register)) — DESIGN.md §10 says bundle them"
            )
            XCTAssertEqual(resolver.family(for: register), Typography.brandFamily[register])
        }
    }

    /// The fallback still works when the brand faces are not there. Deleting the
    /// bundle is not something a test can do, so the stack is exercised through the
    /// injected `NoBrandFontsAvailable` — the reason `FontAvailability` is a
    /// protocol rather than a call to `NSFontManager`.
    func testWithNoBrandFacesEveryRegisterFallsBackToASystemFamily() {
        let resolver = FontResolver(availability: NoBrandFontsAvailable())
        for register in TypeRegister.allCases {
            XCTAssertFalse(resolver.isBrandFace(for: register))
            XCTAssertEqual(resolver.family(for: register), Typography.stack[register]?.last)
        }
    }

    /// AC5 at the call site. `Theme.font` is where DESIGN.md's scale meets the two
    /// families' different optical-sizing behaviour: Bricolage has to be told and
    /// Newsreader does not. Asserted through the resolved CoreText font rather than
    /// through SwiftUI's `Font`, which is opaque and compares only to itself.
    func testChromeTakesTheOpticalSizeMatchingTheTextSizeAcrossTheWholeScale() throws {
        for size in Typography.scale where size >= 12 {
            let font = try XCTUnwrap(
                BundledTypefaces.ctFont(family: "Bricolage Grotesque", size: size)
            )
            let variation = try XCTUnwrap(CTFontCopyVariation(font) as? [CFNumber: Any])
            var opticalSize: Double?
            for (key, value) in variation {
                var tag: UInt32 = 0
                CFNumberGetValue(key, .sInt32Type, &tag)
                if tag == BundledTypefaces.opszAxisTag { opticalSize = value as? Double }
            }
            XCTAssertEqual(
                try XCTUnwrap(opticalSize), size, accuracy: 0.01,
                "chrome at \(size)pt drew at the wrong optical size"
            )
        }
    }

    /// Every weight `DossierUI` asks for maps onto a distinct face, and the mapping
    /// is monotonic. A silent collapse of medium and semibold onto one weight is the
    /// kind of thing that reads as "the design just looks a bit flat".
    func testTheWeightsTheShellUsesAreDistinctAndOrdered() throws {
        let traits = [Font.Weight.regular, .medium, .semibold, .bold].map(Theme.weightTrait)
        XCTAssertEqual(traits, traits.sorted())
        XCTAssertEqual(Set(traits).count, 4)

        var resolved: [Double] = []
        for trait in traits {
            let font = try XCTUnwrap(
                BundledTypefaces.ctFont(family: "Bricolage Grotesque", size: 13.5, weightTrait: trait)
            )
            let weight = try XCTUnwrap(
                (CTFontCopyTraits(font) as? [CFString: Any])?[kCTFontWeightTrait] as? Double
            )
            resolved.append(weight)
        }
        XCTAssertEqual(resolved, resolved.sorted())
        XCTAssertEqual(Set(resolved).count, 4, "four weights collapsed to \(Set(resolved).count) faces")
    }

    // MARK: - Metrics the popover depends on

    func testThePopoverWidthIsTheMocksMeasuredValueInsideDesignMdsRange() {
        XCTAssertEqual(WindowMetrics.popoverWidth, 396)
        XCTAssertGreaterThanOrEqual(WindowMetrics.popoverWidth, WindowMetrics.popoverMinWidth)
        XCTAssertLessThanOrEqual(WindowMetrics.popoverWidth, WindowMetrics.popoverMaxWidth)
    }

    func testTheWindowsMinimumIsSmallerThanItsDefault() {
        XCTAssertLessThan(WindowMetrics.windowMinWidth, WindowMetrics.windowDefaultWidth)
        XCTAssertLessThan(WindowMetrics.windowMinHeight, WindowMetrics.windowDefaultHeight)
    }
}

/// The views compile, and the ones that can be constructed off-screen are.
///
/// `MenuBarExtra` with `.window` style is not directly unit-testable — what is
/// asserted here is that every view this feature ships can be built from the state
/// it claims to need, which is what catches an initialiser drifting away from the
/// model.
final class ViewConstructionTests: XCTestCase {

    private let settings = ShellSettings(store: InMemoryKeyValueStore())
    private let sync = CloudSyncSettings(store: InMemoryKeyValueStore())

    func testThePopoverBuildsFromAnEmptySnapshotWithoutOptionalUnwrapping() {
        // The common case on a fresh install, and the one most likely to crash.
        let model = PopoverModel.make(from: .init(snapshot: .empty, outcome: .absent), now: Date())
        _ = PopoverView(model: model, onStartResearch: {}, onOpenWindow: {})
    }

    func testThePopoverBuildsFromADegradedRead() {
        for outcome in [
            StatusLoadOutcome.malformed("x"),
            .unreadable("y"),
            .unsupportedVersion(9),
        ] {
            let model = PopoverModel.make(from: .init(snapshot: .empty, outcome: outcome), now: Date())
            XCTAssertNotNil(model.degradedNotice)
            _ = PopoverView(model: model, onStartResearch: {}, onOpenWindow: {})
        }
    }

    func testEveryMenuBarStateBuildsAnIcon() {
        for state in MenuBarState.allCases {
            _ = MenuBarIcon(state: state)
        }
    }

    func testEverySectionBuildsADetailView() {
        for section in SectionCatalog.all {
            _ = SectionDetail(section: section, settings: settings, sync: sync, onIntent: { _, _ in })
        }
    }

    func testEveryMeterStyleBuildsAMeter() {
        _ = BudgetMeter(style: .inkFill(0.69))
        _ = BudgetMeter(style: .hatched)
    }

    func testEveryChipToneBuilds() {
        for tone in [Chip.Tone.neutral, .ok, .warning, .error, .info] {
            _ = Chip("Keyed", tone: tone, dot: true)
        }
    }

    func testTheSettingsViewBuildsFromDefaults() {
        _ = SettingsView(settings: settings, sync: sync)
    }

    func testTheRootWindowBuildsForEverySelection() {
        for section in SectionCatalog.all {
            var selection = section
            let binding = Binding(get: { selection }, set: { selection = $0 })
            _ = RootWindow(selection: binding, settings: settings, sync: sync, onIntent: { _, _ in })
        }
    }
}

/// The menu bar mark, which has already been invisible once.
///
/// A `MenuBarExtra` whose label renders at zero width produces no icon, no error and
/// no log line — the app simply has no menu bar presence and nothing says so. These
/// assert the properties that failure had, so it cannot come back quietly.
final class MenuBarImageTests: XCTestCase {

    func testEveryStateProducesAnImageWithRealPixels() {
        for state in MenuBarState.allCases {
            let image = MenuBarIcon.image(for: state)
            XCTAssertGreaterThan(image.size.width, 0, "\(state.rawValue) width")
            XCTAssertGreaterThan(image.size.height, 0, "\(state.rawValue) height")
            XCTAssertFalse(
                image.representations.isEmpty,
                "\(state.rawValue) has no representations — an empty NSImage renders as nothing"
            )
        }
    }

    func testEveryStateIsATemplateSoItInvertsOnADarkMenuBar() {
        // R5. A coloured menu bar icon is the classic non-native tell, and a
        // non-template one stops inverting over a tinted wallpaper.
        for state in MenuBarState.allCases {
            XCTAssertTrue(MenuBarIcon.image(for: state).isTemplate, state.rawValue)
        }
    }

    func testTheStateReachesAScreenReaderThroughTheImage() {
        // The breath is the only thing carrying "running" visually, and motion
        // reaches nobody using VoiceOver — so the state must be in the name. It sits
        // on the NSImage because the SwiftUI modifier collapses the status item.
        for state in MenuBarState.allCases {
            let description = MenuBarIcon.image(for: state).accessibilityDescription
            XCTAssertEqual(description, MenuBarIcon.accessibilityDescription(for: state))
            XCTAssertTrue(description?.hasPrefix("Dossier") == true, state.rawValue)
        }
        XCTAssertEqual(Set(MenuBarState.allCases.map(MenuBarIcon.accessibilityDescription(for:))).count, 3,
                       "three states, three distinct names")
    }

    func testTheAttentionStateIsWiderBecauseItCarriesADotRatherThanATint() {
        let idle = MenuBarIcon.image(for: .idle).size.width
        let attention = MenuBarIcon.image(for: .attention).size.width
        XCTAssertGreaterThan(attention, idle, "the dot is a shape; a template image has no colour to give")
    }

    func testTheBreathNeverFadesTheMarkToInvisible() {
        // A status item that blinks out reads as a glitch, not as a heartbeat.
        let samples = stride(from: 0.0, through: Motion.breathPeriod, by: 0.05).map {
            MenuBarIcon.breathOpacity(at: Date(timeIntervalSinceReferenceDate: $0))
        }
        XCTAssertGreaterThanOrEqual(samples.min() ?? 0, 0.4)
        XCTAssertLessThanOrEqual(samples.max() ?? 2, 1.0)
        XCTAssertGreaterThan((samples.max() ?? 0) - (samples.min() ?? 0), 0.4, "it must visibly breathe")
    }
}
