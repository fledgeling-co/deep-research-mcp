import Foundation

/// What depositing a provider key means, in the words the sheet shows.
///
/// The sibling of `SyncScope`, and deliberately so. Both are lists a sheet
/// renders rather than paragraphs somebody wrote, for the same reason: a claim
/// that is generated from the thing it describes cannot drift from it silently.
///
/// The difference between the two is the whole point of this list existing.
/// `SyncScope` describes a copy of a key **we cannot open**. This describes a
/// copy **we can** — because a cloud sandbox has to make the paid call with it —
/// and the first entry says so before anything else, rather than leading with
/// the encryption and burying it. `vsSync` is rendered on the sheet as well, so
/// somebody who has read the sync disclosure cannot conclude the two copies
/// share a posture.
///
/// It is pinned to `VAULT_DISCLOSURE` in `packages/contract/src/vault.ts` by
/// `VaultDisclosureTests`, through `vault.fixtures.json`. Without that pin the
/// Mac could render four claims while the server enforced five, and every suite
/// in both languages would stay green — the exact failure `SyncScopeTests`
/// exists to prevent on the sync side, in a place where the consequence is a
/// provider key rather than a device name.
public struct VaultDisclosureEntry: Equatable, Sendable, Identifiable {
    /// The label, which is also the id: this list is rendered and never keyed
    /// on, and a synthetic id would be a second thing to keep in step.
    public var id: String { label }
    /// The sheet's row title.
    public let label: String
    /// The sentence under it. About consequence, not mechanism.
    public let detail: String

    public init(label: String, detail: String) {
        self.label = label
        self.detail = detail
    }
}

public enum VaultDisclosure {
    /// The version the deposit request must acknowledge.
    ///
    /// Carried in the intent rather than supplied by the host, because it
    /// records **which text the person actually read** and the host cannot know
    /// that. The server refuses a stale value, so a Mac whose sheet has fallen
    /// behind is refused rather than quietly accepted.
    public static let version = 1

    public static let all: [VaultDisclosureEntry] = [
        .init(
            label: "We can read this key",
            detail: "A cloud run makes the paid call with it, so it is stored in a form we can open. This is the one place a key of yours leaves your machine in a form anybody but you can use."
        ),
        .init(
            label: "It is encrypted at rest, under a key held outside the database",
            detail: "Somebody who takes a copy of the database gets ciphertext. Somebody who takes the running service gets what the service can reach, which is your key — encryption at rest cannot change that."
        ),
        .init(
            label: "It pays for cloud runs, under the budget you already set",
            detail: "The per-key budget still applies and a breached budget still refuses the run. Holding a key here does not raise a ceiling."
        ),
        .init(
            label: "You can revoke it at any time",
            detail: "Revoking destroys our copy immediately. Cloud runs naming that provider are refused from that moment."
        ),
    ]

    /// Rendered on the sheet beside the list, verbatim.
    public static let vsSync =
        "Sync seals your keys so we cannot open them. Holding a key for cloud runs is the opposite, and it is a separate copy: we can read that one, because a cloud sandbox has to make the paid call with it. Turning sync on never puts a key here."

    /// What revoking cannot do. On the revoke sheet, because a screen that
    /// implies otherwise leaves somebody believing they are safe.
    public static let revokeNote =
        "Rotate the key at the provider too. Deleting our copy stops us using it; it cannot undo any use that already happened."

    /// What this Mac says when the deployment holds no vault key at all.
    public static let unconfiguredReason =
        "This deployment has no vault key configured, so it cannot hold provider keys. Cloud runs can use credits, or run on one of your Macs."

    /// What this Mac says when it has no device credential of its own.
    ///
    /// A deposit is an intent the cloud half performs as **this device**, so a Mac
    /// that cannot authenticate cannot deposit — and offering a control whose only
    /// outcome is a refusal is worse than not offering it. Rendered through the
    /// row's existing refusal path, in the row's existing tone, so this is a
    /// sentence rather than a new state.
    ///
    /// Not in `packages/contract`, unlike the four disclosure claims: those are
    /// enforced by the server and must be pinned to it, and this is a fact about
    /// this machine that no server has an opinion about.
    public static let unpairedReason =
        "This Mac is not paired with a fleet, so it cannot deposit a key for cloud runs. Pair it first; the deposit is made as this device."

    /// And when the fleet has turned this Mac's credential down. Distinct from
    /// `unpairedReason` for `AppMCPHostRefusal`'s reason: only one of the two is
    /// fixed by pairing a Mac that believes it is already paired.
    public static let rejectedCredentialReason =
        "The fleet rejected this Mac's credential, so it cannot deposit a key for cloud runs. Pair it again."

    /// Why this Mac cannot deposit, from the credential alone. Nil when it can.
    ///
    /// A decision rather than a branch in a view, so `swift test` asserts it —
    /// the reason every state decision in this app lives in `AppCore`. It answers
    /// a **sentence**, never the credential, which is what keeps the credential
    /// out of every SwiftUI diff and every crash report that captures view state.
    public static func depositRefusal(credential: DeviceCredentialState) -> String? {
        switch credential {
        case .present: return nil
        case .absent: return unpairedReason
        case .rejected: return rejectedCredentialReason
        }
    }

    /// Which refusal the row shows when both could apply.
    ///
    /// The deployment's wins: pairing this Mac would not give a deployment a
    /// vault key, so leading with the pairing sentence would send somebody to fix
    /// the one thing that changes nothing.
    public static func depositRefusal(deployment: String?, credential: String?) -> String? {
        deployment ?? credential
    }
}

public extension StatusSnapshot.VaultEntryState {
    /// The chip.
    var title: String {
        switch self {
        case .absent: "Not deposited"
        case .held: "Held"
        case .revoked: "Revoked"
        // Stated, never guessed at. A newer host's state rendered as "not
        // deposited" would invite a second deposit of a key that may be held.
        case .unrecognised: "Unknown state"
        }
    }

    /// Whether a deposit may be offered.
    ///
    /// True for `revoked` as well as `absent`: revoking is reversible by
    /// depositing again, and the copy says so ("Deposit it again, or run this on
    /// a Mac that has it"). It is false for `held`, where the useful action is
    /// revoking and a second deposit of the same key does nothing a person asked
    /// for — and false for `unrecognised`, where this build does not know what
    /// it would be doing.
    var offersDeposit: Bool { self == .absent || self == .revoked }

    /// Whether a revoke may be offered. Only what is actually held can be.
    var offersRevoke: Bool { self == .held }
}
