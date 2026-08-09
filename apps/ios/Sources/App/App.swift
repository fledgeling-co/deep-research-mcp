import SwiftUI
import DossierKit
import DossierTypefaces

@main
struct DossierApp: App {
    @StateObject private var router = DeepLinkRouter()
    @StateObject private var store = AppStore(api: DossierAPI(
        baseURL: AppConfiguration.cloudURL,
        transport: URLSessionTransport(),
        credentials: KeychainCredentialStore()
    ))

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
        }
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
