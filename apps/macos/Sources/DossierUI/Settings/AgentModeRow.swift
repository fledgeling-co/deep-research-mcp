import SwiftUI
import AppCore

/// Agent mode: this Mac hosts `dossier-app-mcp` on loopback so an agent running
/// here can start research, read reports and see budgets.
///
/// `DOS-app-mcp-publish` deferred this as *"one line behind a Settings toggle
/// and app lifecycle"*. It is one line in the sense that the supervisor was
/// already complete; the toggle still has to say what it does before it does it,
/// because turning this on opens a listening socket and starts a process that
/// can spend money.
///
/// ### The toggle writes a preference and nothing else
///
/// `onChange` sets `ShellSettings.agentModeEnabled` and calls back to whatever
/// owns the controller. It does not spawn. A toggle that started `npx` inline
/// would block the main thread on a first-run package fetch, which is a UI
/// hanging on somebody else's binary.
///
/// ### The diagnostics are not a terminal block
///
/// `lastOutputLine` is what a server that is *listening* printed, not the output
/// of a run that is *executing*. DESIGN.md gives the dark terminal block to the
/// latter only, so this renders mono faint — the rule this surface is most
/// likely to break, because the content genuinely is console output.
public struct AgentModeRow: View {
    @Environment(\.theme) private var theme

    /// What the row draws. Mirrors `AppMCPHostController.Presentation` without
    /// `DossierUI` depending on `DossierRunLifecycle` — this target draws views
    /// and has no business importing the thing that spawns processes.
    public enum Status: Equatable, Sendable {
        case off
        case starting
        case listening(endpoint: String)
        case unavailable(reason: String)
    }

    @State private var enabled: Bool

    private let status: Status
    private let sourceLabel: String?
    private let diagnostic: String?
    private let onChange: (Bool) -> Void
    private let onCopyConfig: () -> Void

    public init(
        enabled: Bool,
        status: Status,
        sourceLabel: String? = nil,
        diagnostic: String? = nil,
        onChange: @escaping (Bool) -> Void,
        onCopyConfig: @escaping () -> Void = {}
    ) {
        _enabled = State(initialValue: enabled)
        self.status = status
        self.sourceLabel = sourceLabel
        self.diagnostic = diagnostic
        self.onChange = onChange
        self.onCopyConfig = onCopyConfig
    }

    public var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Agent mode")
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text("Runs a local MCP server so an agent on this Mac can start research, read reports and see budgets. Loopback only — nothing on your network can reach it.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)

                switch status {
                case let .listening(endpoint):
                    Text(detailLine(endpoint))
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                        .textSelection(.enabled)
                        .padding(.top, 3)
                case .starting:
                    // No percentage and no bar. Nothing here knows how far
                    // through a package fetch it is, and a number that is not
                    // measured is a number that is invented.
                    Text("Starting…")
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                        .padding(.top, 3)
                case let .unavailable(reason):
                    ShellNotice("✕ " + reason, wash: .error)
                        .padding(.top, 3)
                case .off:
                    EmptyView()
                }

                if let diagnostic, status != .off {
                    // Mono faint, never the dark terminal block — see the type's
                    // note. A listening server is not an executing run.
                    Text(diagnostic)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                        .lineLimit(2)
                        .padding(.top, 2)
                }
            }

            Spacer(minLength: Spacing.md)

            Chip(chipTitle, tone: chipTone)

            if case .listening = status {
                ShellButton("Copy config", style: .ghost, action: onCopyConfig).fixedSize()
            }

            // A system control: OS chrome takes the OS's own material.
            Toggle("", isOn: $enabled)
                .labelsHidden()
                .toggleStyle(.switch)
                .onChange(of: enabled) { _, value in onChange(value) }
                .accessibilityLabel("Agent mode")
        }
        .padding(.vertical, 11)
    }

    private func detailLine(_ endpoint: String) -> String {
        guard let sourceLabel else { return endpoint }
        return "\(endpoint) · \(sourceLabel)"
    }

    private var chipTitle: String {
        switch status {
        case .off: "Off"
        case .starting: "Starting"
        case .listening: "Listening"
        case .unavailable: "Unavailable"
        }
    }

    /// `--info` is provenance in this product and nothing else — citation
    /// numerals, source-type chips, the independent-domain count. DESIGN.md is
    /// explicit that it "is never a run status", so `starting` takes the plain
    /// chip rather than the blue one it would otherwise be an obvious fit for.
    private var chipTone: Chip.Tone {
        switch status {
        case .off: .neutral
        case .starting: .neutral
        case .listening: .ok
        case .unavailable: .error
        }
    }
}
