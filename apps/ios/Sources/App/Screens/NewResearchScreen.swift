import SwiftUI
import DossierKit

/// The composer. **Nothing spends yet**, and the eyebrow says so.
///
/// The cost band sits above the button, never after it — a person should know
/// what a press costs before they are looking at the thing that costs it. It is
/// a band and it says so on the screen: `A band, not a quote.`
struct NewResearchScreen: View {
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: AppStore

    @State private var question = ""
    @State private var targetId = DispatchGuard.cloudTargetId
    @State private var tier: RunTier = .fast
    @State private var refusal: String?
    @State private var starting = false

    var body: some View {
        Screen(.newResearch, eyebrow: "Nothing spends yet") {
            TextEditor(text: $question)
                .font(theme.chrome)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 96)
                .padding(Spacing.xs)
                .background(theme.paper)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.ruleStrong, lineWidth: 1)
                )
                .accessibilityLabel("Research question")

            picker(label: "Run on") {
                Picker("Run on", selection: $targetId) {
                    Text("Cloud — recommended").tag(DispatchGuard.cloudTargetId)
                    ForEach(store.fleet.value?.devices.filter { $0.kind.capabilities.acceptsWork } ?? []) {
                        Text($0.name).tag($0.id)
                    }
                }
            }

            picker(label: "Depth") {
                Picker("Depth", selection: $tier) {
                    Text("fast — 4–20 min").tag(RunTier.fast)
                    Text("max — 10–60 min").tag(RunTier.max)
                }
            }

            estimate

            if let refusal {
                Notice(chip: "Not started", title: "The run was refused",
                       detail: refusal, tone: .error)
            }

            // The one filled red on this viewport.
            ActionButton("Start research", style: .proof) { Task { await start() } }
                .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || starting)
        }
    }

    private var estimate: some View {
        Card {
            HStack {
                Text("Estimated").font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                Spacer()
                Text(band.formatted).font(theme.mono).foregroundStyle(theme.ink)
            }
            if let available = availableCredits {
                HStack {
                    Text("Credits left").font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                    Spacer()
                    Text(Money.format(available)).font(theme.mono).foregroundStyle(theme.ink)
                }
            }
            Text("A band, not a quote.")
                .font(theme.monoLabel)
                .foregroundStyle(theme.inkFaint)
                .padding(.top, Spacing.xxs)
        }
    }

    /// The band comes from the kit's own tier estimates, which is the same table
    /// the engine bills against. There is no code path here that can turn it
    /// into a single figure.
    private var band: CostBand {
        let estimate = Credits.tierEstimates[tier] ?? (lowUsd: 1, highUsd: 3)
        return CostBand(lowUsd: estimate.lowUsd, highUsd: estimate.highUsd)
    }

    private var availableCredits: Cents? {
        guard case let .loaded(view) = store.credits, case let .entitled(entitled) = view else {
            return nil
        }
        return entitled.balance.availableCents
    }

    @ViewBuilder
    private func picker<Content: View>(label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Lab(label)
            content()
                .pickerStyle(.menu)
                .frame(maxWidth: .infinity, minHeight: Layout.minimumTarget, alignment: .leading)
                .padding(.horizontal, Spacing.xs)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.ruleStrong, lineWidth: 1)
                )
        }
    }

    private func start() async {
        starting = true
        defer { starting = false }
        switch await store.startRun(question: question, targetId: targetId,
                                    tier: tier, skipInterview: false) {
        case .success:
            dismiss()
        case let .failure(error):
            refusal = error.message
        }
    }
}

/// The `/dossier-report` interview, on the phone.
///
/// **No red on this viewport**, and that is a decision rather than an oversight:
/// the whole claim of this screen is that nothing has spent, and a proof-red
/// primary would contradict the chip directly above it. `Next` is ink.
struct ClarifyingQuestionScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    let question: ClarifyingQuestion
    let onSkip: () -> Void

    @State private var answer = ""

    var body: some View {
        Screen(.clarifyingQuestion, eyebrow: question.position) {
            Chip("Free · nothing has spent", tone: .info)

            Text(question.prompt)
                .font(theme.font(.chrome, size: TypeScale.question, weight: .semibold))
                .foregroundStyle(theme.ink)
                .fixedSize(horizontal: false, vertical: true)

            if let help = question.helpText {
                Text(help).font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
            }

            TextEditor(text: $answer)
                .font(theme.chrome)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 96)
                .padding(Spacing.xs)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.ruleStrong, lineWidth: 1)
                )
                .accessibilityLabel("Your answer")

            ActionButton("Next", style: .primary) {
                Task {
                    try? await store.api.answerQuestion(questionId: question.id, answer: answer)
                    await store.refreshRuns()
                }
            }
            .disabled(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            ActionButton("Skip the rest and run", style: .ghost, action: onSkip)
        }
    }
}
