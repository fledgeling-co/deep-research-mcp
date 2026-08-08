// swift-tools-version: 5.9
// Testable app logic lives here (SPM) so `swift test` runs without Xcode signing;
// the signable .app is wired by project.yml (XcodeGen).
//
// Four targets, and the split is load-bearing:
//   AppCore   — pure Swift, NO SwiftUI import. Every design rule and every state
//               decision lives here, so `swift test` can assert them directly.
//   DossierRunners — which engine can execute a research job, how it is invoked,
//               and the /dossier-report skill install. Pure Swift, no SwiftUI, and
//               it produces an invocation as a VALUE rather than spawning one, so
//               every runner's argv is assertable without a subprocess.
//   DossierRunLifecycle — the run store and the engine: the durable journal, the
//               recovery loop, and the only writer of `~/.dossier/status.json`.
//               It is a separate target from AppCore ON PURPOSE — `RunStoreBoundary`
//               asserts the shell can never resolve into the run store, and that
//               claim is only meaningful while the shell cannot import the code
//               that owns it.
//   DossierUI — the SwiftUI views. A real library target rather than app-target-only
//               source, so `swift build` compiles every view and none can rot unseen.
//   DossierWidgets — the Notification Centre / Desktop widget's views and its
//               menu-bar reconciliation. Depends on DossierKit, which is where the
//               timeline engine lives so the iPhone's widget extension can link the
//               same code; this target holds only what is macOS-shaped.
//   (AppMain and the widget extension live outside SPM: they are wired by project.yml.)
import PackageDescription

let package = Package(
    name: "DossierPackage",
    platforms: [.macOS(.v14)],
    // `packages/dossier-kit` by path. It is the Swift half of
    // `packages/contract`, pinned to the TypeScript side by a shared fixture
    // table, and both the Mac and the phone need it. Depending on it here is
    // what stops a THIRD copy of the same rules appearing in AppCore: the
    // budget rules already exist twice (DossierKit and AppCore's
    // BudgetPresentation, held together by a parity test), and repeating that
    // for the ledger would mean three implementations of one sentence.
    products: [
        .library(name: "AppCore", targets: ["AppCore"]),
        .library(name: "DossierRunners", targets: ["DossierRunners"]),
        .library(name: "DossierRunLifecycle", targets: ["DossierRunLifecycle"]),
        .library(name: "DossierUI", targets: ["DossierUI"]),
        .library(name: "DossierWidgets", targets: ["DossierWidgets"]),
    ],
    dependencies: [
        // The shared rules and the shared timeline engine, mirrored from
        // `packages/contract` and pinned to it by fixtures both suites read.
        // Depended on rather than re-implemented: a third copy of "should this
        // retry" is a third answer, and the answers are about money. It lives at
        // `packages/` rather than here because an iOS widget extension links it
        // too, and this package is macOS-only.
        .package(path: "../../packages/dossier-kit"),
        // The three faces DESIGN.md §3 names, with their licences. A separate
        // package from `dossier-kit` because it is a megabyte of binaries rather
        // than rules, and because the phone bundles the same files — one copy,
        // two platforms. `DOS-typefaces`.
        .package(path: "../../packages/typefaces"),
    ],
    targets: [
        .target(
            name: "AppCore",
            dependencies: [.product(name: "DossierKit", package: "dossier-kit")],
            path: "Sources/AppCore"
        ),
        .target(
            name: "DossierRunners",
            dependencies: ["AppCore"],
            path: "Sources/DossierRunners"
        ),
        .target(
            name: "DossierRunLifecycle",
            dependencies: [
                "AppCore",
                "DossierRunners",
                .product(name: "DossierKit", package: "dossier-kit"),
            ],
            path: "Sources/DossierRunLifecycle"
        ),
        .target(
            name: "DossierUI",
            dependencies: [
                "AppCore",
                "DossierRunners",
                "DossierRunLifecycle",
                // The bundled faces. This target is the only one that turns a
                // design token into a drawn thing, so it is the only one that
                // needs them.
                .product(name: "DossierTypefaces", package: "typefaces"),
            ],
            path: "Sources/DossierUI",
            resources: [.process("Resources")]
        ),
        .target(
            name: "DossierWidgets",
            dependencies: [
                "AppCore",
                .product(name: "DossierKit", package: "dossier-kit"),
            ],
            path: "Sources/DossierWidgets"
        ),
        .testTarget(name: "AppCoreTests", dependencies: ["AppCore"], path: "Tests/AppCoreTests"),
        .testTarget(
            name: "DossierWidgetsTests",
            dependencies: ["DossierWidgets"],
            path: "Tests/DossierWidgetsTests"
        ),
        .testTarget(
            name: "DossierRunnersTests",
            dependencies: ["DossierRunners"],
            path: "Tests/DossierRunnersTests"
        ),
        .testTarget(
            name: "DossierRunLifecycleTests",
            dependencies: ["DossierRunLifecycle"],
            path: "Tests/DossierRunLifecycleTests"
        ),
        .testTarget(name: "DossierUITests", dependencies: ["DossierUI"], path: "Tests/DossierUITests"),
    ]
)
