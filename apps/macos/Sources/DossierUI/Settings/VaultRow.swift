import SwiftUI
import AppCore

/// Depositing a provider key so a cloud run can spend that provider account, and
/// the sheet that must precede it.
///
/// `DOS-key-vault` built the server side and wrote the disclosure, then deferred
/// this: *"The Mac holding plaintext and posting it is its own disclosure
/// surface, and the macOS mock does not carry one."* The mock carries one now
/// (`#vault`), and this is the build against it.
///
/// ### Two properties worth stating, because both are structural
///
/// **There is no text field on this sheet.** Deposit is offered only for a
/// provider whose key is already in this Mac's Keychain, so there is nowhere
/// here to paste one — which is what stops Settings quietly becoming a second
/// place a key is entered, alongside the Keys screen that owns that job.
///
/// **The confirm records an intent.** It does not `PUT` anything. `apps/macos`
/// contains no `URLSession` and this does not add one; the host makes the call,
/// reads the key from the Keychain, and the shell never holds plaintext at all.
///
/// Accent budget: the deposit sheet's confirm is this viewport's one filled
/// proof-red. Revoking is ghost — somebody removing their own key needs neither
/// encouragement nor alarm — and the row itself has no red at all.
public struct VaultRow: View {
    @Environment(\.theme) private var theme

    @State private var depositing: StatusSnapshot.VaultEntry?
    @State private var revoking: StatusSnapshot.VaultEntry?

    private let status: StatusSnapshot.VaultStatus
    /// Why a deposit cannot be made from this Mac, or nil when it can.
    ///
    /// Resolved by `VaultDisclosure.depositRefusal` — a decision in `AppCore`
    /// rather than a branch here — and rendered through the refusal path this row
    /// already had, so an unpaired Mac is a sentence in the existing tone rather
    /// than a new state.
    private let refusal: String?
    private let onDeposit: (String) -> Void
    private let onRevoke: (String) -> Void

    public init(
        status: StatusSnapshot.VaultStatus,
        refusal: String? = nil,
        onDeposit: @escaping (String) -> Void,
        onRevoke: @escaping (String) -> Void
    ) {
        self.status = status
        self.refusal = refusal
        self.onDeposit = onDeposit
        self.onRevoke = onRevoke
    }

    /// The deployment's own refusal, when it has one. Kept separate from
    /// `refusal` so the two are resolved in one place rather than two.
    private var deploymentRefusal: String? {
        status.acceptingDeposits == false
            ? (status.unavailableReason ?? VaultDisclosure.unconfiguredReason)
            : nil
    }

    /// Ordered in `AppCore`, not here: the deployment's refusal wins, because
    /// pairing this Mac would not give a deployment a vault key.
    private var blockingReason: String? {
        VaultDisclosure.depositRefusal(deployment: deploymentRefusal, credential: refusal)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Keys for cloud runs")
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text("A cloud run spends your provider account only for a key you have deposited. Local runs never need one.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)

                if let blockingReason {
                    // A statement, not a call to action: nothing the person can
                    // press here changes a deployment's configuration, and the
                    // one they can act on names what to do in its own sentence.
                    ShellNotice("✕ " + blockingReason, wash: .error)
                        .padding(.top, 3)
                }
            }
            .padding(.vertical, 11)

            ForEach(status.entries) { entry in
                entryRow(entry)
            }

            if status.entries.isEmpty {
                Text("This Mac has not been told which keys are held for cloud runs.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .padding(.bottom, 11)
            }
        }
        .sheet(item: $depositing) { entry in
            VaultDepositSheet(
                provider: entry.provider,
                budgetNote: nil,
                onConfirm: {
                    depositing = nil
                    onDeposit(entry.id)
                },
                onCancel: { depositing = nil }
            )
        }
        .sheet(item: $revoking) { entry in
            VaultRevokeSheet(
                provider: entry.provider,
                onRevoke: {
                    revoking = nil
                    onRevoke(entry.id)
                },
                onCancel: { revoking = nil }
            )
        }
    }

    @ViewBuilder
    private func entryRow(_ entry: StatusSnapshot.VaultEntry) -> some View {
        // A call for this provider is on its way out. The row states that and
        // withdraws both controls, because pressing either again while the first
        // is in flight is the double-press that the coordinator refuses anyway —
        // and a control that refuses is worse than one that waits.
        //
        // No percentage and no bar: this request has no measurable progress and
        // DESIGN.md forbids inventing one.
        let sending = status.pending.contains(entry.id)

        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.provider)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                // The writer's own sentence — "Held for cloud runs · last used 2
                // hours ago". `lastReleasedAt` is what makes the disclosure
                // checkable by the person who accepted it, so it is shown rather
                // than kept for support.
                Text(sending ? "Talking to the fleet…" : entry.detail)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: Spacing.md)

            Chip(entry.state.title, tone: tone(for: entry.state))

            // Deposits are refused wholesale by a deployment with no vault key or
            // by a Mac that cannot authenticate as itself, so the control goes
            // rather than being offered and then failing.
            if !sending {
                if entry.state.offersDeposit, blockingReason == nil {
                    ShellButton("Deposit…", style: .ghost) { depositing = entry }.fixedSize()
                }
                if entry.state.offersRevoke {
                    ShellButton("Revoke…", style: .ghost) { revoking = entry }.fixedSize()
                }
            }
        }
        // The last-known state stays legible while a call is out — dimmed, never
        // hidden, and never replaced with a guess about how it will resolve.
        .opacity(sending ? 0.55 : 1)
        .padding(.vertical, 9)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(
            sending
                ? "\(entry.provider) — \(entry.state.title), talking to the fleet"
                : "\(entry.provider) — \(entry.state.title)"
        )
    }

    private func tone(for state: StatusSnapshot.VaultEntryState) -> Chip.Tone {
        switch state {
        case .absent: .neutral
        case .held: .ok
        case .revoked: .warning
        case .unrecognised: .neutral
        }
    }
}

/// The sheet. Itemised, not summarised, and the uncomfortable line comes first.
///
/// The list is `VaultDisclosure.all`, which `VaultDisclosureTests` pins to
/// `VAULT_DISCLOSURE` in `packages/contract`. The Mac renders these claims and
/// the server enforces the version that goes with them, so a hand-written
/// paragraph here would be a promise about what the server does written by
/// somebody who is not the server.
public struct VaultDepositSheet: View {
    @Environment(\.theme) private var theme

    private let provider: String
    /// The ceiling this key already has, when one is known. Shown because the
    /// third disclosure entry claims the budget still applies, and a claim next
    /// to its own number is checkable.
    private let budgetNote: String?
    private let onConfirm: () -> Void
    private let onCancel: () -> Void

    public init(
        provider: String,
        budgetNote: String? = nil,
        onConfirm: @escaping () -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.provider = provider
        self.budgetNote = budgetNote
        self.onConfirm = onConfirm
        self.onCancel = onCancel
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Deposit your \(provider) key for cloud runs")
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                    .padding(.bottom, Spacing.sm)

                Lab("What depositing this key means")
                    .padding(.bottom, Spacing.sm)

                ForEach(VaultDisclosure.all) { entry in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entry.label)
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text(entry.detail)
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 9)
                    HairlineDivider()
                }

                if let budgetNote {
                    Text(budgetNote)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                        .padding(.top, Spacing.sm)
                }

                Lab("How this differs from sync")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                // Rendered here as well as beside the sync disclosure, by the
                // contract's instruction. Somebody who read that sheet has been
                // told we cannot open their keys, and would otherwise carry the
                // belief across to a copy we can.
                ShellNotice("⚠ " + VaultDisclosure.vsSync, wash: .warning)

                Text("The key already in this Mac's Keychain is the one that goes. Nothing is typed here.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.sm)

                HStack(spacing: Spacing.xs) {
                    // This viewport's one filled proof-red.
                    ShellButton("Deposit this key", style: .proof, action: onConfirm)
                        .fixedSize()
                    ShellButton("Not now", style: .text, action: onCancel)
                        .fixedSize()
                }
                .padding(.top, Spacing.md)

                Text("Nothing is sent until you press that button.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .padding(.top, Spacing.sm)
            }
            .padding(Spacing.lg)
            .frame(maxWidth: 560, alignment: .leading)
        }
        .background(theme.paper)
    }
}

/// Revoking, and the thing revoking cannot do.
///
/// All-ghost, following `CloudSyncTurnOffSheet`. The red on this screen belongs
/// to the deposit; a person destroying their own copy of their own key is doing
/// the safe thing, and dressing it as a danger would be backwards.
public struct VaultRevokeSheet: View {
    @Environment(\.theme) private var theme

    private let provider: String
    private let onRevoke: () -> Void
    private let onCancel: () -> Void

    public init(provider: String, onRevoke: @escaping () -> Void, onCancel: @escaping () -> Void) {
        self.provider = provider
        self.onRevoke = onRevoke
        self.onCancel = onCancel
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text("Destroy our copy of this key?")
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)
            Text("Cloud runs naming \(provider) are refused from that moment. The key stays in this Mac's Keychain and local runs go on working.")
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)

            // Deleting our copy does not un-leak a key that may already have
            // leaked, and a screen that implies otherwise leaves somebody
            // believing they are safe.
            ShellNotice("⚠ " + VaultDisclosure.revokeNote, wash: .warning)

            HStack(spacing: Spacing.xs) {
                ShellButton("Revoke it", style: .ghost, action: onRevoke).fixedSize()
                ShellButton("Cancel", style: .text, action: onCancel).fixedSize()
            }
            .padding(.top, Spacing.xs)
        }
        .padding(Spacing.lg)
        .frame(maxWidth: 560, alignment: .leading)
        .background(theme.paper)
    }
}
