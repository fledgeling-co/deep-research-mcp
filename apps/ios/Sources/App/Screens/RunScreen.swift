import SwiftUI
import DossierKit

/// A run in flight: the dark terminal block, the member chips, and an elapsed
/// clock that is the only quantity on the screen.
///
/// **No percentage.** `RunProgress` in the kit exposes no fraction, no
/// percentage and no estimated completion — not as a nil, but absent — so there
/// is nothing here to render one from even if somebody wanted to.
struct RunScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    let run: WireRun

    private var evidence: LiveRunEvidence? {
        LiveRunEvidence.of(runId: run.id, state: run.state)
    }

    private var progress: RunProgress {
        RunProgress.of(
            members: run.members.map {
                RunMemberView(id: $0.id, label: $0.label, state: $0.state, failure: $0.failure)
            },
            startedAt: run.startedAtDate,
            now: store.serverNow
        )
    }

    var body: some View {
        Screen(.run, eyebrow: "On \(run.targetName)", refresh: { await store.refreshRuns() }) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(run.title).font(theme.chromeEmphasis).foregroundStyle(theme.ink)
                    Text("\(panelLabel) · \(run.estimate.formatted) estimated")
                        .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                }
                Spacer(minLength: Spacing.xs)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(Elapsed.format(progress.elapsed))
                        .font(theme.monoClock).foregroundStyle(theme.ink).monospacedDigit()
                    Lab("elapsed")
                }
            }

            // The one dark object, and only where a run is ACTUALLY executing.
            // A settled run cannot produce the evidence this needs, so the block
            // disappears the moment the run does — which is the whole point of
            // making it unforgeable rather than conditional on a boolean.
            if let evidence {
                TerminalBlock(evidence: evidence, lines: lines)
            } else {
                Notice(chip: terminalChip, title: run.state.rawValue.capitalized,
                       detail: run.reason ?? "This run is no longer executing.",
                       tone: run.state == .failed ? .error : .warning)
            }

            HStack(spacing: Spacing.xxs) {
                if progress.running > 0 { Chip("\(progress.running) running", dot: .live) }
                if progress.done > 0 { Chip("\(progress.done) done", tone: .ok) }
                if progress.retrying > 0 { Chip("\(progress.retrying) retrying", tone: .warning) }
            }

            Text("No percentage. A 4–60 minute job cannot honestly compute one.")
                .font(theme.monoLabel).foregroundStyle(theme.inkFaint)

            if run.state.isLive {
                // Not proof-red: the pulsing dot and the terminal block have
                // already spent this viewport's accent, and Stop is not the
                // encouraged action.
                ActionButton("Stop this run", style: .ghost) {
                    Task { await store.stopRun(id: run.id) }
                }
            }
        }
    }

    private var terminalChip: String {
        switch run.state {
        case .done: return "Finished"
        case .failed: return "Failed"
        case .cancelled: return "Stopped"
        case .stalled: return "Stalled"
        case .awaitingAnswer: return "Waiting on you"
        case .running, .retrying, .paused: return "Running"
        }
    }

    private var panelLabel: String {
        run.members.count > 1 ? "panel of \(run.members.count)" : (run.members.first?.label ?? "single")
    }

    /// One line per member, exactly as the mock prints it — minus the leading
    /// timestamp, which the wire does not carry. See `TerminalLine`.
    private var lines: [TerminalLine] {
        run.members.map { member in
            TerminalLine(
                id: member.id,
                time: nil,
                actor: member.label,
                status: status(for: member),
                detail: member.detail
            )
        }
    }

    private func status(for member: WireRunMember) -> TerminalLine.Status {
        switch member.state {
        case .done: return .good("done")
        case .running: return .good("running")
        case .retrying: return .bad("retrying \(member.attempt)/\(RunLifecycle.maxTransientAttempts)")
        case .failed: return .bad("failed")
        case .parked: return .emphasis("parked")
        case .pending: return .emphasis("pending")
        }
    }
}
