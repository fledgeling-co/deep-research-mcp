import Foundation
import AppCore

/// A research job, as far as this feature needs to know about one.
public struct RunnerJob: Equatable, Sendable {
    /// The research question. Passed as a single argv element, never interpolated
    /// into a command string — there is no shell anywhere on this path.
    public let question: String
    /// Whether to invoke `/dossier-report`. True is the product's normal shape:
    /// installing the skill into every CLI is what makes this safe to assume.
    public let usesSkill: Bool
    /// What a **metered** runner would cost for this job. A band, never a quote —
    /// `CostBand` has no exact-value initialiser to hand it one.
    public let meteredEstimate: CostBand

    public init(question: String, usesSkill: Bool = true, meteredEstimate: CostBand = .free) {
        self.question = question
        self.usesSkill = usesSkill
        self.meteredEstimate = meteredEstimate
    }

    /// The skill's invocation, and the reason the installer exists: whichever
    /// runner is chosen already knows this command.
    public static let skillCommand = "/dossier-report"

    /// What the runner is actually asked. One string, one argv element.
    public var prompt: String {
        usesSkill ? "\(Self.skillCommand) \(question)" : question
    }
}

/// A subprocess runner's exact invocation.
///
/// CP §4: *"use `execFile` / `execFileSync` with an argument array. Never `exec` /
/// `execSync` with interpolated user input."* There is deliberately **no**
/// string-command initialiser on this type and no shell anywhere in this module,
/// so the injection shape cannot be expressed.
///
/// It is a value, not an action. `DOS-run-lifecycle` spawns it; producing it here
/// is what lets every runner's argv be asserted in `swift test` with no subprocess.
public struct RunnerInvocation: Equatable, Sendable {
    public let executableURL: URL
    public let arguments: [String]
    /// The complete environment, composed by allowlist. Never the inherited one.
    public let environment: [String: String]

    public init(executableURL: URL, arguments: [String], environment: [String: String]) {
        self.executableURL = executableURL
        self.arguments = arguments
        self.environment = environment
    }
}

/// The Vercel AI SDK path, which has no argv.
///
/// The key is deliberately absent: this describes *what to run*, and whoever owns
/// keys supplies one at execution. Nothing in this feature can read, hold or log a
/// credential.
public struct HostedSDKPlan: Equatable, Sendable {
    public let prompt: String
    public let estimate: CostBand

    public init(prompt: String, estimate: CostBand) {
        self.prompt = prompt
        self.estimate = estimate
    }
}

/// The seam. Two shapes, because the AI SDK genuinely has no command line and a
/// single shape would have to lie about one of them.
public enum RunnerExecution: Equatable, Sendable {
    case subprocess(RunnerInvocation)
    case hostedSDK(HostedSDKPlan)
}

public enum RunnerExecutionError: Error, Equatable {
    /// The runner is not `ready`. Includes the ambiguous case, which is the point:
    /// a binary that cannot prove what it is has no invocation.
    case notRunnable(RunnerID, reason: String)
    /// `ready` with no resolved path is a contradiction; refuse rather than guess.
    case noResolvedBinary(RunnerID)
}

/// Where a runner's effort level goes, which is not the same question for any two
/// of them.
///
/// The engine's warning generalises: composing an argv from outside puts a flag in
/// the wrong place for exactly one CLI, and that shows up as an unrelated parse
/// error hours later. So each runner places its own.
public enum EffortPlacement: Equatable, Sendable {
    /// No effort concept.
    case none
    /// The vendor bakes it into the model id — Cursor's `--list-models` reports
    /// `cursor-grok-4.5-high`, so passing a separate flag would be wrong.
    case encodedInModelIdentifier
    /// Measured against a real install.
    case flag(String)
    /// The runner displays an effort level whose flag was not verified. Stated
    /// rather than guessed: an invented flag fails at argument parsing, which is
    /// the failure mode the engine spent a whole adapter comment on.
    case unverified(why: String)
}

public extension RunnerDescriptor {
    /// This runner's execution for a job, or a refusal.
    ///
    /// Every argv below is the engine's measured form, not a reconstruction.
    func execution(
        for job: RunnerJob,
        status: RunnerStatus,
        ambientEnvironment: [String: String]
    ) throws -> RunnerExecution {
        guard status.isSelectable else {
            throw RunnerExecutionError.notRunnable(id, reason: status.detail)
        }

        if kind == .hostedSDK {
            return .hostedSDK(HostedSDKPlan(prompt: job.prompt, estimate: job.meteredEstimate))
        }

        guard let executable = status.resolvedPath else {
            throw RunnerExecutionError.noResolvedBinary(id)
        }

        return .subprocess(RunnerInvocation(
            executableURL: executable,
            arguments: arguments(for: job),
            environment: RunnerEnvironment.compose(for: self, ambient: ambientEnvironment)
        ))
    }

    /// The argv, with each flag where that runner's own parser expects it.
    func arguments(for job: RunnerJob) -> [String] {
        switch id {
        case .claudeOpus, .claudeSonnet:
            // Measured against claude 2.1.226: `--effort <level>` and `--model
            // <model>` are both real flags, and `-p` is print-and-exit.
            var argv: [String] = []
            if let effort, case let .flag(name) = effortPlacement { argv += [name, effort] }
            if let modelIdentifier { argv += ["--model", modelIdentifier] }
            return argv + ["-p", job.prompt]

        case .codex:
            // `exec` is a subcommand, so `-m` has to FOLLOW it. `--search` is not
            // valid on `codex exec` — the engine measured that every headless run
            // died at argument parsing because of it — so the prompt is a bare
            // positional and web search is already on by default in `exec`.
            var argv = ["exec"]
            if let modelIdentifier { argv += ["-m", modelIdentifier] }
            return argv + ["--skip-git-repo-check", job.prompt]

        case .cursor:
            // Effort is inside the model id here, so there is no separate flag.
            // Passing no model at all is the trap: Cursor's default is
            // `composer-2.5`, a coding model, silently doing research.
            var argv: [String] = []
            if let modelIdentifier { argv += ["--model", modelIdentifier] }
            return argv + ["-p", "--force", job.prompt]

        case .eve:
            // Inferred from its siblings, exactly as the engine marks its own
            // unverified adapter. `caution` says so out loud.
            return ["-p", job.prompt]

        case .vercelAISDK:
            return []
        }
    }
}
