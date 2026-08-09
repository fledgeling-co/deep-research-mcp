import XCTest
@testable import DossierRunners

/// The catalogue's display strings are the design contract. These tests are the
/// pin: `design/mocks/html/dossier-macos-mock.html` is authoritative on behaviour,
/// and a picker that drifts from it should fail here rather than in review.
final class RunnerCatalogueTests: XCTestCase {
    func testSixRunnersInTheMocksOrder() {
        XCTAssertEqual(
            RunnerCatalogue.all.map(\.id),
            [.claudeOpus, .claudeSonnet, .codex, .cursor, .vercelAISDK, .eve]
        )
    }

    func testLabelsAreTheMocksOwn() {
        XCTAssertEqual(
            RunnerCatalogue.all.map(\.label),
            ["Claude", "Claude", "Codex", "Cursor", "Vercel AI SDK", "eve harness"]
        )
    }

    /// Verbatim from the mock's `.mono.xs.faint` line under each row, middle dots
    /// and all.
    func testModelLinesAreTheMocksOwn() {
        XCTAssertEqual(
            RunnerCatalogue.all.map(\.modelLine),
            [
                "claude-opus-5 · effort high",
                "claude-sonnet-5 · effort high",
                "gpt-5.6-terra · effort high",
                "grok-4.5 · effort high",
                "your Vercel key · no CLI needed",
                "vercel eve",
            ]
        )
    }

    func testEveryIDHasADescriptor() {
        for id in RunnerID.allCases {
            XCTAssertEqual(RunnerCatalogue.descriptor(for: id).id, id)
        }
    }

    // MARK: - The two Claude rows are one install

    func testBothClaudeRowsShareOneBinarySignature() {
        XCTAssertEqual(RunnerCatalogue.claudeOpus.binary, RunnerCatalogue.claudeSonnet.binary)
    }

    func testClaudeRowsArePeersAndEveryoneElseIsAlone() {
        XCTAssertEqual(RunnerCatalogue.peers(of: .claudeOpus), [.claudeOpus, .claudeSonnet])
        XCTAssertEqual(RunnerCatalogue.peers(of: .claudeSonnet), [.claudeOpus, .claudeSonnet])
        XCTAssertEqual(RunnerCatalogue.peers(of: .codex), [.codex])
        XCTAssertEqual(RunnerCatalogue.peers(of: .vercelAISDK), [.vercelAISDK])
    }

    func testTheTwoClaudeRowsDifferOnlyByModel() {
        XCTAssertEqual(RunnerCatalogue.claudeOpus.modelIdentifier, "claude-opus-5")
        XCTAssertEqual(RunnerCatalogue.claudeSonnet.modelIdentifier, "claude-sonnet-5")
    }

    // MARK: - Signatures carried from the engine

    /// Cursor's binary is `cursor-agent`. Reaching for `cursor` finds the editor
    /// launcher, not the agent.
    func testCursorsBinaryIsCursorAgent() {
        XCTAssertEqual(RunnerCatalogue.cursor.binary?.executableName, "cursor-agent")
    }

    /// Cursor and eve publish nothing identifying in `--version`; the others do.
    /// This is the property that makes `ambiguous` a real state rather than a hedge.
    func testCursorIdentityDependsOnPathAlone() {
        XCTAssertEqual(RunnerCatalogue.cursor.binary?.identityDependsOnPathAlone, true)
        XCTAssertEqual(RunnerCatalogue.claudeOpus.binary?.identityDependsOnPathAlone, false)
        XCTAssertEqual(RunnerCatalogue.codex.binary?.identityDependsOnPathAlone, false)
    }

    func testHostedSDKRunnerHasNoBinary() {
        XCTAssertNil(RunnerCatalogue.vercelAISDK.binary)
        XCTAssertEqual(RunnerCatalogue.vercelAISDK.kind, .hostedSDK)
    }

    /// The one unmeasured signature says so, in a form the picker can show.
    func testEveSignatureIsMarkedUnverified() {
        guard let provenance = RunnerCatalogue.eve.binary?.provenance else {
            return XCTFail("eve should carry a binary signature")
        }
        XCTAssertFalse(provenance.isVerified)
        guard case let .unverified(why) = provenance else {
            return XCTFail("eve's provenance should be .unverified")
        }
        XCTAssertTrue(why.contains("ambiguous"))
    }

    /// A guessed path hint would manufacture confidence in a runner nobody here
    /// has ever seen installed.
    func testEveGuessesNoInstallPath() {
        XCTAssertEqual(RunnerCatalogue.eve.binary?.pathHints, [])
    }

    func testEveryOtherSignatureIsVerifiedAgainstARealInstall() {
        for descriptor in RunnerCatalogue.all where descriptor.id != .eve {
            guard let binary = descriptor.binary else { continue }
            XCTAssertTrue(
                binary.provenance.isVerified,
                "\(descriptor.id) carries an unverified signature"
            )
        }
    }

    // MARK: - Billing

    /// The engine's rule: an unconfirmable coverage claim is not counted as a
    /// subscription, because routing prefers a subscription over a metered balance
    /// and getting that wrong spends the wrong pocket.
    func testOnlyConfirmedSubscriptionsBeatAMeteredBalance() {
        XCTAssertTrue(BillingModel.subscription.beatsMeteredBalance)
        XCTAssertFalse(BillingModel.unconfirmed.beatsMeteredBalance)
        XCTAssertFalse(BillingModel.metered.beatsMeteredBalance)
    }

    func testCodexCoverageIsUnconfirmedNotAssumed() {
        XCTAssertEqual(RunnerCatalogue.codex.billing, .unconfirmed)
        XCTAssertTrue(RunnerCatalogue.codex.billingNote.contains("unconfirmed"))
    }

    func testClaudeAndCursorAreConfirmedSubscriptions() {
        XCTAssertEqual(RunnerCatalogue.claudeOpus.billing, .subscription)
        XCTAssertEqual(RunnerCatalogue.cursor.billing, .subscription)
    }

    func testVercelSDKIsMetered() {
        XCTAssertEqual(RunnerCatalogue.vercelAISDK.billing, .metered)
    }

    /// Every claim carries a date or the word "unconfirmed" — the engine's
    /// discipline, asserted rather than trusted to review.
    func testEveryBillingNoteIsDatedOrDisclaimed() {
        for descriptor in RunnerCatalogue.all {
            let note = descriptor.billingNote
            XCTAssertTrue(
                note.contains("2026") || note.lowercased().contains("unconfirmed")
                    || descriptor.billing == .metered,
                "\(descriptor.id)'s billing note is neither dated nor disclaimed"
            )
        }
    }

    // MARK: - The mono name a member prints

    /// Verbatim from the mock's run-in-flight block, which writes these down its
    /// member column. Pinned for the same reason `modelLine` is.
    func testTerminalLabelsAreTheMocksOwn() {
        XCTAssertEqual(RunnerCatalogue.claudeOpus.terminalLabel, "claude-cli")
        XCTAssertEqual(RunnerCatalogue.codex.terminalLabel, "codex-cli")
        XCTAssertEqual(RunnerCatalogue.cursor.terminalLabel, "cursor-cli")
    }

    /// One CLI, one sign-in, one name — the same invariant as
    /// `testBothClaudeRowsShareOneBinarySignature`, on the display side.
    func testBothClaudeRowsPrintOneName() {
        XCTAssertEqual(
            RunnerCatalogue.claudeOpus.terminalLabel,
            RunnerCatalogue.claudeSonnet.terminalLabel
        )
    }

    /// The block's member column is a fixed 92pt of mono. A label that overruns
    /// it truncates in the one place a reader is trying to tell members apart.
    func testEveryTerminalLabelIsPresentAndFitsTheBlocksColumn() {
        for descriptor in RunnerCatalogue.all {
            let label = descriptor.terminalLabel
            XCTAssertFalse(label.isEmpty, "\(descriptor.id) prints no name")
            XCTAssertLessThanOrEqual(label.count, 12, "\(descriptor.id): \(label)")
            XCTAssertEqual(label, label.lowercased(), "the column is mono and lower case")
        }
    }

    // MARK: - The key check never hands over a key

    func testAbsentVercelKeyIsTheDefault() {
        XCTAssertFalse(NoVercelKey().hasVercelKey)
    }
}
