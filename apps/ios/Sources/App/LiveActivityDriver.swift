import ActivityKit
import Foundation
import DossierKit

/// Starts, updates and — the part that matters — **ends** the Live Activity.
///
/// Every decision here comes from `DossierKit.ActivityLifecycle`, which is a
/// pure function of a snapshot and a clock. This type only carries them out, and
/// keeping it that thin is the point: the failure to design against is a Live
/// Activity still showing "running" an hour after the run died, and that failure
/// lives in code that decides for itself when to stop.
///
/// The watchdogs are why `reconcile` is worth calling on a timer rather than
/// only when new data arrives. If the writer has died there is no new data — and
/// that is exactly the case where the Activity must end.
@available(iOS 16.2, *)
@MainActor
public final class LiveActivityDriver {
    private let reader: WidgetSnapshotReader
    private var current: Activity<DossierActivityAttributes>?

    public init(reader: WidgetSnapshotReader = WidgetSnapshotReader()) {
        self.reader = reader
    }

    /// The run this driver currently has an Activity for, if any.
    public var activeRunId: String? { current?.content.state.runId }

    public func reconcile(now: Date = Date()) async {
        let snapshot = reader.load().snapshot
        let directive = ActivityLifecycle.directive(
            for: snapshot, activeActivityRunId: current?.content.state.runId, now: now
        )
        await apply(directive, snapshot: snapshot, now: now)
    }

    /// The refusal path, which no snapshot can express: a budget refusal happens
    /// before a run exists, so there will never be a row to derive it from.
    public func endForBudgetRefusal() async {
        guard let activity = current else { return }
        let directive = ActivityLifecycle.directiveForBudgetRefusal(
            activityRunId: activity.content.state.runId
        )
        await apply(directive, snapshot: .never, now: Date())
    }

    private func apply(
        _ directive: ActivityLifecycle.ActivityDirective,
        snapshot: WidgetSnapshot,
        now: Date
    ) async {
        switch directive {
        case .none:
            return

        case .start:
            guard ActivityAuthorizationInfo().areActivitiesEnabled,
                  let state = DossierActivityState.from(snapshot, at: now)
            else { return }
            current = try? Activity.request(
                attributes: DossierActivityAttributes(fleetName: snapshot.machineName),
                content: .init(state: state, staleDate: staleDate(from: now)),
                pushType: nil   // remote updates are a deferred child — see the spec
            )

        case .update:
            guard let activity = current, let state = DossierActivityState.from(snapshot, at: now)
            else { return }
            await activity.update(.init(state: state, staleDate: staleDate(from: now)))

        case let .end(_, settlement, dismissal):
            guard let activity = current else { return }
            // The final frame states the ending rather than freezing on the last
            // live one, so a user who looks afterwards sees what happened.
            let finalState = DossierActivityState.from(snapshot, at: now)
                ?? terminalState(from: activity.content.state, settlement: settlement)
            await activity.end(
                .init(state: finalState, staleDate: nil),
                dismissalPolicy: policy(for: dismissal)
            )
            current = nil
        }
    }

    /// The system dims an Activity past its stale date, which is a second,
    /// independent belt against a frozen one: even if this process is killed
    /// before it can end the Activity, iOS stops presenting it as current.
    private func staleDate(from now: Date) -> Date {
        now.addingTimeInterval(ActivityLifecycle.stallDeadline)
    }

    private func policy(for dismissal: ActivityLifecycle.DismissalPolicy) -> ActivityUIDismissalPolicy {
        switch dismissal {
        case .immediate: return .immediate
        case let .after(interval): return .after(Date().addingTimeInterval(interval))
        }
    }

    private func terminalState(
        from state: DossierActivityState,
        settlement: ActivityLifecycle.Settlement
    ) -> DossierActivityState {
        DossierActivityState(
            runId: state.runId, title: state.title, machine: state.machine,
            elapsed: state.elapsed, startedAt: state.startedAt,
            running: 0, done: state.done, retrying: state.retrying,
            costLine: state.costLine,
            terminalNote: settlement.headline,
            isLive: false
        )
    }
}
