import Foundation

/// The six runners the macOS mock's picker lists, in the mock's own order.
///
/// **The display strings here are the design contract**, copied from the runner
/// picker in `design/mocks/html/dossier-macos-mock.html` rather than written
/// afresh. `RunnerCatalogueTests` pins every one of them, so drift from the mock
/// fails a test instead of shipping.
///
/// The binary signatures are carried from the engine's own adapter table in
/// `packages/mcp/src/local/cli.ts`, which measured them against real installs. The
/// brief says both engine rules are inherited rather than re-derived, and a
/// signature written from memory would be re-deriving the harder half of one.
public enum RunnerCatalogue {
    public static let all: [RunnerDescriptor] = [
        claudeOpus, claudeSonnet, codex, cursor, vercelAISDK, eve,
    ]

    public static func descriptor(for id: RunnerID) -> RunnerDescriptor {
        // `all` is built from the same six cases, so this is total. The force is
        // guarded by `RunnerCatalogueTests.testEveryIDHasADescriptor`.
        all.first { $0.id == id }!
    }

    /// Runners sharing one binary, one sign-in and one subscription. Availability
    /// is probed once per group, not once per row.
    public static func peers(of id: RunnerID) -> [RunnerID] {
        switch id {
        case .claudeOpus, .claudeSonnet: return [.claudeOpus, .claudeSonnet]
        default: return [id]
        }
    }

    // MARK: - Claude

    /// The `ANTHROPIC_API_KEY` caution is not a nicety. The engine measured that
    /// the variable "OUTRANKS the subscription and is used unconditionally in -p
    /// mode with no prompt, which silently converts every call to per-token
    /// billing" — the precise opposite of the rule this feature exists to honour,
    /// so `RunnerEnvironment` removes it rather than only warning about it.
    private static let claudeBinary = BinarySignature(
        executableName: "claude",
        identityTokens: ["claude code"],
        pathHints: ["/claude/", "/.claude/"],
        authPaths: [".claude.json", ".claude"],
        provenance: .verifiedAgainstInstall("25 July 2026")
    )

    /// Measured by the engine, and the reason `RunnerEnvironment` REMOVES this
    /// variable rather than only warning about it.
    private static let claudeCaution = """
        ANTHROPIC_API_KEY in the environment outranks the subscription and is used \
        unconditionally in -p mode, silently converting every call to per-token \
        billing. Dossier composes the environment by allowlist and drops it.
        """

    private static let claudeBillingNote = """
        Covered by a Pro/Max/Team subscription (verified 25 July 2026). Web search \
        carries no per-search fee on a subscription, where the API charges $10 per \
        1,000 searches.
        """

    public static let claudeOpus = RunnerDescriptor(
        id: .claudeOpus,
        label: "Claude",
        modelLine: "claude-opus-5 · effort high",
        kind: .subprocess,
        billing: .subscription,
        billingNote: claudeBillingNote,
        modelIdentifier: "claude-opus-5",
        effort: "high",
        effortPlacement: .flag("--effort"),
        caution: claudeCaution,
        binary: claudeBinary
    )

    public static let claudeSonnet = RunnerDescriptor(
        id: .claudeSonnet,
        label: "Claude",
        modelLine: "claude-sonnet-5 · effort high",
        kind: .subprocess,
        billing: .subscription,
        billingNote: claudeBillingNote,
        modelIdentifier: "claude-sonnet-5",
        effort: "high",
        effortPlacement: .flag("--effort"),
        caution: claudeCaution,
        binary: claudeBinary
    )

    // MARK: - Codex

    public static let codex = RunnerDescriptor(
        id: .codex,
        label: "Codex",
        modelLine: "gpt-5.6-terra · effort high",
        kind: .subprocess,
        billing: .unconfirmed,
        billingNote: """
            Sign in with ChatGPT is documented (verified 25 July 2026); which tiers \
            qualify and what the limits are is not stated on the CLI page. Treat \
            coverage as unconfirmed.
            """,
        modelIdentifier: "gpt-5.6-terra",
        effort: "high",
        effortPlacement: .unverified(
            why: """
                Codex displays an effort level but its flag was not checked against a \
                real install, and this fleet is Anthropic-only so it was not run to \
                find out. An invented flag would die at argument parsing, so none is \
                sent and the gap is stated instead.
                """
        ),
        binary: BinarySignature(
            executableName: "codex",
            identityTokens: ["codex"],
            pathHints: ["/.codex/", "/codex/"],
            authPaths: [".codex/auth.json", ".codex"],
            provenance: .verifiedAgainstInstall("25 July 2026")
        )
    )

    // MARK: - Cursor

    /// Two things here look like mistakes and are not.
    ///
    /// The binary is `cursor-agent`, not `cursor`. And `identityTokens` is empty
    /// because the engine measured what it prints: `2026.07.17-3e2a980`, a date and
    /// a hash naming nothing. Identity therefore comes from install provenance, and
    /// a `cursor-agent` found anywhere else is ambiguous and never run.
    public static let cursor = RunnerDescriptor(
        id: .cursor,
        label: "Cursor",
        modelLine: "grok-4.5 · effort high",
        kind: .subprocess,
        billing: .subscription,
        billingNote: "Covered by a Cursor subscription with plan-level pools (verified 25 July 2026).",
        // Cursor encodes effort INTO the model id — its `--list-models` reports
        // `cursor-grok-4.5-high` — so the invocation passes this one string and no
        // separate effort flag. Passing none at all is worse than it sounds: the
        // engine found Cursor's default is `composer-2.5`, a coding model, which
        // was silently doing research.
        modelIdentifier: "cursor-grok-4.5-high",
        effort: "high",
        effortPlacement: .encodedInModelIdentifier,
        binary: BinarySignature(
            executableName: "cursor-agent",
            identityTokens: [],
            pathHints: ["/cursor-agent/", "/.cursor/"],
            authPaths: [".cursor", ".local/share/cursor-agent"],
            provenance: .verifiedAgainstInstall("25 July 2026")
        )
    )

    // MARK: - Vercel AI SDK

    /// No binary, so nothing to identify and nothing to sign in to. Its
    /// availability is one question — is a Vercel key set — asked of
    /// `DOS-keys-budgets` through `VercelKeyChecking`.
    public static let vercelAISDK = RunnerDescriptor(
        id: .vercelAISDK,
        label: "Vercel AI SDK",
        modelLine: "your Vercel key · no CLI needed",
        kind: .hostedSDK,
        billing: .metered,
        billingNote: """
            Billed per token against your own Vercel key. This is the path that \
            exists so a user with no signed-in CLI can still run.
            """,
        modelIdentifier: nil,
        effort: nil,
        binary: nil
    )

    // MARK: - eve

    /// The one runner whose signature is **not** measured, and it says so.
    ///
    /// No eve install was available, so the signature is written from the runner's
    /// own name and nothing else. That is deliberately weak: an `eve` on PATH whose
    /// `--version` does not name itself falls to `ambiguous` and is never run, which
    /// is the correct outcome for a binary nobody here has ever identified. No path
    /// hint is guessed, because a fabricated hint would manufacture confidence.
    public static let eve = RunnerDescriptor(
        id: .eve,
        label: "eve harness",
        modelLine: "vercel eve",
        kind: .subprocess,
        billing: .unconfirmed,
        billingNote: """
            Vercel's eve harness. No published statement of what it draws on was \
            confirmed, so coverage is unconfirmed.
            """,
        modelIdentifier: nil,
        effort: nil,
        caution: """
            The headless argv is inferred from its siblings rather than documented, \
            so a first real run may need it corrected.
            """,
        binary: BinarySignature(
            executableName: "eve",
            identityTokens: ["eve"],
            pathHints: [],
            authPaths: [],
            provenance: .unverified(
                why: """
                    No eve install was available to measure, so this signature comes \
                    from the runner's name alone. Until it is checked against a real \
                    install, an `eve` that does not name itself in --version is \
                    reported ambiguous rather than run.
                    """
            )
        )
    )
}

// MARK: - The mono name a member prints in the terminal block

public extension RunnerDescriptor {
    /// The short mono name the dark terminal block's member column carries.
    ///
    /// Verbatim from the mock's run-in-flight block, which writes `claude-cli`,
    /// `codex-cli` and `cursor-cli` down its member column — the same design
    /// contract as `label` and `modelLine`, and pinned by the same suite.
    ///
    /// **The two Claude rows share one name, exactly as they share one binary
    /// signature**: they are one CLI and one sign-in, and the mock's block draws
    /// one `claude-cli` member. A run that ever carried both rows at once would
    /// need this disambiguated — the composer selects one runner, so it cannot
    /// today, and inventing `claude-opus-cli` for a panel that does not exist
    /// would be drifting from the mock to solve a problem nobody has.
    ///
    /// `vercel-sdk` is the one name the mock does not write, because its block
    /// draws no Vercel member. It is derived from the row's own label rather than
    /// quoted, and says so here rather than pretending to a source.
    var terminalLabel: String {
        switch id {
        case .claudeOpus, .claudeSonnet: return "claude-cli"
        case .codex: return "codex-cli"
        case .cursor: return "cursor-cli"
        case .vercelAISDK: return "vercel-sdk"
        case .eve: return "eve"
        }
    }
}

/// Whether a Vercel key is set. Declared here and implemented by
/// `DOS-keys-budgets`, which owns provider keys.
///
/// The protocol answers a boolean and never returns the key, so nothing in this
/// feature can read, log or pass on a credential.
public protocol VercelKeyChecking: Sendable {
    var hasVercelKey: Bool { get }
}

/// The answer before `DOS-keys-budgets` lands: no key. The mock's first-run screen
/// is that state, so it is a state the design already draws.
public struct NoVercelKey: VercelKeyChecking {
    public init() {}
    public var hasVercelKey: Bool { false }
}
