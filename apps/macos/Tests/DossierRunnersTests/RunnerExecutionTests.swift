import XCTest
import AppCore
@testable import DossierRunners

final class RunnerExecutionTests: XCTestCase {
    private let job = RunnerJob(question: "What do vector DB vendors claim at 10M vectors?")

    private func ready(_ descriptor: RunnerDescriptor, at path: String) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: path),
            version: "test",
            identifiedBy: .versionString
        )
    }

    private func invocation(_ execution: RunnerExecution) -> RunnerInvocation? {
        if case let .subprocess(invocation) = execution { return invocation }
        return nil
    }

    // MARK: - the prompt carries the skill

    func testThePromptInvokesTheInstalledSkill() {
        XCTAssertEqual(job.prompt, "/dossier-report What do vector DB vendors claim at 10M vectors?")
    }

    func testTheSkillCanBeLeftOut() {
        let bare = RunnerJob(question: "hello", usesSkill: false)
        XCTAssertEqual(bare.prompt, "hello")
    }

    // MARK: - argv, per runner, with each flag where its own parser expects it

    /// Measured against claude 2.1.226: `--effort` and `--model` are real flags.
    func testClaudeArgv() {
        XCTAssertEqual(
            RunnerCatalogue.claudeOpus.arguments(for: job),
            ["--effort", "high", "--model", "claude-opus-5", "-p", job.prompt]
        )
        XCTAssertEqual(
            RunnerCatalogue.claudeSonnet.arguments(for: job),
            ["--effort", "high", "--model", "claude-sonnet-5", "-p", job.prompt]
        )
    }

    /// `exec` is a subcommand, so `-m` must follow it. Composing the flag from
    /// outside would put it before `exec` for exactly this one runner.
    func testCodexPutsItsModelFlagAfterTheSubcommand() {
        let argv = RunnerCatalogue.codex.arguments(for: job)
        XCTAssertEqual(argv, ["exec", "-m", "gpt-5.6-terra", "--skip-git-repo-check", job.prompt])
        XCTAssertEqual(argv.firstIndex(of: "exec"), 0)
        XCTAssertTrue(argv.firstIndex(of: "-m")! > argv.firstIndex(of: "exec")!)
    }

    /// `--search` is valid on `codex` and invalid on `codex exec`; the engine
    /// measured every headless run dying at argument parsing because of it.
    func testCodexNeverSendsTheSearchFlag() {
        XCTAssertFalse(RunnerCatalogue.codex.arguments(for: job).contains("--search"))
    }

    /// Cursor bakes effort into the model id, so there is no separate flag — and
    /// the model is always sent, because its default is a coding model.
    func testCursorSendsOneCompositeModelIDAndNoEffortFlag() {
        let argv = RunnerCatalogue.cursor.arguments(for: job)
        XCTAssertEqual(argv, ["--model", "cursor-grok-4.5-high", "-p", "--force", job.prompt])
        XCTAssertFalse(argv.contains("--effort"))
        XCTAssertFalse(argv.contains("composer-2.5"))
    }

    /// Codex's effort flag was not verified and this fleet may not run it to find
    /// out, so none is sent. An invented flag would die at argument parsing.
    func testAnUnverifiedEffortFlagIsNotInvented() {
        guard case .unverified = RunnerCatalogue.codex.effortPlacement else {
            return XCTFail("codex's effort placement should be marked unverified")
        }
        XCTAssertFalse(RunnerCatalogue.codex.arguments(for: job).contains("--effort"))
    }

    /// The question is one argv element, whatever is in it. There is no shell on
    /// this path, so a question containing shell metacharacters is just text.
    func testTheQuestionIsAlwaysASingleArgvElement() {
        let hostile = RunnerJob(question: "a\"; rm -rf ~; echo \"b", usesSkill: false)
        for descriptor in RunnerCatalogue.all where descriptor.kind == .subprocess {
            let argv = descriptor.arguments(for: hostile)
            XCTAssertEqual(
                argv.filter { $0 == hostile.prompt }.count, 1,
                "\(descriptor.id) should pass the question as exactly one element"
            )
            XCTAssertFalse(argv.contains("-c"), "\(descriptor.id) must not route through a shell")
            XCTAssertFalse(argv.contains { $0.hasSuffix("/sh") || $0.hasSuffix("/bash") })
        }
    }

    // MARK: - the environment is composed, never inherited

    func testTheEnvironmentIsAnAllowlist() {
        let ambient = [
            "PATH": "/usr/bin", "HOME": "/Users/tester",
            "GEMINI_API_KEY": "secret", "OPENAI_API_KEY": "secret", "AWS_SECRET_ACCESS_KEY": "secret",
        ]
        let composed = RunnerEnvironment.compose(for: RunnerCatalogue.cursor, ambient: ambient)
        XCTAssertEqual(composed, ["PATH": "/usr/bin", "HOME": "/Users/tester"])
        XCTAssertNil(composed["GEMINI_API_KEY"])
    }

    /// The one that silently changes who pays. The engine measured that this
    /// variable outranks the subscription in `-p` mode.
    func testAnthropicKeyIsRemovedFromTheClaudeEnvironment() {
        let ambient = ["PATH": "/usr/bin", "ANTHROPIC_API_KEY": "sk-live-should-not-survive"]
        let composed = RunnerEnvironment.compose(for: RunnerCatalogue.claudeOpus, ambient: ambient)
        XCTAssertNil(composed["ANTHROPIC_API_KEY"])
        XCTAssertEqual(composed["PATH"], "/usr/bin")
        XCTAssertFalse(composed.values.contains("sk-live-should-not-survive"))
    }

    func testTheDenialIsStatedForClaudeAndEmptyElsewhere() {
        XCTAssertTrue(RunnerEnvironment.deniedKeys(for: RunnerCatalogue.claudeOpus).contains("ANTHROPIC_API_KEY"))
        XCTAssertTrue(RunnerEnvironment.deniedKeys(for: RunnerCatalogue.cursor).isEmpty)
    }

    /// No allowlisted key may be one a provider key would arrive under.
    func testNoProviderKeyEnvVarIsAllowlisted() {
        for key in RunnerEnvironment.allowedKeys {
            XCTAssertFalse(key.contains("API_KEY"), "\(key) is allowlisted and looks like a credential")
            XCTAssertFalse(key.contains("TOKEN"), "\(key) is allowlisted and looks like a credential")
            XCTAssertFalse(key.contains("SECRET"), "\(key) is allowlisted and looks like a credential")
        }
    }

    // MARK: - execution

    func testASubprocessExecutionCarriesTheResolvedBinary() throws {
        let status = ready(RunnerCatalogue.claudeOpus, at: "/opt/homebrew/bin/claude")
        let execution = try RunnerCatalogue.claudeOpus.execution(
            for: job, status: status, ambientEnvironment: ["PATH": "/usr/bin"]
        )
        let invocation = try XCTUnwrap(self.invocation(execution))
        XCTAssertEqual(invocation.executableURL.path, "/opt/homebrew/bin/claude")
        XCTAssertEqual(invocation.arguments.last, job.prompt)
    }

    func testTheHostedSDKPathHasNoArgv() throws {
        let status = RunnerStatus(descriptor: RunnerCatalogue.vercelAISDK, state: .ready)
        let priced = RunnerJob(question: "q", meteredEstimate: .estimate(low: 1, high: 3))
        let execution = try RunnerCatalogue.vercelAISDK.execution(
            for: priced, status: status, ambientEnvironment: [:]
        )
        guard case let .hostedSDK(plan) = execution else {
            return XCTFail("the AI SDK path should not produce a subprocess")
        }
        XCTAssertEqual(plan.estimate.formatted, "~$1–3")
        XCTAssertNil(invocation(execution))
    }

    /// The acceptance criterion, at the type level: an ambiguous binary has no
    /// invocation to hand anyone.
    func testAnAmbiguousRunnerHasNoExecution() {
        let status = RunnerStatus(
            descriptor: RunnerCatalogue.cursor,
            state: .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980")),
            resolvedPath: URL(fileURLWithPath: "/usr/local/bin/cursor-agent")
        )
        XCTAssertThrowsError(
            try RunnerCatalogue.cursor.execution(for: job, status: status, ambientEnvironment: [:])
        ) { error in
            guard case let RunnerExecutionError.notRunnable(id, reason) = error else {
                return XCTFail("expected .notRunnable, got \(error)")
            }
            XCTAssertEqual(id, .cursor)
            XCTAssertTrue(reason.contains("does not identify it"))
        }
    }

    func testAReadyRunnerWithNoResolvedPathIsRefusedRatherThanGuessed() {
        let status = RunnerStatus(descriptor: RunnerCatalogue.codex, state: .ready)
        XCTAssertThrowsError(
            try RunnerCatalogue.codex.execution(for: job, status: status, ambientEnvironment: [:])
        ) { error in
            XCTAssertEqual(error as? RunnerExecutionError, .noResolvedBinary(.codex))
        }
    }
}

final class RunnerRouterTests: XCTestCase {
    private let job = RunnerJob(question: "q", meteredEstimate: .estimate(low: 1, high: 3))

    private func status(_ descriptor: RunnerDescriptor, _ state: RunnerState) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: state,
            resolvedPath: descriptor.binary.map { URL(fileURLWithPath: "/opt/\($0.executableName)") },
            version: "test"
        )
    }

    // MARK: - capability comes first

    func testNothingEligibleIsARefusalNotAFallback() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.claudeOpus, .presentUnauthed),
                status(RunnerCatalogue.cursor, .ambiguous(.versionDoesNotIdentify(reported: "x"))),
                status(RunnerCatalogue.vercelAISDK, .presentUnauthed),
            ],
            for: job
        )
        XCTAssertFalse(choice.canRun)
        XCTAssertNil(choice.chosen)
        XCTAssertEqual(choice.rejected.count, 3)
        XCTAssertTrue(choice.rejected.allSatisfy { !$0.why.isEmpty })
    }

    /// An ambiguous runner is excluded by the capability filter, not ranked low and
    /// hopefully not picked.
    func testAnAmbiguousRunnerIsNeverChosenEvenAsTheOnlySubscription() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.cursor, .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980"))),
                status(RunnerCatalogue.vercelAISDK, .ready),
            ],
            for: job
        )
        XCTAssertEqual(choice.chosen?.id, .vercelAISDK)
        XCTAssertTrue(choice.rejected.contains { $0.id == .cursor })
    }

    // MARK: - then billing

    func testASubscriptionBeatsAMeteredBalance() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.vercelAISDK, .ready),
                status(RunnerCatalogue.claudeOpus, .ready),
            ],
            for: job
        )
        XCTAssertEqual(choice.chosen?.id, .claudeOpus)
        XCTAssertTrue(choice.reason.contains("subscription you already pay for"))
        XCTAssertEqual(choice.runnerUp?.id, .vercelAISDK)
    }

    /// The rule that stops an unverified claim spending the wrong pocket: Codex's
    /// coverage is documented but unconfirmable, so it does not outrank a confirmed
    /// subscription.
    func testAnUnconfirmedClaimDoesNotCountAsASubscription() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.codex, .ready),
                status(RunnerCatalogue.cursor, .ready),
            ],
            for: job
        )
        XCTAssertEqual(choice.chosen?.id, .cursor)
    }

    /// …but it is still free, so it beats a metered balance on cost once billing
    /// has failed to separate them.
    func testAnUnconfirmedButFreeRunnerStillBeatsAMeteredOne() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.vercelAISDK, .ready),
                status(RunnerCatalogue.codex, .ready),
            ],
            for: job
        )
        XCTAssertEqual(choice.chosen?.id, .codex)
    }

    // MARK: - then cost, then a decided tie-break

    func testEqualBillingAndCostFallsBackToCatalogueOrderNotSortStability() {
        let choice = RunnerRouter.choose(
            among: [
                status(RunnerCatalogue.cursor, .ready),
                status(RunnerCatalogue.claudeSonnet, .ready),
                status(RunnerCatalogue.claudeOpus, .ready),
            ],
            for: job
        )
        XCTAssertEqual(choice.chosen?.id, .claudeOpus)
    }

    func testACLIsMarginalDollarCostIsFree() {
        XCTAssertEqual(RunnerRouter.marginalCost(of: RunnerCatalogue.claudeOpus, for: job), .free)
        XCTAssertEqual(
            RunnerRouter.marginalCost(of: RunnerCatalogue.vercelAISDK, for: job),
            .estimate(low: 1, high: 3)
        )
    }

    /// Free in dollars is not free: the subscription quota is a price Dossier
    /// cannot meter, and the choice text has to say so rather than imply zero.
    func testTheSubscriptionReasonAdmitsTheUnmeteredPrice() {
        let choice = RunnerRouter.choose(among: [status(RunnerCatalogue.claudeOpus, .ready)], for: job)
        XCTAssertTrue(choice.reason.contains("Dossier cannot meter"))
    }

    /// Costs are bands. The metered reason quotes a band and never a single number.
    func testTheMeteredReasonStatesABandNotAQuote() {
        let choice = RunnerRouter.choose(among: [status(RunnerCatalogue.vercelAISDK, .ready)], for: job)
        XCTAssertTrue(choice.reason.contains("~$1–3"))
        XCTAssertTrue(choice.reason.contains("A band, not a quote"))
    }

    /// Every runner the router did not choose is accounted for, so the picker can
    /// state a reason on every row it disables.
    func testEveryRunnerIsEitherChosenOrRejectedWithAReason() {
        let statuses = RunnerCatalogue.all.map { status($0, .ready) }
        let choice = RunnerRouter.choose(among: statuses, for: job)
        XCTAssertEqual(choice.rejected.count, statuses.count - 1)
        XCTAssertTrue(choice.rejected.allSatisfy { !$0.why.isEmpty })
    }
}
