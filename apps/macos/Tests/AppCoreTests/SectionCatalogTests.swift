import XCTest
@testable import AppCore

/// AC10 — every window section is reachable and carries the mock's own empty state.
final class SectionCatalogTests: XCTestCase {

    func testTheSevenSectionsAppearInTheMocksSidebarOrder() {
        XCTAssertEqual(
            SectionCatalog.all.map(\.title),
            ["Research", "Reports", "Fleet", "Keys & budgets", "Ledger", "Credits", "Settings"]
        )
    }

    func testTheDefaultSectionIsResearch() {
        XCTAssertEqual(SectionCatalog.default, .research)
    }

    func testEverySectionCarriesANonEmptySidebarLabelAndSymbol() {
        for section in SectionCatalog.all {
            XCTAssertFalse(section.title.isEmpty, "\(section.rawValue) has no title")
            XCTAssertFalse(section.symbol.isEmpty, "\(section.rawValue) has no symbol")
        }
    }

    func testEverySectionExceptSettingsCarriesEmptyStateCopy() {
        for section in SectionCatalog.all where section != .settings {
            guard let empty = section.emptyState else {
                return XCTFail("\(section.title) has no empty state; a section with none is not built, it is missing")
            }
            XCTAssertFalse(empty.label.isEmpty, "\(section.title) empty label")
            XCTAssertFalse(empty.body.isEmpty, "\(section.title) empty body")
        }
    }

    func testSettingsHasNoEmptyStateBecauseTheShellRendersItForReal() {
        XCTAssertNil(ShellSection.settings.emptyState)
        XCTAssertNil(ShellSection.settings.ownedBy)
    }

    func testTheReportsEmptyStateIsTheMocksOwnCopyVerbatim() {
        let empty = ShellSection.reports.emptyState
        XCTAssertEqual(empty?.label, "No reports yet")
        XCTAssertEqual(
            empty?.body,
            "Your first run lands here with a title and a one-line summary, and stays readable offline."
        )
        XCTAssertEqual(empty?.action, "Start research")
    }

    func testTheCreditsEmptyStateStatesTheGateRatherThanHidingIt() {
        // The mock's note: "The gate is stated, not hidden behind a disabled button
        // with no explanation."
        let empty = ShellSection.credits.emptyState
        XCTAssertEqual(empty?.label, "Not subscribed")
        XCTAssertTrue(empty!.body.contains("cloud subscription"))
        XCTAssertNil(empty?.action, "the shell cannot sell a subscription; DOS-auth-billing owns that")
    }

    func testOnlyTheTwoActionsTheShellCanHonourAreOffered() {
        // A button that does nothing is worse than no button. The shell can record
        // an intent, so "Start research" is real; everything else belongs to a
        // sibling and is therefore absent rather than disabled.
        let actions = SectionCatalog.all.compactMap { $0.emptyState?.action }
        XCTAssertEqual(Set(actions), ["Start research"])
    }

    func testEverySectionWithoutContentNamesTheFeatureThatOwnsIt() {
        // Settings always rendered for real. Reports does since
        // `DOS-macos-reports`: it draws its own list, reader and four states, so
        // the "this section is the shell" line under it would be false. It keeps
        // its `emptyState` because that IS its empty state now, rather than a
        // placeholder standing in for a screen somebody else owes.
        let renderedForReal: Set<ShellSection> = [.settings, .reports]
        for section in SectionCatalog.all where !renderedForReal.contains(section) {
            XCTAssertNotNil(section.ownedBy, "\(section.title) does not say who fills it in")
        }
        for section in renderedForReal {
            XCTAssertNil(section.ownedBy, "\(section.title) renders for real and owes nobody")
        }
    }

    func testSectionsAreIdentifiableByStableRawValues() {
        // The selection persists across launches, so the raw values are a contract.
        XCTAssertEqual(
            SectionCatalog.all.map(\.id),
            ["research", "reports", "fleet", "keys", "ledger", "credits", "settings"]
        )
    }
}

/// The three Settings rows this feature owns.
final class ShellSettingsTests: XCTestCase {

    func testKeepRunningDefaultsToOn() {
        let settings = ShellSettings(store: InMemoryKeyValueStore())
        XCTAssertTrue(settings.keepRunningWhenWindowClosed,
                      "the app must be running to accept a job dispatched from a paired phone")
        XCTAssertFalse(TerminationPolicy.shouldTerminate(afterLastWindowClosed: settings.keepRunningWhenWindowClosed))
    }

    func testAppearanceDefaultsToSystem() {
        XCTAssertEqual(ShellSettings(store: InMemoryKeyValueStore()).appearance, .system)
    }

    func testTheEndpointDefaultsToTheMocksValue() {
        XCTAssertEqual(
            ShellSettings(store: InMemoryKeyValueStore()).endpointURL,
            "https://app.dossier.fledgeling.app"
        )
    }

    func testEverySettingRoundTripsThroughTheStore() {
        let store = InMemoryKeyValueStore()
        let settings = ShellSettings(store: store)

        settings.keepRunningWhenWindowClosed = false
        settings.appearance = .dark
        settings.endpointURL = "http://localhost:3111"

        let reloaded = ShellSettings(store: store)
        XCTAssertFalse(reloaded.keepRunningWhenWindowClosed)
        XCTAssertEqual(reloaded.appearance, .dark)
        XCTAssertEqual(reloaded.endpointURL, "http://localhost:3111")
    }

    func testAnUnrecognisedStoredAppearanceFallsBackToSystem() {
        let store = InMemoryKeyValueStore(strings: [ShellSettings.Key.appearance: "sepia"])
        XCTAssertEqual(ShellSettings(store: store).appearance, .system)
    }

    func testKeepRunningFalseIsHonouredRatherThanReadAsUnset() {
        // The classic UserDefaults bug: `bool(forKey:)` returns false for an absent
        // key, so an explicit false is indistinguishable from never having chosen.
        // The store returns an optional to make the two distinct.
        let store = InMemoryKeyValueStore(bools: [ShellSettings.Key.keepRunning: false])
        XCTAssertFalse(ShellSettings(store: store).keepRunningWhenWindowClosed)
    }

    func testAppearanceResolvesAgainstTheSystemOnlyWhenAskedTo() {
        XCTAssertEqual(AppearancePreference.system.resolve(systemScheme: .dark), .dark)
        XCTAssertEqual(AppearancePreference.system.resolve(systemScheme: .light), .light)
        XCTAssertEqual(AppearancePreference.light.resolve(systemScheme: .dark), .light)
        XCTAssertEqual(AppearancePreference.dark.resolve(systemScheme: .light), .dark)
    }

    func testTheAppearanceOptionsAreTheMocksThreeInOrder() {
        XCTAssertEqual(AppearancePreference.allCases.map(\.title), ["System", "Light", "Dark"])
    }

    func testAWellFormedEndpointIsRecognisedAndAHalfTypedOneIsNot() {
        let settings = ShellSettings(store: InMemoryKeyValueStore())
        XCTAssertTrue(settings.endpointIsWellFormed)

        // A single-label host is legal and common in development, so `localhost` and
        // a bare hostname both pass; what must not pass is a value with no host at
        // all or a scheme the app would never dial.
        for good in ["http://localhost:3111", "https://dossier.internal", "https://ap"] {
            settings.endpointURL = good
            XCTAssertTrue(settings.endpointIsWellFormed, "\(good) should read as well formed")
        }

        for bad in ["", "https://", "https:/", "app.dossier.fledgeling.app", "ftp://x.example", "   "] {
            settings.endpointURL = bad
            XCTAssertFalse(settings.endpointIsWellFormed, "\(bad) should not read as well formed")
        }
    }

    func testAHalfTypedEndpointIsStillPersistedRatherThanDiscarded() {
        let store = InMemoryKeyValueStore()
        let settings = ShellSettings(store: store)
        settings.endpointURL = "https:/"
        XCTAssertEqual(ShellSettings(store: store).endpointURL, "https:/",
                       "a person is mid-keystroke; discarding it loses their typing")
        XCTAssertFalse(settings.endpointIsWellFormed)
    }
}

/// AC14 — the brand fonts are not in the repo yet, and the fallback is named.
final class FontResolverTests: XCTestCase {

    func testWithTheBrandFacesPresentEachRegisterGetsItsOwnFamily() {
        let resolver = FontResolver(availability: AllFontsAvailable())
        XCTAssertEqual(resolver.family(for: .chrome), "Bricolage Grotesque")
        XCTAssertEqual(resolver.family(for: .numeric), "Space Mono")
        XCTAssertEqual(resolver.family(for: .reading), "Newsreader")
        for register in TypeRegister.allCases {
            XCTAssertTrue(resolver.isBrandFace(for: register))
        }
    }

    func testWithNoBrandFacesEachRegisterFallsBackToTheStackDesignMdNames() {
        let resolver = FontResolver(availability: NoBrandFontsAvailable())
        XCTAssertEqual(resolver.family(for: .chrome), "Helvetica Neue")
        XCTAssertEqual(resolver.family(for: .numeric), "Menlo")
        XCTAssertEqual(resolver.family(for: .reading), "Georgia")
        for register in TypeRegister.allCases {
            XCTAssertFalse(resolver.isBrandFace(for: register),
                           "the app does not yet look fully like itself, and says so honestly")
        }
    }

    func testTheFirstAvailableFamilyInTheStackWins() {
        struct OnlySecondChoice: FontAvailability {
            func isAvailable(family: String) -> Bool {
                ["Albert Sans", "SF Mono", "New York"].contains(family)
            }
        }
        let resolver = FontResolver(availability: OnlySecondChoice())
        XCTAssertEqual(resolver.family(for: .chrome), "Albert Sans")
        XCTAssertEqual(resolver.family(for: .numeric), "SF Mono")
        XCTAssertEqual(resolver.family(for: .reading), "New York")
    }

    func testTheThreeRegistersNeverShareAFamily() {
        // DESIGN.md §3: no serif in chrome, no grotesk in the reading column. If the
        // stacks ever collapse onto one family the separation is gone.
        let families = TypeRegister.allCases.map { FontResolver().family(for: $0) }
        XCTAssertEqual(Set(families).count, 3)
    }

    func testTheScaleIsDesignMdsEightSteps() {
        XCTAssertEqual(Typography.scale, [12, 13.5, 15, 17, 20, 25, 32, 44])
    }
}

/// The two registers the mock uses for an empty state's first line.
final class EmptyStateRegisterTests: XCTestCase {

    func testTheFirstRunScreenHeadsWithAHeadingNotAMonoLabel() {
        // The mock sets it as a 25px <h3>. Rendered through `Lab` it becomes
        // "RESEARCH YOUR AI CAN BE HELD TO" — a sentence shouted in tracked mono at
        // the one person most likely to be new here. Caught on a real render.
        XCTAssertEqual(ShellSection.research.emptyState?.register, .heading)
    }

    func testEveryEmptyListCardHeadsWithALab() {
        for section in SectionCatalog.all where section != .settings && section != .research {
            XCTAssertEqual(section.emptyState?.register, .label, "\(section.title)")
        }
    }

    func testAHeadingIsSentenceCaseRatherThanShouted() {
        let heading = ShellSection.research.emptyState!.label
        XCTAssertNotEqual(heading, heading.uppercased())
    }
}
