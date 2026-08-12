import Foundation

/// What unpairing this Mac actually costs, in the words the sheet shows.
///
/// **This list is the disclosure and it is pinned to the code that does the
/// removing.** `SyncScope` exists because *"a summary satisfies 'states what will
/// be uploaded' on the day it is written and stops being true the first time a
/// field is added"*; the same failure is available here and is worse, because a
/// third account added to `DeviceCredentialStore.clear()` would be removed
/// silently while this list went on naming two.
///
/// So every entry in `removed` carries the Keychain **account** it describes, and
/// `UnpairScopeTests` drives a real `clear()` through a recording backend and
/// asserts that the accounts deleted are exactly the accounts named here. Adding
/// one to `clear()` fails the suite until the sheet names it.
///
/// ## Nothing here can carry a credential
///
/// These are fixed sentences about *categories* of secret. There is no field for
/// a secret's value and no case that could hold one — the same absence-as-design
/// `IntentPayload` and `PairingPanelModel` already enforce.
public struct UnpairScopeEntry: Equatable, Sendable, Identifiable {
    public let id: String
    /// The sheet's row title.
    public let label: String
    /// The sentence under it. About consequence, not mechanism.
    public let detail: String

    public init(id: String, label: String, detail: String) {
        self.id = id
        self.label = label
        self.detail = detail
    }
}

public enum UnpairScope {

    /// What `clear()` removes, one entry per Keychain account it deletes.
    ///
    /// Two accounts, two entries, and the second is the one a person is most
    /// likely to be caught by: the agent access token goes with the credential,
    /// so a config still holding the old bearer stops being let in with nothing
    /// on screen explaining why.
    public static let removed: [(account: String, entry: UnpairScopeEntry)] = [
        (
            DeviceCredentialStore.credentialAccount,
            UnpairScopeEntry(
                id: "credential",
                label: "Progress reporting and cloud key deposits",
                detail: "Runs still run on this Mac. Your paired phones stop hearing about them, and this Mac can no longer deposit a key for a cloud run."
            )
        ),
        (
            DeviceCredentialStore.accessTokenAccount,
            UnpairScopeEntry(
                id: "accessToken",
                label: "Agent mode, and the token an agent presents to it",
                detail: "An agent still holding the old token stops being let in. Switching agent mode back on issues a new one to paste."
            )
        ),
    ]

    /// The entries alone, for the sheet. The accounts are the test's business.
    public static var stops: [UnpairScopeEntry] { removed.map(\.entry) }

    /// The accounts this disclosure claims are the whole of what is removed.
    public static var removedAccounts: Set<String> { Set(removed.map(\.account)) }

    /// What survives, and why each one structurally must.
    ///
    /// Stated first in the sheet, because the honest answer is mostly reassuring
    /// and leading with loss would overstate what happens.
    public static let retained: [UnpairScopeEntry] = [
        UnpairScopeEntry(
            id: "reports",
            label: "The reports already downloaded here",
            detail: "They are files on this Mac rather than fleet records, and they open exactly as they do now."
        ),
        UnpairScopeEntry(
            id: "providerKeys",
            label: "Your provider keys and their spending limits",
            detail: "They are held under a different Keychain service and are not touched."
        ),
        UnpairScopeEntry(
            id: "settings",
            label: "Your settings, including this Mac's endpoint",
            detail: "Settings are ordinary preferences rather than secrets, and unpairing does not reach them."
        ),
    ]

    /// The two facts a reassuring dialogue would leave out.
    ///
    /// Both were established against the tree rather than assumed
    /// (`spec-DOS-mac-unpair` D2): this Mac never learns its own device id and
    /// makes no fleet read, so it cannot call the route that would remove its
    /// row; and `POST /v1/pairing/codes` with no credential **creates a fleet**,
    /// so pairing afterwards is a new one rather than a return.
    public static let irreversible: [String] = [
        "The fleet keeps this machine's row. This app has no route that removes it, so this Mac stays listed on your phone until somebody removes it in the admin console.",
        "Pairing again does not rejoin this fleet. It creates a new one, and your phones stay pointed at the old one.",
    ]

    /// The sheet's title, which names the fleet when this launch is the one that
    /// joined it and asks the plain question when it is not.
    ///
    /// `PairingState.lastFleetId` is memory-only by design, so after a relaunch
    /// there is no id to name and inventing one would be a second authority
    /// claiming which fleet this Mac belongs to.
    public static func title(fleetId: String?) -> String {
        guard let fleetId, !fleetId.isEmpty else { return "Unpair this Mac?" }
        return "Unpair this Mac from \(fleetId)?"
    }

    /// The reports line, which names a count only when the library has answered.
    ///
    /// Before the listing loads there is no number to state, and guessing one in
    /// a sentence about what a person is about to lose is exactly the reassuring
    /// shape this scope exists to avoid.
    public static func reportsDetail(count: Int?) -> String {
        guard let count, count > 0 else { return retained[0].detail }
        if count == 1 {
            return "The one report already downloaded here is a file on this Mac rather than a fleet record, and it opens exactly as it does now."
        }
        return "The \(count) reports already downloaded here are files on this Mac rather than fleet records, and they open exactly as they do now."
    }
}
