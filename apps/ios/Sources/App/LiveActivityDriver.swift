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
///
/// ## Nothing constructs this yet, and that is recorded rather than hidden
///
/// `reconcile` reads a `WidgetSnapshot`, which is written into an App Group the
/// Mac fills and this phone's App Group is unprovisioned (spec §8). The loop
/// that would call this on a timer is the host process `DOS-run-host` owns, and
/// building half a host loop inside a transport feature is how two items come to
/// own one thing — so `DOS-push-transport` stopped at the seam and said so
/// (deferred child §9.1).
///
/// What changed here is the part that was actually blocking: the Activity now
/// asks for a push token instead of `nil`, and hands every token it is given to
/// `apps/api`. When an owner arrives it inherits a driver whose Activities can
/// be written to from the machine doing the work.
@available(iOS 16.2, *)
@MainActor
public final class LiveActivityDriver {
    private let reader: WidgetSnapshotReader
    private let tokens: (any ActivityTokenSink)?
    private var current: Activity<DossierActivityAttributes>?
    /// The observers for the current Activity's token stream, cancelled when it
    /// ends. Left running they would outlive the Activity they watch, and each
    /// started Activity would add another.
    private var tokenWatchers: [Task<Void, Never>] = []

    /// Internal rather than public: `ActivityTokenSink` is this module's own
    /// type, and there is no outside — this is an app target, not a library.
    init(
        reader: WidgetSnapshotReader = WidgetSnapshotReader(),
        tokens: (any ActivityTokenSink)? = nil
    ) {
        self.reader = reader
        self.tokens = tokens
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
            // `.token`, not `nil`. `DOS-widgets` left this nil with a comment
            // naming the reason it had to: the common case is a run dispatched
            // from this phone to a Mac, so **this phone is not the writer**, and
            // an Activity whose only updates come from its own process is an
            // Activity that freezes the moment the work leaves the device.
            // `apps/api` is the writer now, and this is what lets it write.
            current = try? Activity.request(
                attributes: DossierActivityAttributes(fleetName: snapshot.machineName),
                content: .init(state: state, staleDate: staleDate(from: now)),
                pushType: .token
            )
            if let activity = current { watchTokens(of: activity) }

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
            let endedRunId = activity.content.state.runId
            current = nil
            stopWatchingTokens()
            // The Activity's update token dies with the Activity. Handing it
            // back rather than leaving it is what stops the device document
            // accumulating one dead token per run until the cap evicts the live
            // one — the server prunes on a 410, but only after wasting a push.
            await revokeUpdateToken(for: endedRunId)
        }
    }

    // MARK: - The tokens that make a remote update possible

    /// Watch both token streams for as long as this Activity lives.
    ///
    /// Two streams, because they answer different questions. `pushTokenUpdates`
    /// is how *this* Activity is addressed and rotates while it runs;
    /// `pushToStartTokenUpdates` is how the NEXT one is started by a server that
    /// this phone never told about it — which is the case a phone dispatching to
    /// a Mac and then locking is entirely made of.
    private func watchTokens(of activity: Activity<DossierActivityAttributes>) {
        stopWatchingTokens()
        guard let tokens else { return }
        let runId = activity.content.state.runId

        tokenWatchers.append(Task { [tokens] in
            for await data in activity.pushTokenUpdates {
                await tokens.register(
                    activityToken: PushToken.hex(data), kind: .liveActivityUpdate, runId: runId
                )
            }
        })

        // Push-to-start arrived in 17.2 and the deployment target is 17.0, so a
        // phone that cannot do it simply registers one token instead of two
        // rather than the app refusing to build for it.
        if #available(iOS 17.2, *) {
            tokenWatchers.append(Task { [tokens] in
                for await data in Activity<DossierActivityAttributes>.pushToStartTokenUpdates {
                    await tokens.register(
                        activityToken: PushToken.hex(data), kind: .liveActivityStart, runId: nil
                    )
                }
            })
        }
    }

    private func stopWatchingTokens() {
        for watcher in tokenWatchers { watcher.cancel() }
        tokenWatchers = []
    }

    private func revokeUpdateToken(for runId: String) async {
        guard let tokens else { return }
        await tokens.revokeActivityTokens(runId: runId)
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
