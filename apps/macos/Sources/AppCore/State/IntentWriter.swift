import Foundation

/// Something the person asked for.
///
/// The shell **records** intent; it never performs it. Pressing "Start research"
/// writes one of these and the feature that runs research consumes it on its next
/// tick. That indirection is what makes a wedged, confused or force-quit window
/// unable to damage work already in flight — the worst it can do is leave a file
/// nobody reads.
public struct Intent: Codable, Equatable, Sendable, Identifiable {
    public static let currentVersion = 1

    public var version: Int
    public var id: String
    /// Milliseconds since the epoch, matching the status file's clock.
    public var createdAt: Int
    public var kind: Kind
    /// Free-form string payload keyed by the kind. Deliberately not a nested enum
    /// with associated values: this file crosses a process boundary to a sibling
    /// feature, and a flat map survives one side adding a key.
    public var payload: [String: String]

    public init(
        version: Int = Intent.currentVersion,
        id: String = UUID().uuidString,
        createdAt: Int,
        kind: Kind,
        payload: [String: String] = [:]
    ) {
        self.version = version
        self.id = id
        self.createdAt = createdAt
        self.kind = kind
        self.payload = payload
    }

    public enum Kind: String, Codable, Equatable, Sendable, CaseIterable {
        /// The popover's and the Research menu's primary action.
        case startResearch
        /// Ask the running feature to stop a run. Still a request, not a kill.
        case stopRun
        /// Rename this Mac (DESIGN.md §7: renameable in place on macOS).
        case renameDevice
        /// The person opened the app; useful to the writer as a liveness signal.
        case shellDidActivate
        /// Set or clear a provider's ceiling. Payload: `provider`, `limitCents`,
        /// `warnThreshold`, `period`.
        case setBudget
        /// A provider key changed on this Mac.
        ///
        /// The payload carries `provider` and the MASKED string only. The key
        /// itself goes to the Keychain and never to an intent file — an intent
        /// is a plain JSON document in a directory the writer polls, and a
        /// secret in one is a secret on disk in the clear (spec §3.3).
        case providerKeyChanged
        /// Ask for the next page of the ledger.
        ///
        /// An intent rather than a fetch, like every other control in this
        /// shell: the UI holds no state and cannot damage a run, so "show me
        /// older transactions" is a request the writer honours on its next tick.
        /// The cursor is not in the payload because the writer rendered the page
        /// that produced it and already holds it; putting a client-supplied
        /// cursor in an intent file would let the UI ask for a position the
        /// writer never issued.
        case loadOlderTransactions
        /// Ask to begin buying credits. Payload: `cents`.
        ///
        /// An intent, not a purchase. The UI holds no state and reaches no
        /// payment provider: it records that somebody pressed `+ $25`, and the
        /// writer is what asks the API for a checkout. That separation is the
        /// same one that stops a wedged UI damaging a run — and here it also
        /// means the shell cannot be made to charge anybody, because it has no
        /// path to the money at all.
        case startTopUp
        /// Ask to open the plans page. Recorded rather than opened here, so the
        /// shell keeps its one rule: controls record intents, never execute.
        case seePlans
        /// Ask to attach this fleet to an account, on the web.
        ///
        /// The Mac cannot link — it holds a device credential and has no account
        /// session (`DOS-fleet-account-link` §8) — so this is `seePlans`'s shape
        /// exactly: it records that somebody pressed the button and the host is
        /// what opens the page. Offered only where `FleetLinkState.offersAttach`
        /// is true, because pressing it against `owned-elsewhere` could only fail
        /// the same way twice.
        case attachFleet
        /// Deposit a provider key into the cloud vault so a cloud run can spend
        /// that provider account. Payload: `provider`, `acknowledgedDisclosure`.
        ///
        /// **The key is not in the payload and there is no payload key it could
        /// occupy.** It is already in this Mac's Keychain and the host reads it
        /// from there — the same rule `providerKeyChanged` states one case up,
        /// and it matters more here, because this is the one action in the whole
        /// product whose purpose is to send a key somewhere it can be read.
        ///
        /// `acknowledgedDisclosure` records which text the person read. The
        /// server refuses a stale version, so a Mac whose sheet has fallen behind
        /// is refused rather than accepted on the host's say-so.
        case depositKey
        /// Destroy the cloud copy of a provider key. Payload: `provider`.
        case revokeKey
        /// Pair this Mac: issue a code and redeem it, so this machine ends up in a
        /// fleet it can authenticate to.
        ///
        /// **The payload is empty, and there is no key it could use.** Everything the
        /// two requests need — the endpoint, this Mac's name, the installation id — is
        /// state the host already holds, and the credential that comes back goes to
        /// the Keychain. An intent is a plain JSON document in a directory the writer
        /// polls; the rule `providerKeyChanged` states one case up applies here with
        /// more force, because this is the one action whose *output* is a secret.
        case pairThisMac
    }
}

/// The payload keys, named once.
///
/// The composer writes them and the host reads them, in two different targets. A
/// string literal repeated across that boundary is a typo waiting to become a run
/// that silently starts with the default tier.
///
/// **There is no key here for money, and that is the design.** The composer
/// computes the estimate to draw the card, and the host computes it again — from
/// `ResearchEstimate`, the same function — rather than reading it out of the
/// payload. The precedent is `loadOlderTransactions`, which deliberately carries
/// no cursor because *"putting a client-supplied cursor in an intent file would
/// let the UI ask for a position the writer never issued"*. An intent is plain
/// JSON in a directory; a payload-supplied `estimateHighCents` would be a number
/// committed to the ledger on somebody else's say-so.
public enum IntentPayload {
    // MARK: startResearch

    public static let question = "question"
    /// A `RunnerID` raw value. Parsed through the enum, so an unknown value is
    /// refused rather than becoming anything.
    public static let runner = "runner"
    /// `fast` or `max`. Absent means `fast`, matching `runTierSchema.default`.
    public static let tier = "tier"
    /// A device id, or `IntentPayload.thisMachine`.
    public static let targetId = "targetId"

    // MARK: stopRun

    /// Which run to stop. Absent is only unambiguous when exactly one is live.
    public static let runId = "runId"

    // MARK: depositKey / revokeKey / setBudget

    /// The provider id — `"gemini"`. `StatusSnapshot.VaultEntry.id`.
    public static let provider = "provider"

    // MARK: setBudget

    /// The ceiling, in whole cents, as a decimal string. **Zero clears it.**
    ///
    /// Cents rather than dollars for the reason the whole product uses integer
    /// cents: `"$25.00"` parsed as a `Double` and multiplied by 100 is 2499 on
    /// some inputs, and this number is the one a run is refused against.
    public static let limitCents = "limitCents"

    /// Where the warning fires, as a fraction — `"0.8"`. Absent means `0.8`,
    /// matching `warnThresholdSchema.default` in `packages/contract`.
    public static let warnThreshold = "warnThreshold"

    /// The period the ceiling counts over. Absent means `calendar-month`, and
    /// that is currently the only value a *write* may name — `packages/contract`
    /// records that accepting the wider decode vocabulary here was a reachable
    /// 500.
    public static let period = "period"

    /// The disclosure version the person actually read, as an integer string.
    ///
    /// There is no key beside this one for the key material, and that absence is
    /// the design: `IntentPayload` is the complete list of what an intent file
    /// may carry, so "a provider key cannot reach `intent.json`" is a property of
    /// this enum rather than a habit at each call site. `VaultDepositTests`
    /// asserts the list exhaustively for exactly that reason.
    public static let acknowledgedDisclosure = "acknowledgedDisclosure"

    // MARK: values

    /// The target that means "the Mac this intent was written on".
    public static let thisMachine = "self"

    /// Matching `startRunRequestSchema` in `packages/contract`. A question is
    /// journalled and replayed on every append, so an unbounded paste is not
    /// merely large — it is large once per event for the life of the run.
    public static let maximumQuestionLength = 20_000
}

/// Writes intent files atomically into `~/.dossier/intents/`.
///
/// The destination is **computed, never passed in**, so no caller can redirect a
/// write. `RunStoreBoundaryTests` asserts that every filename this type can produce
/// resolves inside the intents directory and never inside the run store.
public struct IntentWriter: Sendable {
    private let paths: ShellPaths
    private let now: @Sendable () -> Date
    private let makeID: @Sendable () -> String

    public init(
        paths: ShellPaths = .default(),
        now: @escaping @Sendable () -> Date = { Date() },
        makeID: @escaping @Sendable () -> String = { UUID().uuidString }
    ) {
        self.paths = paths
        self.now = now
        self.makeID = makeID
    }

    public enum WriteError: Error, Equatable {
        case couldNotCreateDirectory(String)
        case couldNotWrite(String)
    }

    /// Builds the intent this writer would record, without touching the disk.
    /// Exposed so the filename rule and the payload are testable directly.
    public func compose(_ kind: Intent.Kind, payload: [String: String] = [:]) -> (Intent, URL) {
        let timestamp = Int(now().timeIntervalSince1970 * 1000)
        let intent = Intent(id: makeID(), createdAt: timestamp, kind: kind, payload: payload)
        // `<epochMillis>-<uuid>.json` — the lifeline naming, which sorts
        // chronologically and cannot collide within a millisecond.
        let name = "\(timestamp)-\(intent.id).json"
        return (intent, paths.intentsDirectory.appendingPathComponent(name, isDirectory: false))
    }

    /// Writes the intent. Atomic: encoded to a temporary file in the same directory
    /// and then renamed, so a reader can never observe a half-written intent.
    @discardableResult
    public func record(_ kind: Intent.Kind, payload: [String: String] = [:]) throws -> Intent {
        let (intent, destination) = compose(kind, payload: payload)

        // Belt and braces against a future refactor moving the path computation:
        // refuse to write anywhere but the intents directory.
        guard RunStoreBoundary.isWithinIntents(destination, paths: paths),
              !RunStoreBoundary.touchesRunStore(destination, paths: paths) else {
            throw WriteError.couldNotWrite("destination escaped the intents directory")
        }

        do {
            try FileManager.default.createDirectory(
                at: paths.intentsDirectory, withIntermediateDirectories: true
            )
        } catch {
            throw WriteError.couldNotCreateDirectory(error.localizedDescription)
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        do {
            let data = try encoder.encode(intent)
            // `.atomic` writes to a sibling temp file and renames.
            try data.write(to: destination, options: .atomic)
        } catch {
            throw WriteError.couldNotWrite(error.localizedDescription)
        }
        return intent
    }
}
