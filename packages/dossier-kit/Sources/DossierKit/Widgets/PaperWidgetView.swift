#if canImport(SwiftUI)
import SwiftUI

/// The widget views, shared by both hosts.
///
/// The engine is what the acceptance sketch requires to be shared ("driven by
/// shared timeline code, not two implementations that drift"), and it is. These
/// views go further: the paper families look identical on a Mac and a phone
/// because they are literally the same code, drawing from the same
/// `WidgetPalette` that `WidgetPaletteTests` pins to the token source.
///
/// What stays per-host is only what has to: the Dynamic Island DSL, the
/// accessory families and the Control Centre control exist on iOS and not on
/// macOS, and a `WidgetBundle` is an app-extension entry point.
///
/// No `Font.custom` here, and the reason has changed. The binaries now exist —
/// `DOS-typefaces` vendored them to `packages/typefaces` and the Mac and phone
/// APPS register them at launch — but the widget extensions still draw with
/// `.system(design:)`, deliberately. This package is dependency-free on purpose,
/// and a widget extension is a separate process with a hard memory budget; giving
/// one a megabyte of variable fonts to set ten words is a trade worth taking on
/// purpose rather than by inheritance. It also changes `DOS-widgets`' surface,
/// whose mocks would need re-checking.
///
/// The register separation (mono for numbers, sans for chrome) is already
/// expressed through `.system(design:)`, so swapping in the real faces stays a
/// one-line change per call site rather than a redesign.
public extension Color {
    init(_ token: WidgetColor) {
        self.init(.sRGB, red: token.red, green: token.green, blue: token.blue, opacity: token.alpha)
    }
}

/// The pulsing dot. Under Reduce Motion it is a static filled dot, per
/// DESIGN.md §5 — and a widget cannot animate anyway, so the pulse is expressed
/// as opacity keyed off the entry's own date rather than as an animation.
public struct StatusDot: View {
    private let state: DotState
    private let palette: WidgetPalette
    private let size: Double

    public init(_ state: DotState, palette: WidgetPalette, size: Double = 7) {
        self.state = state
        self.palette = palette
        self.size = size
    }

    public var body: some View {
        Circle()
            .fill(Color(colour))
            .frame(width: size, height: size)
            .opacity(state == .none ? 0 : 1)
            .accessibilityHidden(true)
    }

    private var colour: WidgetColor {
        switch state {
        case .live: return palette.proof
        case .ok: return palette.ok
        case .warn: return palette.warn
        case .none: return palette.rule
        }
    }
}

/// The budget meter. **There is no red-filled case**, because
/// `BudgetMeterStyle` has none: a breach is hatched, and carries its role by
/// hatch, label and wash (DESIGN.md §7).
public struct BudgetMeter: View {
    private let position: BudgetPosition
    private let palette: WidgetPalette

    public init(position: BudgetPosition, palette: WidgetPalette) {
        self.position = position
        self.palette = palette
    }

    public var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Color(palette.paperDeep))
                switch position.meter {
                case .inkFill:
                    Capsule()
                        .fill(Color(palette.ink))
                        .frame(width: geometry.size.width * position.meterFraction)
                case .hatched:
                    Capsule()
                        .fill(
                            LinearGradient(
                                stops: hatchStops, startPoint: .topLeading, endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: geometry.size.width)
                }
            }
        }
        .frame(height: 4)
        .overlay(Capsule().strokeBorder(Color(palette.rule), lineWidth: 1))
    }

    /// A 45° repeating ink/muted stripe — the mock's
    /// `repeating-linear-gradient(135deg, ...)`, expressed with the stops
    /// SwiftUI has.
    private var hatchStops: [Gradient.Stop] {
        var stops: [Gradient.Stop] = []
        let bands = 16
        for band in 0 ..< bands {
            let start = Double(band) / Double(bands)
            let end = Double(band + 1) / Double(bands)
            let colour = band.isMultiple(of: 2) ? palette.ink : palette.inkMuted
            stops.append(.init(color: Color(colour), location: start))
            stops.append(.init(color: Color(colour), location: end))
        }
        return stops
    }
}

/// One paper widget, for every family the two platforms share.
public struct PaperWidgetView: View {
    private let entry: PaperEntry
    private let family: PaperFamily
    private let palette: WidgetPalette

    public init(entry: PaperEntry, family: PaperFamily, scheme: WidgetPalette.Scheme) {
        self.entry = entry
        self.family = family
        self.palette = WidgetPalette(scheme: scheme)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Spacer(minLength: 8)
            content
            Spacer(minLength: 0)
            footer
        }
        .padding(family == .small ? 12 : 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color(palette.paper))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityLabel)
    }

    // MARK: - Pieces

    private var header: some View {
        HStack(spacing: 5) {
            StatusDot(entry.dot, palette: palette)
            Text(entry.eyebrow.uppercased())
                .font(.system(size: 9, design: .monospaced))
                .tracking(0.8)
                .foregroundStyle(Color(palette.inkSecondary))
            Spacer(minLength: 0)
            if let note = entry.staleness.note {
                // Stale is STATED. The mock: "It says so rather than showing a
                // stale number as current."
                Text(note)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(Color(palette.warnInk))
            }
        }
    }

    @ViewBuilder private var content: some View {
        VStack(alignment: .leading, spacing: family == .large ? 10 : 4) {
            if let run = entry.run { runBlock(run) }
            if !entry.budgets.isEmpty { budgetBlock }
            if let report = entry.report { reportBlock(report) }
            if entry.run == nil, !entry.restingLines.isEmpty { restingBlock }
        }
    }

    private func runBlock(_ run: RunBlock) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            // Elapsed, in mono. Never a percentage — there is no field for one.
            Text(run.progress.clock)
                .font(.system(size: family == .small ? 26 : 22, design: .monospaced))
                .foregroundStyle(Color(palette.ink))
            Text(run.title)
                .font(.system(size: 11))
                .lineLimit(family == .small ? 2 : 3)
                .foregroundStyle(Color(palette.ink))
            if family != .small {
                Text(run.progress.memberLine)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(Color(palette.inkSecondary))
            }
            if let note = run.terminalNote {
                Text(note)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(Color(run.dot == .ok ? palette.inkSecondary : palette.warnInk))
            }
        }
    }

    private var budgetBlock: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(entry.budgets, id: \.provider) { row in
                VStack(alignment: .leading, spacing: 3) {
                    HStack {
                        Text(row.providerLabel.uppercased())
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(Color(palette.ink))
                        Spacer(minLength: 6)
                        Text(row.pair)
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(Color(amountColour(row.position.tone)))
                    }
                    BudgetMeter(position: row.position, palette: palette)
                }
            }
        }
    }

    private func reportBlock(_ report: ReportBlock) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("Latest report".uppercased())
                .font(.system(size: 9, design: .monospaced))
                .tracking(0.8)
                .foregroundStyle(Color(palette.inkSecondary))
            Text(report.title)
                .font(.system(size: 12, weight: .medium))
                .lineLimit(2)
                .foregroundStyle(Color(palette.ink))
            // The one-line summary is what makes this worth a home-screen slot.
            Text(report.summary)
                .font(.system(size: 11))
                .lineLimit(3)
                .foregroundStyle(Color(palette.inkSecondary))
        }
    }

    private var restingBlock: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(entry.restingLines.enumerated()), id: \.offset) { index, line in
                Text(line)
                    .font(.system(size: 11, design: index == 0 ? .monospaced : .default))
                    .foregroundStyle(Color(index == 0 ? palette.inkSecondary : palette.ink))
            }
        }
    }

    @ViewBuilder private var footer: some View {
        if entry.footerLeading != nil || entry.footerTrailing != nil {
            HStack {
                if let leading = entry.footerLeading {
                    Text(leading)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(Color(palette.inkSecondary))
                }
                Spacer(minLength: 6)
                if let trailing = entry.footerTrailing {
                    Text(trailing)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(Color(palette.inkSecondary))
                }
            }
            .padding(.top, 8)
        }
    }

    private func amountColour(_ tone: BudgetTone) -> WidgetColor {
        switch tone {
        case .normal: return palette.inkSecondary
        case .warning: return palette.warnInk
        case .breached: return palette.errorInk
        }
    }

    /// The state has to reach a screen reader. A dot and a hatch reach nobody
    /// using VoiceOver, so everything the surface says visually is said here.
    private var accessibilityLabel: String {
        var parts = [entry.eyebrow]
        if let run = entry.run {
            parts.append(run.title)
            parts.append("elapsed \(run.progress.clock)")
            parts.append(run.progress.memberLine)
            if let note = run.terminalNote { parts.append(note) }
        }
        parts += entry.restingLines
        for row in entry.budgets {
            parts.append("\(row.providerLabel) \(row.pair)\(row.position.tone == .breached ? ", over budget" : "")")
        }
        if let report = entry.report { parts.append("Latest report: \(report.title). \(report.summary)") }
        if let note = entry.staleness.note { parts.append(note) }
        return parts.joined(separator: ". ")
    }
}
#endif
