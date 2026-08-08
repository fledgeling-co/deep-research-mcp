// swift-tools-version: 6.0
import PackageDescription

// A platform-neutral library, not an app target: the Mac and the phone both
// need these rules, and `swift test` runs them without Xcode, a scheme or a
// generated project. It lives at `packages/` rather than inside `apps/macos`
// because that package belongs to DOS-macos-shell, and because a Swift
// directory with no package.json is invisible to pnpm and cannot collide with
// the JavaScript workspace.
let package = Package(
    name: "DossierKit",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "DossierKit", targets: ["DossierKit"])
    ],
    targets: [
        .target(name: "DossierKit"),
        .testTarget(name: "DossierKitTests", dependencies: ["DossierKit"]),
    ]
)
