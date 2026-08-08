// swift-tools-version: 6.0
import PackageDescription

// The three faces `design/DESIGN.md` §3 names, vendored with their licences and
// put in front of CoreText.
//
// It lives at `packages/` rather than inside either app because BOTH the Mac and
// the phone bundle the same files, and a second copy of a megabyte of font
// binaries is a second thing to keep in step. Like `packages/dossier-kit` it has
// no package.json, so pnpm and turbo cannot see it — `pnpm swift:gate` is what
// runs its tests, and that is deliberate rather than an oversight.
//
// `.copy` rather than `.process`: a `.ttf` has no processing rule, so `.process`
// would leave the bundle layout to whatever the toolchain decides that release,
// and the tests look these files up by name.
let package = Package(
    name: "DossierTypefaces",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "DossierTypefaces", targets: ["DossierTypefaces"])
    ],
    targets: [
        .target(
            name: "DossierTypefaces",
            // `WebOnly` holds the Newsreader italic, which `apps/web` subsets and
            // no native surface draws yet. Excluded rather than merely
            // unregistered: `.copy("Resources")` copies the DIRECTORY, so a file
            // sitting in it ships inside the app whether or not any code asks for
            // it, and half a megabyte with no call site is payload for nothing.
            exclude: ["WebOnly"],
            resources: [.copy("Resources")]
        ),
        .testTarget(name: "DossierTypefacesTests", dependencies: ["DossierTypefaces"]),
    ]
)
