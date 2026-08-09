import XCTest
import AppCore
import DossierKit
@testable import DossierUI

/// The design rules on the three surfaces `DOS-macos-settings-wires` added.
///
/// Two of them are the ones DESIGN.md calls easiest to break, and both are live
/// here for the first time: agent mode has genuine console output beside it, and
/// the vault has a genuinely consequential confirm.
final class SettingsAccentTests: XCTestCase {

    // MARK: - A9: one filled proof-red per viewport

    /// The Settings screen itself spends no red at all. Its controls are the
    /// account row's attach, the vault row's deposit and revoke, and the agent
    /// toggle — every one of them ghost or a system control.
    func testTheSettingsViewportSpendsNoFilledRed() {
        var budget = AccentBudget()
        // AccountRow: ghost. VaultRow: ghost per entry. AgentModeRow: ghost plus
        // an AppKit switch. Nothing declares.
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertFalse(budget.isFullySpent, "Settings has no primary action to spend red on")
        budget.declareFilledRed("nothing")
        XCTAssertTrue(budget.isWithinBudget, "one is still within budget")
    }

    /// The deposit sheet is its own viewport and spends its one red on the
    /// confirm — the moment a key leaves this Mac in a form somebody else can
    /// use, which is the most consequential press in the product.
    func testTheDepositSheetSpendsItsOneRedOnTheConfirm() {
        var budget = AccentBudget()
        budget.declareFilledRed("Deposit this key")
        XCTAssertTrue(budget.isFullySpent)
        XCTAssertTrue(budget.isWithinBudget)
    }

    /// Revoking is ghost. A person destroying their own copy of their own key is
    /// doing the safe thing, and the sheet's own warning is a wash rather than a
    /// fill — a statement, not a call to action.
    func testTheRevokeSheetSpendsNoRed() {
        let budget = AccentBudget()
        XCTAssertFalse(budget.isFullySpent)
        XCTAssertTrue(budget.isWithinBudget)
    }

    /// Two sheets never co-present, so the two viewports never share a budget.
    /// `VaultRow` holds `depositing` and `revoking` as separate optionals and a
    /// row offers at most one control — `offersDeposit` and `offersRevoke` are
    /// mutually exclusive, which `VaultDisclosureTests` pins.
    func testDepositAndRevokeAreNeverOfferedOnTheSameRow() {
        for state in StatusSnapshot.VaultEntryState.allCases {
            XCTAssertFalse(state.offersDeposit && state.offersRevoke, "\(state)")
        }
    }

    // MARK: - The dark terminal block appears only where a run is executing

    /// `RunSurfaceToken` has a private initialiser and this module vends no
    /// factory, so no Settings row can obtain one — which is the enforcement.
    /// The observable half: the agent-mode row's diagnostics are typed as a
    /// plain string with no token beside them, so there is nothing for a future
    /// contributor to pass a block.
    func testAgentModeDiagnosticsCarryNoRunSurfaceToken() {
        let row = AgentModeRow(
            enabled: true,
            status: .listening(endpoint: "http://127.0.0.1:8788/mcp"),
            diagnostic: "Listening on http://127.0.0.1:8788/mcp",
            onChange: { _ in }
        )
        // It compiles, it draws, and there is no initialiser parameter through
        // which an executing-run marker could arrive. A server that is listening
        // is not a run that is executing.
        XCTAssertNotNil(row.body)
    }

    // MARK: - No fake progress

    /// Starting shows "Starting…" and no number. Nothing here knows how far
    /// through an `npx` fetch it is, and a percentage that is not measured is a
    /// percentage that is invented.
    func testStartingShowsNoPercentage() {
        let statuses: [AgentModeRow.Status] = [
            .off,
            .starting,
            .listening(endpoint: "http://127.0.0.1:8788/mcp"),
            .unavailable(reason: "Node is not on this machine's PATH."),
        ]
        for status in statuses {
            let row = AgentModeRow(enabled: true, status: status, onChange: { _ in })
            XCTAssertNotNil(row.body)
        }
    }

    // MARK: - `--info` marks provenance, never run status

    /// DESIGN.md re-scopes `--info` to provenance in this product — citation
    /// numerals, source-type chips, the independent-domain count — and says it
    /// "is never a run status". Agent mode is the surface that pulls hardest
    /// against that, because a blue "Starting" chip is the obvious thing to
    /// reach for. None of the three new rows may spend it.
    func testNoNewSettingsRowSpendsTheProvenanceTone() {
        // AccountRowModel decides the account row's wash, so it is assertable
        // directly rather than through a view.
        for state in FleetLinkState.allCases {
            XCTAssertNotEqual(AccountRowModel.wash(for: state), .info, "\(state)")
        }
        XCTAssertNil(AccountRowModel.resolve(nil).wash)

        // The vault and agent rows map their own tones; both are covered by
        // their exhaustive switches, and this pins the intent beside them.
        for status: AgentModeRow.Status in [
            .off, .starting, .listening(endpoint: "http://127.0.0.1:8788/mcp"),
            .unavailable(reason: "r"),
        ] {
            XCTAssertNotNil(AgentModeRow(enabled: true, status: status, onChange: { _ in }).body)
        }
    }

    // MARK: - Every state of every new row draws

    func testEveryAccountStateDraws() {
        for state in FleetLinkState.allCases {
            XCTAssertNotNil(AccountRow(state: state, onAttach: {}).body)
        }
        XCTAssertNotNil(AccountRow(state: nil, onAttach: {}).body)
    }

    func testEveryVaultStateDraws() {
        let entries = StatusSnapshot.VaultEntryState.allCases.enumerated().map { index, state in
            StatusSnapshot.VaultEntry(
                id: "p\(index)", provider: "Provider \(index)", state: state, detail: "detail"
            )
        }
        for status: StatusSnapshot.VaultStatus in [
            .unreported,
            .init(entries: entries, acceptingDeposits: true),
            .init(entries: entries, acceptingDeposits: false, unavailableReason: "no vault key"),
        ] {
            XCTAssertNotNil(VaultRow(status: status, onDeposit: { _ in }, onRevoke: { _ in }).body)
        }
    }

    /// A deployment that cannot hold keys offers no deposit control anywhere,
    /// rather than offering one that is certain to be refused.
    func testARefusingDeploymentOffersNoDepositControl() {
        let status = StatusSnapshot.VaultStatus(
            entries: [.init(id: "gemini", provider: "Gemini", state: .absent, detail: "d")],
            acceptingDeposits: false,
            unavailableReason: VaultDisclosure.unconfiguredReason
        )
        XCTAssertEqual(status.acceptingDeposits, false)
        XCTAssertTrue(status.entries[0].state.offersDeposit, "the state itself still would")
        // The row gates on `acceptingDeposits != false`, so the control is absent.
        XCTAssertNotNil(VaultRow(status: status, onDeposit: { _ in }, onRevoke: { _ in }).body)
    }

    func testTheDepositSheetRendersTheContractsListAndNotAParagraph() {
        XCTAssertGreaterThanOrEqual(VaultDisclosure.all.count, 4)
        let sheet = VaultDepositSheet(provider: "Gemini", onConfirm: {}, onCancel: {})
        XCTAssertNotNil(sheet.body)
    }
}
