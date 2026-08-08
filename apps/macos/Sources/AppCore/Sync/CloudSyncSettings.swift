import Foundation

/// The cloud sync toggle's state, on this Mac.
///
/// **Off is the default and it is not merely an initial value.** A stranger who
/// never opens Settings never syncs — acceptance A5 — and the only way to make
/// that true is for the absence of a stored preference to mean off. A default of
/// on would make "nothing leaves this machine" depend on a person having found a
/// screen.
///
/// `stalled` is not `off`. A Mac that cannot reach the account has not opted
/// out: its settings are intact and it will resume. Collapsing them would tell a
/// user their decision had been silently revoked, which is the same mistake
/// DESIGN.md §7 refuses when it says an unreachable machine is dimmed rather
/// than hidden.
public enum SyncState: String, CaseIterable, Sendable, Codable {
    case off
    case on
    case stalled

    public var title: String {
        switch self {
        case .off: return "Off"
        case .on: return "On"
        case .stalled: return "Stalled"
        }
    }
}

public final class CloudSyncSettings {
    public enum Key {
        public static let enabled = "sync.cloudSyncEnabled"
        public static let salt = "sync.saltB64u"
        public static let lastSyncedAt = "sync.lastSyncedAt"
        public static let stalledSince = "sync.stalledSince"
    }

    /// **Off.** See the type's note: this constant is acceptance A5.
    public static let enabledDefault = false

    private let store: KeyValueStore

    public init(store: KeyValueStore) { self.store = store }

    public var isEnabled: Bool {
        get { store.bool(forKey: Key.enabled) ?? Self.enabledDefault }
        set { store.set(newValue, forKey: Key.enabled) }
    }

    /// The per-fleet KDF salt. Public by design — it is what lets a second Mac
    /// derive the same key from the same passphrase — and stored rather than
    /// re-generated, because a new salt would make every previously sealed box
    /// unopenable.
    public var saltB64u: String? {
        get { store.string(forKey: Key.salt) }
        set { if let newValue { store.set(newValue, forKey: Key.salt) } }
    }

    public var lastSyncedAt: String? {
        get { store.string(forKey: Key.lastSyncedAt) }
        set { if let newValue { store.set(newValue, forKey: Key.lastSyncedAt) } }
    }

    public var stalledSince: String? {
        get { store.string(forKey: Key.stalledSince) }
        set { if let newValue { store.set(newValue, forKey: Key.stalledSince) } }
    }

    /// The state the row renders.
    ///
    /// Derived rather than stored: a stored tri-state can disagree with the
    /// toggle, and the disagreement always resolves the wrong way — a row
    /// showing `stalled` for a machine whose sync is off reads as "we are still
    /// trying", which is the one thing the off state must never suggest.
    public var state: SyncState {
        guard isEnabled else { return .off }
        return stalledSince == nil ? .on : .stalled
    }

    /// The line under the row title. Never blank: an unexplained state is what
    /// DESIGN.md §7 refuses for an unavailable runner, for the same reason —
    /// the reason is the actionable part.
    public func detail(itemCount: Int) -> String {
        switch state {
        case .off:
            return "Off · this Mac has sent nothing to an account"
        case .on:
            guard let lastSyncedAt else {
                return "On · \(itemCount) items · keys sealed on this Mac"
            }
            return "Last synced \(lastSyncedAt) · \(itemCount) items · keys sealed on this Mac"
        case .stalled:
            guard let stalledSince else {
                return "Could not reach your account. Your settings are unchanged on this Mac and nothing was lost."
            }
            return "Could not reach your account since \(stalledSince). Your settings are unchanged on this Mac and nothing was lost."
        }
    }
}
