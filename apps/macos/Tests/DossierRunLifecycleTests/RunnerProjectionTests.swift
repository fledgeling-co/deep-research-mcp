import XCTest
import AppCore
import DossierRunners
@testable import DossierRunLifecycle

/// The picker's rows are what the host measured, not what a view assumed.
///
/// Every assertion here compares the projected option against the **status's own**
/// computed strings rather than against a literal. A test that restates
/// `"Not signed in"` passes while the two copies drift apart, which is the whole
/// hazard a read model introduces and the whole reason this projection restates
/// nothing.
final class RunnerProjectionTests: XCTestCase {

    private func status(
        _ state: RunnerState,
        of descriptor: RunnerDescriptor = RunnerCatalogue.claudeOpus,
        path: String? = "/usr/local/bin/claude",
        version: String? = "claude code 2.1.226"
    ) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: state,
            resolvedPath: path.map { URL(fileURLWithPath: $0) },
            version: version,
            identifiedBy: state == .ready ? .versionString : nil
        )
    }

    private var everyState: [RunnerState] {
        [
            .ready,
            .presentUnauthed,
            .absent,
            .ambiguous(.versionProbeTimedOut(milliseconds: 2000)),
            .ambiguous(.versionProbeFailed("exit 2")),
            .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980")),
        ]
    }

    // MARK: - Nothing is restated

    func testTheChipAndSelectabilityAreTheStatussOwn() {
        for state in everyState {
            let source = status(state)
            let option = RunnerProjection.option(for: source)
            XCTAssertEqual(option.chipTitle, source.chipTitle, "\(state)")
            XCTAssertEqual(option.selectable, source.isSelectable, "\(state)")
            XCTAssertEqual(option.label, source.descriptor.label)
            XCTAssertEqual(option.modelLine, source.descriptor.modelLine)
            XCTAssertEqual(option.id, source.id.rawValue)
        }
    }

    func testAnUnusableRowsReasonIsTheStatussOwnDetail() {
        for state in everyState where state != .ready {
            let source = status(state)
            XCTAssertEqual(RunnerProjection.option(for: source).detail, source.detail, "\(state)")
        }
    }

    // MARK: - The reason is the actionable part

    /// DESIGN.md §7. A dimmed row that explains nothing is the failure that rule
    /// exists to prevent, so this asserts the property rather than the sentence.
    func testEveryUnselectableRowStatesAReason() {
        for state in everyState where state != .ready {
            let option = RunnerProjection.option(for: status(state))
            XCTAssertFalse(option.selectable, "\(state)")
            XCTAssertFalse(option.detail.isEmpty, "\(state) draws a disabled row with no reason")
        }
    }

    /// The row that CAN be used carries no reason, because there is nothing to
    /// act on — the mock only prints the mono line under a row it has refused.
    func testASelectableRowCarriesNoReason() {
        XCTAssertEqual(RunnerProjection.option(for: status(.ready)).detail, "")
    }

    // MARK: - Tone

    func testAmbiguousIsAWarningAndAbsenceIsNeutral() {
        XCTAssertEqual(RunnerProjection.option(for: status(.ready)).tone, .ok)
        XCTAssertEqual(RunnerProjection.option(for: status(.presentUnauthed)).tone, .neutral)
        XCTAssertEqual(RunnerProjection.option(for: status(.absent)).tone, .neutral)
        // Something IS there, and that is exactly why it is refused.
        XCTAssertEqual(
            RunnerProjection.option(for: status(.ambiguous(.versionProbeFailed("x")))).tone,
            .warning
        )
    }

    // MARK: - Nothing is filtered

    /// There is no code path in the projection that drops a row, and the picker
    /// has no filter either. An unavailable runner stays visible.
    func testEveryProbedRunnerBecomesARowIncludingTheUnusableOnes() {
        let statuses = RunnerCatalogue.all.enumerated().map { index, descriptor in
            status(index == 0 ? .ready : .absent, of: descriptor, path: nil)
        }
        let options = RunnerProjection.options(for: statuses)
        XCTAssertEqual(options.count, RunnerCatalogue.all.count)
        XCTAssertEqual(options.map(\.id), RunnerCatalogue.all.map(\.id.rawValue))
        XCTAssertEqual(options.filter(\.selectable).count, 1)
    }

    /// The hosted SDK speaks a different vocabulary — keyed, not signed in — and
    /// the projection must carry that rather than flattening it.
    func testTheHostedSDKKeepsItsOwnVocabulary() {
        let option = RunnerProjection.option(
            for: status(.presentUnauthed, of: RunnerCatalogue.vercelAISDK, path: nil, version: nil)
        )
        XCTAssertEqual(option.chipTitle, "No key")
        XCTAssertTrue(option.detail.contains("Vercel key"), option.detail)
    }
}
