import Foundation

/// Where a fleet stands relative to the account asking about it.
///
/// The account ↔ fleet link is what turns a subscription into cloud access for a
/// set of machines: `apps/api` reads entitlement by fleet, and the tills sell to
/// an account. `DOS-auth-billing` owns the link; `DOS-fleet-account-link` gave
/// it a screen and made it refuse a takeover.
///
/// **A relation, never an identifier.** `ownedElsewhere` says some other account
/// holds this fleet and deliberately does not say which — a client has to render
/// "these machines belong to another account" and has no use for the id, while
/// carrying it would put one user's account id on another user's screen.
///
/// The wire spelling is kebab-case because the TypeScript contract's is, and
/// `fleet-link.fixtures.json` pins the two together.
public enum FleetLinkState: String, Codable, Sendable, CaseIterable {
    case unlinked
    case linked
    case ownedElsewhere = "owned-elsewhere"
}

/// The stated reason a link was refused, verbatim from the TypeScript contract.
///
/// A constant for the same reason `cloudUnavailableNote` is one: a user who
/// checks two clients must not read two claims. It says what is true and what
/// follows, and it does not accuse — the ordinary way to reach it is a machine
/// paired to a fleet somebody else already attached.
public let fleetLinkTakenNote =
    "These machines are already attached to another account. A fleet belongs to one account, so they cannot move here on their own."

/// What a link attempt did.
///
/// `ownedElsewhere` carries no adopted count, and that is the point: the case
/// that did not do the thing does not carry the thing's result. In Swift the
/// associated value makes it unrepresentable rather than merely absent, which is
/// the same property the TypeScript discriminated union has.
public enum FleetLinkOutcome: Sendable, Equatable {
    case linked(adopted: Int)
    case alreadyLinked(adopted: Int)
    case ownedElsewhere

    /// The state a surface should show once an outcome is in hand.
    ///
    /// Both linked cases end at `.linked`, because after either one the fleet is
    /// attached to the caller — the distinction is about what just happened, not
    /// about what is now true.
    public var state: FleetLinkState {
        switch self {
        case .linked, .alreadyLinked: .linked
        case .ownedElsewhere: .ownedElsewhere
        }
    }

    /// How many subscriptions moved onto the account, when any could have.
    public var adopted: Int? {
        switch self {
        case let .linked(adopted), let .alreadyLinked(adopted): adopted
        case .ownedElsewhere: nil
        }
    }
}

extension FleetLinkOutcome: Decodable {
    private enum CodingKeys: String, CodingKey { case kind, adopted }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "linked":
            self = .linked(adopted: try container.decode(Int.self, forKey: .adopted))
        case "already-linked":
            self = .alreadyLinked(adopted: try container.decode(Int.self, forKey: .adopted))
        case "owned-elsewhere":
            self = .ownedElsewhere
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "unknown fleet link outcome: \(kind)"
            )
        }
    }
}

/// The decision, given whoever currently holds the fleet. First writer wins.
///
/// The same function `linkStateFrom` is on the TypeScript side, and it exists
/// separately from the server's answer so a client can reason about a link it
/// already knows about without asking again.
public func fleetLinkState(incumbentAccountId: String?, callerAccountId: String) -> FleetLinkState {
    guard let incumbentAccountId else { return .unlinked }
    return incumbentAccountId == callerAccountId ? .linked : .ownedElsewhere
}

public extension FleetLinkState {
    /// What a Settings row should say about cloud sync, given this state.
    ///
    /// The Mac's Cloud sync copy reads "sync to **your account**", which is a
    /// claim about a fleet that may not have one. `DOS-fleet-account-link`
    /// deferred the row itself — it needs a networking path `DOS-macos-shell`
    /// owns — but the sentence each state implies is decided here and tested, so
    /// the view is later a view over a tested model. Same deferral
    /// `DOS-auth-billing` took for the iOS paywall.
    var accountDetail: String {
        switch self {
        case .unlinked:
            "These machines are not attached to an account. Attach them on the web to sync and to get budget warnings by email."
        case .linked:
            "Attached to your account."
        case .ownedElsewhere:
            fleetLinkTakenNote
        }
    }

    /// Whether a client may offer an attach action for this state.
    ///
    /// `ownedElsewhere` may not: pressing again can only fail the same way, and
    /// a control that invites a retry which cannot succeed is worse than none.
    var offersAttach: Bool { self == .unlinked }
}
