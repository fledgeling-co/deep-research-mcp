import XCTest
@testable import DossierKit

/// The reductions, and what each surface drops.
///
/// Strings are asserted against `design/mocks/html/dossier-widgets-mock.html`,
/// which is authoritative on behaviour. Where a test looks pedantic about a
/// separator or a word, the mock writes it that way.
final class WidgetEntriesTests: XCTestCase {

    private let epoch = Date(timeIntervalSince1970: 1_770_000_000)
    private func millis(_ d: Date) -> Int { Int(d.timeIntervalSince1970 * 1000) }

    private func liveSnapshot(
        writtenAgo: TimeInterval = 2,
        startedAgo: TimeInterval = 724
    ) -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAtMillis: millis(epoch.addingTimeInterval(-writtenAgo)),
            machineName: "Studio Mac",
            runs: [
                WidgetSnapshot.Run(
                    id: "r1", title: "Vector DB memory claims, vendor by vendor",
                    runner: "panel of 5",
                    startedAtMillis: millis(epoch.addingTimeInterval(-startedAgo)),
                    state: .running, costLowUsd: 3, costHighUsd: 7,
                    running: 2, done: 2, retrying: 1
                )
            ],
            budgets: [
                .init(id: "b1", provider: "Gemini", spentCents: 4120, limitCents: 6000,
                      period: "Aug", periodLong: "August"),
                .init(id: "b2", provider: "Perplexity", spentCents: 1740, limitCents: 2000,
                      period: "Aug", periodLong: "August"),
                .init(id: "b3", provider: "OpenAI", spentCents: 2500, limitCents: 2500,
                      period: "Aug", periodLong: "August"),
            ],
            latestReport: .init(
                id: "rep1", title: "Australian AI procurement rules for SMEs",
                summary: "The 2026 guidance binds agencies, not suppliers, and the burden lands at tender stage.",
                independentDomains: 31, landedAtMillis: millis(epoch.addingTimeInterval(-2460))
            ),
            fleet: .init(total: 3, reachable: 2),
            spendThisMonth: .init(spentCents: 5860)
        )
    }

    private func idleSnapshot() -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAtMillis: millis(epoch.addingTimeInterval(-2)),
            machineName: "Studio Mac",
            runs: [
                WidgetSnapshot.Run(
                    id: "r0", title: "AI procurement rules for SMEs", runner: "panel of 5",
                    startedAtMillis: millis(epoch.addingTimeInterval(-3000)),
                    finishedAtMillis: millis(epoch.addingTimeInterval(-2460)),
                    state: .done, running: 0, done: 5, retrying: 0
                )
            ],
            fleet: .init(total: 3, reachable: 2)
        )
    }

    // MARK: - The mocks' own strings

    func testSmallCarriesTheClockTheTitleAndTheBandExactlyAsDrawn() {
        let entry = WidgetEntries.paper(liveSnapshot(), family: .small, at: epoch)
        XCTAssertEqual(entry.eyebrow, "Running")
        XCTAssertEqual(entry.dot, .live)
        XCTAssertEqual(entry.run?.progress.clock, "12:04")
        XCTAssertEqual(entry.run?.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertEqual(entry.footerLeading, "on Studio Mac · ~$3–7")
        XCTAssertEqual(entry.link, .run(id: "r1"))
    }

    func testMediumIsBudgetsTightestFirstAndTheBreachIsHatched() {
        let entry = WidgetEntries.paper(liveSnapshot(), family: .medium, at: epoch)
        XCTAssertEqual(entry.eyebrow, "Budgets · August")
        XCTAssertNil(entry.run, "the medium family answers how much is left, not what is running")
        XCTAssertEqual(entry.budgets.map(\.providerLabel),
                       ["OpenAI", "Perplexity", "Google Gemini"],
                       "tightest first")
        XCTAssertEqual(entry.budgets.map(\.pair),
                       ["$25 / $25", "$17.40 / $20", "$41.20 / $60"])
        XCTAssertEqual(entry.budgets[0].position.meter, .hatched)
        XCTAssertEqual(entry.budgets[1].position.tone, .warning)
        XCTAssertEqual(entry.budgets[2].position.tone, .normal)
    }

    /// A breached budget is never a filled red bar, on any surface. The type has
    /// no case that could be one; this asserts the reduction cannot produce one
    /// either.
    func testNoBudgetRowOnAnySurfaceCanBeAFilledRedBar() {
        for family in PaperFamily.allCases {
            let entry = WidgetEntries.paper(liveSnapshot(), family: family, at: epoch)
            for row in entry.budgets where row.position.tone == .breached {
                XCTAssertEqual(row.position.meter, .hatched, "\(family) drew a breach as a fill")
            }
        }
    }

    func testLargeCarriesTheReportSummaryBecauseThatIsWhatEarnsTheSlot() {
        let entry = WidgetEntries.paper(liveSnapshot(), family: .large, at: epoch)
        XCTAssertEqual(entry.report?.title, "Australian AI procurement rules for SMEs")
        XCTAssertEqual(entry.report?.summary.isEmpty, false)
        XCTAssertEqual(entry.footerLeading, "31 domains")
        XCTAssertEqual(entry.footerTrailing, "$58.60 spent · Aug")
    }

    func testTheMacWidgetSharesTheReductionAndDropsTheReport() {
        let entry = WidgetEntries.paper(liveSnapshot(), family: .macNotificationCentre, at: epoch)
        XCTAssertEqual(entry.run?.progress.clock, "12:04")
        XCTAssertEqual(entry.budgets.count, 2, "the two tightest")
        XCTAssertNil(entry.report)
    }

    // MARK: - Empty states

    func testNoFamilyEverRendersABlankTile() {
        for snapshot in [idleSnapshot(), WidgetSnapshot.never] {
            for family in PaperFamily.allCases {
                let entry = WidgetEntries.paper(snapshot, family: family, at: epoch)
                XCTAssertFalse(entry.isBlank, "\(family) went blank")
            }
        }
    }

    func testTheEmptySmallSaysWhatIsTrueAndWhatIsAvailable() {
        let entry = WidgetEntries.paper(idleSnapshot(), family: .small, at: epoch)
        XCTAssertEqual(entry.restingLines, ["Nothing running", "Last landed 41m ago"])
        XCTAssertEqual(entry.footerLeading, "3 Macs · 2 ready")
        XCTAssertEqual(entry.link, .newRun)
    }

    // MARK: - Accessory, where there is no colour

    /// The type carries no colour field. This asserts it structurally rather
    /// than by reading the views, because the views are what would break the
    /// rule and the type is what makes breaking it impossible.
    func testAnAccessoryEntryHasNowhereToPutAColour() {
        let entry = WidgetEntries.accessory(liveSnapshot(), family: .rectangular, at: epoch)
        let names = Mirror(reflecting: entry).children.compactMap(\.label).sorted()
        XCTAssertEqual(names, ["caption", "date", "detail", "glyph", "headline", "link"])
        for name in names {
            XCTAssertFalse(
                name.lowercased().contains("color") || name.lowercased().contains("colour")
                    || name.lowercased().contains("tone") || name.lowercased().contains("tint"),
                "\(name) is a colour field on a monochrome surface"
            )
        }
    }

    func testAccessoryStatesDifferByGlyphAndNumberRatherThanByHue() {
        let running = WidgetEntries.accessory(liveSnapshot(), family: .circular, at: epoch)
        XCTAssertEqual(running.glyph, .running)
        XCTAssertEqual(running.headline, "12:04")
        XCTAssertEqual(running.caption, "RUN")

        let idle = WidgetEntries.accessory(idleSnapshot(), family: .circular, at: epoch)
        XCTAssertEqual(idle.glyph, .idle)

        var breached = idleSnapshot()
        breached = WidgetSnapshot(
            updatedAtMillis: breached.updatedAtMillis, machineName: breached.machineName,
            runs: breached.runs,
            budgets: [.init(id: "b3", provider: "OpenAI", spentCents: 2500,
                            limitCents: 2500, period: "Aug", periodLong: "August")],
            fleet: breached.fleet
        )
        let over = WidgetEntries.accessory(breached, family: .circular, at: epoch)
        XCTAssertEqual(over.glyph, .breached)
        XCTAssertNotEqual(over.glyph, running.glyph)
        XCTAssertNotEqual(over.glyph, idle.glyph)

        // Three states, three glyphs — legible with every colour removed.
        XCTAssertEqual(Set([running.glyph, idle.glyph, over.glyph]).count, 3)
    }

    func testTheInlineFamilyIsTheMocksOneString() {
        let entry = WidgetEntries.accessory(liveSnapshot(), family: .inline, at: epoch)
        XCTAssertEqual(entry.inlineText, "◈ 2 running · 12:04")
    }

    func testTheRectangularAccessoryCountsMembersNotProgress() {
        let entry = WidgetEntries.accessory(liveSnapshot(), family: .rectangular, at: epoch)
        XCTAssertEqual(entry.caption, "DOSSIER · RUNNING")
        XCTAssertEqual(entry.detail, "12:04 · 2 of 5 done")
        XCTAssertFalse(entry.detail?.contains("%") ?? false)
    }

    // MARK: - Live Activity presentations

    func testCompactDropsTheTitleRatherThanTruncatingIt() {
        let compact = WidgetEntries.activity(liveSnapshot(), presentation: .islandCompact, at: epoch)
        XCTAssertNil(compact?.title, "the mock: it drops the title rather than truncating it to nothing")
        XCTAssertEqual(compact?.clock, "12:04")
        XCTAssertEqual(compact?.dot, .live)
    }

    func testMinimalIsTheDotAlone() {
        let minimal = WidgetEntries.activity(liveSnapshot(), presentation: .islandMinimal, at: epoch)
        XCTAssertEqual(minimal?.dot, .live)
        XCTAssertNil(minimal?.title)
        XCTAssertNil(minimal?.clock)
        XCTAssertNil(minimal?.members)
    }

    func testTheLockScreenCarriesEverythingAndTheExpandedIslandDropsTheBand() {
        let lock = WidgetEntries.activity(liveSnapshot(), presentation: .lockScreen, at: epoch)
        XCTAssertEqual(lock?.eyebrow, "Dossier · running on Studio Mac")
        XCTAssertEqual(lock?.members, "2 running · 2 done · 1 retrying")
        XCTAssertEqual(lock?.costBand, "~$3–7 estimated · panel of 5")

        let expanded = WidgetEntries.activity(liveSnapshot(), presentation: .islandExpanded, at: epoch)
        XCTAssertEqual(expanded?.members, "2 running · 1 retrying")
        XCTAssertNil(expanded?.costBand)
    }

    func testStandByShowsTheSameContentAsTheLockScreen() {
        let lock = WidgetEntries.activity(liveSnapshot(), presentation: .lockScreen, at: epoch)
        let standBy = WidgetEntries.activity(liveSnapshot(), presentation: .standBy, at: epoch)
        XCTAssertEqual(lock?.title, standBy?.title)
        XCTAssertEqual(lock?.clock, standBy?.clock)
        XCTAssertEqual(lock?.costBand, standBy?.costBand)
    }

    /// The cost rule, on every surface at once.
    func testNoPresentationEverQuotesACost() {
        for presentation in ActivityPresentation.allCases {
            guard let entry = WidgetEntries.activity(
                liveSnapshot(), presentation: presentation, at: epoch
            ) else { continue }
            if let cost = entry.costBand {
                XCTAssertTrue(cost.contains("~"), "\(presentation) hardened a band into a quote: \(cost)")
                XCTAssertTrue(cost.contains("–"), "\(presentation) lost the band's range: \(cost)")
            }
        }
    }

    /// No surface anywhere renders a percentage.
    func testNoSurfaceRendersAPercentage() {
        let snapshot = liveSnapshot()
        var strings: [String] = []
        for family in PaperFamily.allCases {
            let entry = WidgetEntries.paper(snapshot, family: family, at: epoch)
            strings += [entry.eyebrow, entry.footerLeading, entry.footerTrailing].compactMap { $0 }
            strings += entry.restingLines
            strings += entry.budgets.map(\.pair)
            if let run = entry.run {
                strings += [run.progress.clock, run.progress.memberLine, run.machineAndCost]
            }
        }
        for family in AccessoryFamily.allCases {
            let entry = WidgetEntries.accessory(snapshot, family: family, at: epoch)
            strings += [entry.headline, entry.caption, entry.detail].compactMap { $0 }
        }
        for presentation in ActivityPresentation.allCases {
            guard let entry = WidgetEntries.activity(snapshot, presentation: presentation, at: epoch)
            else { continue }
            strings += [entry.eyebrow, entry.title, entry.members, entry.clock,
                        entry.costBand, entry.terminalNote].compactMap { $0 }
        }
        for text in strings {
            XCTAssertFalse(text.contains("%"), "a surface rendered a percentage: \(text)")
        }
    }

    // MARK: - Stopped runs

    func testAStoppedRunFreezesItsClockRatherThanCountingOn() {
        // Finished two minutes ago, so it is still the subject.
        let snapshot = WidgetSnapshot(
            updatedAtMillis: millis(epoch.addingTimeInterval(-2)),
            machineName: "Studio Mac",
            runs: [WidgetSnapshot.Run(
                id: "r0", title: "AI procurement rules for SMEs", runner: "panel of 5",
                startedAtMillis: millis(epoch.addingTimeInterval(-660)),
                finishedAtMillis: millis(epoch.addingTimeInterval(-120)),
                state: .done, running: 0, done: 5, retrying: 0
            )],
            fleet: .init(total: 3, reachable: 2)
        )
        let now = WidgetEntries.runBlock(snapshot, at: epoch)
        XCTAssertEqual(now?.progress.clock, "9:00")
        XCTAssertEqual(now?.dot, .ok)
        XCTAssertEqual(now?.terminalNote, "Report ready")

        // Ten minutes later the clock has NOT moved. A stopped run whose clock
        // keeps ticking is the same lie as a stuck Activity, in a smaller font.
        let later = WidgetEntries.runBlock(snapshot, at: epoch.addingTimeInterval(600))
        XCTAssertEqual(later?.progress.clock, "9:00")
    }

    /// A settled run stops being the subject once it is old news, and the
    /// surface falls back to what is true now.
    func testASettledRunStopsBeingTheSubjectAfterTheLinger() {
        let snapshot = idleSnapshot()   // finished 41 minutes ago
        XCTAssertNil(WidgetEntries.runBlock(snapshot, at: epoch))
        let entry = WidgetEntries.paper(snapshot, family: .large, at: epoch)
        XCTAssertNil(entry.run)
        XCTAssertEqual(entry.restingLines, ["Nothing running", "Last landed 41m ago"])
    }

    func testAStalledRunReadsAsStoppedWithNoOneUpdatingAnything() {
        let snapshot = liveSnapshot()
        // Computed at a date past the stall deadline, from a snapshot written
        // while the run was healthy. Nobody sent an update; the entry stops
        // itself.
        let late = epoch.addingTimeInterval(ActivityLifecycle.stallDeadline + 60)
        let entry = WidgetEntries.paper(snapshot, family: .small, at: late)
        XCTAssertEqual(entry.eyebrow, "Stopped")
        XCTAssertNotEqual(entry.dot, .live)
        XCTAssertTrue(entry.run?.terminalNote?.hasPrefix("Stalled after") ?? false,
                      "expected a stalled note, got \(String(describing: entry.run?.terminalNote))")
    }
}

final class WidgetTimelineTests: XCTestCase {

    private let epoch = Date(timeIntervalSince1970: 1_770_000_000)
    private func millis(_ d: Date) -> Int { Int(d.timeIntervalSince1970 * 1000) }

    private func live() -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAtMillis: millis(epoch.addingTimeInterval(-2)),
            machineName: "Studio Mac",
            runs: [WidgetSnapshot.Run(
                id: "r1", title: "Vector DB memory claims", runner: "panel of 5",
                startedAtMillis: millis(epoch.addingTimeInterval(-724)),
                state: .running, costLowUsd: 3, costHighUsd: 7,
                running: 2, done: 2, retrying: 1
            )]
        )
    }

    func testALiveRunIsPreComputedByTheMinuteToTheHorizon() {
        let plan = WidgetTimeline.plan(for: live(), now: epoch)
        XCTAssertEqual(plan.dates.count, 31, "30 minutes at one-minute steps, inclusive")
        XCTAssertEqual(plan.dates.first, epoch)
        XCTAssertEqual(plan.reload, epoch.addingTimeInterval(WidgetTimeline.liveHorizon))
    }

    func testAnIdleSurfaceCostsOneEntryAndALazyReload() {
        let idle = WidgetSnapshot(updatedAtMillis: millis(epoch), machineName: "Studio Mac")
        let plan = WidgetTimeline.plan(for: idle, now: epoch)
        XCTAssertEqual(plan.dates, [epoch])
        XCTAssertEqual(plan.reload, epoch.addingTimeInterval(WidgetTimeline.idleReload))
    }

    /// The budget check that matters, expressed as the number actually spent
    /// rather than as a constant that says nothing on its own.
    func testReloadsStayWellInsideTheSystemBudget() {
        XCTAssertEqual(WidgetTimeline.reloadsPerDayWhileLive, 48)
        XCTAssertLessThanOrEqual(
            WidgetTimeline.reloadsPerDayWhileLive, 72,
            "WidgetKit allows roughly 40-70 reloads a day for all of an app's widgets together"
        )
    }

    /// The property the whole design rests on: entries far in the future are
    /// correct without a reload, and they *say* how old their data is.
    func testALaterEntryKnowsItsDataIsOlderAndSaysSo() {
        let (entries, _) = WidgetTimeline.paperEntries(for: live(), family: .small, now: epoch)
        XCTAssertEqual(entries[0].staleness, .fresh)
        XCTAssertEqual(entries[0].run?.progress.clock, "12:04")
        XCTAssertEqual(entries[5].run?.progress.clock, "17:04", "the clock is right five minutes out")

        guard case let .stale(age) = entries[10].staleness else {
            return XCTFail("an entry ten minutes out must state that its data is old")
        }
        XCTAssertEqual(age, 602, accuracy: 1)
        XCTAssertEqual(entries[10].staleness.note, "data 10m old")
    }

    /// A dead writer cannot leave a widget claiming a live run, because the
    /// entries that do the claiming stop being produced at the deadline — from
    /// a plan computed while the writer was still alive.
    func testAPreComputedTimelineStopsItselfWhenTheWriterDies() {
        let (entries, _) = WidgetTimeline.paperEntries(for: live(), family: .small, now: epoch)
        let deadlineIndex = Int(ActivityLifecycle.stallDeadline / WidgetTimeline.liveStep)
        for (index, entry) in entries.enumerated() where index > deadlineIndex {
            XCTAssertNotEqual(
                entry.dot, .live,
                "entry \(index) (\(index) minutes out) still claimed the run was live"
            )
            XCTAssertFalse(entry.isBlank, "entry \(index) went blank instead of saying what is true")
        }
        // Just past the deadline it names the stop; much later the run is old
        // news and the tile falls back to its resting state.
        XCTAssertEqual(entries[deadlineIndex + 2].eyebrow, "Stopped")
        XCTAssertEqual(entries[0].dot, .live, "and the early entries are still live")
    }

    func testAccessoryEntriesFollowTheSamePlan() {
        let (entries, reload) = WidgetTimeline.accessoryEntries(
            for: live(), family: .inline, now: epoch
        )
        XCTAssertEqual(entries.count, 31)
        XCTAssertEqual(reload, epoch.addingTimeInterval(WidgetTimeline.liveHorizon))
        XCTAssertEqual(entries[0].glyph, .running)
    }
}

final class DeepLinkTests: XCTestCase {

    func testEverySurfaceRoundTrips() {
        let links: [DeepLink] = [
            .run(id: "r1"), .budget(provider: "gemini"), .report(id: "rep1"),
            .fleet, .newRun,
        ]
        for link in links {
            XCTAssertEqual(DeepLink.parse(link.url), link, "\(link.url) did not round-trip")
        }
    }

    func testTheUrlsAreTheOnesTheAppRoutesOn() {
        XCTAssertEqual(DeepLink.run(id: "r1").url.absoluteString, "dossier://run/r1")
        XCTAssertEqual(DeepLink.budget(provider: "gemini").url.absoluteString, "dossier://budget/gemini")
        XCTAssertEqual(DeepLink.report(id: "rep1").url.absoluteString, "dossier://report/rep1")
        XCTAssertEqual(DeepLink.fleet.url.absoluteString, "dossier://fleet")
        XCTAssertEqual(DeepLink.newRun.url.absoluteString, "dossier://new")
    }

    /// A URL handed to the app by the system is untrusted input: anything on the
    /// device can send one. An unrecognised shape is nil, never a guess.
    func testAnUnrecognisedUrlIsRefusedRatherThanGuessed() {
        let rejected = [
            "https://dossier.fledgeling.app/run/r1",
            "dossier://",
            "dossier://run",
            "dossier://run/",
            "dossier://budget/",
            "dossier://elsewhere/r1",
            "dossierx://run/r1",
        ]
        for raw in rejected {
            guard let url = URL(string: raw) else { continue }
            XCTAssertNil(DeepLink.parse(url), "\(raw) should not have parsed")
        }
    }

    func testEveryEntryTypeCarriesALink() {
        let epoch = Date(timeIntervalSince1970: 1_770_000_000)
        let snapshot = WidgetSnapshot(
            updatedAtMillis: Int(epoch.timeIntervalSince1970 * 1000),
            machineName: "Studio Mac",
            runs: [WidgetSnapshot.Run(
                id: "r1", title: "t", runner: "panel of 5",
                startedAtMillis: Int(epoch.addingTimeInterval(-60).timeIntervalSince1970 * 1000),
                state: .running, running: 1
            )],
            budgets: [.init(id: "b", provider: "Gemini", spentCents: 100, limitCents: 1000,
                            period: "Aug", periodLong: "August")]
        )
        for family in PaperFamily.allCases {
            let entry = WidgetEntries.paper(snapshot, family: family, at: epoch)
            XCTAssertNotNil(DeepLink.parse(entry.link.url), "\(family) emitted an unroutable link")
        }
        for family in AccessoryFamily.allCases {
            let entry = WidgetEntries.accessory(snapshot, family: family, at: epoch)
            XCTAssertNotNil(DeepLink.parse(entry.link.url), "\(family) emitted an unroutable link")
        }
        for presentation in ActivityPresentation.allCases {
            let entry = WidgetEntries.activity(snapshot, presentation: presentation, at: epoch)
            XCTAssertNotNil(entry.map { DeepLink.parse($0.link.url) } ?? nil)
        }
    }
}
