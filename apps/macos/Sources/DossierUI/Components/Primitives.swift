import SwiftUI
import AppCore

// The mock's primitives, one type each. Every one is driven by an `AppCore`
// decision rather than by a boolean the caller invents at the call site.

/// The mock's `.lab` — mono, 11pt, upper, tracked +0.08em, `--ink-faint`.
public struct Lab: View {
    @Environment(\.theme) private var theme
    private let text: String

    public init(_ text: String) { self.text = text }

    public var body: some View {
        Text(text.uppercased())
            .font(theme.monoLabel)
            .tracking(Typography.monoLabelTracking * Typography.monoLabelSize)
            .foregroundStyle(theme.inkFaint)
    }
}

/// The mock's `.dot`. Live dots breathe; under Reduce Motion they stay filled and
/// still (R6) — the state is still legible, it simply stops moving.
public struct StatusDot: View {
    @Environment(\.theme) private var theme
    @State private var dim = false

    public enum Kind {
        case live
        case ok
        case warn
        case off
    }

    private let kind: Kind

    public init(_ kind: Kind) { self.kind = kind }

    private var color: Color {
        switch kind {
        case .live: return theme.proof
        case .ok: return theme.semantic(.ok)
        case .warn: return theme.semantic(.warning)
        case .off: return theme.inkFaint
        }
    }

    public var body: some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .opacity(dim ? 0.25 : 1)
            .onAppear {
                guard kind == .live, theme.motion.pulse == .breathing else { return }
                withAnimation(.easeInOut(duration: Motion.breathPeriod / 2).repeatForever(autoreverses: true)) {
                    dim = true
                }
            }
            .accessibilityHidden(true)
    }
}

/// The mock's `.chip` — mono, 11pt, upper, pill, hairline. Always carries a label,
/// never colour alone (DESIGN.md §2).
public struct Chip: View {
    @Environment(\.theme) private var theme

    public enum Tone {
        case neutral
        case ok
        case warning
        case error
        case info
    }

    private let title: String
    private let tone: Tone
    private let dot: Bool

    public init(_ title: String, tone: Tone = .neutral, dot: Bool = false) {
        self.title = title
        self.tone = tone
        self.dot = dot
    }

    private var wash: SemanticWash? {
        switch tone {
        case .neutral: return nil
        case .ok: return .ok
        case .warning: return .warning
        case .error: return .error
        case .info: return .info
        }
    }

    public var body: some View {
        HStack(spacing: 5) {
            if dot { StatusDot(tone == .warning ? .warn : .ok) }
            Text(title.uppercased())
                .font(theme.monoLabel)
                .tracking(0.04 * Typography.monoLabelSize)
        }
        .padding(.horizontal, Spacing.xs)
        .padding(.vertical, 2)
        // On a wash, take the matching ink — never `--ink-muted`, which fails AA
        // on every one of the four washes.
        .foregroundStyle(wash.map { theme.ink(on: $0) } ?? theme.inkSecondary)
        .background(wash.map { theme.wash($0) } ?? Color.clear)
        .overlay(
            Capsule().strokeBorder(wash.map { theme.semantic($0) } ?? theme.ruleStrong, lineWidth: 1)
        )
        .clipShape(Capsule())
    }
}

/// The budget meter. Track plus ink fill, or a hatch at the ceiling — **never a
/// filled red bar**. The style comes from `BudgetPresentation`, which has no red
/// case to hand it.
public struct BudgetMeter: View {
    @Environment(\.theme) private var theme
    private let style: MeterStyle

    public init(style: MeterStyle) { self.style = style }

    public var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(theme.paperDeep)
                switch style {
                case let .inkFill(fraction):
                    Capsule()
                        .fill(theme.ink)
                        .frame(width: max(0, min(1, fraction)) * geo.size.width)
                case .hatched:
                    // The breach reads by texture, icon, label and wash — not by a
                    // second red moment competing with the primary action.
                    Capsule()
                        .fill(hatch)
                        .frame(width: geo.size.width)
                }
            }
        }
        .frame(height: 5)
        .overlay(Capsule().strokeBorder(theme.rule, lineWidth: 1))
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }

    /// The mock's `repeating-linear-gradient(135deg, ink 0 5px, ink-muted 5px 10px)`.
    private var hatch: LinearGradient {
        LinearGradient(
            stops: stride(from: 0.0, to: 1.0, by: 0.1).flatMap { start -> [Gradient.Stop] in
                [
                    .init(color: theme.ink, location: start),
                    .init(color: theme.ink, location: start + 0.05),
                    .init(color: theme.inkMuted, location: start + 0.05),
                    .init(color: theme.inkMuted, location: start + 0.1),
                ]
            },
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }
}

/// The mock's `.btn`. Pill, 13.5pt chrome, 32pt minimum height.
public struct ShellButton: View {
    @Environment(\.theme) private var theme

    public enum Style {
        /// `--proof` filled. **One per viewport** — DESIGN.md §2.
        case proof
        /// Ink filled.
        case primary
        /// `--paper-deep` on a strong hairline.
        case ghost
        /// The mock's `.btn-text` — a tertiary verb with no fill and no border.
        /// Used where a row already carries a stronger control and a second
        /// bordered pill beside it would read as two equal choices.
        case text
    }

    private let title: String
    private let style: Style
    private let action: () -> Void

    public init(_ title: String, style: Style = .ghost, action: @escaping () -> Void) {
        self.title = title
        self.style = style
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Text(title)
                .font(theme.chrome)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, Spacing.md)
                .padding(.vertical, Spacing.xs)
                .frame(minHeight: 32)
                .foregroundStyle(foreground)
                .background(background)
                .overlay(Capsule().strokeBorder(border, lineWidth: 1))
                .clipShape(Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var foreground: Color {
        switch style {
        // `--paper`, not white. DESIGN.md §2's "Pure #FFF / #000 never" has one
        // exception and it is a form field's fill, not this. The literal white
        // here was defended by the 6.08:1 figure, which is a LIGHT-scheme number
        // for a pair the rule forbids — and measuring the pair actually painted
        // is what found the dark accent failing. The web has always used
        // `--on-proof` (#FBFBF9); this makes the three surfaces agree.
        case .proof: return theme.onProof
        case .primary: return theme.paper
        case .ghost: return theme.ink
        case .text: return theme.inkSecondary
        }
    }

    private var background: Color {
        switch style {
        case .proof: return theme.proof
        case .primary: return theme.ink
        case .ghost: return theme.paperDeep
        case .text: return .clear
        }
    }

    private var border: Color {
        style == .ghost ? theme.ruleStrong : .clear
    }
}

/// The mock's `.empty` — a dashed block that names the state rather than showing a
/// spinner or an apology.
public struct EmptyBlock: View {
    @Environment(\.theme) private var theme
    private let copy: EmptyStateCopy
    private let action: (() -> Void)?

    public init(_ copy: EmptyStateCopy, action: (() -> Void)? = nil) {
        self.copy = copy
        self.action = action
    }

    public var body: some View {
        VStack(spacing: Spacing.xs) {
            switch copy.register {
            case .label:
                Lab(copy.label)
            case .heading:
                // The mock's first-run `<h3>`: 25pt chrome, sentence case. Setting
                // this as a mono label would shout a sentence at the one person most
                // likely to be new here.
                Text(copy.label)
                    .font(theme.font(.chrome, size: 25, weight: .semibold))
                    .foregroundStyle(theme.ink)
                    .multilineTextAlignment(.center)
            }
            Text(copy.body)
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 380)
            if let title = copy.action, let action {
                ShellButton(title, style: .proof, action: action)
                    .fixedSize()
                    .padding(.top, Spacing.xs)
            }
        }
        .padding(.vertical, Spacing.xxl)
        .padding(.horizontal, Spacing.lg)
        .frame(maxWidth: .infinity)
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card)
                .strokeBorder(theme.ruleStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
        )
    }
}

/// The mock's `.row` — a hairline-separated list row.
public struct HairlineDivider: View {
    @Environment(\.theme) private var theme

    public init() {}

    public var body: some View {
        Rectangle().fill(theme.rule).frame(height: 1)
    }
}

/// A notice the shell shows when it is telling the truth about not knowing —
/// stale data, an unreadable file, or an offline pause. Never a filled red.
public struct ShellNotice: View {
    @Environment(\.theme) private var theme
    private let text: String
    private let wash: SemanticWash

    public init(_ text: String, wash: SemanticWash = .warning) {
        self.text = text
        self.wash = wash
    }

    public var body: some View {
        Text(text)
            .font(theme.mono)
            .foregroundStyle(theme.ink(on: wash))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Spacing.sm)
            .padding(.vertical, Spacing.xs)
            .background(theme.wash(wash))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.control)
                    .strokeBorder(theme.semantic(wash), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Radius.control))
    }
}
