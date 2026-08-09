import Foundation
import DossierKit
#if canImport(UIKit)
import UIKit
import UserNotifications
#endif

// The push seam, filled.
//
// `DOS-widgets` started its Live Activity with `pushType: nil`, `DOS-run-lifecycle`
// bound `RunNotifier` to a recorder, and `DOS-keys-budgets` posted its notice to
// a registry keyed on an account most users do not have. Three decisions and no
// transport. `DOS-push-transport` built the transport in `apps/api`; this file
// is the phone's half of it — registration, the token kinds, and what a remote
// notification is allowed to make the app believe.

/// Which token, and therefore which lifetime.
///
/// The raw values are `@dossier/contract`'s `PUSH_TOKEN_KINDS` verbatim, and the
/// server validates against that same list — so a drift here is a stated 400
/// rather than a token that registers into nothing.
///
/// - `alert` — the device's own token from `registerForRemoteNotifications`.
///   One per install, changes on restore or reinstall.
/// - `liveActivityStart` — ActivityKit's push-to-start token. One per app, and
///   the only way to begin an Activity this phone did not start itself.
/// - `liveActivityUpdate` — one per Activity, and therefore one per RUN. It dies
///   with the Activity, which is why it carries a run id and the other two do not.
enum PushTokenKind: String, Sendable, CaseIterable {
    case alert
    case liveActivityStart
    case liveActivityUpdate
}

/// Which APNs host minted a token.
///
/// It rides along on every registration because a sandbox token sent to the
/// production host answers `BadDeviceToken` — indistinguishable at the wire from
/// a token that has genuinely died. Without it, a TestFlight build's tokens are
/// pruned as dead on every send.
enum ApnsEnvironment: String, Sendable {
    case sandbox
    case production

    /// A debug build talks to the sandbox; anything else does not.
    ///
    /// Read from the build rather than configured, because the two must agree
    /// with the `aps-environment` entitlement the same build was signed with,
    /// and a value a person can set is a value that will one day disagree.
    static var current: ApnsEnvironment {
        #if DEBUG
        return .sandbox
        #else
        return .production
        #endif
    }
}

/// An APNs token, as the wire wants it.
enum PushToken {
    /// Lowercase hex, which is the alphabet the server's regex enforces.
    ///
    /// `%02x` per byte rather than anything shorter: a byte below 16 formatted
    /// without the pad drops a nibble, and the result is a token that is a
    /// plausible-looking hex string of the wrong length pointing at no device.
    /// The failure is silent — APNs answers `BadDeviceToken`, which reads like a
    /// dead phone.
    static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

/// Where a clarifying question comes from.
///
/// Two conformances now, and `PolledQuestions` remains the floor. It reads
/// `GET /v1/runs` and finds runs in `awaitingAnswer` — which works, and is worse
/// than push in exactly one way: the question arrives when the person next opens
/// the app rather than when the run asks it. On a 4–60 minute job whose whole
/// point is that you stop watching it, that difference is the feature.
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

/// What a remote notification is allowed to make the app believe.
///
/// **Nothing, on its own.** A push payload is untrusted input in exactly the way
/// a URL handed to the app by the system is — anything that can reach APNs with
/// this app's topic can send one — so this parses the custom keys `apps/api`
/// puts *beside* `aps` and refuses everything else, the same way
/// `DossierKit.DeepLink.parse` refuses a link it does not recognise.
///
/// The payload is a TRIGGER and never a source of truth: a `question` push says
/// "there may be a question on run X", and the app then asks the server. Reading
/// the prompt out of the notification and rendering it would let whoever sent
/// the push write the question a person is answering.
enum RemoteNotification: Equatable, Sendable {
    /// A run is waiting on a person. Refresh, then read the real question.
    case question(runId: String)
    /// A run settled — landed, failed or stalled.
    case runSettled(runId: String, kind: String)
    /// A budget warned or breached.
    case budget(provider: String, kind: String)

    /// The run this is about, when it is about one.
    var runId: String? {
        switch self {
        case let .question(id): return id
        case let .runSettled(id, _): return id
        case .budget: return nil
        }
    }

    static func parse(_ userInfo: [AnyHashable: Any]) -> RemoteNotification? {
        guard let kind = userInfo["kind"] as? String else { return nil }

        if kind.hasPrefix("budget:") {
            guard let provider = userInfo["provider"] as? String, !provider.isEmpty else {
                return nil
            }
            return .budget(provider: provider, kind: String(kind.dropFirst("budget:".count)))
        }

        guard let runId = userInfo["runId"] as? String, !runId.isEmpty else { return nil }
        switch kind {
        case "question":
            return .question(runId: runId)
        case "landed", "failed", "stalled":
            return .runSettled(runId: runId, kind: kind)
        default:
            // An unrecognised kind is ignored rather than guessed at. A new
            // notice kind on the server reaching an old app should do nothing,
            // not route somewhere approximate.
            return nil
        }
    }
}

/// Registering this device for push.
///
/// The protocol exists so the call site is written once and the transport can be
/// swapped without touching it. There are two conformances now — the real one
/// and the one for a phone that said no.
protocol PushRegistrar: Sendable {
    func register() async -> PushRegistration
}

enum PushRegistration: Equatable {
    case registered(token: String)
    /// **Stated, never silent.** A registrar that returned `nil` or quietly
    /// succeeded would make an unavailable transport indistinguishable from a
    /// working one, and the first person to notice would be a user whose
    /// clarifying question never arrived.
    case unavailable(reason: String)
}

/// Push, unavailable on this phone, with the reason it actually is.
///
/// It is no longer "the transport was never built" — it is built, and the two
/// remaining ways to end up here are a person who declined notifications and a
/// build that cannot register for them. Both are real states a settings screen
/// should be able to explain, which is why this stays rather than being deleted
/// along with the seam.
struct UnregisteredPush: PushRegistrar {
    static let denied =
        "Notifications are turned off for Dossier. Questions and budget warnings "
        + "arrive when the app is opened. Turn them on in Settings to be told when "
        + "a run needs you."

    static let unsigned =
        "This build cannot register for push: it is signed without an "
        + "aps-environment entitlement, which needs a provisioned App ID. "
        + "Questions and budget warnings arrive when the app is opened."

    let reason: String

    init(reason: String = UnregisteredPush.denied) {
        self.reason = reason
    }

    func register() async -> PushRegistration { .unavailable(reason: reason) }
}

// MARK: - The real registrar

/// Why there will be no token.
enum PushFailure: Error, Equatable, Sendable {
    case denied
    /// APNs refused the registration. The system's own message is carried
    /// through rather than replaced: on an unprovisioned build it says so.
    case system(String)
    /// No answer within the window. Not treated as a denial — the phone may be
    /// offline, and telling a person they declined a permission they granted is
    /// worse than saying nothing arrived.
    case timedOut

    var reason: String {
        switch self {
        case .denied: return UnregisteredPush.denied
        case let .system(message): return "Push registration failed: \(message)"
        case .timedOut: return "Push registration did not complete. It is retried on the next launch."
        }
    }
}

/// The permission prompt, behind a protocol.
protocol PushPermissions: Sendable {
    func requestAuthorization() async -> Bool
}

/// The APNs handshake, behind a protocol.
///
/// Separate from `PushPermissions` because they fail for unrelated reasons and a
/// surface has to be able to tell them apart: a declined prompt is answered in
/// Settings, an unentitled build is answered by a person with a Team ID.
protocol DeviceTokenSource: Sendable {
    func deviceToken() async -> Result<Data, PushFailure>
}

/// The real one: ask, register, hex-encode, hand the token to `apps/api`.
///
/// Note what is NOT here. It does not decide who hears about a run, it does not
/// hold a token, and it has no notion of a fleet. It converts a permission and
/// an APNs handshake into one authenticated POST, and every decision either side
/// of that belongs to something else.
struct ApnsPushRegistrar: PushRegistrar {
    let api: DossierAPI
    let permissions: any PushPermissions
    let tokens: any DeviceTokenSource
    let environment: ApnsEnvironment

    init(
        api: DossierAPI,
        permissions: any PushPermissions,
        tokens: any DeviceTokenSource,
        environment: ApnsEnvironment = .current
    ) {
        self.api = api
        self.permissions = permissions
        self.tokens = tokens
        self.environment = environment
    }

    func register() async -> PushRegistration {
        guard await permissions.requestAuthorization() else {
            return .unavailable(reason: PushFailure.denied.reason)
        }

        switch await tokens.deviceToken() {
        case let .failure(failure):
            return .unavailable(reason: failure.reason)
        case let .success(data):
            let token = PushToken.hex(data)
            do {
                _ = try await api.registerPushToken(
                    kind: .alert, token: token, environment: environment
                )
                return .registered(token: token)
            } catch let error as APIError {
                // The API's own sentence. A screen that said "something went
                // wrong" would discard the one thing worth showing — `.notPaired`
                // in particular is not a push problem at all.
                return .unavailable(reason: error.message)
            } catch {
                return .unavailable(reason: "Push registration failed: \(error)")
            }
        }
    }
}

/// Where a Live Activity's own push tokens go.
///
/// Separate from `PushRegistrar` because the lifetimes are different: a device
/// token is registered once per launch, and an Activity token arrives whenever
/// ActivityKit decides to rotate one, for as long as that Activity lives.
protocol ActivityTokenSink: Sendable {
    func register(activityToken token: String, kind: PushTokenKind, runId: String?) async
    /// Hand back the update tokens for a run whose Activity has ended.
    func revokeActivityTokens(runId: String) async
}

/// An actor because it remembers something across calls.
///
/// It keeps which update tokens it registered for each run, so that an ended
/// Activity can give them back. `DELETE /v1/devices/me/push-token` was built for
/// exactly that — "the phone knows the token is gone" — and a route with no
/// caller is the shape this whole feature exists to remove. The server's own
/// dead-token pruning is the floor underneath it, not a reason to skip it: that
/// path only fires after a push has already been wasted on a dead Activity.
actor ApiActivityTokenSink: ActivityTokenSink {
    private let api: DossierAPI
    private let environment: ApnsEnvironment
    private var registered: [String: Set<String>] = [:]

    init(api: DossierAPI, environment: ApnsEnvironment = .current) {
        self.api = api
        self.environment = environment
    }

    func register(activityToken token: String, kind: PushTokenKind, runId: String?) async {
        // Voided. A token that failed to register means an Activity that will
        // not update remotely — bad, and not worth taking a run down for. The
        // next rotation registers again.
        _ = try? await api.registerPushToken(
            kind: kind, token: token, runId: runId, environment: environment
        )
        // Only per-Activity tokens are remembered. The push-to-start token
        // belongs to the app rather than to any run, and revoking it when one
        // run ended would stop the next one ever starting.
        if kind == .liveActivityUpdate, let runId {
            registered[runId, default: []].insert(token)
        }
    }

    func revokeActivityTokens(runId: String) async {
        guard let tokens = registered.removeValue(forKey: runId) else { return }
        for token in tokens {
            _ = try? await api.revokePushToken(token: token)
        }
    }
}

// MARK: - The system implementations

#if canImport(UIKit)

struct SystemPushPermissions: PushPermissions {
    func requestAuthorization() async -> Bool {
        let center = UNUserNotificationCenter.current()
        // Asked once. A person who already answered is not asked again — iOS
        // returns the previous answer without a prompt, and re-prompting is
        // impossible anyway.
        let granted = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        return granted ?? false
    }
}

/// The bridge between `UIApplicationDelegate` and an `await`.
///
/// APNs registration is a callback on the app delegate and there is exactly one
/// of it per process, so this is a singleton — not for convenience, but because
/// a second instance would wait for a callback that will be delivered to the
/// first one and time out.
@MainActor
final class RemoteNotificationTokens: DeviceTokenSource {
    static let shared = RemoteNotificationTokens()

    /// How long to wait for APNs. Generous, because the handshake goes over the
    /// network, and bounded, because a screen that waits for ever on a permission
    /// the user granted is worse than one that says nothing arrived.
    static let window: TimeInterval = 20

    private var waiting: [CheckedContinuation<Result<Data, PushFailure>, Never>] = []
    private var latest: Result<Data, PushFailure>?

    private init() {}

    nonisolated func deviceToken() async -> Result<Data, PushFailure> {
        await MainActor.run { UIApplication.shared.registerForRemoteNotifications() }
        return await withCheckedContinuation { continuation in
            Task { @MainActor in
                if let latest {
                    continuation.resume(returning: latest)
                    return
                }
                waiting.append(continuation)
                try? await Task.sleep(nanoseconds: UInt64(Self.window * 1_000_000_000))
                self.settle(.failure(.timedOut))
            }
        }
    }

    /// Called from the app delegate.
    func received(_ token: Data) { settle(.success(token)) }

    /// Called from the app delegate. The system's own message is carried through
    /// rather than replaced — on a build with no `aps-environment` entitlement it
    /// says exactly that, which is the most useful sentence available.
    func failed(_ error: any Error) { settle(.failure(.system(error.localizedDescription))) }

    private func settle(_ result: Result<Data, PushFailure>) {
        // A timeout that fires after a token arrived finds nothing waiting and
        // is therefore a no-op. Only a real token is remembered, so a later
        // caller gets the token rather than a stale verdict that nothing came.
        if case .success = result { latest = result }
        let pending = waiting
        waiting = []
        for continuation in pending { continuation.resume(returning: result) }
    }
}

#endif
