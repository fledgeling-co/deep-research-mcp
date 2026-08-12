import SwiftUI
import AppCore

/// Leaving a fleet, and the sentence that has to be true rather than soothing.
///
/// Built to `design/mocks/html/dossier-pairing-mock.html` §6, whose second frame is
/// this sheet. Every line it renders comes from `UnpairScope` in `AppCore`, which is
/// pinned to the accounts `DeviceCredentialStore.clear()` actually deletes — so a
/// third account added to `clear()` fails the suite until this sheet names it. The
/// same arrangement, and the same reason, as `CloudSyncDisclosureSheet` and
/// `SyncScope`.
///
/// ### Three design rules this sheet is gated on
///
/// **What stays comes first.** The honest answer is mostly reassuring — reports are
/// ordinary files and provider keys are a different Keychain service — and leading
/// with loss would overstate what unpairing does. Ordering by drama rather than by
/// truth is the failure this sheet exists to avoid.
///
/// **No proof-red anywhere.** The confirm is an ink fill. Red here is the
/// corroboration accent of DESIGN.md §6 — the colour of a claim being proven — and
/// borrowing it for danger would make one accent mean two things. The section's one
/// filled red moment stays on *Pair this Mac*, where the action is available.
///
/// **The credential is not on this screen in any state.** There is no field here it
/// could occupy; the sheet talks about categories of secret and never a value.
public struct UnpairSheet: View {
    @Environment(\.theme) private var theme

    private let fleetId: String?
    private let reportCount: Int?
    private let onUnpair: () -> Void
    private let onCancel: () -> Void

    public init(
        fleetId: String?,
        reportCount: Int?,
        onUnpair: @escaping () -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.fleetId = fleetId
        self.reportCount = reportCount
        self.onUnpair = onUnpair
        self.onCancel = onCancel
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(UnpairScope.title(fleetId: fleetId))
                    .font(theme.chromeTitle)
                    .foregroundStyle(theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text("This Mac stops being able to prove it belongs to the fleet. Nothing is deleted from the fleet, and nothing is deleted from this Mac except the two secrets that prove membership.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.xxs)

                Lab("Stays on this Mac")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                ForEach(UnpairScope.retained) { entry in
                    entryRow(
                        entry,
                        // The reports line is the one whose truth depends on this Mac
                        // rather than on the code, so it is the one that is resolved.
                        detail: entry.id == "reports"
                            ? UnpairScope.reportsDetail(count: reportCount)
                            : entry.detail
                    )
                }

                Lab("Stops working on this Mac")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                ForEach(UnpairScope.stops) { entry in
                    entryRow(entry, detail: entry.detail)
                }

                irreversible
                    .padding(.top, Spacing.md)

                HStack(spacing: Spacing.xs) {
                    // Ink, not proof. See the type's own note: this sheet spends no red.
                    ShellButton(PairingPanelModel.unpairTitle, style: .primary, action: onUnpair)
                        .fixedSize()
                    ShellButton("Cancel", style: .text, action: onCancel)
                        .fixedSize()
                }
                .padding(.top, Spacing.md)
            }
            .padding(Spacing.lg)
            .frame(maxWidth: 560, alignment: .leading)
        }
        .background(theme.paper)
    }

    private func entryRow(_ entry: UnpairScopeEntry, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(entry.label)
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(detail)
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 7)
    }

    /// The two facts a reassuring dialogue would omit, in a warning wash.
    ///
    /// A wash and a chip rather than a fill: the sheet is a caution and not an error
    /// — nothing has gone wrong, and the person is doing something deliberate.
    private var irreversible: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Chip("Cannot be undone from this Mac", tone: .warning)
            ForEach(UnpairScope.irreversible, id: \.self) { line in
                Text(line)
                    // `ink(on:)` rather than a plain ink tone: the semantic colours
                    // are sized for borders and dots, not for small text on their
                    // own wash, which is DESIGN.md §2's easiest mistake to make.
                    .foregroundStyle(theme.ink(on: .warning))
                    .font(theme.chrome)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.wash(.warning))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.control)
                .strokeBorder(theme.semantic(.warning), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Radius.control))
    }
}
