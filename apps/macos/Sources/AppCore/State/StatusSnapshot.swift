import Foundation
import DossierKit

/// The shell's view of what the working part of the system is doing.
///
/// **This is a contract, not an internal type.** `DOS-run-lifecycle`,
/// `DOS-keys-budgets` and `DOS-pairing` write this file; the shell only ever reads
/// it. The shape is versioned from its first commit and decoding ignores unknown
/// keys, so a sibling feature can add a field without breaking the shell.
///
/// The pattern is lifted from `~/Dev/claude-lifeline`, which solves a structurally
/// identical problem: its menubar app reads `~/.lifeline/status.json` (written
/// atomically by the daemon) and writes intent files the daemon consumes on its
/// next tick, so a wedged or force-quit UI cannot corrupt the work.
public struct StatusSnapshot: Codable, Equatable, Sendable {
    /// Bumped only for a breaking change. An unrecognised version decodes to
    /// `.empty` with `LoadOutcome.unsupportedVersion` rather than throwing.
    public static let currentVersion = 1

    public var version: Int
    /// Milliseconds since the epoch, matching lifeline's `updatedAt`.
    public var updatedAt: Int
    public var online: Bool
    public var machine: Machine
    public var runs: [Run]
    public var budgets: [Budget]
    public var fleet: Fleet
    public var spendThisMonth: Spend?
    public var attention: [Attention]
    /// Which engines this Mac can actually start, as the host last measured them.
    ///
    /// It is here rather than probed by the shell because probing means running
    /// `claude --version`, and `ShellStore`'s rule is that it reads the status
    /// file and writes intents and can do nothing else. A UI that spawns probes
    /// is a UI that can hang on a wedged binary.
    ///
    /// At most one tick stale, and `RunnerGuard` re-probes immediately before
    /// every spawn regardless (CP §6.14) — so a runner that dies between the
    /// picture and the press is refused with a stated reason rather than spawned.
    public var runners: [RunnerOption]
    /// Where this fleet stands relative to an account, when the host has said.
    ///
    /// **Optional because "we have not been told" is a fourth state**, and it is
    /// the one every installation is in on its first tick. Defaulting it to
    /// `.unlinked` would make the Mac assert "these machines are not attached to
    /// an account" before anything had checked — a claim we have not earned, and
    /// the same collapse `VaultEntryState` refuses when it keeps `revoked`
    /// distinct from `absent`.
    ///
    /// The Mac cannot link and never sets this (`DOS-fleet-account-link` §8: it
    /// holds a device credential and has no account session). It renders it.
    public var account: FleetLinkState?
    /// Which provider keys this fleet has deposited for cloud runs.
    public var vault: VaultStatus

    public init(
        version: Int = StatusSnapshot.currentVersion,
        updatedAt: Int = 0,
        online: Bool = true,
        machine: Machine = .unknown,
        runs: [Run] = [],
        budgets: [Budget] = [],
        fleet: Fleet = .empty,
        spendThisMonth: Spend? = nil,
        attention: [Attention] = [],
        runners: [RunnerOption] = [],
        account: FleetLinkState? = nil,
        vault: VaultStatus = .unreported
    ) {
        self.version = version
        self.updatedAt = updatedAt
        self.online = online
        self.machine = machine
        self.runs = runs
        self.budgets = budgets
        self.fleet = fleet
        self.spendThisMonth = spendThisMonth
        self.attention = attention
        self.runners = runners
        self.account = account
        self.vault = vault
    }

    /// Decoded field by field, for the reason `Run` already is.
    ///
    /// The synthesised decoder throws on the first missing key, and
    /// `StatusReader` degrades any throw to `.empty` — so a status file written
    /// before a field existed would not merely lack that field, it would blank
    /// the budgets, the fleet and the spend along with it. `DOS-ios-shell` found
    /// the shipped version of exactly this shape: one enum case missing from
    /// `KeyStorageState` emptied the whole Spend tab for the users who had turned
    /// sync on.
    ///
    /// Only `version` is required, because a document that does not say what it
    /// is cannot be read at all.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decode(Int.self, forKey: .version)
        updatedAt = try c.decodeIfPresent(Int.self, forKey: .updatedAt) ?? 0
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
        machine = try c.decodeIfPresent(Machine.self, forKey: .machine) ?? .unknown
        runs = try c.decodeIfPresent([Run].self, forKey: .runs) ?? []
        budgets = try c.decodeIfPresent([Budget].self, forKey: .budgets) ?? []
        fleet = try c.decodeIfPresent(Fleet.self, forKey: .fleet) ?? .empty
        spendThisMonth = try c.decodeIfPresent(Spend.self, forKey: .spendThisMonth)
        attention = try c.decodeIfPresent([Attention].self, forKey: .attention) ?? []
        runners = try c.decodeIfPresent([RunnerOption].self, forKey: .runners) ?? []
        // Both absent on every status file written before this feature, and both
        // land on the "not told" reading rather than on a confident default.
        account = try c.decodeIfPresent(FleetLinkState.self, forKey: .account)
        vault = try c.decodeIfPresent(VaultStatus.self, forKey: .vault) ?? .unreported
    }

    // MARK: - Nested shapes

    public struct Machine: Codable, Equatable, Sendable {
        public var id: String
        public var name: String
        /// Whether this Mac holds at least one provider key. Drives the popover's
        /// Keyed / Not keyed chip.
        public var keyed: Bool

        public init(id: String, name: String, keyed: Bool) {
            self.id = id
            self.name = name
            self.keyed = keyed
        }

        /// What a machine looks like before `DOS-keys-budgets` has written anything.
        public static let unknown = Machine(id: "", name: "This Mac", keyed: false)
    }

    public struct Run: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// The AI-generated title. APPS-00: a run must carry a human label from the
        /// moment it costs anything, because the ledger row is labelled with it.
        public var title: String
        /// Mono detail line: `"gemini · max"`, `"free panel · 4 CLIs"`.
        public var runner: String
        public var startedAt: Int
        /// Set once the run settles. The popover's idle variant needs it for its
        /// "Last finished 41 minutes ago" line, which is why it is in the contract
        /// rather than derived — only the writer knows when a run actually landed.
        public var finishedAt: Int?
        public var state: RunState
        public var costLow: Decimal?
        public var costHigh: Decimal?
        public var running: Int
        public var done: Int
        public var retrying: Int
        /// The dark terminal block's lines, already formatted by the writer.
        ///
        /// They live here because the shell has no other source for them: the
        /// journal is inside the run store, and `RunStoreBoundary` forbids the
        /// shell from resolving into it. A view that reached for the journal
        /// directly would be the exact coupling that file exists to prevent.
        public var lines: [RunLine]
        /// The open clarifying question, when the run is waiting on one.
        public var question: RunQuestion?
        /// Why it did not simply finish. Rendered verbatim — a stated sentence,
        /// never a code the surface has to translate.
        public var reason: String?
        /// True once any member of this run reached `running`.
        ///
        /// The discriminator DESIGN.md's "the dark terminal block appears only
        /// where a run is actually executing" actually needs. A run refused
        /// before its first spawn has journal lines — the refusal itself is one —
        /// and painting them into the block draws a terminal for a process that
        /// never existed. Defaults to `true` when a status file written before
        /// this field decodes, which is the reading that keeps every already-
        /// shipped run rendering exactly as it did.
        public var everRan: Bool
        /// Set when this run was refused **before spend**, with everything the
        /// mock's `#blocked` card needs.
        ///
        /// A value rather than a sentence to be re-parsed: the card names the
        /// provider whose limit to raise and the date the period resets, and
        /// neither can be recovered from rendered prose. Nil for every run that
        /// was not refused, and for every status file written before this
        /// existed.
        public var refusal: RunRefusal?

        public init(
            id: String, title: String, runner: String, startedAt: Int,
            finishedAt: Int? = nil,
            state: RunState, costLow: Decimal? = nil, costHigh: Decimal? = nil,
            running: Int = 0, done: Int = 0, retrying: Int = 0,
            lines: [RunLine] = [], question: RunQuestion? = nil, reason: String? = nil,
            everRan: Bool = true, refusal: RunRefusal? = nil
        ) {
            self.id = id
            self.title = title
            self.runner = runner
            self.startedAt = startedAt
            self.finishedAt = finishedAt
            self.state = state
            self.costLow = costLow
            self.costHigh = costHigh
            self.running = running
            self.done = done
            self.retrying = retrying
            self.lines = lines
            self.question = question
            self.reason = reason
            self.everRan = everRan
            self.refusal = refusal
        }

        /// Decoded field by field so a status file written by an OLDER build —
        /// one with no `lines`, no `question`, no `reason` — still decodes.
        ///
        /// The synthesised decoder would throw on the first missing key, and a
        /// throw here costs the whole snapshot: `StatusReader` degrades a decode
        /// failure to `.empty`, so one unreadable run would blank the budgets,
        /// the fleet and the spend as well. Losing everything because one field
        /// was added later is precisely the failure shape this feature exists to
        /// prevent, in miniature.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            title = try c.decode(String.self, forKey: .title)
            runner = try c.decode(String.self, forKey: .runner)
            startedAt = try c.decode(Int.self, forKey: .startedAt)
            finishedAt = try c.decodeIfPresent(Int.self, forKey: .finishedAt)
            state = try c.decode(RunState.self, forKey: .state)
            costLow = try c.decodeIfPresent(Decimal.self, forKey: .costLow)
            costHigh = try c.decodeIfPresent(Decimal.self, forKey: .costHigh)
            running = try c.decodeIfPresent(Int.self, forKey: .running) ?? 0
            done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
            retrying = try c.decodeIfPresent(Int.self, forKey: .retrying) ?? 0
            lines = try c.decodeIfPresent([RunLine].self, forKey: .lines) ?? []
            question = try c.decodeIfPresent(RunQuestion.self, forKey: .question)
            reason = try c.decodeIfPresent(String.self, forKey: .reason)
            // Absent means `true`: a run journalled before this field existed is
            // one whose block already drew, and defaulting to `false` would
            // silently delete the terminal output of every historical run.
            everRan = try c.decodeIfPresent(Bool.self, forKey: .everRan) ?? true
            refusal = try c.decodeIfPresent(RunRefusal.self, forKey: .refusal)
        }

        /// Costs are estimate bands, never quotes: a run with no band is free, and
        /// there is no code path that turns a band into a single number.
        public var costBand: CostBand {
            guard let low = costLow, let high = costHigh, high > 0 else { return .free }
            return .estimate(low: low, high: high)
        }

        public func progress(now: Date) -> RunProgress {
            let started = Date(timeIntervalSince1970: Double(startedAt) / 1000)
            return RunProgress(
                elapsed: max(0, now.timeIntervalSince(started)),
                running: running, done: done, retrying: retrying
            )
        }

        /// Live means "draw it in the Running list and breathe the menu bar".
        ///
        /// Deliberately NARROWER than `DossierKit.RunState.isLive`, which asks
        /// "may this progress without a person" and therefore counts `paused`.
        /// The two answers differ because the questions do: the offline mock
        /// draws paused runs in their own warning card rather than in the running
        /// list, and a menu bar that breathes while nothing is happening would be
        /// the product's one animation telling a lie. `RunProjection` is where the
        /// two meet and is the only place that converts between them.
        public var isLive: Bool { state == .running || state == .retrying }
    }

    /// One line of the dark terminal block.
    ///
    /// The writer formats these; the shell only paints them. That keeps the
    /// block's content in the process that actually knows what happened, and
    /// keeps the view from having to invent a timestamp for an event it did not
    /// witness.
    public struct RunLine: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// `14:09:02`, already formatted. Mono, `--term-dim` in the block.
        public var at: String
        /// `gemini`, `codex-cli`; empty for a run-level line like `merge pending`.
        public var member: String
        public var tone: LineTone
        public var text: String

        public init(id: String, at: String, member: String, tone: LineTone, text: String) {
            self.id = id
            self.at = at
            self.member = member
            self.tone = tone
            self.text = text
        }

        /// The four inks the mock's terminal block uses, and no others.
        ///
        /// There is no `info` case: DESIGN.md §2 scopes `--info` to provenance,
        /// and a run status painted in it would be the violation the design rule
        /// names. The absence is the enforcement.
        public enum LineTone: String, Codable, Equatable, Sendable, CaseIterable {
            case plain
            case dim
            case good
            case warn
            case bad
        }
    }

    /// The clarifying question a run is waiting on.
    public struct RunQuestion: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// 1-based, rendered as `Question 2 of 4`.
        public var ordinal: Int
        public var total: Int
        public var prompt: String
        public var helpText: String?
        /// The engine input this answer becomes, e.g. `decisionContext`.
        public var field: String?
        /// `Also sent to · iPhone (Luke) · answered there, it continues here`.
        public var alsoSentTo: String?

        public init(
            id: String, ordinal: Int, total: Int, prompt: String,
            helpText: String? = nil, field: String? = nil, alsoSentTo: String? = nil
        ) {
            self.id = id
            self.ordinal = ordinal
            self.total = total
            self.prompt = prompt
            self.helpText = helpText
            self.field = field
            self.alsoSentTo = alsoSentTo
        }

        public var position: String { "Question \(ordinal) of \(total)" }
    }

    /// The states a run can be in, as the shell sees them.
    ///
    /// `awaitingAnswer` and `stalled` are added by `DOS-run-lifecycle`: the brief
    /// requires a stalled run to be *"reported as stalled, distinctly from failed
    /// and from running"*, and the macOS run-failed frame draws it as its own
    /// `chip-warn` rather than as a variety of failure.
    ///
    /// **Decoding is lenient by design.** An unrecognised state decodes to
    /// `.unrecognised` rather than throwing, because a throw does not cost one
    /// run — `StatusReader` degrades any decode failure to `.empty`, so a
    /// sibling feature adding a seventh state would blank the budgets, the fleet
    /// and the spend on every older build. The version field guards a BREAKING
    /// change; a new enum case is not one, and it should not behave like one.
    public enum RunState: String, Codable, Equatable, Sendable, CaseIterable {
        case running
        case retrying
        case awaitingAnswer
        case paused
        case stalled
        case done
        case failed
        case cancelled
        /// Written by a newer sibling than this build knows. Stated, never guessed
        /// at: the surfaces say so rather than picking a state that looks close.
        case unrecognised

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = RunState(rawValue: raw) ?? .unrecognised
        }
    }

    public struct Budget: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// Display name — `"Gemini"`, `"Perplexity"`.
        public var provider: String
        public var spent: Decimal
        public var limit: Decimal
        /// `"Aug"`, `"Aug 2026"` — whatever the writer chose; the shell renders it.
        public var period: String

        public init(id: String, provider: String, spent: Decimal, limit: Decimal, period: String) {
            self.id = id
            self.provider = provider
            self.spent = spent
            self.limit = limit
            self.period = period
        }

        public var presentation: BudgetPresentation {
            BudgetPresentation.resolve(spent: spent, limit: limit)
        }
    }

    public struct Fleet: Codable, Equatable, Sendable {
        public var devices: [Device]

        public init(devices: [Device] = []) { self.devices = devices }

        public static let empty = Fleet()

        public var reachableCount: Int { devices.filter { $0.reachability == .reachable }.count }
        public var total: Int { devices.count }
    }

    public struct Device: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var reachability: DeviceReachability
        /// Mono detail: `"4 keys · 4 CLIs signed in · 2 running"`, or
        /// `"unreachable · last seen 3 days ago"`.
        public var detail: String

        public init(id: String, name: String, reachability: DeviceReachability, detail: String) {
            self.id = id
            self.name = name
            self.reachability = reachability
            self.detail = detail
        }

        /// Dimmed, never hidden.
        public var presentation: DevicePresentation { DevicePresentation.resolve(reachability) }
    }

    /// What this fleet has deposited for cloud runs, as the host last read it.
    ///
    /// Mirrors `vaultStatusResponseSchema` in `packages/contract/src/vault.ts`,
    /// minus the fields no Settings row renders. **There is no field here a
    /// plaintext could occupy**, which is the property that makes "the Mac never
    /// holds a released key" checkable rather than promised: the shell reads this
    /// file and this file has nowhere to put one.
    public struct VaultStatus: Codable, Equatable, Sendable {
        public var entries: [VaultEntry]
        /// Whether this deployment can accept a deposit at all.
        ///
        /// Optional for the reason `account` is: nil is "the host has not said",
        /// which is not the same as "it refuses". A row that showed the refusal
        /// before anything had asked would tell people their deployment cannot
        /// hold keys on the strength of never having checked.
        public var acceptingDeposits: Bool?
        /// Why not, when it is not. `VAULT_UNCONFIGURED_REASON` is the usual one.
        public var unavailableReason: String?
        /// Provider ids with a vault call on its way out right now.
        ///
        /// Not from the wire — the server cannot know a request is in flight
        /// toward it. Written by `VaultCoordinator`, which does, and rendered as
        /// a working state so a pressed button does not appear to have been
        /// ignored for the few seconds before the next read answers.
        ///
        /// A list rather than a flag: two providers can be in flight at once and
        /// only the ones that are should be dimmed.
        public var pending: [String]

        public init(
            entries: [VaultEntry] = [],
            acceptingDeposits: Bool? = nil,
            unavailableReason: String? = nil,
            pending: [String] = []
        ) {
            self.entries = entries
            self.acceptingDeposits = acceptingDeposits
            self.unavailableReason = unavailableReason
            self.pending = pending
        }

        /// Nothing has been said about the vault yet.
        public static let unreported = VaultStatus()

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            entries = try c.decodeIfPresent([VaultEntry].self, forKey: .entries) ?? []
            acceptingDeposits = try c.decodeIfPresent(Bool.self, forKey: .acceptingDeposits)
            unavailableReason = try c.decodeIfPresent(String.self, forKey: .unavailableReason)
            pending = try c.decodeIfPresent([String].self, forKey: .pending) ?? []
        }
    }

    /// One provider's position in the vault.
    public struct VaultEntry: Codable, Equatable, Sendable, Identifiable {
        /// The provider id — `"gemini"`. What an intent's payload carries.
        public var id: String
        /// Display name — `"Gemini"`. What the row shows.
        public var provider: String
        public var state: VaultEntryState
        /// Mono detail composed by the writer, as `Device.detail` is:
        /// `"Held for cloud runs · last used 2 hours ago"`.
        public var detail: String

        public init(id: String, provider: String, state: VaultEntryState, detail: String) {
            self.id = id
            self.provider = provider
            self.state = state
            self.detail = detail
        }
    }

    /// Pinned to `VAULT_ENTRY_STATES` by `VaultDisclosureTests`.
    ///
    /// `revoked` is a state and not the absence of one. Collapsing it into
    /// `absent` would return the row to a first-run reading, so a person who
    /// revoked a key deliberately would be shown "not deposited" and left to
    /// wonder whether it worked.
    public enum VaultEntryState: String, Codable, Equatable, Sendable, CaseIterable {
        case absent
        case held
        case revoked
        /// Written by a newer sibling than this build knows. `RunState`'s case,
        /// for `RunState`'s reason and one more: a plain `Decodable` enum throws
        /// on an unknown string, `StatusReader` degrades any throw to `.empty`,
        /// and so one unrecognised vault state would blank the budgets, the
        /// fleet and the spend together. That is `DOS-ios-shell`'s shipped bug.
        case unrecognised

        /// The three the wire has. `unrecognised` is this build's, not the
        /// contract's, so the fixture pin is taken over these.
        public static let wireCases: [VaultEntryState] = [.absent, .held, .revoked]

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = VaultEntryState(rawValue: raw) ?? .unrecognised
        }
    }

    /// One row of the composer's runner picker, as the host last measured it.
    ///
    /// **A read model, not a second catalogue.** `RunnerStatus` lives in
    /// `DossierRunners`, which sits above this target and cannot be imported
    /// here — the same arrangement as `Device`, which is a read model over the
    /// pairing contract. `RunnerProjection` maps one to the other and restates
    /// none of the strings: `chipTitle`, `detail` and `selectable` are read off
    /// the status rather than rebuilt from it, so there is one place that decides
    /// what "not signed in" says.
    ///
    /// `detail` is non-optional and the projection refuses to leave it empty for
    /// an unselectable row, because DESIGN.md §7's rule is that *the reason is
    /// the actionable part* — a disabled row with no reason is the failure that
    /// rule exists to prevent.
    public struct RunnerOption: Codable, Equatable, Sendable, Identifiable {
        /// `RunnerID`'s raw value. A string here rather than the enum for the
        /// same reason as above: the enum is one target up.
        public var id: String
        /// `"Claude"`, `"eve harness"` — the mock's row title.
        public var label: String
        /// `"claude-opus-5 · effort high"` — the mono line beneath it.
        public var modelLine: String
        /// Whether this row can be chosen. False never means hidden.
        public var selectable: Bool
        /// `"Signed in"`, `"Not installed"` — the chip on the right.
        public var chipTitle: String
        /// Why it cannot be used, stated. Empty only for a selectable row.
        public var detail: String
        public var tone: Tone

        public init(
            id: String, label: String, modelLine: String,
            selectable: Bool, chipTitle: String, detail: String, tone: Tone
        ) {
            self.id = id
            self.label = label
            self.modelLine = modelLine
            self.selectable = selectable
            self.chipTitle = chipTitle
            self.detail = detail
            self.tone = tone
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
            modelLine = try c.decodeIfPresent(String.self, forKey: .modelLine) ?? ""
            selectable = try c.decodeIfPresent(Bool.self, forKey: .selectable) ?? false
            chipTitle = try c.decodeIfPresent(String.self, forKey: .chipTitle) ?? ""
            detail = try c.decodeIfPresent(String.self, forKey: .detail) ?? ""
            tone = try c.decodeIfPresent(Tone.self, forKey: .tone) ?? .neutral
        }

        /// The chip's tone. Three cases and no red: a runner that cannot run is
        /// not an error, it is a fact about this Mac, and `--error` beside
        /// `--proof` would read as a second red moment on the one screen that
        /// spends its red on `Start research`.
        public enum Tone: String, Codable, Equatable, Sendable, CaseIterable {
            case ok
            case warning
            case neutral

            /// Lenient for the reason `RunState` is: an unrecognised tone must
            /// not blank the whole snapshot.
            public init(from decoder: Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Tone(rawValue: raw) ?? .neutral
            }
        }
    }

    public struct Spend: Codable, Equatable, Sendable {
        public var spent: Decimal
        public var limit: Decimal
        public var keyCount: Int

        public init(spent: Decimal, limit: Decimal, keyCount: Int) {
            self.spent = spent
            self.limit = limit
            self.keyCount = keyCount
        }

        public var presentation: BudgetPresentation {
            BudgetPresentation.resolve(spent: spent, limit: limit)
        }
    }

    public struct Attention: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var kind: Kind
        public var message: String

        public init(id: String, kind: Kind, message: String) {
            self.id = id
            self.kind = kind
            self.message = message
        }

        public enum Kind: String, Codable, Equatable, Sendable, CaseIterable {
            case budget
            case question
            case failure
            /// Something the person asked for that did not happen. An intent
            /// whose payload could not become a request, or a budget whose
            /// payload could not become a ceiling.
            case refusal
            /// A standing condition, not an error: forward progress is not
            /// leaving this Mac because nothing can carry it.
            case suppressed
            /// A progress report went out and came back badly.
            ///
            /// Its own case rather than either of the two it sits between,
            /// because collapsing it into either would state something false.
            /// Not `failure`: that means a run stopped, and the run did not —
            /// it is running fine and its progress simply did not arrive
            /// somewhere else. Not `suppressed`: that means nothing went wrong,
            /// in `RunProgressReporter`'s own words, and an error is the
            /// opposite claim.
            case delivery
            /// Written by a newer sibling than this build knows. Stated, never
            /// guessed at — the same treatment `RunState` gets, and for a sharper
            /// reason: this enum sits inside an array decoded with
            /// `decodeIfPresent`, so a throw here propagates and degrades the
            /// **entire** snapshot to `.empty`. One unknown attention row would
            /// blank the budgets, the fleet and the runs along with it, which is
            /// exactly the failure `DOS-ios-shell` shipped once already.
            ///
            /// This is what makes a case addable at all: `delivery` was added
            /// after builds carrying only the five before it had shipped, and
            /// they decode it here rather than blanking everything.
            case unrecognised

            public init(from decoder: Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Kind(rawValue: raw) ?? .unrecognised
            }
        }
    }

    // MARK: - Derived state

    /// The state the shell shows before anything has written a status file: nothing
    /// running, nothing keyed. This is a state the design already draws (the mock's
    /// idle popover and first-run screen), not an invented placeholder.
    public static let empty = StatusSnapshot()

    public var liveRuns: [Run] { runs.filter(\.isLive) }
    public var hasLiveRun: Bool { !liveRuns.isEmpty }

    /// The last run started from this Mac, if it was refused before spending.
    ///
    /// **The most recent run only.** A refusal is legible where the person asked
    /// for the thing that was refused — the composer — and the thing they asked
    /// for is the last one they started. Showing every past refusal there would
    /// turn a composer into a log, and the older ones are still in the run's own
    /// history where they happened.
    public var lastRunRefusal: Run? {
        guard let latest = runs.max(by: { $0.startedAt < $1.startedAt }),
              latest.refusal != nil else { return nil }
        return latest
    }

    /// Attention beats running in the menu bar, per the widgets mock's three states.
    ///
    /// `stalled` counts: the brief requires it to be reported distinctly, and a
    /// state whose whole meaning is "nothing further will happen on its own"
    /// that did not raise the menu bar is a state nobody would ever see.
    ///
    /// **The two clauses after the first are redundant for anything this build
    /// composed, and load-bearing for anything an older one wrote.** Every
    /// reason the dot can light now has a producer — a failed or stalled run
    /// becomes a `.failure` row, a breached budget becomes a `.budget` row — so
    /// `StatusProjectionInvariantTests` can assert that a composed snapshot has
    /// `needsAttention == !attention.isEmpty`. Reducing this to that first
    /// clause would nonetheless be a regression: a status file written before
    /// the budget producer existed carries the breach and no row, and the dot
    /// would stop lighting for it. So the clauses stay as the path for that
    /// file, and the invariant is asserted over the producer instead — which is
    /// where the gap was. A clause added here without a producer behind it fails
    /// that test.
    public var needsAttention: Bool {
        !attention.isEmpty
            || budgets.contains { $0.presentation.tone == .breached }
            || runs.contains { $0.state == .failed || $0.state == .stalled }
    }

    // MARK: - Freshness

    /// How old a snapshot may be before the shell says so.
    ///
    /// DESIGN.md's widgets mock: "Stale is stated. It says so rather than showing a
    /// stale number as current." Thirty seconds is six missed writes at lifeline's
    /// five-second cadence — long enough not to flicker, short enough that a dead
    /// writer is visible within half a minute.
    public static let freshnessWindow: TimeInterval = 30

    public enum Freshness: Equatable, Sendable {
        case fresh
        case stale(age: TimeInterval)
        /// Nothing has ever been written. Distinct from stale: there is no old
        /// number to mislabel as current, so the shell shows its empty state plainly.
        case never
    }

    public func freshness(at now: Date) -> Freshness {
        guard updatedAt > 0 else { return .never }
        let written = Date(timeIntervalSince1970: Double(updatedAt) / 1000)
        let age = now.timeIntervalSince(written)
        // A snapshot from the future is a clock skew, not a stale read.
        if age < 0 { return .fresh }
        return age > Self.freshnessWindow ? .stale(age: age) : .fresh
    }
}
