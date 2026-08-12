import SwiftUI
import AppCore
import DossierKit
import DossierRunLifecycle
import DossierRunners

/// The mock's New Research frame.
///
/// The screen this whole product was missing: twenty-one items shipped and none
/// of them could be told to run research, because `Intent.startResearch` carried
/// an empty payload and this is what fills it.
///
/// ## Two rules it is built around
///
/// **The cost band sits before the button** — in source order as well as on
/// screen. The mock's own note is *"shown before anything spends"*, and a person
/// should know what a press costs while they are deciding, not while they are
/// looking at the thing that costs it.
///
/// **One filled red.** `Start research` is it. The runner picker's selection mark
/// is ink and declares no budget, the sidebar's active row stays ink, and
/// `ComposerModel.accentBudget` states the number the suite asserts.
///
/// It draws no terminal block. It causes one to be drawn, elsewhere, by a real
/// child — which is the only condition under which DESIGN.md §1 allows one.
public struct NewResearchView: View {
    @Environment(\.theme) private var theme

    private let snapshot: StatusSnapshot
    private let onStart: ([String: String]) -> Void
    /// The standings a press would be decided against. Empty for a caller with
    /// no host to ask, which is the same "nothing supplied, nothing refused"
    /// arrangement `RunHost.budgetLimits` has.
    private let standings: [ProviderStanding]
    private let onWayOut: (RefusalCardModel.WayOut) -> Void

    @State private var question = ""
    @State private var runnerId: String?
    @State private var targetId = IntentPayload.thisMachine
    @State private var tier: RunTier = .fast

    public init(
        snapshot: StatusSnapshot,
        standings: [ProviderStanding] = [],
        onWayOut: @escaping (RefusalCardModel.WayOut) -> Void = { _ in },
        onStart: @escaping ([String: String]) -> Void
    ) {
        self.snapshot = snapshot
        self.standings = standings
        self.onWayOut = onWayOut
        self.onStart = onStart
    }

    private var model: ComposerModel {
        ComposerModel(
            snapshot: snapshot,
            question: question,
            runnerId: runnerId,
            tier: tier,
            targetId: targetId,
            standings: standings
        )
    }

    /// What the picker marks, which is what would actually run.
    ///
    /// Bound to `resolvedRunnerId` rather than to the raw `@State`, because
    /// before anybody touches the picker the state is nil and the model falls
    /// back to the first usable row. Binding the raw value would leave that row
    /// unmarked while the card beneath it priced *that runner's* billing — a
    /// screen quietly estimating for an engine it is not showing as chosen.
    private var pickerSelection: Binding<String?> {
        Binding(
            get: { model.resolvedRunnerId },
            set: { runnerId = $0 }
        )
    }

    public var body: some View {
        ScrollView { formContent }
    }

    /// The composer's own content, without the scroll view around it.
    ///
    /// Split out so `ResearchSection` can stack the run-in-flight cards above it
    /// inside **one** scroll view. A `ScrollView` nested in a `ScrollView` gives
    /// the inner one unbounded height, and the composer would scroll inside a
    /// scrolling section.
    ///
    /// Internal, and no new initialiser parameter: adding a defaulted parameter
    /// to this `init` would change its mangled signature and every compiled
    /// caller would fail at *link* time naming an init that still reads
    /// correctly (CLAUDE.md — it has fired four times here).
    @ViewBuilder
    var formContent: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
                // What happened to the last thing started here, when it was
                // refused before spending. A refusal is legible where the person
                // asked for the thing that was refused — and this is where they
                // asked. The most recent run only: a composer that listed every
                // past refusal would be a log.
                if let refused = snapshot.lastRunRefusal, let refusal = refused.refusal {
                    RefusalCard(
                        model: RefusalCardModel(moment: .refused, refusal: refusal),
                        onWayOut: onWayOut
                    )
                }

                questionField

                // The mock's two-column block: the picker on the left, the two
                // selects and the estimate card on the right.
                HStack(alignment: .top, spacing: Spacing.md) {
                    RunnerPicker(options: model.runners, selection: pickerSelection)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        runOn
                        depth
                        // Before the button, and before it in this file too.
                        estimateCard
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                actions
        }
        .padding(Spacing.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Question

    private var questionField: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Lab("Question")
            TextEditor(text: $question)
                .font(theme.chrome)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 72)
                .padding(Spacing.xs)
                // The one sanctioned white in the system is a form field's fill
                // (DESIGN.md §2), and `theme.paper` is what carries it in both
                // schemes — a literal white would invert wrongly in dark.
                .background(theme.paper)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.ruleStrong, lineWidth: 1)
                )
                .accessibilityLabel("Research question")
        }
    }

    // MARK: - Run on, and Depth

    private var runOn: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Lab("Run on")
            Picker("Run on", selection: $targetId) {
                ForEach(model.targets) { target in
                    Text(target.name).tag(target.id)
                        // Dimmed, never hidden. A machine that cannot take work
                        // stays in the list; removing it is how a person concludes
                        // their fleet is broken.
                        .disabled(!target.selectable)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .accessibilityLabel("Run on")

            // The reason, once, under the control — rather than repeated on every
            // row where the menu would truncate it.
            if model.targets.contains(where: { !$0.selectable }) {
                Text(ComposerModel.remoteTargetReason)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var depth: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Lab("Depth")
            Picker("Depth", selection: $tier) {
                // The contract's own option strings — `formatTier` in
                // `packages/contract` writes exactly these, and the iOS composer
                // draws the same two.
                Text("fast — 4–20 min").tag(RunTier.fast)
                Text("max — 10–60 min").tag(RunTier.max)
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .accessibilityLabel("Depth")
        }
    }

    // MARK: - Before you spend

    private var estimateCard: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Lab("Before you spend")

            if let estimate = model.estimate {
                row("Estimated", estimate.formatted)
            }
            if let budget = model.budgetRemaining {
                // `Money`-free on purpose: `StatusSnapshot.Budget` carries
                // `Decimal`, and the meter's own presentation owns the arithmetic.
                row("\(budget.provider) budget left", Self.remaining(budget))
            }
            if let note = model.estimateNote {
                Text(note)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.xxs)
            }
            Text(ResearchEstimate.bandDisclaimer)
                .font(theme.mono)
                .foregroundStyle(theme.inkFaint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.paperShade)
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card).strokeBorder(theme.rule, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
            Spacer(minLength: Spacing.xs)
            // Every number is mono (DESIGN.md §3).
            Text(value)
                .font(theme.monoSmall)
                .foregroundStyle(theme.ink)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label), \(value)")
    }

    static func remaining(_ budget: StatusSnapshot.Budget) -> String {
        let left = max(0, budget.limit - budget.spent)
        return Money.format(Int((left as NSDecimalNumber).doubleValue * 100), .exact)
    }

    // MARK: - Actions

    private var actions: some View {
        VStack(alignment: .trailing, spacing: Spacing.xs) {
            // The refusal a press WOULD produce, said before the press and beside
            // the button that would produce it. The same card the run surface
            // draws, because it is the same refusal one moment earlier.
            if let card = model.refusalCard {
                RefusalCard(model: card, onWayOut: onWayOut)
            }

            // The reason Start cannot be pressed, stated. A grey button with no
            // cause is the same defect as a dimmed runner row with no reason.
            if let blocked = model.startBlockedReason {
                Text(blocked)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkMuted)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }

            HStack {
                Spacer()
                // This viewport's one filled red.
                ShellButton("Start research", style: .proof) {
                    guard let payload = model.payload else { return }
                    onStart(payload)
                    question = ""
                }
                .disabled(!model.canStart)
                .opacity(model.canStart ? 1 : RunnerRowPresentation.dimmed)
                .fixedSize()
            }
        }
    }
}
