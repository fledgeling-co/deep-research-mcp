import SwiftUI

@main
struct DossierApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text("Dossier").font(.largeTitle.bold())
            Text("Scaffolded and ready.").foregroundStyle(.secondary)
        }
        .padding()
    }
}
