import AppIntents
import SwiftUI
import WidgetKit
import DossierKit

/// Start a research run from anywhere.
///
/// It opens the app rather than dispatching from the control process, and that
/// is a deliberate boundary rather than a shortcut: `DOS-run-lifecycle` owns
/// dispatch, a run needs a target and a runner chosen, and a budget refusal has
/// to be *shown* to be honest. A Control Centre button that silently spent money
/// would be the opposite of this product's argument about cost.
@available(iOS 18.0, *)
struct StartResearchIntent: AppIntent {
    static var title: LocalizedStringResource = "Start research"
    static var description = IntentDescription("Open Dossier and start a research run.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult & OpensIntent {
        .result(opensIntent: OpenURLIntent(DeepLink.newRun.url))
    }
}

/// Whether a run is in flight, for the control's own state.
///
/// The mock draws the control lit while a run is live — "the control doubles as
/// a status light". A `ControlWidgetButton` is stateless, so the light comes
/// from a value provider on a toggle-shaped control instead.
@available(iOS 18.0, *)
struct RunActivityProvider: ControlValueProvider {
    let previewValue = false

    func currentValue() async throws -> Bool {
        let snapshot = WidgetSnapshotReader().load().snapshot
        let now = Date()
        guard let run = snapshot.liveRun else { return false }
        // The same watchdogs every other surface uses. A control that stayed lit
        // after the writer died would be the stuck Live Activity, in the Control
        // Centre.
        return ActivityLifecycle.phase(
            of: run, snapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: now
        ) == .live
    }
}

/// The Control Centre control.
///
/// Shaped as a toggle because that is the only control kind that can reflect
/// live state, and the two directions are honest ones: off means nothing is
/// running and tapping starts something; on means a run is in flight and tapping
/// opens it. **It never stops a run** — a stop that could be triggered from a
/// pocket, on a job that has already committed money, is not a control anyone
/// asked for.
@available(iOS 18.0, *)
struct StartResearchControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(
            kind: "app.dossier.control.start",
            provider: RunActivityProvider()
        ) { isRunning in
            ControlWidgetButton(action: StartResearchIntent()) {
                Label(
                    isRunning ? "Running" : "Start research",
                    systemImage: isRunning ? "circle.circle.fill" : "circle.circle"
                )
            }
        }
        .displayName("Start research")
        .description("Start a Dossier run, and see when one is in flight.")
    }
}
