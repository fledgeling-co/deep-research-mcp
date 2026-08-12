import Combine
import SwiftUI
import UIKit
import DossierKit
import DossierTypefaces

@main
struct DossierApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var router = DeepLinkRouter()
    @StateObject private var store = AppStore(api: DossierAPI(
        baseURL: AppConfiguration.cloudURL,
        transport: URLSessionTransport(),
        credentials: KeychainCredentialStore()
    ))
    /// `LiveActivityDriver`'s owner. Until this existed the driver was
    /// constructed by nobody — a watchdog against a frozen Live Activity that
    /// nothing ever ran (`DOS-push-transport` §9.1).
    @StateObject private var activities = LiveActivityTicker()

    /// The bundled faces go in before any scene is built.
    ///
    /// A phone has no Bricolage Grotesque, no Space Mono and no Newsreader, so
    /// without this every surface renders in SF Pro — which DESIGN.md §10 names as
    /// the failure to avoid, because the three registers collapse into one and the
    /// app stops looking like the product. Idempotent.
    init() {
        BundledTypefaces.register()
    }

    var body: some Scene {
        WindowGroup {
            RootView(store: store, router: router)
                // Every widget surface deep-links; this is where those links land.
                .onOpenURL { url in router.open(url) }
                .task { await store.registerForPush() }
                // Started here rather than from the paywall, because it has to
                // still be listening when nobody is looking at the paywall: an
                // Ask to Buy approved an hour later arrives through this.
                .task { store.startWatchingTransactions() }
                .onReceive(pushDelegate.arrivals) { notification in
                    Task { await store.received(notification) }
                }
        }
        .onChange(of: scenePhase) { _, phase in
            activities.scenePhaseChanged(to: .init(phase))
        }
    }
}

extension LiveActivityTicker.ScenePhaseState {
    init(_ phase: ScenePhase) {
        switch phase {
        case .active: self = .active
        case .inactive: self = .inactive
        case .background: self = .background
        // A phase this SDK does not know is treated as not-active. Running a
        // reconcile loop for a scene nobody can name is the wrong side to err on.
        @unknown default: self = .inactive
        }
    }
}

/// The three APNs callbacks that only exist on `UIApplicationDelegate`.
///
/// A delegate rather than a SwiftUI modifier because there is no SwiftUI form of
/// `didRegisterForRemoteNotificationsWithDeviceToken` — it is the one part of
/// push that cannot be expressed in the newer API and has to be bridged.
///
/// It holds no state and makes no decisions. The token goes to
/// `RemoteNotificationTokens`, which is what a registrar is awaiting, and a
/// notification is parsed by `RemoteNotification.parse` before anything acts on
/// it — a push payload is untrusted input, and this class must not be the place
/// that forgets it.
final class PushDelegate: NSObject, UIApplicationDelegate {
    /// Parsed arrivals. A subject rather than a callback so more than one
    /// surface can observe without them having to know about each other.
    let arrivals = PassthroughSubject<RemoteNotification, Never>()

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in RemoteNotificationTokens.shared.received(deviceToken) }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        Task { @MainActor in RemoteNotificationTokens.shared.failed(error) }
    }

    /// A remote notification delivered while the app is running.
    ///
    /// Foreground only, deliberately. Waking a backgrounded app for a push needs
    /// the `remote-notification` background mode, and `apps/api` sends alerts
    /// rather than silent pushes — a backgrounded phone gets the banner, and
    /// tapping it opens the app through the deep link the payload names. This
    /// declares no capability the app does not exercise.
    ///
    /// `.noData` for anything unrecognised: reporting `.newData` for a payload
    /// nothing acted on teaches iOS to keep waking the app for pushes it does
    /// nothing with.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard let notification = RemoteNotification.parse(userInfo) else { return .noData }
        arrivals.send(notification)
        return .newData
    }
}

/// Where the cloud is.
///
/// `APPS-00` makes "bring your own hosted Dossier endpoint URL" a free path
/// alongside pairing to your own Mac, so the base URL is configurable rather
/// than compiled in. It is read from the Info.plist at launch and falls back to
/// the product's own cloud; `SettingsScreen` shows which one is in use, because
/// a person running against their own deployment should be able to see that
/// from inside the app rather than infer it.
enum AppConfiguration {
    static let defaultCloud = "https://api.dossier.fledgeling.app"

    static var cloudURL: URL {
        let configured = Bundle.main.object(forInfoDictionaryKey: "DossierCloudURL") as? String
        let candidate = configured?.trimmingCharacters(in: .whitespaces) ?? ""
        return URL(string: candidate.isEmpty ? defaultCloud : candidate)
            ?? URL(string: defaultCloud)!
    }
}

/// Where a tap from a widget, an Activity or the Control Centre control ends up.
///
/// Parsing is `DossierKit.DeepLink.parse`, which refuses anything it does not
/// recognise rather than guessing — a URL handed to the app by the system is
/// untrusted input, and anything on the device can send one.
@MainActor
final class DeepLinkRouter: ObservableObject {
    @Published private(set) var destination: DeepLink?
    @Published private(set) var rejected: URL?

    /// Which tab is showing. A link that names a surface selects its tab, so a
    /// widget tap lands on the thing it depicted rather than on wherever the app
    /// happened to be left.
    @Published var tab: Tab = .fleet
    /// Non-nil when a link named a specific run to open.
    @Published var runId: String?

    func open(_ url: URL) {
        guard let link = DeepLink.parse(url) else {
            rejected = url
            return
        }
        rejected = nil
        destination = link
        route(link)
    }

    private func route(_ link: DeepLink) {
        switch link {
        case let .run(id):
            runId = id
            tab = .fleet
        case .budget:
            tab = .spend
        case let .report(id):
            runId = nil
            tab = .reports
            _ = id
        case .fleet:
            runId = nil
            tab = .fleet
        case .newRun:
            runId = nil
            tab = .fleet
        }
    }

    var isShowingRun: Binding<Bool> {
        Binding(get: { self.runId != nil }, set: { if !$0 { self.runId = nil } })
    }

    func selectedRun(in store: AppStore) -> WireRun? {
        guard let runId else { return nil }
        return store.runs.value?.first { $0.id == runId }
    }

    var summary: String {
        guard let destination else {
            return rejected.map { "Ignored an unrecognised link: \($0.absoluteString)" }
                ?? "Scaffolded and ready."
        }
        switch destination {
        case let .run(id): return "Open run \(id)"
        case let .budget(provider): return "Open the \(provider) budget"
        case let .report(id): return "Open report \(id)"
        case .fleet: return "Open the fleet"
        case .newRun: return "Start a research run"
        }
    }
}
