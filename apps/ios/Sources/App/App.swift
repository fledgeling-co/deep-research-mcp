import SwiftUI
import DossierKit
import DossierTypefaces

@main
struct DossierApp: App {
    @StateObject private var router = DeepLinkRouter()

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
            ContentView(router: router)
                // Every widget surface deep-links; this is where those links land.
                .onOpenURL { url in router.open(url) }
        }
    }
}

/// Where a tap from a widget, an Activity or the Control Centre control ends up.
///
/// Parsing is `DossierKit.DeepLink.parse`, which refuses anything it does not
/// recognise rather than guessing — a URL handed to the app by the system is
/// untrusted input, and anything on the device can send one.
///
/// The destinations themselves are the phone's tabs, which this feature does not
/// build: `apps/ios` is a scaffold and the Fleet / Reports / Spend surfaces
/// belong to other briefs. What is here is the routing and the record of where
/// each link goes, so wiring a real screen to it later is a one-line change
/// rather than a rediscovery of the URL scheme.
@MainActor
final class DeepLinkRouter: ObservableObject {
    @Published private(set) var destination: DeepLink?
    @Published private(set) var rejected: URL?

    func open(_ url: URL) {
        guard let link = DeepLink.parse(url) else {
            rejected = url
            return
        }
        rejected = nil
        destination = link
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

struct ContentView: View {
    @ObservedObject var router: DeepLinkRouter

    var body: some View {
        VStack(spacing: 12) {
            Text("Dossier").font(.largeTitle.bold())
            Text(router.summary).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding()
    }
}
