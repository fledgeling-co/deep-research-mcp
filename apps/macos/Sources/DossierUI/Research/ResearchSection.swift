import SwiftUI
import AppCore
import DossierKit
import DossierRunLifecycle

/// The Research section, which now knows whether a run exists.
///
/// ## What this fixes
///
/// The section used to switch on **runner availability** alone, so
/// `RunInFlightView` and `RunStoppedView` — both built and both tested — had no
/// production caller. A person started research on this Mac and the app had no
/// answer to "what is it doing now". `DOS-run-host` §9.8 named this precisely.
///
/// ## Why the run cards stack ABOVE the composer rather than replacing it
///
/// A research run is 4–60 minutes. Replacing the composer would make this
/// section modal on a job that runs for an hour, in a product whose host is
/// explicitly built for several concurrent runs — that is *why* `⌘.` has to
/// refuse when the count is not one. The escape hatch a replace-design needs is
/// a "New research" control on the in-flight surface, and the mock does not
/// carry one; inventing a control the mocks do not have exceeds the brief.
///
/// Stacking needs no new control, and it is this file's own neighbour's pattern:
/// `SectionDetail`'s Fleet branch already composes `PairingPanel`, a hairline and
/// the section's empty block in one section.
///
/// ## The dark terminal block
///
/// This is the one surface in the product where a run is actually executing, and
/// therefore the only place DESIGN.md §1 allows the dark block. It is not drawn
/// here directly — `RunInFlightView` and `RunStoppedView` own it, and both gate
/// it on `run.everRan` so a run refused before its first spawn never paints a
/// terminal for a process that never existed.
public struct ResearchSection: View {
    @Environment(\.theme) private var theme

    private let snapshot: StatusSnapshot
    private let standings: [ProviderStanding]
    private let onWayOut: (RefusalCardModel.WayOut) -> Void
    private let onIntent: (Intent.Kind, [String: String]) -> Void

    /// The stopped run this person has dismissed with "Start again".
    ///
    /// Session-scoped on purpose. Persisting it would mean the shell writing a
    /// preference about a run, and the shell's whole contract is that it reads
    /// `status.json` and writes intents and does nothing else. A card that
    /// returns after a relaunch is a small cost; a shell with a private write
    /// path about runs is the failure that contract exists to prevent.
    @State private var acknowledgedStoppedRunId: String?

    public init(
        snapshot: StatusSnapshot,
        standings: [ProviderStanding] = [],
        onWayOut: @escaping (RefusalCardModel.WayOut) -> Void = { _ in },
        onIntent: @escaping (Intent.Kind, [String: String]) -> Void
    ) {
        self.snapshot = snapshot
        self.standings = standings
        self.onWayOut = onWayOut
        self.onIntent = onIntent
    }

    private var board: ResearchBoard {
        ResearchBoard.resolve(
            snapshot: snapshot,
            acknowledgedStoppedRunId: acknowledgedStoppedRunId
        )
    }

    public var body: some View {
        // One scroll view for the whole section. `NewResearchView` exposes
        // `formContent` rather than its own `body` for exactly this reason: a
        // `ScrollView` inside a `ScrollView` gives the inner one unbounded
        // height, and the composer would scroll inside a scrolling section.
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.md) {
                runSurface
                if board.hasRunSurface {
                    HairlineDivider()
                        .padding(.horizontal, Spacing.lg)
                }
                startSurface
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: - What is happening

    @ViewBuilder
    private var runSurface: some View {
        // A real clock. Driven only by `ShellStore`'s five-second poll, a `mm:ss`
        // counter would jump five seconds at a time, which is a visibly broken
        // clock rather than a calm one.
        //
        // Deliberately NOT gated on Reduce Motion. `StatusDot` already stops
        // breathing under it and should — but an elapsed counter is not
        // choreography, and freezing one makes it *wrong* rather than still.
        // DESIGN.md §5 names the mono elapsed counter as the sanctioned pattern
        // precisely because it is the one quantity a live run can state honestly.
        if !board.inFlight.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                VStack(alignment: .leading, spacing: Spacing.md) {
                    ForEach(board.inFlight) { run in
                        RunInFlightView(run: run, now: context.date) {
                            // The targeted stop, and this feature's whole point.
                            // The button was rendered FROM the run it stops, so
                            // it cannot be ambiguous however many are live.
                            //
                            // The menu's ⌘. still records `stopRun` with an empty
                            // payload and still stops nothing when several runs
                            // are live. That is not a bug to fix here: an intent
                            // with no run in hand has no unambiguous answer, and
                            // guessing is how somebody loses the wrong hour. Two
                            // paths, two different guarantees, both deliberate.
                            onIntent(.stopRun, ResearchBoard.stopPayload(for: run))
                        }
                    }
                }
            }
        }

        if let stopped = board.stopped {
            // `committedNote` stays nil. The mock's failed card carries "$0.90
            // already committed is not refunded", and nothing on this Mac
            // computes a committed figure for a run — printing one would be a
            // quote, and costs here are estimate bands. Deferred with the
            // provider-console link (`DOS-widgets` child 5).
            RunStoppedView(run: stopped, committedNote: nil) {
                // "Start again" dismisses the card. The composer directly below
                // IS starting again, so this navigates nowhere and re-runs
                // nothing — which is what makes it safe to offer even on a run
                // whose state this build does not recognise.
                acknowledgedStoppedRunId = stopped.id
            }
        }
    }

    // MARK: - Starting one

    /// The two things this section already drew, unchanged.
    ///
    /// `spec-DOS-run-host` §3.10: the composer replaces the first-run block once
    /// **any** runner is selectable, because that block's own chips are runner
    /// availability. That condition now lives in `ResearchBoard.showsComposer`
    /// — moved, not restated.
    @ViewBuilder
    private var startSurface: some View {
        if board.showsComposer {
            NewResearchView(
                snapshot: snapshot,
                standings: standings,
                onWayOut: onWayOut
            ) { payload in
                onIntent(.startResearch, payload)
            }
            .formContent
        } else if let copy = ShellSection.research.emptyState {
            VStack(alignment: .leading, spacing: Spacing.md) {
                // The empty state's own action can only record an intent with no
                // payload, and an intent with no question is not a request. So it
                // takes the person to the composer rather than pretending to
                // start something.
                EmptyBlock(copy) { onIntent(.shellDidActivate, [:]) }
                if let owner = ShellSection.research.ownedBy {
                    Text("This section is the shell. \(owner) fills it in.")
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                }
            }
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
