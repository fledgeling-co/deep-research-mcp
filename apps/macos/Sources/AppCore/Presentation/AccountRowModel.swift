import Foundation
import DossierKit

/// What the Settings account row says, given what the host has told this Mac.
///
/// The row exists because the Cloud sync row's copy — "keys, budgets and device
/// names sync to **your account**" — is a claim about a fleet that may have no
/// account. `DOS-fleet-account-link` §8 decided the model and deferred the view;
/// this is the view's half, and it holds no sentence of its own for the three
/// states the model covers. `accountDetail` and `offersAttach` are `DossierKit`'s,
/// pinned to the TypeScript contract by `fleet-link.fixtures.json`, so the Mac
/// and the web page cannot describe the same fleet differently.
///
/// The fourth case is this type's own, and it is why the type exists rather than
/// the view reading the enum directly.
public struct AccountRowModel: Equatable, Sendable {
    /// The chip.
    public let title: String
    /// The sentence under the row title.
    public let detail: String
    /// Whether to draw the attach control at all.
    public let offersAttach: Bool
    /// True while nothing has been reported. The row is drawn either way — an
    /// account row that disappeared until a tick arrived would read as a product
    /// that has no account concept.
    public let isUnreported: Bool
    /// The chip's wash, or nil for the plain one.
    ///
    /// `ownedElsewhere` is `warning` rather than `error`. The ordinary way to
    /// reach it is a machine paired to a fleet somebody else already attached,
    /// which is a situation and not a failure — and `fleetLinkTakenNote` is
    /// written not to accuse. Deciding it here rather than in the view keeps the
    /// judgement testable and off a string comparison.
    public let wash: SemanticWash?

    /// What an unreported fleet says.
    ///
    /// Not "not attached". A Mac that has never been told is not evidence that
    /// the fleet has no account, and stating the stronger claim would be wrong
    /// for exactly the users who did attach one and have not synced since.
    public static let unreportedDetail =
        "This Mac has not been told whether these machines are attached to an account yet."

    public static let unreportedTitle = "Not known yet"

    public static func resolve(_ state: FleetLinkState?) -> AccountRowModel {
        guard let state else {
            return AccountRowModel(
                title: Self.unreportedTitle,
                detail: Self.unreportedDetail,
                // Nothing to attach to yet, and a button here would be asking
                // somebody to fix a state we have not established exists.
                offersAttach: false,
                isUnreported: true,
                wash: nil
            )
        }
        return AccountRowModel(
            title: Self.title(for: state),
            detail: state.accountDetail,
            offersAttach: state.offersAttach,
            isUnreported: false,
            wash: Self.wash(for: state)
        )
    }

    /// The chip's wash per state. Public so `SettingsAccentTests` can assert
    /// directly that no new Settings row spends `--info`, which DESIGN.md
    /// reserves for provenance.
    public static func wash(for state: FleetLinkState) -> SemanticWash? {
        switch state {
        case .unlinked: nil
        case .linked: .ok
        case .ownedElsewhere: .warning
        }
    }

    /// The chip label per state. Chrome, so it lives on the Mac side rather than
    /// in the shared contract — the web page's chip is its own.
    static func title(for state: FleetLinkState) -> String {
        switch state {
        case .unlinked: "Not attached"
        case .linked: "Attached"
        case .ownedElsewhere: "Another account"
        }
    }
}
