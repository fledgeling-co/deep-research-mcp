import SwiftUI
import DossierKit

// The mock's primitives, one type each. Every one is driven by a decision made
// in `DossierKit` or in `Metrics.swift` rather than by a boolean invented at the
// call site — which is what makes the design rules assertable instead of merely
// stated.
//
// `BudgetMeter` is deliberately absent from this file: `DossierKit` already
// ships one whose `BudgetMeterStyle` has no red case to select, and re-drawing a
// meter here would be re-deriving the rule DESIGN.md §7 calls the single easiest
// thing on the spend screen to get wrong.

/// The mock's `.lab` — mono, 11pt, uppercase, tracked +0.08em, `--ink-faint`.
struct Lab: View {
    @Environment(\.theme) private var theme
    private let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text.uppercased())
            .font(theme.monoLabel)
            .tracking(TypeScale.monoLabelTracking * TypeScale.caption)
            .foregroundStyle(theme.inkFaint)
    }
}

/// The mock's `.nav` block — a mono uppercase eyebrow over a 20pt title.
///
/// It sits inside the safe area, which on the reference frame puts its first
/// pixel below the Dynamic Island. Nothing here is load-bearing above that line.
struct NavHeader: View {
    @Environment(\.theme) private var theme
    private let eyebrow: String
    private let title: String

    init(eyebrow: String, title: String) {
        self.eyebrow = eyebrow
        self.title = title
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Lab(eyebrow)
            Text(title)
                .font(theme.navTitle)
                .foregroundStyle(theme.ink)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.md)
        .padding(.bottom, Spacing.xs)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The mock's `.dot`, breathing.
///
/// `DossierKit.StatusDot` is the widget's version and cannot animate — a widget
/// process does not run an animation loop. This one does, and under Reduce
/// Motion it becomes a static filled dot: the state stays legible, it simply
/// stops moving (DESIGN.md §5). The animation is declared on the only selector
/// that carries one, so there is no wildcard to lose the cascade to.
struct PulsingDot: View {
    @Environment(\.theme) private var theme
    @State private var dimmed = false

    private let state: DotState
    private let size: Double

    init(_ state: DotState, size: Double = 7) {
        self.state = state
        self.size = size
    }

    var body: some View {
        Circle()
            .fill(colour)
            .frame(width: size, height: size)
            .opacity(dimmed ? 0.25 : 1)
            .onAppear {
                guard state == .live, !theme.reduceMotion else { return }
                withAnimation(
                    .easeInOut(duration: Motion.breathPeriod / 2).repeatForever(autoreverses: true)
                ) { dimmed = true }
            }
            .accessibilityHidden(true)
    }

    private var colour: Color {
        switch state {
        case .live: return theme.proof
        case .ok: return theme.semantic(.ok)
        case .warn: return theme.semantic(.warning)
        case .none: return theme.inkFaint
        }
    }
}

/// The mock's `.chip` — mono, uppercase, pill, hairline. Always carries a label,
/// never colour alone.
struct Chip: View {
    @Environment(\.theme) private var theme

    private let title: String
    private let tone: SemanticTone?
    private let dot: DotState?

    init(_ title: String, tone: SemanticTone? = nil, dot: DotState? = nil) {
        self.title = title
        self.tone = tone
        self.dot = dot
    }

    var body: some View {
        HStack(spacing: 4) {
            if let dot { PulsingDot(dot, size: 6) }
            Text(title.uppercased())
                .font(theme.monoLabel)
                .tracking(TypeScale.chipTracking * TypeScale.caption)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .foregroundStyle(tone.map { theme.ink(on: $0) } ?? theme.inkSecondary)
        .background(tone.map { theme.wash($0) } ?? Color.clear)
        .overlay(
            Capsule().strokeBorder(tone.map { theme.semantic($0) } ?? theme.ruleStrong, lineWidth: 1)
        )
        .clipShape(Capsule())
    }
}

/// The mock's `.btn`, at iOS's 44pt floor rather than the design system's 36px.
struct ActionButton: View {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    enum Style {
        /// `--proof` filled. **One per viewport** — and `IOSScreen` declares
        /// which one, so the budget is checkable without rendering anything.
        case proof
        /// Ink filled. The primary verb on a screen that has already spent its
        /// red, or on one that spends none.
        case primary
        /// `--paper-deep` on a strong hairline.
        case ghost
    }

    private let title: String
    private let style: Style
    private let action: () -> Void

    init(_ title: String, style: Style = .ghost, action: @escaping () -> Void) {
        self.title = title
        self.style = style
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(theme.chrome)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, Spacing.md)
                .frame(minHeight: Layout.minimumTarget)
                .foregroundStyle(foreground)
                .background(background)
                .overlay(Capsule().strokeBorder(border, lineWidth: 1))
                .clipShape(Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1 : 0.5)
    }

    private var foreground: Color {
        switch style {
        case .proof: return theme.onProof
        case .primary: return theme.paper
        case .ghost: return theme.ink
        }
    }

    private var background: Color {
        switch style {
        case .proof: return theme.proof
        case .primary: return theme.ink
        case .ghost: return theme.paperDeep
        }
    }

    private var border: Color {
        style == .ghost ? theme.ruleStrong : .clear
    }
}

/// A hairline-ruled row. The proof desk rules a line between ledger rows,
/// between runs, under headers, between sources.
struct HairlineRow<Content: View>: View {
    @Environment(\.theme) private var theme
    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Spacing.xs) { content() }
                .frame(minHeight: Layout.minimumTarget)
                .padding(.vertical, Spacing.xxs)
            Rectangle().fill(theme.rule).frame(height: 1)
        }
    }
}

/// A hairline card. Elevation is borders first; a resting element gets no shadow.
struct Card<Content: View>: View {
    @Environment(\.theme) private var theme
    private let tone: SemanticTone?
    private let content: () -> Content

    init(tone: SemanticTone? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.tone = tone
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Spacing.sm)
            .background(tone.map { theme.wash($0) } ?? theme.paperShade)
            .overlay(
                RoundedRectangle(cornerRadius: Radius.card)
                    .strokeBorder(tone.map { theme.semantic($0) } ?? theme.rule, lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Radius.card))
    }
}

/// The mock's `.empty` — a dashed block that says what will appear and why it is
/// worth starting, rather than "nothing here".
struct EmptyBlock: View {
    @Environment(\.theme) private var theme

    private let label: String
    private let body_: String
    private let actionTitle: String?
    private let action: (() -> Void)?

    init(label: String, body: String, actionTitle: String? = nil, action: (() -> Void)? = nil) {
        self.label = label
        self.body_ = body
        self.actionTitle = actionTitle
        self.action = action
    }

    var body: some View {
        VStack(spacing: Spacing.sm) {
            Lab(label)
            Text(body_)
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .multilineTextAlignment(.center)
            if let actionTitle, let action {
                ActionButton(actionTitle, style: .proof, action: action)
                    .fixedSize()
            }
        }
        .padding(.vertical, Spacing.xl)
        .padding(.horizontal, Spacing.md)
        .frame(maxWidth: .infinity)
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card)
                .strokeBorder(theme.ruleStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
        )
    }
}

/// What the app shows when it is telling the truth about not knowing — offline,
/// stale, refused. Never a filled red.
struct Notice: View {
    @Environment(\.theme) private var theme
    private let title: String
    private let detail: String
    private let tone: SemanticTone
    private let chip: String

    init(chip: String, title: String, detail: String, tone: SemanticTone = .warning) {
        self.chip = chip
        self.title = title
        self.detail = detail
        self.tone = tone
    }

    var body: some View {
        Card(tone: tone) {
            Chip(chip, tone: tone)
            Text(title)
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink(on: tone))
                .padding(.top, Spacing.xxs)
            Text(detail)
                .font(theme.chromeSmall)
                .foregroundStyle(theme.ink(on: tone))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - The dark terminal block, and the thing that unlocks it

/// Proof that a run is **actually executing**.
///
/// DESIGN.md's own self-critique names the dark terminal block as the object
/// most likely to metastasise: it is attractive, and the moment it decorates
/// something that is not a run in flight, the "one dark object" discipline is
/// gone and the app becomes the neo-grotesque dark tool the direction rejects.
///
/// The Mac protects it with `RunSurfaceToken`, whose initialiser no shell code
/// can reach. This is the same defence, made from the other direction: the
/// initialiser is private, the only factory refuses a run that is not live, and
/// `TerminalBlock` cannot be constructed without one. A settled run, a ledger
/// row and a report have nothing to pass it.
struct LiveRunEvidence: Equatable {
    let runId: String

    private init(runId: String) { self.runId = runId }

    /// Nil for anything that is not running. `RunState.isLive` is `DossierKit`'s
    /// own answer, so the phone and the Mac agree on what "live" means.
    static func of(runId: String, state: RunState) -> LiveRunEvidence? {
        guard state.isLive else { return nil }
        return LiveRunEvidence(runId: runId)
    }
}

/// One line of run output, as the mock prints it:
/// `14:14  codex-cli  done  18 findings`.
///
/// `time` is optional and the phone currently passes nil, which is a gap stated
/// rather than papered over: `runMemberSchema` on the wire carries `state`,
/// `attempt`, `resumeAt` and `detail` but **no per-member event timestamp**, and
/// the run's single `lastProgressAt` is not one. Printing the phone's own clock
/// beside each line would look exactly like the mock and be a fabrication on the
/// one surface whose entire claim is that it does not guess. Adding the field is
/// a contract change and belongs to whoever owns `lifecycle.ts`.
struct TerminalLine: Identifiable, Equatable {
    enum Status: Equatable {
        case good(String)
        case bad(String)
        case emphasis(String)
        case none
    }

    let id: String
    let time: String?
    let actor: String
    let status: Status
    let detail: String
}

/// DESIGN.md §1's one dark object. Ink-dark surface, mono output, and it is the
/// only place in the app that is not paper.
struct TerminalBlock: View {
    @Environment(\.theme) private var theme

    private let evidence: LiveRunEvidence
    private let lines: [TerminalLine]

    init(evidence: LiveRunEvidence, lines: [TerminalLine]) {
        self.evidence = evidence
        self.lines = lines
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
                    if let time = line.time {
                        Text(time).foregroundStyle(theme.terminalDim)
                    }
                    Text(line.actor).foregroundStyle(theme.terminalInk)
                    statusText(line.status)
                    Text(line.detail).foregroundStyle(theme.terminalDim)
                    Spacer(minLength: 0)
                }
            }
        }
        .font(theme.mono)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Spacing.sm)
        .background(theme.terminalGround)
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Run output for \(evidence.runId)")
    }

    @ViewBuilder
    private func statusText(_ status: TerminalLine.Status) -> some View {
        switch status {
        case let .good(text): Text(text).foregroundStyle(theme.terminalGood)
        case let .bad(text): Text(text).foregroundStyle(theme.terminalBad)
        case let .emphasis(text): Text(text).foregroundStyle(theme.terminalEmphasis)
        case .none: EmptyView()
        }
    }
}
