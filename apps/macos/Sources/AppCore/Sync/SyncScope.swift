import Foundation

/// What cloud sync uploads, in the words the sheet shows.
///
/// **This list is the payload and the disclosure.** `SyncEngine` iterates it to
/// build the envelope and `CloudSyncSheet` renders it, so a field that is
/// uploaded and not named here does not exist. That is acceptance A2 made
/// structural: "states plainly what will be uploaded" stops being a promise
/// about copywriting and becomes a property of the code.
///
/// It is pinned to `SYNC_SCOPE` in `packages/contract/src/sync.ts` by
/// `SyncScopeTests`, which reads the same fixture the seal is pinned by. Without
/// that, the Mac — which is both the uploader and the thing showing the sheet —
/// could disclose five items and upload six with nothing failing anywhere.
public struct SyncScopeEntry: Equatable, Sendable, Identifiable {
    public let id: String
    /// The sheet's row title.
    public let label: String
    /// The sentence under it. About consequence, not mechanism.
    public let detail: String
    /// True where the value is sealed on this Mac before it leaves.
    public let sealed: Bool

    public init(id: String, label: String, detail: String, sealed: Bool) {
        self.id = id
        self.label = label
        self.detail = detail
        self.sealed = sealed
    }
}

public enum SyncScope {
    public static let all: [SyncScopeEntry] = [
        .init(
            id: "providerKeys",
            label: "Your provider keys",
            detail: "Sealed on this Mac with your sync passphrase before they leave it. We store the sealed box and cannot open it.",
            sealed: true
        ),
        .init(
            id: "budgets",
            label: "Per-key budgets",
            detail: "Each key's limit, period and warning threshold, so a phone shows the ceiling this Mac enforces.",
            sealed: false
        ),
        .init(
            id: "runnerDefaults",
            label: "Runner defaults",
            detail: "Which engine and effort a new run starts with.",
            sealed: false
        ),
        .init(
            id: "endpointUrl",
            label: "Dossier endpoint",
            detail: "The URL this Mac points at.",
            sealed: false
        ),
        .init(
            id: "appearance",
            label: "Appearance",
            detail: "Whether this Mac follows the system theme, or is pinned light or dark.",
            sealed: false
        ),
        .init(
            id: "deviceName",
            label: "This Mac's name",
            detail: "So your other devices can name it in the fleet.",
            sealed: false
        ),
    ]

    /// What is NOT uploaded, stated as plainly as what is.
    ///
    /// A disclosure that lists only inclusions leaves the reader to infer the
    /// boundary, and the two things people actually worry about — "does my
    /// research go to you" and "do you get my passphrase" — are both exclusions.
    public static let exclusions: [String] = [
        "Report text and run output. Those already go to storage under this device\u{2019}s id, whether sync is on or off.",
        "The passphrase itself. It is stretched on this Mac and the derived key never leaves it.",
    ]

    public static let passphraseWarning =
        "This is not your account password and it cannot be reset. If you forget it, the sealed keys cannot be opened by anyone — including us — and you enter your keys again."

    public static let conflictRule =
        "If two devices change the same setting, the most recent edit wins, field by field. Same moment, same field: the device whose id sorts first wins."

    /// The plain fields the envelope body actually carries.
    ///
    /// Keys are sealed and ride `keys`; budgets are disclosed as uploaded — they
    /// are — but they travel on their own endpoint, because a second copy of a
    /// budget value in a settings blob is a second budget table.
    public static let plainFieldIds = ["runnerDefaults", "endpointUrl", "appearance", "deviceName"]
}
