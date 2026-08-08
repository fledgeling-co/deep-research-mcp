import AppKit
import SwiftUI
import AppCore

/// The menu bar mark — the Mac's Live Activity.
///
/// Three states, from the widgets mock: idle, breathing while a run is live, and
/// attention, which **adds a dot rather than a colour** because a template image
/// has no colour to give (R5). Under Reduce Motion the breath stops and the mark
/// simply stays lit (R6).
public struct MenuBarIcon: View {
    @Environment(\.theme) private var theme
    @State private var dim = false

    private let state: MenuBarState

    public init(state: MenuBarState) { self.state = state }

    public var body: some View {
        ZStack(alignment: .topTrailing) {
            mark
                .opacity(dim ? 0.45 : 1)
            if state.showsAttentionDot {
                // A shape, not a tint: the mark itself stays monochrome so macOS can
                // keep inverting it against whatever the menu bar is sitting on.
                Circle()
                    .frame(width: 5, height: 5)
                    .offset(x: 3, y: -1)
            }
        }
        .frame(width: state.showsAttentionDot ? 21 : 18, height: 18)
        .onAppear(perform: startBreathingIfLive)
        .onChange(of: state) { startBreathingIfLive() }
        .accessibilityLabel(accessibilityLabel)
    }

    @ViewBuilder
    private var mark: some View {
        if let image = ShellAssets.menuBarMark() {
            Image(nsImage: image)
                .renderingMode(.template)
        } else {
            // A menu bar app with no icon is unreachable, which is worse than an
            // off-brand glyph. Never colour it — it must still invert.
            Image(systemName: "diamond")
                .renderingMode(.template)
        }
    }

    /// The state has to reach a screen reader, because it is the only thing the
    /// breathing conveys and motion is not available to every user.
    private var accessibilityLabel: String {
        switch state {
        case .idle: return "Dossier — nothing running"
        case .running: return "Dossier — research running"
        case .attention: return "Dossier — needs attention"
        }
    }

    private func startBreathingIfLive() {
        guard state.breathes, theme.motion.pulse == .breathing else {
            dim = false
            return
        }
        withAnimation(.easeInOut(duration: Motion.breathPeriod / 2).repeatForever(autoreverses: true)) {
            dim = true
        }
    }
}
