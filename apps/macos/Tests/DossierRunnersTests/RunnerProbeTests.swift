import XCTest
import AppCore
@testable import DossierRunners

/// Fakes for the three machine-touching protocols. Nothing in this file spawns a
/// process, reads `PATH`, or touches the home directory.
struct FakeLocator: BinaryLocating {
    var found: [String: String] = [:]
    func locate(_ executableName: String) -> URL? {
        found[executableName].map { URL(fileURLWithPath: $0) }
    }
}

struct FakeVersionProbe: VersionProbing {
    var answers: [String: Result<String, VersionProbeFailure>] = [:]
    func probeVersion(executable: URL, arguments: [String]) -> Result<String, VersionProbeFailure> {
        answers[executable.lastPathComponent] ?? .failure(.failed("no fake answer"))
    }
}

struct FakeExistence: PathExistenceChecking {
    var present: Set<String> = []
    func exists(_ url: URL) -> Bool { present.contains(url.path) }
}

struct FakeVercelKey: VercelKeyChecking {
    let hasVercelKey: Bool
}

final class RunnerProbeTests: XCTestCase {
    private let home = URL(fileURLWithPath: "/Users/tester")

    private func probe(
        found: [String: String] = [:],
        versions: [String: Result<String, VersionProbeFailure>] = [:],
        present: Set<String> = [],
        vercelKey: Bool = false
    ) -> RunnerProbe {
        RunnerProbe(
            locator: FakeLocator(found: found),
            versionProbe: FakeVersionProbe(answers: versions),
            existence: FakeExistence(present: present),
            home: home,
            vercelKey: FakeVercelKey(hasVercelKey: vercelKey)
        )
    }

    // MARK: - absent

    func testNotOnPathIsAbsent() {
        let status = probe().probe(RunnerCatalogue.claudeOpus)
        XCTAssertEqual(status.state, .absent)
        XCTAssertEqual(status.chipTitle, "Not installed")
        XCTAssertFalse(status.isSelectable)
        XCTAssertEqual(status.detail, "`claude` is not on PATH")
    }

    // MARK: - identified by version string

    func testVersionStringNamingTheProductIdentifiesIt() {
        let status = probe(
            found: ["claude": "/opt/homebrew/bin/claude"],
            versions: ["claude": .success("1.2.3 (Claude Code)")],
            present: ["/Users/tester/.claude.json"]
        ).probe(RunnerCatalogue.claudeOpus)

        XCTAssertEqual(status.state, .ready)
        XCTAssertEqual(status.identifiedBy, .versionString)
        XCTAssertEqual(status.chipTitle, "Signed in")
        XCTAssertTrue(status.isSelectable)
    }

    /// Identified but with no sign-in file present.
    func testIdentifiedWithoutSignInIsPresentUnauthed() {
        let status = probe(
            found: ["claude": "/opt/homebrew/bin/claude"],
            versions: ["claude": .success("1.2.3 (Claude Code)")]
        ).probe(RunnerCatalogue.claudeOpus)

        XCTAssertEqual(status.state, .presentUnauthed)
        XCTAssertEqual(status.chipTitle, "Not signed in")
        XCTAssertFalse(status.isSelectable)
        XCTAssertTrue(status.detail.contains("run `claude` once and sign in"))
    }

    // MARK: - the path-hint rule

    /// The rule this test exists for: a hint of `/claude/` is NOT satisfied by the
    /// binary merely being named `claude`. Matching the whole path would pass here
    /// and prove nothing.
    func testPathHintIsMatchedAgainstTheDirectoryNotTheWholePath() {
        let status = probe(
            found: ["claude": "/usr/local/bin/claude"],
            versions: ["claude": .success("4.1.0")]
        ).probe(RunnerCatalogue.claudeOpus)

        guard case .ambiguous = status.state else {
            return XCTFail("a binary named claude in /usr/local/bin proves nothing; got \(status.state)")
        }
    }

    func testInstallPathIdentifiesWhenTheVersionCannot() {
        let status = probe(
            found: ["claude": "/Users/tester/.claude/local/claude"],
            versions: ["claude": .success("4.1.0")],
            present: ["/Users/tester/.claude"]
        ).probe(RunnerCatalogue.claudeOpus)

        XCTAssertEqual(status.state, .ready)
        XCTAssertEqual(status.identifiedBy, .installPath)
        XCTAssertTrue(status.detail.contains("identified by install path"))
    }

    // MARK: - the two real strings the engine measured

    /// `grok 0.2.112 (9bbd559437aa)` — the product name and nothing separating it
    /// from a third-party npm package that would print something similar. Modelled
    /// through eve, the catalogue's other name-only signature: a version that does
    /// not name the product, with no path provenance, is ambiguous.
    func testABinaryThatCannotProveWhatItIsIsAmbiguousAndUnselectable() {
        let status = probe(
            found: ["eve": "/usr/local/bin/eve"],
            versions: ["eve": .success("0.2.112 (9bbd559437aa)")]
        ).probe(RunnerCatalogue.eve)

        XCTAssertEqual(status.state, .ambiguous(.versionDoesNotIdentify(reported: "0.2.112 (9bbd559437aa)")))
        XCTAssertFalse(status.isSelectable)
        XCTAssertEqual(status.chipTitle, "Cannot be identified")
        XCTAssertTrue(status.detail.contains("Several vendors ship binaries with these names"))
        XCTAssertTrue(status.detail.contains("/usr/local/bin/eve"))
    }

    /// `2026.07.17-3e2a980` — Cursor's real answer: a date and a hash, naming
    /// nothing. Ambiguous from an unknown location.
    func testCursorsBareDateAndHashIsAmbiguousFromAnUnknownLocation() {
        let status = probe(
            found: ["cursor-agent": "/usr/local/bin/cursor-agent"],
            versions: ["cursor-agent": .success("2026.07.17-3e2a980")]
        ).probe(RunnerCatalogue.cursor)

        guard case .ambiguous = status.state else {
            return XCTFail("a bare date and hash identifies nothing; got \(status.state)")
        }
        XCTAssertFalse(status.isSelectable)
    }

    /// The same binary, the same unhelpful version, installed where Cursor puts it.
    func testCursorsBareDateAndHashIsReadyFromItsOwnInstallDirectory() {
        let status = probe(
            found: ["cursor-agent": "/Users/tester/.local/share/cursor-agent/versions/1/cursor-agent"],
            versions: ["cursor-agent": .success("2026.07.17-3e2a980")],
            present: ["/Users/tester/.cursor"]
        ).probe(RunnerCatalogue.cursor)

        XCTAssertEqual(status.state, .ready)
        XCTAssertEqual(status.identifiedBy, .installPath)
    }

    // MARK: - a timeout is a different finding from a wrong answer

    func testTimeoutBlamesTheMachineNotTheInstall() {
        let status = probe(
            found: ["codex": "/opt/homebrew/bin/codex"],
            versions: ["codex": .failure(.timedOut(milliseconds: 4_000))]
        ).probe(RunnerCatalogue.codex)

        XCTAssertEqual(status.state, .ambiguous(.versionProbeTimedOut(milliseconds: 4_000)))
        XCTAssertTrue(status.detail.contains("usually a busy machine rather than a broken install"))
        XCTAssertFalse(status.detail.contains("Several vendors"))
    }

    func testANonZeroExitIsReportedAsSuch() {
        let status = probe(
            found: ["codex": "/opt/homebrew/bin/codex"],
            versions: ["codex": .failure(.failed("exited 127: command not found"))]
        ).probe(RunnerCatalogue.codex)

        XCTAssertEqual(status.state, .ambiguous(.versionProbeFailed("exited 127: command not found")))
        XCTAssertTrue(status.detail.contains("exited 127"))
    }

    // MARK: - the hosted SDK has no binary to misidentify

    func testVercelSDKIsKeyedOrNot() {
        let keyed = probe(vercelKey: true).probe(RunnerCatalogue.vercelAISDK)
        XCTAssertEqual(keyed.state, .ready)
        XCTAssertEqual(keyed.chipTitle, "Key set")

        let unkeyed = probe(vercelKey: false).probe(RunnerCatalogue.vercelAISDK)
        XCTAssertEqual(unkeyed.state, .presentUnauthed)
        XCTAssertEqual(unkeyed.chipTitle, "No key")
        XCTAssertFalse(unkeyed.isSelectable)
    }

    // MARK: - one install, two rows

    func testBothClaudeRowsReportTheSameStateFromOneProbe() {
        let statuses = probe(
            found: ["claude": "/opt/homebrew/bin/claude"],
            versions: ["claude": .success("1.2.3 (Claude Code)")],
            present: ["/Users/tester/.claude"]
        ).probeAll()

        let opus = statuses.first { $0.id == .claudeOpus }
        let sonnet = statuses.first { $0.id == .claudeSonnet }
        XCTAssertEqual(opus?.state, .ready)
        XCTAssertEqual(sonnet?.state, .ready)
        XCTAssertEqual(opus?.version, sonnet?.version)
        XCTAssertEqual(opus?.resolvedPath, sonnet?.resolvedPath)
    }

    func testProbeAllReturnsEveryRunnerEvenWhenNothingIsInstalled() {
        let statuses = probe().probeAll()
        XCTAssertEqual(statuses.count, RunnerID.allCases.count)
        XCTAssertEqual(statuses.filter(\.isSelectable).count, 0)
    }

    // MARK: - the design rule

    /// DESIGN.md: an unavailable runner stays visible and disabled with the reason
    /// stated. Every unavailable state must therefore produce a non-empty reason,
    /// and none of them may hide the row.
    func testEveryUnavailableStateCarriesAReasonAndStaysVisible() {
        let statuses = probe(
            found: ["cursor-agent": "/usr/local/bin/cursor-agent", "codex": "/opt/homebrew/bin/codex"],
            versions: [
                "cursor-agent": .success("2026.07.17-3e2a980"),
                "codex": .failure(.timedOut(milliseconds: 4_000)),
            ]
        ).probeAll()

        for status in statuses where !status.isSelectable {
            guard case let .unavailable(reason) = status.availability else {
                return XCTFail("\(status.id) is unselectable but reports .available")
            }
            XCTAssertFalse(reason.isEmpty, "\(status.id) is unavailable with no reason")
            XCTAssertFalse(status.availability.isHidden)
            XCTAssertFalse(status.chipTitle.isEmpty)
        }
    }
}
