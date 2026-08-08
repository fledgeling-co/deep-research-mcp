import SwiftUI
import AppCore
import DossierRunners

/// The mock's Settings row: *"Install the `/dossier-report` skill — Writes the
/// skill into each CLI's config so whichever runner you pick already has it"*, the
/// three per-CLI chips, and a Reinstall button.
///
/// The button's title follows the state rather than always saying "Reinstall": the
/// mock shows it beside two current installs and one out-of-date one, and a button
/// that offers to reinstall three things when one needs it misstates what it does.
public struct SkillInstallRow: View {
    @Environment(\.theme) private var theme

    private let statuses: [SkillTargetStatus]
    private let install: () -> Void

    public init(statuses: [SkillTargetStatus], install: @escaping () -> Void) {
        self.statuses = statuses
        self.install = install
    }

    public var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 4) {
                    Text("Install the")
                        .font(theme.chromeEmphasis)
                        .foregroundStyle(theme.ink)
                    Text(RunnerJob.skillCommand)
                        .font(theme.monoSmall)
                        .foregroundStyle(theme.ink)
                    Text("skill")
                        .font(theme.chromeEmphasis)
                        .foregroundStyle(theme.ink)
                }
                Text("Writes the skill into each CLI's config so whichever runner you pick already has it.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)

                // Wrapping, because three chips plus a long state word does not fit
                // a 420pt settings column on one line.
                FlowRow(spacing: Spacing.xxs) {
                    ForEach(statuses) { status in
                        Chip(status.chipTitle, tone: SkillRowPresentation.tone(for: status.state))
                    }
                }
                .padding(.top, 3)

                if let note = footnote {
                    Text(note)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Spacer(minLength: Spacing.md)

            ShellButton(actionTitle, style: .ghost, action: install)
                .frame(width: 120)
                .disabled(!hasWorkToDo)
                .opacity(hasWorkToDo ? 1 : 0.45)
                .accessibilityLabel("\(actionTitle) the dossier-report skill")
        }
        .padding(.vertical, 11)
    }

    private var hasWorkToDo: Bool { SkillRowPresentation.hasWorkToDo(statuses) }
    private var actionTitle: String { SkillRowPresentation.actionTitle(for: statuses) }
    private var footnote: String? { SkillRowPresentation.footnote(for: statuses) }
}

/// The Settings row's decisions, as functions so `RunnerPickerTests` can assert
/// them without rendering a view.
enum SkillRowPresentation {
    static func hasWorkToDo(_ statuses: [SkillTargetStatus]) -> Bool {
        statuses.contains { $0.state.needsInstall }
    }

    /// Not always "Reinstall". A button offering to reinstall three things when one
    /// needs it misstates what pressing it does.
    static func actionTitle(for statuses: [SkillTargetStatus]) -> String {
        guard hasWorkToDo(statuses) else { return "Installed" }
        return statuses.contains { $0.state == .outdated } ? "Update" : "Install"
    }

    /// The states that refuse are explained rather than left as a chip nobody can
    /// act on.
    static func footnote(for statuses: [SkillTargetStatus]) -> String? {
        if statuses.contains(where: { if case .linked = $0.state { return true } else { return false } }) {
            return "A linked skill points at a shared copy you manage. Dossier leaves it alone."
        }
        if statuses.contains(where: { $0.state == .foreign }) {
            return "One CLI already has a copy Dossier did not write. It is left as it is until you say otherwise."
        }
        if statuses.contains(where: { if case .sourceUnreadable = $0.state { return true } else { return false } }) {
            return "The skill source could not be read, so nothing was changed."
        }
        return nil
    }

    static func tone(for state: SkillInstallState) -> Chip.Tone {
        switch state {
        case .current, .linked: return .ok
        case .outdated, .foreign: return .warning
        case .absent: return .neutral
        case .sourceUnreadable: return .error
        }
    }
}

/// A minimal wrapping row. The mock's `.wrap` is `flex-wrap`, which SwiftUI's
/// `HStack` has no equivalent for; `Layout` is the smallest thing that does it
/// without pulling in a dependency.
struct FlowRow: Layout {
    var spacing: Double

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x = 0.0
        var rowHeight = 0.0
        var total = 0.0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + spacing + size.width > width {
                total += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += (x > 0 ? spacing : 0) + size.width
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: min(width, max(x, 0)), height: total + rowHeight)
    }

    func placeSubviews(
        in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
    ) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight = 0.0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX, x + spacing + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            if x > bounds.minX { x += spacing }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width
            rowHeight = max(rowHeight, size.height)
        }
    }
}
