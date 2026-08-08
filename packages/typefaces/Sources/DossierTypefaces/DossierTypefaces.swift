import CoreText
import Foundation

/// The three typefaces `design/DESIGN.md` §3 assigns strict roles to — grotesk for
/// chrome, mono for every number, serif for the reading register — bundled rather
/// than assumed installed, per §10.
///
/// Everything here is about one sentence in the design contract: *"Bundle
/// Bricolage Grotesque, Space Mono and Newsreader in the app targets; do not rely
/// on them being installed."* The repository had no font files at all when that
/// sentence was written, so a native target rendered in SF Pro and looked like a
/// different application.
///
/// ## Registration is programmatic, and that is not a style choice
///
/// The obvious route on Apple platforms is `ATSApplicationFontsPath` (macOS) or
/// `UIAppFonts` (iOS) in the app's Info.plist. Neither can reach these files: SPM
/// puts a target's resources in a nested bundle inside the app, and both keys are
/// resolved relative to the *app's* own resource directory. `CTFontManager` takes
/// a URL, which is the only address a nested bundle has.
///
/// It also makes the acceptance testable. The brief asked that a native target be
/// shown to render the correct face *"asserted by a test rather than by looking at
/// a screenshot"*, and a font registered from code is a font a test can register
/// and interrogate.
public enum BundledTypefaces {
    // MARK: - What is here

    /// The families, in `DESIGN.md` §3's order: chrome, numbers, reading.
    ///
    /// These are the *typographic* family names (`name` ID 16). Two of the three
    /// files carry a different legacy family name — Bricolage's `name` ID 1 is
    /// "Bricolage Grotesque 96pt ExtraBold" and Newsreader's is "Newsreader 16pt",
    /// each being the default instance's name rather than the family's. CoreText
    /// reads ID 16 and exposes these, which is why the binaries ship unmodified;
    /// `RegistrationTests` asserts it rather than trusting it.
    public static let families = ["Bricolage Grotesque", "Space Mono", "Newsreader"]

    /// The files registered with CoreText, and the only fonts in the app bundle.
    ///
    /// The Newsreader italic is vendored at `Sources/DossierTypefaces/WebOnly/`
    /// and is excluded from this target's resources — `.copy("Resources")` copies
    /// a directory, so leaving it there would ship half a megabyte inside every
    /// app binary for a face nothing draws. It is the web build's input: the
    /// published report page renders markdown, markdown emits `<em>`, and a
    /// `unicode-range`d web face costs nothing until a page uses one. When a
    /// native reading view lands, move the file into `Resources/Fonts/` and add it
    /// here — see `PROVENANCE.md`.
    public static let registeredFontFileNames = [
        "BricolageGrotesque[opsz,wdth,wght].ttf",
        "Newsreader[opsz,wght].ttf",
        "SpaceMono-Regular.ttf",
        "SpaceMono-Bold.ttf",
    ]

    /// Vendored in this package, licensed and hashed alongside the rest, and
    /// deliberately not in the app bundle. Named rather than URL'd because it has
    /// no bundle URL: the web build reads it from the repository.
    public static let webOnlyFontFileNames = ["Newsreader-Italic[opsz,wght].ttf"]

    /// SIL OFL 1.1 §2: the licence travels with the font, in original or modified
    /// form. These ship *inside the app bundle*, not only in the repository.
    public static let licenceFileNames = [
        "OFL-BricolageGrotesque.txt",
        "OFL-Newsreader.txt",
        "OFL-SpaceMono.txt",
    ]

    // MARK: - Optical sizing

    /// Families whose optical size CoreText tracks by itself.
    ///
    /// Measured on macOS 26, 9 August 2026: Newsreader asked for at 13.5pt resolves
    /// `opsz=13.5`, at 44pt `opsz=44`, and clamps at its 6–72 axis bounds.
    public static let automaticOpticalSizing: Set<String> = ["Newsreader"]

    /// Families with a live `opsz` axis that CoreText does **not** track, so we set
    /// it ourselves.
    ///
    /// Measured the same day: Bricolage pins `opsz=14` at every point size — the
    /// coordinate of its named text instances — so `DESIGN.md`'s 44px headline
    /// would render at the optical size of a 14pt label. The axis is doing real
    /// work, not decorating the file: at 100pt the `H` advance is 70.33 units at
    /// `opsz=12` and 62.10 at `opsz=96`.
    ///
    /// This is a constant rather than a runtime probe because probing on every font
    /// construction would cost two font creations per label. `OpticalSizingTests`
    /// is the probe, and it fails if either family's behaviour changes.
    public static let manualOpticalSizing: Set<String> = ["Bricolage Grotesque"]

    // MARK: - Resources

    /// Where `.copy("Resources")` actually put the directory.
    ///
    /// Two candidates, because a resource bundle is laid out differently depending
    /// on where it ends up. On iOS and inside `swift test` it is flat, so the
    /// directory sits at the bundle root; a macOS bundle with an Info.plist puts it
    /// under `Contents/Resources`, which is what `resourceURL` reports. Checking for
    /// the directory rather than assuming one shape is what stops this returning a
    /// path that exists on a developer's machine and not in the shipped app.
    private static var resourceRoot: URL? {
        for base in [Bundle.module.resourceURL, Bundle.module.bundleURL].compactMap({ $0 }) {
            let candidate = base.appendingPathComponent("Resources", isDirectory: true)
            var isDirectory: ObjCBool = false
            if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory),
               isDirectory.boolValue {
                return candidate
            }
        }
        return nil
    }

    /// URLs of the files `register()` hands to CoreText, in declaration order.
    public static func registeredFontURLs() -> [URL] {
        guard let root = resourceRoot?.appendingPathComponent("Fonts", isDirectory: true) else { return [] }
        return registeredFontFileNames.map { root.appendingPathComponent($0) }
    }

    /// URLs of the three OFL texts, which ship in the app bundle.
    public static func licenceURLs() -> [URL] {
        guard let root = resourceRoot?.appendingPathComponent("Licences", isDirectory: true) else { return [] }
        return licenceFileNames.map { root.appendingPathComponent($0) }
    }

    // MARK: - Registration

    public struct Failure: Sendable, Equatable {
        public let fileName: String
        public let reason: String
    }

    /// What `register()` actually achieved.
    ///
    /// A ledger rather than a `Bool`, for the same reason the run store keeps one:
    /// a registration that half-succeeds leaves the app in SF Pro for one register
    /// and correct for the others, which is the state hardest to notice and hardest
    /// to explain. The caller gets the families that came up and the files that did
    /// not, with a reason each.
    public struct Outcome: Sendable, Equatable {
        public let resolvableFamilies: [String]
        public let failures: [Failure]

        /// Every declared family resolves and no file failed.
        public var isComplete: Bool {
            failures.isEmpty && Set(resolvableFamilies) == Set(BundledTypefaces.families)
        }
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var cachedOutcome: Outcome?

    /// Register the bundled faces with CoreText, process-scoped.
    ///
    /// Idempotent, and safe to call from anywhere: the result is computed once and
    /// returned thereafter. `.process` scope rather than `.persistent` deliberately
    /// — an app should not install fonts onto the user's system to draw its own
    /// chrome, and a process-scoped registration disappears with the process.
    @discardableResult
    public static func register() -> Outcome {
        lock.lock()
        defer { lock.unlock() }
        if let cachedOutcome { return cachedOutcome }

        var failures: [Failure] = []
        for url in registeredFontURLs() {
            let name = url.lastPathComponent
            guard FileManager.default.fileExists(atPath: url.path) else {
                failures.append(Failure(fileName: name, reason: "not in the resource bundle"))
                continue
            }
            var error: Unmanaged<CFError>?
            if CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) { continue }
            let cfError = error?.takeRetainedValue()
            // Already-registered is success: this is called from app launch, from
            // previews and from tests, and a second call must not be an error.
            if CFErrorGetCode(cfError) == CFIndex(CTFontManagerError.alreadyRegistered.rawValue) { continue }
            failures.append(Failure(fileName: name, reason: describe(cfError)))
        }

        let outcome = Outcome(
            resolvableFamilies: families.filter { isResolvable($0) },
            failures: failures
        )
        cachedOutcome = outcome
        return outcome
    }

    private static func describe(_ error: CFError?) -> String {
        guard let error else { return "registration failed with no error" }
        return (CFErrorCopyDescription(error) as String?) ?? "registration failed (code \(CFErrorGetCode(error)))"
    }

    /// Whether CoreText can currently resolve a family name to a real face.
    ///
    /// Asks CoreText for the family and checks what came back, rather than reading
    /// `CTFontManagerCopyAvailableFontFamilyNames`. Font matching never fails — ask
    /// for a family that does not exist and you get a substitute — so a lookup that
    /// does not compare the answer to the question proves nothing.
    public static func isResolvable(_ family: String) -> Bool {
        let descriptor = CTFontDescriptorCreateWithAttributes(
            [kCTFontFamilyNameAttribute: family] as CFDictionary
        )
        let font = CTFontCreateWithFontDescriptor(descriptor, 12, nil)
        return (CTFontCopyFamilyName(font) as String) == family
    }

    // MARK: - Font construction

    /// A face from a bundled family at a size and weight, with the optical size set
    /// where CoreText will not set it.
    ///
    /// `weightTrait` is CoreText's normalised weight, the same scale
    /// `kCTFontWeightTrait` uses: 0 is regular, 0.23 medium, 0.3 semibold, 0.4 bold.
    /// Weight goes through the trait path rather than through the `wght` axis so
    /// that Space Mono — which has no axes at all, only a Regular and a Bold —
    /// answers the same call as the two variable families.
    ///
    /// Returns `nil` when the family is not resolvable, so a caller can fall back
    /// rather than silently draw a substituted face believing it is the brand.
    public static func ctFont(family: String, size: Double, weightTrait: Double = 0) -> CTFont? {
        guard isResolvable(family) else { return nil }

        var attributes: [CFString: Any] = [
            kCTFontFamilyNameAttribute: family,
            kCTFontTraitsAttribute: [kCTFontWeightTrait: weightTrait],
        ]
        if manualOpticalSizing.contains(family), let opsz = opticalSize(for: family, at: size) {
            attributes[kCTFontVariationAttribute] = [opszAxisTag: opsz]
        }
        let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        return CTFontCreateWithFontDescriptor(descriptor, size, nil)
    }

    /// `'opsz'` as the 32-bit tag CoreText's variation dictionary is keyed by.
    static let opszAxisTag: UInt32 = 0x6F70_737A

    /// The point size clamped into the family's own `opsz` range.
    ///
    /// Clamped rather than passed through: a value outside the axis is undefined
    /// behaviour in the spec and, in practice, quietly snaps to a bound anyway.
    /// Doing it here means the value we set is the value we can assert.
    static func opticalSize(for family: String, at size: Double) -> Double? {
        guard let range = opticalSizeRange(for: family) else { return nil }
        return min(max(size, range.lowerBound), range.upperBound)
    }

    /// The family's `opsz` axis bounds, read from the font rather than hardcoded.
    static func opticalSizeRange(for family: String) -> ClosedRange<Double>? {
        let descriptor = CTFontDescriptorCreateWithAttributes(
            [kCTFontFamilyNameAttribute: family] as CFDictionary
        )
        let font = CTFontCreateWithFontDescriptor(descriptor, 12, nil)
        guard let axes = CTFontCopyVariationAxes(font) as? [[CFString: Any]] else { return nil }
        for axis in axes {
            guard let identifier = axis[kCTFontVariationAxisIdentifierKey] as? UInt32,
                  identifier == opszAxisTag,
                  let low = axis[kCTFontVariationAxisMinimumValueKey] as? Double,
                  let high = axis[kCTFontVariationAxisMaximumValueKey] as? Double
            else { continue }
            return low...high
        }
        return nil
    }
}
