import Foundation
import DossierKit

// Slice 6: the push seam.
//
// `DOS-push-transport` has not landed. It owns device-token registration,
// ActivityKit push updates, and the delivery path for budget warnings and
// clarifying questions — and until it exists the phone has no way to be told
// anything. That is stated here in code rather than left as an absence, because
// an app with no notification code and an app whose notifications are broken
// look identical from the outside.

/// Where a clarifying question comes from.
///
/// Two conformances are possible and only one exists. `PolledQuestions` reads
/// `GET /v1/runs` and finds runs in `awaitingAnswer` — which works, is what the
/// app ships, and is worse than push in exactly one way: the question arrives
/// when the person next opens the app rather than when the run asks it. On a
/// 4–60 minute job whose whole point is that you stop watching it, that
/// difference is the feature.
protocol QuestionSource: Sendable {
    func pending() async -> [PendingQuestion]
}

/// A run that is blocked on a person.
///
/// `RunState.awaitingAnswer` is deliberately **not** `isLive` in `DossierKit`:
/// it will not progress on its own, so it is not something to watch, it is
/// something to answer. That distinction is why this type exists rather than
/// the run list being filtered at a call site.
struct PendingQuestion: Equatable, Identifiable {
    let runId: String
    let runTitle: String
    let askedOn: String

    var id: String { runId }
}

struct PolledQuestions: QuestionSource {
    let api: DossierAPI

    func pending() async -> [PendingQuestion] {
        guard let runs = try? await api.runs().runs else { return [] }
        return runs
            .filter { $0.state == .awaitingAnswer }
            .map { PendingQuestion(runId: $0.id, runTitle: $0.title, askedOn: $0.targetName) }
    }
}

/// Registering this device for push.
///
/// The protocol exists so the call site is written once and the transport can be
/// swapped without touching it. There is exactly one conformance and it does
/// nothing, on purpose.
protocol PushRegistrar: Sendable {
    func register() async -> PushRegistration
}

enum PushRegistration: Equatable {
    case registered(token: String)
    /// **Stated, never silent.** A registrar that returned `nil` or quietly
    /// succeeded would make an unbuilt transport indistinguishable from a
    /// working one, and the first person to notice would be a user whose
    /// clarifying question never arrived.
    case unavailable(reason: String)
}

struct UnregisteredPush: PushRegistrar {
    static let reason =
        "Push is not wired yet: the APNs transport, the device-token registry and "
        + "ActivityKit push updates are DOS-push-transport, which has not landed. "
        + "Questions and budget warnings arrive when the app is opened."

    func register() async -> PushRegistration { .unavailable(reason: Self.reason) }
}
