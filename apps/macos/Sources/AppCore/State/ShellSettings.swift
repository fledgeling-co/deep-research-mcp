import Foundation

/// DESIGN.md §10 macOS: "Follows the system by default." The mock's Settings row
/// offers System / Light / Dark in that order.
public enum AppearancePreference: String, CaseIterable, Sendable, Codable {
    case system
    case light
    case dark

    public var title: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    /// The scheme to paint in. `.system` needs the environment's answer, which the
    /// view supplies — resolving it here keeps the decision testable.
    public func resolve(systemScheme: ColorScheme) -> ColorScheme {
        switch self {
        case .system: return systemScheme
        case .light: return .light
        case .dark: return .dark
        }
    }
}

/// The smallest persistence surface that does the job, injected so defaults and
/// round-trips are unit tests rather than a `UserDefaults` side effect in the suite.
public protocol KeyValueStore: AnyObject {
    func bool(forKey key: String) -> Bool?
    func string(forKey key: String) -> String?
    func set(_ value: Bool, forKey key: String)
    func set(_ value: String, forKey key: String)
}

public final class InMemoryKeyValueStore: KeyValueStore {
    private var bools: [String: Bool] = [:]
    private var strings: [String: String] = [:]

    public init(bools: [String: Bool] = [:], strings: [String: String] = [:]) {
        self.bools = bools
        self.strings = strings
    }

    public func bool(forKey key: String) -> Bool? { bools[key] }
    public func string(forKey key: String) -> String? { strings[key] }
    public func set(_ value: Bool, forKey key: String) { bools[key] = value }
    public func set(_ value: String, forKey key: String) { strings[key] = value }
}

/// The three Settings rows this feature owns.
///
/// The mock's Settings screen carries five rows; cloud sync belongs to
/// `DOS-cloud-sync` and skill install to `DOS-runners`, so neither is drawn here.
/// Drawing a row a sibling owns would create the merge conflict the fleet's scope
/// boundaries exist to avoid.
public final class ShellSettings {
    public enum Key {
        public static let keepRunning = "shell.keepRunningWhenWindowClosed"
        public static let appearance = "shell.appearance"
        public static let endpoint = "shell.endpointURL"
        public static let agentMode = "shell.agentModeEnabled"
        public static let installationId = "shell.installationId"
    }

    /// Defaults to **off**, unlike every other switch here.
    ///
    /// Turning it on opens a listening socket and starts a Node process that can
    /// spend money on the person's behalf. Loopback-bound and token-gated, but a
    /// capability that arrives without anybody asking for it is not one somebody
    /// consented to — and the two switches that default on (`keepRunning`, and
    /// the appearance follow) open nothing.
    public static let agentModeDefault = false

    /// Defaults to **on**: the app must be running to accept a job dispatched from
    /// a paired phone, and the mock's own Settings row shows it on.
    public static let keepRunningDefault = true

    /// The mock's endpoint field, verbatim.
    public static let endpointDefault = "https://app.dossier.fledgeling.app"

    private let store: KeyValueStore

    public init(store: KeyValueStore) { self.store = store }

    public var keepRunningWhenWindowClosed: Bool {
        get { store.bool(forKey: Key.keepRunning) ?? Self.keepRunningDefault }
        set { store.set(newValue, forKey: Key.keepRunning) }
    }

    /// Whether this Mac hosts `dossier-app-mcp` on loopback for a local agent.
    ///
    /// A preference, deliberately — not a command. The Settings toggle writes
    /// this and reads published state; `AppMCPHostController` is what starts and
    /// stops the process. A toggle that spawned directly would be a control that
    /// can hang on somebody else's binary, which is the one thing `ShellStore`'s
    /// whole arrangement exists to prevent.
    public var agentModeEnabled: Bool {
        get { store.bool(forKey: Key.agentMode) ?? Self.agentModeDefault }
        set { store.set(newValue, forKey: Key.agentMode) }
    }

    public var appearance: AppearancePreference {
        get {
            guard let raw = store.string(forKey: Key.appearance),
                  let value = AppearancePreference(rawValue: raw) else { return .system }
            return value
        }
        set { store.set(newValue.rawValue, forKey: Key.appearance) }
    }

    /// Kept as a string, not a `URL`: a person types into this field and a half-typed
    /// URL must not be silently discarded on the way to disk.
    public var endpointURL: String {
        get { store.string(forKey: Key.endpoint) ?? Self.endpointDefault }
        set { store.set(newValue, forKey: Key.endpoint) }
    }

    /// True when the endpoint is a usable absolute http(s) URL. The shell shows the
    /// state; it never dials the endpoint — nothing in this feature reaches the
    /// network (spec assumption 10).
    public var endpointIsWellFormed: Bool {
        guard let url = URL(string: endpointURL.trimmingCharacters(in: .whitespaces)),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              url.host?.isEmpty == false
        else { return false }
        return true
    }

    /// The contract's floor and ceiling for `installationId`, named here so a test
    /// asserts the bound rather than a magic number.
    public static let installationIdLength = 8...128

    /// This install's own id, minted once and kept.
    ///
    /// `POST /v1/pairing/redeem` takes it, and it is what the mock's *"then this
    /// device waits 15 minutes"* counts against. `apps/api` documents it as
    /// **trusted for UX and NOT for security** — the service also counts per address,
    /// precisely because a value the client picks can be rotated.
    ///
    /// So it lives here, in ordinary settings, and **not** in the credential
    /// Keychain. Two reasons, and the second is the one that would have bitten:
    /// a non-secret does not belong in a store whose whole job is secrets, and that
    /// store is cleared by unpair — which would silently reset this Mac's attempt
    /// budget every time somebody unpaired.
    ///
    /// It is still minted from the CSPRNG. It costs nothing to do so, and a
    /// guessable or colliding value would let one machine consume another's
    /// allowance. `DeviceCredential.randomToken()` is that generator, already in this
    /// module and already tested — never `Int.random(in:)` over a character set.
    ///
    /// A method rather than a property because reading it can **write**, which is the
    /// same signal `DeviceCredential.accessToken()` sends for the same reason.
    public func installationId() -> String {
        if let existing = store.string(forKey: Key.installationId),
           Self.installationIdLength.contains(existing.count) {
            return existing
        }
        let minted = DeviceCredential.randomToken()
        store.set(minted, forKey: Key.installationId)
        return minted
    }
}

/// The `UserDefaults` binding, wired by the app and never by a test.
public final class UserDefaultsKeyValueStore: KeyValueStore {
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func bool(forKey key: String) -> Bool? {
        defaults.object(forKey: key) == nil ? nil : defaults.bool(forKey: key)
    }

    public func string(forKey key: String) -> String? { defaults.string(forKey: key) }
    public func set(_ value: Bool, forKey key: String) { defaults.set(value, forKey: key) }
    public func set(_ value: String, forKey key: String) { defaults.set(value, forKey: key) }
}
