// swift-tools-version: 5.9
// Testable app logic lives here (SPM) so `swift test` runs without Xcode signing;
// the signable .app is wired by project.yml (XcodeGen).
//
// Three targets, and the split is load-bearing:
//   AppCore   — pure Swift, NO SwiftUI import. Every design rule and every state
//               decision lives here, so `swift test` can assert them directly.
//   DossierRunners — which engine can execute a research job, how it is invoked,
//               and the /dossier-report skill install. Pure Swift, no SwiftUI, and
//               it produces an invocation as a VALUE rather than spawning one, so
//               every runner's argv is assertable without a subprocess.
//   DossierUI — the SwiftUI views. A real library target rather than app-target-only
//               source, so `swift build` compiles every view and none can rot unseen.
//   (AppMain lives outside SPM: it is the @main App wired by project.yml.)
import PackageDescription

let package = Package(
    name: "DossierPackage",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "AppCore", targets: ["AppCore"]),
        .library(name: "DossierRunners", targets: ["DossierRunners"]),
        .library(name: "DossierUI", targets: ["DossierUI"]),
    ],
    targets: [
        .target(name: "AppCore", path: "Sources/AppCore"),
        .target(
            name: "DossierRunners",
            dependencies: ["AppCore"],
            path: "Sources/DossierRunners"
        ),
        .target(
            name: "DossierUI",
            dependencies: ["AppCore", "DossierRunners"],
            path: "Sources/DossierUI",
            resources: [.process("Resources")]
        ),
        .testTarget(name: "AppCoreTests", dependencies: ["AppCore"], path: "Tests/AppCoreTests"),
        .testTarget(
            name: "DossierRunnersTests",
            dependencies: ["DossierRunners"],
            path: "Tests/DossierRunnersTests"
        ),
        .testTarget(name: "DossierUITests", dependencies: ["DossierUI"], path: "Tests/DossierUITests"),
    ]
)
