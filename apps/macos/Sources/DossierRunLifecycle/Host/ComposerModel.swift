import Foundation
import AppCore
import DossierKit
import DossierRunners

/// The New Research composer's decisions, as values.
///
/// A SwiftUI body is not an oracle. Everything the composer decides — which rows
/// exist, which are disabled and why, what the band is, whether Start can be
/// pressed, and what the intent file says — is computed here so `swift test` can
/// assert it without rendering anything.
///
/// It is a **derivation over the status file plus what the person has typed**. It
/// holds no reference to a store, performs no work, and produces a payload rather
/// than an action: the shell records intent and never executes it.
public struct ComposerModel: Equatable, Sendable {

    /// One row of the "Run on" control.
    ///
    /// Non-local machines are present, disabled, and carry the reason — DESIGN.md
    /// §7: *"an unreachable machine is dimmed, never hidden: a fleet that silently
    /// dropped a machine is how a user concludes the product is broken."* Hiding
    /// the *reachable* ones would be a worse version of the same mistake.
    public struct TargetRow: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let selectable: Bool
        /// Why not, stated. Empty only for a selectable row.
        public let reason: String
        /// Dimmed, never hidden.
        public let dimmed: Bool

        public init(id: String, name: String, selectable: Bool, reason: String, dimmed: Bool) {
            self.id = id
            self.name = name
            self.selectable = selectable
            self.reason = reason
            self.dimmed = dimmed
        }
    }

    /// The sentence a non-local row carries.
    ///
    /// True, short, and it names no ticket at a user. `RunDispatcher` executes
    /// locally by design; remote dispatch belongs to `DOS-push-transport` and
    /// `DOS-run-persistence`.
    public static let remoteTargetReason =
        "this Mac starts runs on itself — dispatching to another machine is not available yet"

    public let runners: [StatusSnapshot.RunnerOption]
    public let targets: [TargetRow]
    public let tier: RunTier
    public let question: String
    /// What the person picked, which is not necessarily what will run — a runner
    /// can stop being selectable between the pick and the press.
    public let requestedRunnerId: String?
    public let requestedTargetId: String
    private let budgets: [StatusSnapshot.Budget]
    private let standings: [ProviderStanding]

    public init(
        snapshot: StatusSnapshot,
        question: String = "",
        runnerId: String? = nil,
        tier: RunTier = .fast,
        targetId: String = IntentPayload.thisMachine,
        standings: [ProviderStanding] = []
    ) {
        self.runners = snapshot.runners
        self.tier = tier
        self.question = question
        self.requestedRunnerId = runnerId
        self.requestedTargetId = targetId
        self.budgets = snapshot.budgets
        self.standings = standings

        var rows: [TargetRow] = [
            TargetRow(
                id: IntentPayload.thisMachine,
                // The mock writes `Studio Mac — this machine`. The suffix is what
                // tells a person which of several Macs they are sitting at.
                name: "\(snapshot.machine.name) — this machine",
                selectable: true,
                reason: "",
                dimmed: false
            ),
        ]
        rows += snapshot.fleet.devices.map { device in
            TargetRow(
                id: device.id,
                name: device.name,
                selectable: false,
                reason: Self.remoteTargetReason,
                dimmed: true
            )
        }
        self.targets = rows
    }

    // MARK: - What will actually run

    /// The first row that can be used. Nil when none can.
    public var firstSelectableRunnerId: String? {
        runners.first(where: \.selectable)?.id
    }

    /// The runner a press would start.
    ///
    /// A requested runner that is no longer selectable does **not** silently fall
    /// back to another one — the person chose an engine and quietly running a
    /// different one is the shape `RunnerGuard` exists to refuse. It resolves to
    /// nil, Start is disabled, and the row says why.
    public var resolvedRunnerId: String? {
        guard let requested = requestedRunnerId else { return firstSelectableRunnerId }
        return runners.first { $0.id == requested && $0.selectable }?.id
    }

    private var resolvedDescriptor: RunnerDescriptor? {
        resolvedRunnerId.flatMap(RunnerID.init(rawValue:)).map(RunnerCatalogue.descriptor(for:))
    }

    public var resolvedTargetId: String {
        targets.first { $0.id == requestedTargetId && $0.selectable }?.id
            ?? IntentPayload.thisMachine
    }

    // MARK: - Before you spend

    /// The band. `nil` only when no runner can run, because a cost with no engine
    /// behind it would be a number about nothing.
    public var estimate: AppCore.CostBand? {
        resolvedDescriptor.map { ResearchEstimate.band(tier: tier, billing: $0.billing) }
    }

    /// Why the band reads as it does, in the runner's own dated words.
    public var estimateNote: String? {
        resolvedDescriptor.map(ResearchEstimate.note(for:))
    }

    /// The remaining budget for the key this run would actually spend.
    ///
    /// Shown only for a run that draws on a **provider key**, and only when a
    /// budget names that provider. A subscription CLI spends no key, so a budget
    /// line beside it would be a number about a different pocket.
    ///
    /// The provider comes from `RunnerFunding`, not from matching the runner's
    /// label against the budget's name. That match was a substring test in both
    /// directions and it **failed for the only metered runner in the catalogue**:
    /// `"vercel ai sdk"` and `"vercel ai gateway"` contain each other in neither
    /// direction, so this row — the one number a person checks before spending —
    /// was silently absent exactly where it mattered. A guess that is wrong for
    /// its only real case is not a fallback, so it is gone rather than kept
    /// behind the mapping.
    ///
    /// Where nothing matches, the row is omitted rather than filled with the
    /// nearest number.
    public var budgetRemaining: StatusSnapshot.Budget? {
        guard let runner = resolvedRunnerId.flatMap(RunnerID.init(rawValue:)),
              let provider = RunnerFunding.provider(for: runner) else {
            return nil
        }
        let descriptor = Providers.descriptor(provider)
        return budgets.first { budget in
            let named = budget.provider.lowercased()
            return named == provider.rawValue || named == descriptor.label.lowercased()
        }
    }

    // MARK: - Whether the button can be pressed

    /// Trimmed, and bounded where `packages/contract` bounds it.
    public var trimmedQuestion: String {
        String(
            question.trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(IntentPayload.maximumQuestionLength)
        )
    }

    /// The refusal a press would produce, said before the press.
    ///
    /// A different state from a run that **was** refused, and reachable from a
    /// different place — so it gets its own answer here rather than the run
    /// surface growing a second job. It draws the same card, because it is the
    /// same refusal one moment earlier.
    ///
    /// It asks `BudgetGuard.decide`, the one verdict, over the band
    /// `ResearchEstimate` already produced for the card above it. Re-deriving
    /// either would be a second opinion about money, and the two would disagree
    /// the first time a tier changed.
    ///
    /// Nil when nothing would refuse: no runner resolved, no provider funds it,
    /// or no ceiling names that provider. `standings` is empty for every caller
    /// with no host to ask, which is the same "nothing supplied, nothing refused"
    /// arrangement `RunHost.budgetLimits` has.
    public var spendRefusal: RunRefusal? {
        guard let runnerId = resolvedRunnerId,
              let runner = RunnerID(rawValue: runnerId),
              let provider = RunnerFunding.provider(for: runner) else { return nil }

        let cents = ResearchEstimate.cents(
            tier: tier, billing: RunnerCatalogue.descriptor(for: runner).billing
        )
        let decision = BudgetGuard.decide(
            standings: standings,
            estimateLowUsd: Double(cents.low) / 100,
            estimateHighUsd: Double(cents.high) / 100,
            requested: [provider]
        )
        guard case let .refused(refusals, message) = decision,
              let refusal = refusals.first else { return nil }

        return RunRefusal(
            headline: message,
            detail: refusal.message,
            providerId: refusal.provider.rawValue,
            providerLabel: refusal.providerLabel,
            resetLabel: refusal.periodResetLabel
        )
    }

    /// The card this composer draws when a press would be refused.
    public var refusalCard: RefusalCardModel? {
        spendRefusal.map { RefusalCardModel(moment: .wouldBeRefused, refusal: $0) }
    }

    /// Why Start is disabled, when it is. Nil means it can be pressed.
    ///
    /// A reason rather than a bare boolean: a button that is grey for a cause
    /// nobody states is the same defect as a runner row that is dimmed for one.
    ///
    /// The budget rung is **last** deliberately. Somebody with no CLI signed in
    /// should be told that first — it is the thing they can act on — and a
    /// refusal about a ceiling on a machine that can run nothing at all would
    /// answer a question they had not reached.
    public var startBlockedReason: String? {
        if runners.isEmpty {
            return "This Mac has not checked which engines are installed yet."
        }
        if resolvedRunnerId == nil {
            return requestedRunnerId == nil
                ? "No runner on this Mac can start a run. Sign in to a CLI, or add a Vercel key."
                : "That runner cannot be started right now. Choose another."
        }
        if trimmedQuestion.isEmpty {
            return "Type a question first."
        }
        if let refusal = spendRefusal {
            return refusal.headline
        }
        return nil
    }

    public var canStart: Bool { startBlockedReason == nil }

    // MARK: - What gets written

    /// The intent payload, or nil when Start could not be pressed.
    ///
    /// Four keys. None of them is money — see `IntentPayload`.
    public var payload: [String: String]? {
        guard canStart, let runner = resolvedRunnerId else { return nil }
        return [
            IntentPayload.question: trimmedQuestion,
            IntentPayload.runner: runner,
            IntentPayload.tier: tier.rawValue,
            IntentPayload.targetId: resolvedTargetId,
        ]
    }

    // MARK: - The accent budget, declared

    /// DESIGN.md §2 allows one filled red per viewport and this screen spends it
    /// on `Start research`. Declared as a value so the suite asserts a number
    /// rather than a screenshot; `RunnerPicker` already declares none, which is
    /// why its selection mark is ink.
    public static var accentBudget: AccentBudget {
        var budget = AccentBudget()
        budget.declareFilledRed("Start research")
        return budget
    }
}
