import Foundation
import DossierKit

// The wire shapes the phone reads that `DossierKit` does not already vend as a
// `Codable`.
//
// `Fleet`, `LedgerPage` and `CreditsResponse` are decoded as the kit's own types
// and are deliberately absent from this file — re-declaring them here would be
// the second vocabulary. What is here is the remainder: `apps/api` returns them
// and the kit models the *rules* over them without owning the wire type, or
// (`PurchaseOffer`) owns the type with an internal memberwise initialiser the
// app module cannot reach.
//
// Every one is `Decodable` only. The phone reads far more than it writes, and a
// type that cannot be encoded cannot be accidentally sent back.

// MARK: - Runs

/// `GET /v1/runs/:id` — `@dossier/contract`'s `runSchema`.
struct WireRun: Decodable, Identifiable, Equatable {
    let id: String
    /// The AI-generated title. A run carries a human label from the moment it
    /// costs anything, which is why this is not optional.
    let title: String
    let summary: String?
    let question: String
    let state: RunState
    let tier: RunTier
    let targetId: String
    let targetName: String
    let originDeviceId: String
    let startedAt: Int
    let finishedAt: Int?
    let lastProgressAt: Int
    let members: [WireRunMember]
    let estimate: CostBand
    /// Stated when the run did not simply finish.
    let reason: String?
    /// Where the report landed, once it has. Non-nil is what makes a run a row
    /// on the Reports tab.
    let reportSlug: String?

    var startedAtDate: Date { Date(timeIntervalSince1970: Double(startedAt) / 1000) }
}

struct WireRunMember: Decodable, Identifiable, Equatable {
    let id: String
    /// `gemini`, `codex-cli` — the mono label the terminal block prints.
    let label: String
    let state: MemberState
    let failure: FailureClass?
    /// Transient attempts consumed. Renders as `attempt 2 of 30`.
    let attempt: Int
    let resumeAt: Int?
    /// `18 findings · 14 domains`.
    let detail: String
}

struct WireRunList: Decodable {
    let runs: [WireRun]
    /// Server clock. Elapsed is computed against this, never the phone's own —
    /// a device with a skewed clock would otherwise print a wrong duration on a
    /// screen whose entire honesty claim is that it does not guess.
    let now: Int
}

/// `POST /v1/runs`. A refusal is a 200 carrying `ok: false`, not a 4xx: the
/// mocks draw refusals as first-class screens with a reason and a way out, and
/// an error status would push every client into an error path that has none.
enum WireStartRun: Decodable {
    case started(WireRun)
    case refused(reason: String, message: String)

    private enum Keys: String, CodingKey { case ok, run, reason, message }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        if try container.decode(Bool.self, forKey: .ok) {
            self = .started(try container.decode(WireRun.self, forKey: .run))
        } else {
            self = .refused(
                reason: try container.decodeIfPresent(String.self, forKey: .reason) ?? "refused",
                message: try container.decode(String.self, forKey: .message)
            )
        }
    }
}

// MARK: - Budgets

/// `GET /v1/budgets` — one row per provider key, whether or not it has a budget.
struct WireBudgets: Decodable {
    let rows: [WireBudgetRow]
    let now: Int
}

struct WireBudgetRow: Decodable, Identifiable, Equatable {
    /// Decoded as a string rather than `ProviderId`. A provider the phone has
    /// not heard of should degrade to a row it can still draw — the label and
    /// the numbers all arrive on the wire — rather than failing the decode of
    /// every other provider's budget alongside it.
    let provider: String
    let providerLabel: String
    let consoleUrl: String
    let optionalNote: String?
    let keyState: KeyStorageState
    /// `sk-••••••••••••••••3f9a`, or nil. **Never the key.**
    let maskedKey: String?
    let budget: WireBudget?
    let settledCents: Int
    let committedCents: Int
    let periodLabel: String
    let periodResetLabel: String

    var id: String { provider }

    /// The whole presentation decision, taken by `DossierKit` rather than here.
    /// `BudgetMeterStyle` has no red case, so a breached meter cannot be drawn
    /// as a filled red bar from this value.
    var position: BudgetPosition {
        BudgetPosition.resolve(
            limitCents: budget?.limitCents ?? 0,
            settledCents: settledCents,
            committedCents: committedCents,
            warnThreshold: budget?.warnThreshold ?? BudgetPosition.defaultWarnThreshold
        )
    }

    /// `$41.20 / $60`, formatted by the kit so three clients cannot format one
    /// pair three ways.
    ///
    /// `.compact` rather than the default `.exact`, and `Money.Form`'s own doc
    /// comment is the authority: "the macOS card writes `$41.20 / $60.00`, while
    /// the popover, the iOS Spend tab and the medium widget all write `$41.20 /
    /// $60`". The two forms are in the mocks and are not interchangeable.
    var pair: String {
        guard let budget else { return Money.format(settledCents + committedCents, .compact) }
        return Money.pair(spent: settledCents + committedCents, limit: budget.limitCents, .compact)
    }
}

struct WireBudget: Decodable, Equatable {
    let limitCents: Int
    let period: String
    let warnThreshold: Double
}

// MARK: - Entitlement

/// `GET /v1/billing/entitlement`.
///
/// The offer is decoded rather than recomputed, and that is the point: only the
/// `offer` case carries plans, so a paywall handed an entitled fleet has no
/// price list to draw. `DossierKit.PurchaseOffer` states the same rule, but its
/// `PlanOffer` and `Entitlement` memberwise initialisers are internal to the
/// package, so this mirrors the shape rather than constructing the kit's value.
struct WireEntitlementView: Decodable {
    let reconciliation: WireReconciliation
    let offer: WirePurchaseOffer
    let chip: WireStatusChip
}

/// What the server said about a transaction the phone submitted.
///
/// The same shape `GET entitlement` returns, plus one bit. The paywall re-renders
/// from `view` rather than from what it believes it bought — which is what keeps
/// "one entitlement" structural: an entitled caller is handed no plan list to
/// draw, by the server's own reckoning rather than the client's.
///
/// `heldElsewhere` is the outcome that needs words rather than an error: the
/// subscription is real and another set of devices holds it, which signing in
/// resolves. A dead end would be the wrong thing to draw.
///
/// Decoded strictly — `heldElsewhere` is required rather than defaulted. A
/// response missing it is not a response from a server that understands this
/// route, and defaulting it to `false` would quietly report a refused binding as
/// a completed purchase. Failing here is safe: the transaction is not finished
/// until this call succeeds, so Apple redelivers it.
struct WireRedemption: Decodable {
    let view: WireEntitlementView
    let heldElsewhere: Bool

    private enum CodingKeys: String, CodingKey {
        case heldElsewhere
    }

    init(from decoder: any Decoder) throws {
        view = try WireEntitlementView(from: decoder)
        heldElsewhere = try decoder.container(keyedBy: CodingKeys.self)
            .decode(Bool.self, forKey: .heldElsewhere)
    }
}

struct WireReconciliation: Decodable {
    let entitlement: WireEntitlement?
    let cloud: WireCloudAccess
}

struct WireEntitlement: Decodable, Equatable {
    let planId: PlanId
    let source: EntitlementSource
    let status: EntitlementStatus
    let until: Int
    let cancelAtPeriodEnd: Bool
}

struct WireCloudAccess: Decodable, Equatable {
    let available: Bool
    /// Stated rather than implied. A disabled control with no reason is the
    /// thing DESIGN.md §7 forbids for runners and the same rule applies here.
    let unavailableReason: String?
}

struct WireStatusChip: Decodable, Equatable {
    let text: String
    /// `ok` or `neutral`, and deliberately never `info` — `--info` is provenance.
    let tone: String
}

struct WirePlanOffer: Decodable, Equatable, Identifiable {
    let planId: PlanId
    let label: String
    let priceCents: Int
    /// Pre-formatted on the server, so two clients cannot format one price two
    /// ways.
    let price: String
    let crossPlatformNote: String

    var id: String { planId.rawValue }
}

enum WirePurchaseOffer: Decodable, Equatable {
    case offer(plans: [WirePlanOffer], freeTierNote: String)
    case entitled(note: String, manageAt: String)
    case manageElsewhere(note: String, manageAt: String)

    private enum Keys: String, CodingKey { case kind, plans, freeTierNote, note, manageAt }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        switch try container.decode(String.self, forKey: .kind) {
        case "offer":
            self = .offer(
                plans: try container.decode([WirePlanOffer].self, forKey: .plans),
                freeTierNote: try container.decode(String.self, forKey: .freeTierNote)
            )
        case "entitled":
            self = .entitled(
                note: try container.decode(String.self, forKey: .note),
                manageAt: try container.decode(String.self, forKey: .manageAt)
            )
        case "manage-elsewhere":
            self = .manageElsewhere(
                note: try container.decode(String.self, forKey: .note),
                manageAt: try container.decode(String.self, forKey: .manageAt)
            )
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container,
                debugDescription: "unknown purchase offer kind \(other)"
            )
        }
    }

    /// The plans, or none — the only accessor, exactly as the kit's own enum
    /// does it. A caller that wants to draw a price list for an entitled user
    /// gets an empty one.
    var plans: [WirePlanOffer] {
        if case let .offer(plans, _) = self { return plans }
        return []
    }
}

// MARK: - Pairing

/// `POST /v1/pairing/codes` — what the Mac (or another phone) scans or types.
struct WireIssuedCode: Decodable, Equatable {
    /// Opaque handle for polling this code's state. **Never the code itself.**
    let codeId: String
    /// The nine characters, unformatted. `PairingCode.format` groups them.
    let code: String
    let issuedAt: Int
    let expiresAt: Int
    /// What the QR encodes.
    let uri: String
}

/// `POST /v1/pairing/redeem`. A failure carries the sentence the surface
/// renders — the reason *is* the acceptance criterion.
enum WireRedeem: Decodable {
    case paired(fleetId: String, device: Device, credential: String)
    case refused(reason: String, message: String, attemptsRemaining: Int?)

    private enum Keys: String, CodingKey {
        case ok, fleetId, device, credential, reason, message, attemptsRemaining
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        if try container.decode(Bool.self, forKey: .ok) {
            self = .paired(
                fleetId: try container.decode(String.self, forKey: .fleetId),
                device: try container.decode(Device.self, forKey: .device),
                credential: try container.decode(String.self, forKey: .credential)
            )
        } else {
            self = .refused(
                reason: try container.decode(String.self, forKey: .reason),
                message: try container.decode(String.self, forKey: .message),
                attemptsRemaining: try container.decodeIfPresent(Int.self, forKey: .attemptsRemaining)
            )
        }
    }
}

// MARK: - Sync

/// `GET /v1/sync`. Settings the Mac uploaded, read on the phone.
///
/// Only the plaintext half is read here. `keys` carries `SealedEntry` values,
/// and opening one needs the passphrase `DOS-cloud-sync` never puts on this
/// device — the phone shows that a key is sealed in the account and does not
/// pretend it can read it.
struct WireSync: Decodable {
    let envelope: SyncEnvelope
    let now: Int
}

// MARK: - Push registration

/// `POST /v1/devices/me/push-token`.
///
/// **A count, never the token.** No read path on the server returns one, and
/// this type is what makes that observable from the client side: there is no
/// field here a token could arrive in, so a server that started echoing one
/// would be echoing it into nothing rather than into a log.
struct WirePushRegistration: Decodable, Equatable {
    let tokens: Int
}

/// `DELETE /v1/devices/me/push-token`. `false` means it was already gone, which
/// is a successful revocation and not an error.
struct WirePushRevocation: Decodable, Equatable {
    let revoked: Bool
}
