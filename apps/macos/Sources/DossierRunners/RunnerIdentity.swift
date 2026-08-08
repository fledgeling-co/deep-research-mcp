import Foundation

/// Which runner. Stable strings: they are persisted in settings and written into
/// a run's record, so renaming a case is a migration rather than a rename.
///
/// `claudeOpus` and `claudeSonnet` are two entries against **one** binary, one
/// sign-in and one subscription — the macOS mock lists them as two rows because
/// the model differs, not because they are two installs. Availability is computed
/// once for `claude` and shown twice; computing it per row is how a picker ends up
/// claiming one is signed in and the other is not.
public enum RunnerID: String, Codable, Equatable, Hashable, Sendable, CaseIterable {
    case claudeOpus
    case claudeSonnet
    case codex
    case cursor
    case vercelAISDK
    case eve
}

/// How a runner is reached. Two cases rather than one, because the Vercel AI SDK
/// has no argv and pretending it does would be a lie the type system then carries
/// everywhere. The mock says as much on that row: "no CLI needed".
public enum RunnerKind: String, Equatable, Sendable {
    /// A binary on `PATH`, invoked with an argument array.
    case subprocess
    /// A library call made in-process against the user's own key.
    case hostedSDK
}

/// Who pays, and how sure we are.
///
/// The engine's discipline, quoted from `packages/mcp/src/local/cli.ts`: *"Every
/// coverage claim below is dated and sourced, or it is not made. […] An adapter
/// that cannot confirm coverage says `unconfirmed`, because getting this wrong
/// costs somebody real money."*
///
/// `unconfirmed` is deliberately **not** ranked as a subscription. Routing prefers
/// a subscription already paid for over a metered balance, and treating an
/// unverified claim as a confirmed one spends the wrong pocket.
public enum BillingModel: String, Equatable, Sendable {
    /// Covered by a subscription the user already pays for.
    case subscription
    /// Billed per token or per call against a balance.
    case metered
    /// A subscription is plausible but not confirmable from published docs.
    case unconfirmed

    /// Only a confirmed subscription wins the billing tie-break.
    public var beatsMeteredBalance: Bool { self == .subscription }
}

/// How much to trust this runner's identity signature.
///
/// The engine records provenance in prose ("verified 25 July 2026"); it is a field
/// here because the picker has to *state a reason* when a runner is unavailable,
/// and "we have never seen one of these to check" is a materially different reason
/// from "this binary is not what it claims".
public enum SignatureProvenance: Equatable, Sendable {
    /// Measured against a real install on the given date, by the engine.
    case verifiedAgainstInstall(String)
    /// Written from documentation only. Stated rather than hidden.
    case unverified(why: String)

    public var isVerified: Bool {
        if case .verifiedAgainstInstall = self { return true }
        return false
    }
}

/// Everything known about one runner before anything is probed.
///
/// The display strings are the **design contract**, taken verbatim from the runner
/// picker in `design/mocks/html/dossier-macos-mock.html`. `RunnerCatalogueTests`
/// pins them, so a change here fails a test rather than silently drifting the UI
/// away from the mock.
public struct RunnerDescriptor: Equatable, Sendable, Identifiable {
    public let id: RunnerID
    /// The row's title in the mock, e.g. `"Claude"`, `"eve harness"`.
    public let label: String
    /// The mono line beneath it, e.g. `"claude-opus-5 · effort high"`.
    public let modelLine: String
    public let kind: RunnerKind
    public let billing: BillingModel
    /// Why the billing claim reads as it does. Shown when a user asks what a
    /// runner costs, and the honest answer for two of them is "not confirmable".
    public let billingNote: String
    /// Present for `.subscription` and `.metered` runners whose invocation needs a
    /// model id. Nil where the runner has no model to select.
    public let modelIdentifier: String?
    /// Every CLI runner in this product runs at effort high — the mock says so on
    /// four of the six rows, and there is no control that changes it.
    public let effort: String?
    /// Where that effort level goes in the invocation, which differs per runner
    /// and is measured rather than assumed.
    public let effortPlacement: EffortPlacement
    /// Anything that would cost the user money unexpectedly, or any part of this
    /// descriptor that is inferred rather than measured. The engine carries the
    /// same field for the same reason.
    public let caution: String?
    /// Nil for a hosted-SDK runner, which has no binary to find.
    public let binary: BinarySignature?

    public init(
        id: RunnerID,
        label: String,
        modelLine: String,
        kind: RunnerKind,
        billing: BillingModel,
        billingNote: String,
        modelIdentifier: String?,
        effort: String?,
        effortPlacement: EffortPlacement = .none,
        caution: String? = nil,
        binary: BinarySignature?
    ) {
        self.id = id
        self.label = label
        self.modelLine = modelLine
        self.kind = kind
        self.billing = billing
        self.billingNote = billingNote
        self.modelIdentifier = modelIdentifier
        self.effort = effort
        self.effortPlacement = effortPlacement
        self.caution = caution
        self.binary = binary
    }
}

/// How to find a runner's binary and prove it is the right one.
///
/// Carried from the engine's `CliAdapter` table rather than re-derived. Two fields
/// look interchangeable and are not:
///
/// - `identityTokens` are matched against what `--version` prints. Empty means the
///   tool publishes nothing identifying, and identity can then come only from
///   `pathHints` — which is exactly the state Cursor and xAI's `grok` are in.
/// - `pathHints` are matched against the **directory the binary resolves into**,
///   never the whole path. The engine's own comment on this is the reason: *"a hint
///   of `claude` matched against the full path is satisfied by the binary being
///   named `claude`, which is the one thing already known and proves nothing."*
public struct BinarySignature: Equatable, Sendable {
    /// The executable name as installed on PATH. Note Cursor's is `cursor-agent`,
    /// not `cursor`.
    public let executableName: String
    public let versionArguments: [String]
    /// Lower-cased substrings; any one matching the version output identifies it.
    public let identityTokens: [String]
    /// Directory fragments that identify the vendor when the version cannot.
    public let pathHints: [String]
    /// Paths whose **presence** implies a sign-in. Never opened: opening one to
    /// check would mean reading a token to decide whether a token exists.
    public let authPaths: [String]
    public let provenance: SignatureProvenance

    public init(
        executableName: String,
        versionArguments: [String] = ["--version"],
        identityTokens: [String] = [],
        pathHints: [String] = [],
        authPaths: [String] = [],
        provenance: SignatureProvenance
    ) {
        self.executableName = executableName
        self.versionArguments = versionArguments
        self.identityTokens = identityTokens
        self.pathHints = pathHints
        self.authPaths = authPaths
        self.provenance = provenance
    }

    /// True when this runner publishes nothing in `--version` that names it, so a
    /// resolved binary can only be identified by where it was installed.
    public var identityDependsOnPathAlone: Bool { identityTokens.isEmpty }
}
