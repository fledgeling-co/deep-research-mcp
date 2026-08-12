import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The invariant that keeps the menu bar's dot honest.
///
/// `StatusSnapshot.needsAttention` and `StatusSnapshot.attention` are two
/// independent computations over the same snapshot, and nothing held them
/// together. A breached budget satisfied the first and produced nothing for the
/// second — and `PopoverView` hides the whole section when the list is empty, so
/// the dot lit and the list the mock calls *"the only place that says what"*
/// never appeared.
///
/// That was not a typo, it was a class: any clause added to `needsAttention`
/// without a producer behind it re-opens it, silently. So the property is
/// asserted here over `compose`, across a matrix, rather than left as a comment
/// on either half.
final class StatusProjectionInvariantTests: XCTestCase {

    private let now = 1_754_000_000_000

    // MARK: - Fixtures

    private func budget(
        id: String, spent: Decimal, limit: Decimal
    ) -> StatusSnapshot.Budget {
        StatusSnapshot.Budget(
            id: id, provider: id.capitalized, spent: spent, limit: limit, period: "Aug"
        )
    }

    private var breachedBudget: StatusSnapshot.Budget { budget(id: "openai", spent: 26, limit: 25) }
    private var warningBudget: StatusSnapshot.Budget { budget(id: "gemini", spent: 21, limit: 25) }
    private var normalBudget: StatusSnapshot.Budget { budget(id: "xai", spent: 2, limit: 25) }
    private var unlimitedBudget: StatusSnapshot.Budget { budget(id: "grok", spent: 90, limit: 0) }

    private func record(id: String, memberState: MemberState) -> RunRecord {
        RunRecord(
            id: id,
            title: "Vector DB memory claims",
            startedAt: now,
            members: [RunRecord.Member(
                id: "claude", label: "Claude", state: memberState,
                failure: memberState == .failed ? .permanent : nil,
                everDispatched: true, detail: ""
            )]
        )
    }

    private func notice(_ kind: StatusSnapshot.Attention.Kind) -> StatusSnapshot.Attention {
        StatusSnapshot.Attention(id: "n-\(kind.rawValue)", kind: kind, message: "something")
    }

    /// `compose` is pure — it reads its arguments and writes nothing — but the
    /// writer it hangs off owns a path, so this one is given a temporary root
    /// rather than the real `~/.dossier`.
    private func compose(
        records: [RunRecord] = [],
        budgets: [StatusSnapshot.Budget] = [],
        notices: [StatusSnapshot.Attention] = []
    ) -> StatusSnapshot {
        let root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-invariant-\(UUID().uuidString)", isDirectory: true)
        return StatusWriter(paths: ShellPaths(root: root)).compose(
            records: records,
            machine: .unknown,
            budgets: budgets,
            fleet: .empty,
            spendThisMonth: nil,
            online: true,
            now: now,
            notices: notices
        )
    }

    // MARK: - A6

    /// The property, over every producer and the combinations of them. A snapshot
    /// this app composed cannot raise the dot and leave the list empty, and
    /// cannot fill the list without raising the dot.
    func testAComposedSnapshotNeverRaisesTheDotWithAnEmptyList() {
        let cases: [(String, StatusSnapshot)] = [
            ("nothing at all", compose()),
            ("a quiet budget", compose(budgets: [normalBudget])),
            ("a budget with no ceiling", compose(budgets: [unlimitedBudget])),
            ("a budget at the warning tone", compose(budgets: [warningBudget])),
            ("a running run", compose(records: [record(id: "r1", memberState: .running)])),

            ("a breached budget", compose(budgets: [breachedBudget])),
            ("a failed run", compose(records: [record(id: "r2", memberState: .failed)])),
            ("a refusal", compose(notices: [notice(.refusal)])),
            ("a delivery error", compose(notices: [notice(.delivery)])),
            ("a suppression", compose(notices: [notice(.suppressed)])),

            ("every quiet thing together", compose(
                records: [record(id: "r3", memberState: .running)],
                budgets: [normalBudget, warningBudget, unlimitedBudget]
            )),
            ("every loud thing together", compose(
                records: [record(id: "r4", memberState: .failed)],
                budgets: [breachedBudget],
                notices: [notice(.refusal), notice(.delivery), notice(.suppressed)]
            )),
            ("one loud thing among quiet ones", compose(
                records: [record(id: "r5", memberState: .running)],
                budgets: [normalBudget, breachedBudget],
                notices: []
            )),
        ]

        for (label, snapshot) in cases {
            XCTAssertEqual(
                snapshot.needsAttention, !snapshot.attention.isEmpty,
                "the dot and the list disagreed on: \(label)"
            )
        }
    }

    /// The matrix above would pass vacuously if every case landed on one side, so
    /// this asserts it exercises both.
    func testTheMatrixCoversBothAnswers() {
        XCTAssertFalse(compose().needsAttention, "the empty case must be quiet")
        XCTAssertTrue(compose(budgets: [breachedBudget]).needsAttention, "and a breach must not be")
    }

    // MARK: - The gap this closed

    /// The exact state that used to light the dot and show nothing.
    func testABreachedBudgetNowSaysWhichBudgetAndWhy() {
        let snapshot = compose(budgets: [breachedBudget])

        XCTAssertTrue(snapshot.needsAttention)
        XCTAssertEqual(snapshot.attention.map(\.kind), [.budget])
        XCTAssertEqual(
            snapshot.attention.first?.message,
            "Openai has spent $26 of its $25 ceiling for Aug."
        )
        XCTAssertEqual(MenuBarState.resolve(snapshot), .attention)
    }

    // MARK: - D5: order

    /// Work in flight, then what stops the next run, then the machine.
    func testRunRowsLeadThenBudgetsThenTheHostsOwnRows() {
        let snapshot = compose(
            records: [record(id: "r6", memberState: .failed)],
            budgets: [breachedBudget],
            notices: [notice(.refusal), notice(.suppressed)]
        )

        XCTAssertEqual(snapshot.attention.map(\.kind), [.failure, .budget, .refusal, .suppressed])
    }

    /// Every row in a composed list is uniquely identifiable — it is a `ForEach`
    /// identity, and three producers writing into one array is where a collision
    /// would come from.
    func testEveryRowInAComposedListHasAUniqueId() {
        let snapshot = compose(
            records: [record(id: "r7", memberState: .failed), record(id: "r8", memberState: .failed)],
            budgets: [breachedBudget, budget(id: "vercel", spent: 99, limit: 10)],
            notices: [notice(.refusal), notice(.delivery), notice(.suppressed)]
        )

        XCTAssertEqual(Set(snapshot.attention.map(\.id)).count, snapshot.attention.count)
        XCTAssertGreaterThan(snapshot.attention.count, 5, "the fixture must actually be crowded")
    }

    // MARK: - A11: neither producer is a run

    /// The dark terminal block appears only where a run is actually executing.
    /// A breached budget and a rejected report are facts about the machine, and
    /// neither invents a run for its row to hang off — so there is nothing here
    /// that `RunTerminalBlock` could be handed, because that view takes a
    /// `StatusSnapshot.Run` and these producers make none.
    func testNeitherNewProducerInventsARunOrALine() {
        let snapshot = compose(
            budgets: [breachedBudget],
            notices: [notice(.delivery)]
        )

        XCTAssertEqual(snapshot.attention.map(\.kind), [.budget, .delivery])
        XCTAssertTrue(snapshot.runs.isEmpty, "no run existed, so none may be drawn")
        XCTAssertTrue(snapshot.needsAttention, "and yet the person is told")
    }
}
