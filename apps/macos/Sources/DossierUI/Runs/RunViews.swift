import SwiftUI
import AppCore
import DossierRunLifecycle
import DossierKit

/// The dark terminal block — DESIGN.md §1's one dark object.
///
/// It appears **only where a run is actually executing**, which is why it takes a
/// `StatusSnapshot.Run` rather than a list of strings: a caller cannot render one
/// without having a run to render it for. The design note warns that this block
/// is the most likely thing in the product to metastasise, and the cheapest guard
/// is to make the decorative use impossible to write.
public struct RunTerminalBlock: View {
    @Environment(\.theme) private var theme
    private let run: StatusSnapshot.Run
    private let header: String

    public init(run: StatusSnapshot.Run, header: String) {
        self.run = run
        self.header = header
    }

    private func colour(_ tone: StatusSnapshot.RunLine.LineTone) -> Color {
        switch tone {
        // The block's OWN inks, never the paper-ground semantics: `semantic(.ok)`
        // is `#1F7A4D` in the light scheme and measures 3.28:1 on `#17181A`.
        case .plain: return Color(theme.palette.terminalInk)
        case .dim: return Color(theme.palette.terminalDim)
        case .good: return Color(theme.palette.terminalGood)
        case .warn: return Color(theme.palette.terminalEmphasis)
        case .bad: return Color(theme.palette.terminalBad)
        }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            HStack(spacing: Spacing.xs) {
                if run.isLive { StatusDot(.live) }
                Text(header)
                    .font(theme.monoSmall)
                    .foregroundStyle(Color(theme.palette.terminalDim))
            }
            .padding(.bottom, Spacing.xxs)

            ForEach(run.lines) { line in
                HStack(alignment: .top, spacing: Spacing.xs) {
                    Text(line.at)
                        .font(theme.monoSmall)
                        .foregroundStyle(Color(theme.palette.terminalDim))
                    if !line.member.isEmpty {
                        Text(line.member)
                            .font(theme.monoSmall)
                            .foregroundStyle(Color(theme.palette.terminalInk))
                            .frame(width: 92, alignment: .leading)
                    }
                    Text(line.text)
                        .font(theme.monoSmall)
                        .foregroundStyle(colour(line.tone))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(theme.palette.terminalGround))
        .clipShape(RoundedRectangle(cornerRadius: Radius.control))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Run output for \(run.title)")
    }
}

/// The run-in-flight surface.
///
/// **No percentage.** Progress is the pulsing dot and the mono elapsed counter,
/// and there is no field on `RunProgress` that could supply one even if a view
/// wanted it. A 4–60 minute job that fakes a percentage is lying (DESIGN.md §5).
public struct RunInFlightView: View {
    @Environment(\.theme) private var theme
    private let run: StatusSnapshot.Run
    private let now: Date
    private let onStop: () -> Void

    public init(run: StatusSnapshot.Run, now: Date = Date(), onStop: @escaping () -> Void = {}) {
        self.run = run
        self.now = now
        self.onStop = onStop
    }

    private var elapsed: String {
        ElapsedFormat.clock(run.progress(now: now).elapsed)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            HStack(alignment: .top) {
                HStack(alignment: .top, spacing: Spacing.xs) {
                    StatusDot(run.isLive ? .live : .warn)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(run.title)
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text(run.runner)
                            .font(theme.monoSmall)
                            .foregroundStyle(theme.inkFaint)
                    }
                }
                Spacer(minLength: Spacing.md)
                VStack(alignment: .trailing, spacing: 2) {
                    // The big mono number. The only quantity a live run can state
                    // honestly, and it is a duration rather than a fraction.
                    Text(elapsed)
                        .font(theme.font(.numeric, size: 20))
                        .foregroundStyle(theme.ink)
                        .monospacedDigit()
                    Text("elapsed · \(run.costBand.formatted)")
                        .font(theme.monoSmall)
                        .foregroundStyle(theme.inkFaint)
                }
            }

            if run.everRan, !run.lines.isEmpty {
                RunTerminalBlock(run: run, header: "research_status · \(run.id)")
            }

            HStack(spacing: Spacing.xs) {
                Chip("\(run.running) running", tone: .neutral, dot: run.running > 0)
                if run.done > 0 { Chip("\(run.done) done", tone: .ok) }
                // A retrying member is a WARNING, not an error. The mock says so
                // in words directly beneath this row.
                if run.retrying > 0 { Chip("\(run.retrying) retrying", tone: .warning) }
            }

            if let reason = run.reason, !reason.isEmpty {
                Text(reason)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
            }

            HStack {
                Spacer()
                // The one red fill on this viewport is spent nowhere here: the
                // primary action on a running screen is Stop, and stopping work
                // is not the moment for the accent (DESIGN.md §2).
                ShellButton("Stop", style: .ghost, action: onStop)
            }

            Text("A retrying member is a warning, not a failure — it parks and resumes when capacity frees.")
                .font(theme.monoSmall)
                .foregroundStyle(theme.inkFaint)
        }
        .padding(Spacing.lg)
    }
}

/// The clarifying-questions surface — the `/dossier-report` interview, in-app.
public struct ClarifyingQuestionView: View {
    @Environment(\.theme) private var theme
    private let question: StatusSnapshot.RunQuestion
    @Binding private var answer: String
    private let onNext: () -> Void
    private let onSkip: () -> Void

    public init(
        question: StatusSnapshot.RunQuestion,
        answer: Binding<String>,
        onNext: @escaping () -> Void = {},
        onSkip: @escaping () -> Void = {}
    ) {
        self.question = question
        self._answer = answer
        self.onNext = onNext
        self.onSkip = onSkip
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            // Stated, not implied: the interview is free, and saying so is what
            // makes a person willing to spend a minute on it.
            Chip("Free · nothing has spent yet", tone: .info)

            Text(question.prompt)
                .font(theme.font(.chrome, size: 20, weight: .medium))
                .foregroundStyle(theme.ink)

            if let help = question.helpText {
                Text(help)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .frame(maxWidth: 520, alignment: .leading)
            }

            TextEditor(text: $answer)
                .font(theme.chrome)
                .frame(minHeight: 64)
                .padding(Spacing.xs)
                .background(theme.paper)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.rule, lineWidth: 1)
                )
                .accessibilityLabel(question.prompt)

            HairlineDivider()

            HStack {
                Lab(question.position)
                Spacer()
                ShellButton("Skip the rest", style: .text, action: onSkip)
                ShellButton("Next", style: .primary, action: onNext)
            }

            if let alsoSentTo = question.alsoSentTo {
                Text(alsoSentTo)
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkFaint)
            }
        }
        .padding(Spacing.lg)
    }
}

/// A run that stopped without producing a report.
///
/// Stalled and failed are drawn by the same view because the mock draws them the
/// same way — a warning chip, the reason, and what it cost — and differ only in
/// the word and in whether starting again is offered. What is NOT offered on a
/// committed run is an automatic retry: it would buy a second report.
public struct RunStoppedView: View {
    @Environment(\.theme) private var theme
    private let run: StatusSnapshot.Run
    private let committedNote: String?
    private let onStartAgain: () -> Void

    public init(
        run: StatusSnapshot.Run,
        committedNote: String? = nil,
        onStartAgain: @escaping () -> Void = {}
    ) {
        self.run = run
        self.committedNote = committedNote
        self.onStartAgain = onStartAgain
    }

    /// Internal rather than private so the suite can assert the word itself.
    /// The previous test compared two `Mirror` descriptions, which are just the
    /// type name — it could not have failed however wrong this got.
    var label: String {
        switch run.state {
        case .stalled: return "Stalled"
        case .cancelled: return "Stopped"
        case .unrecognised: return "State not recognised"
        default: return "Failed"
        }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            HStack {
                HStack(spacing: Spacing.xs) {
                    StatusDot(.warn)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(run.title)
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        if let finishedAt = run.finishedAt {
                            Text("stopped after \(ElapsedFormat.words(Double(finishedAt - run.startedAt) / 1000))")
                                .font(theme.monoSmall)
                                .foregroundStyle(theme.inkFaint)
                        }
                    }
                }
                Spacer()
                // A warning chip, never a filled red bar: `--error` beside
                // `--proof` reads as a second red moment (DESIGN.md §7).
                Chip(label, tone: .warning)
            }

            // `everRan`, not `lines.isEmpty`. A run refused before its first
            // spawn HAS lines — the refusal is one of them — and painting them
            // into the dark block draws a terminal for a process that never
            // existed. DESIGN.md reserves the block for a run that is actually
            // executing, and this is the condition that says which runs those are.
            if run.everRan, !run.lines.isEmpty {
                RunTerminalBlock(run: run, header: "research_tail · \(run.id)")
            }

            if let reason = run.reason, !reason.isEmpty {
                Text(reason)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
            }

            if let committedNote {
                Text(committedNote)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
            }

            HStack(spacing: Spacing.xs) {
                ShellButton("Start again", style: .ghost, action: onStartAgain)
            }
        }
        .padding(Spacing.lg)
    }
}

/// Offline. Paused, not failed.
///
/// Inherited from lifeline, and stated in the mock's own words: the internet
/// dropping costs you nothing.
public struct RunsPausedView: View {
    @Environment(\.theme) private var theme
    private let pausedCount: Int

    public init(pausedCount: Int) { self.pausedCount = pausedCount }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Chip("Paused — offline", tone: .warning)
            Text("\(pausedCount) run\(pausedCount == 1 ? "" : "s") paused")
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)
            Text("They resume on their own when the connection returns. Nothing is lost and nothing is re-charged.")
                .font(theme.chrome)
                .foregroundStyle(theme.inkSecondary)
        }
        .padding(Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.wash(.warning))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card)
                .strokeBorder(theme.semantic(.warning), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
    }
}

/// The two elapsed forms, bridged to the shell's `RunProgress`.
///
/// The formatting rules live in `DossierKit` and are pinned to the TypeScript by
/// shared fixtures; this is only the call. Re-deriving `12:04` here would put a
/// fourth copy of the format in the product.
public enum ElapsedFormat {
    public static func clock(_ interval: TimeInterval) -> String {
        Elapsed.format(interval, .clock)
    }

    public static func words(_ interval: TimeInterval) -> String {
        Elapsed.format(interval, .words)
    }
}
