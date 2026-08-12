import Foundation
import AppCore
import DossierKit

/// Turns run records into the file the shell reads.
///
/// This is the one place the engine's vocabulary and the shell's meet, and the
/// two do not agree about everything on purpose — see `liveness` below.
public enum RunProjection {

    /// Engine state to shell state.
    ///
    /// A total mapping with no default branch, so adding a `RunState` case to
    /// `DossierKit` stops this compiling rather than silently projecting to
    /// something that looks close.
    public static func shellState(_ state: DossierKit.RunState) -> StatusSnapshot.RunState {
        switch state {
        case .running: return .running
        case .retrying: return .retrying
        case .awaitingAnswer: return .awaitingAnswer
        case .paused: return .paused
        case .stalled: return .stalled
        case .done: return .done
        case .failed: return .failed
        case .cancelled: return .cancelled
        }
    }

    /// The two `isLive` answers, and why they differ.
    ///
    /// `DossierKit.RunState.isLive` asks *"may this progress without a person"*
    /// and counts `paused`, because a paused run resumes on its own when the
    /// network returns and the engine must keep it in its working set.
    /// `StatusSnapshot.Run.isLive` asks *"draw it in the Running list and breathe
    /// the menu bar"* and does not, because the offline mock draws paused runs in
    /// their own warning card and a menu bar breathing while nothing happens
    /// would be the product's one animation telling a lie.
    ///
    /// Both are correct for their own question. This is the only place they meet,
    /// and it is asserted rather than left as a coincidence.
    public static func enginePursues(_ state: DossierKit.RunState) -> Bool { state.isLive }

    public static func shellShowsAsRunning(_ state: StatusSnapshot.RunState) -> Bool {
        state == .running || state == .retrying
    }

    /// One record into the shell's run row.
    public static func run(_ record: RunRecord, now: Int) -> StatusSnapshot.Run {
        let decision = record.decision(now: now)
        let everRan = Self.everRan(record)
        let progress = RunProgress.of(
            members: record.members.map(\.view),
            startedAt: Date(timeIntervalSince1970: Double(record.startedAt) / 1000),
            now: Date(timeIntervalSince1970: Double(now) / 1000)
        )

        return StatusSnapshot.Run(
            id: record.id,
            title: record.title,
            runner: record.runnerLine,
            startedAt: record.startedAt,
            finishedAt: record.finishedAt,
            state: shellState(decision.state),
            // Both ends or neither. `costBand` returns `.free` unless both are
            // present and the high end is positive, so a half-filled band cannot
            // become a quote.
            costLow: record.estimateHighCents > 0 ? Decimal(record.estimateLowCents) / 100 : nil,
            costHigh: record.estimateHighCents > 0 ? Decimal(record.estimateHighCents) / 100 : nil,
            running: progress.running,
            done: progress.done,
            retrying: progress.retrying,
            lines: record.lines,
            question: record.openQuestion,
            reason: decision.reason,
            everRan: everRan,
            // Only for a run in which nothing executed. A run that dispatched,
            // spent, and was later refused a retry is a failure with real output
            // behind it, and drawing the `#blocked` card over it would claim
            // nothing was charged when something was.
            refusal: everRan ? nil : record.refusal
        )
    }

    /// Whether any member of this run ever reached `running`.
    ///
    /// `everDispatched` is *"true once this member reached `running`, and never
    /// false again"* — the settlement discriminator `RunRecord` already carries.
    /// It answers the rendering question exactly: DESIGN.md's dark terminal block
    /// appears only where a run is actually executing, and a refused run has
    /// journal lines — the refusal is one — that would otherwise be painted into
    /// a terminal for a process that never existed.
    ///
    /// A run with no members at all has not run. That is the shape a `created`
    /// event with a failed `memberAdded` would leave, and `allSatisfy` on an
    /// empty list would call it executed.
    public static func everRan(_ record: RunRecord) -> Bool {
        record.members.contains(where: \.everDispatched)
    }

    /// What a run owes the attention list.
    ///
    /// A question, a failure and a stall each raise the menu bar; nothing else
    /// does. A run that is merely retrying deliberately does NOT — the mock is
    /// explicit that *"a retrying member is a warning, not a failure"*, and a
    /// menu bar that demanded attention every time a provider was busy would
    /// train a user to ignore it.
    public static func attention(_ record: RunRecord, now: Int) -> StatusSnapshot.Attention? {
        let decision = record.decision(now: now)

        if let question = record.openQuestion {
            return StatusSnapshot.Attention(
                id: "\(record.id)-question",
                kind: .question,
                message: RunNotices.notice(
                    kind: .question, runTitle: record.title, questionPrompt: question.prompt
                ).title
            )
        }

        switch decision.state {
        case .failed, .stalled:
            return StatusSnapshot.Attention(
                id: "\(record.id)-\(decision.state.rawValue)",
                kind: .failure,
                message: decision.reason ?? "\(record.title) stopped."
            )
        default:
            return nil
        }
    }
}

/// Writes `~/.dossier/status.json`.
///
/// **The only writer.** The shell has `StatusReader`, which has no write API at
/// all, and `RunStoreBoundary.isReadOnlyToShell` asserts that. This is the other
/// half of that arrangement: the process doing the work publishes a snapshot,
/// and a wedged or force-quit UI can do nothing to it.
public struct StatusWriter: Sendable {
    private let paths: ShellPaths
    private let now: @Sendable () -> Date

    public init(
        paths: ShellPaths = .default(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.paths = paths
        self.now = now
    }

    public enum WriteError: Error, Equatable {
        case couldNotCreateDirectory(String)
        case couldNotWrite(String)
    }

    /// Writes the snapshot atomically.
    ///
    /// `.atomic` encodes to a sibling temp file and renames, so a reader polling
    /// on a timer can never observe a half-written status — it sees the old file
    /// or the new one. A plain overwrite would give `StatusReader` a torn JSON
    /// document, which it would report as `.malformed` and degrade to `.empty`:
    /// the shell would blink to a blank state every time the engine wrote, which
    /// is a bug that only appears under load and looks like a rendering fault.
    public func write(_ snapshot: StatusSnapshot) throws {
        var stamped = snapshot
        stamped.version = StatusSnapshot.currentVersion
        stamped.updatedAt = Int(now().timeIntervalSince1970 * 1000)

        do {
            try FileManager.default.createDirectory(
                at: paths.root, withIntermediateDirectories: true
            )
        } catch {
            throw WriteError.couldNotCreateDirectory(error.localizedDescription)
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        do {
            let data = try encoder.encode(stamped)
            try data.write(to: paths.statusFile, options: .atomic)
        } catch {
            throw WriteError.couldNotWrite(error.localizedDescription)
        }
    }

    /// Composes the snapshot from records plus whatever the other features own.
    ///
    /// Budgets, the fleet and the month's spend are written by sibling features
    /// and are passed straight through: this feature must not become a second
    /// opinion about a budget, and the way to guarantee that is to have no code
    /// here that could form one.
    public func compose(
        records: [RunRecord],
        machine: StatusSnapshot.Machine,
        budgets: [StatusSnapshot.Budget],
        fleet: StatusSnapshot.Fleet,
        spendThisMonth: StatusSnapshot.Spend?,
        /// What this fleet has deposited for cloud runs, as the host last read it.
        /// Passed straight through, by the same rule budgets are: this projection
        /// forms no opinion about a vault, which is guaranteed by there being no
        /// code here that could. `.unreported` is the honest default — a Mac that
        /// has not asked must not claim a key is absent.
        vault: StatusSnapshot.VaultStatus = .unreported,
        online: Bool,
        now: Int,
        runners: [StatusSnapshot.RunnerOption] = [],
        notices: [StatusSnapshot.Attention] = []
    ) -> StatusSnapshot {
        StatusSnapshot(
            updatedAt: now,
            online: online,
            machine: machine,
            runs: records.map { RunProjection.run($0, now: now) },
            budgets: budgets,
            fleet: fleet,
            spendThisMonth: spendThisMonth,
            // The runs' own rows first, then the budgets, then the host's. A
            // question waiting on an answer and a failed run are about work in
            // flight, and the work is what a person came to look at. A breached
            // budget comes next because it is the thing that stops the *next*
            // run, which is more actionable than a standing condition about the
            // machine. A refused request, a rejected report and a suppressed one
            // are about the machine, and come last.
            //
            // Every clause of `needsAttention` has a producer among these three,
            // which is what `StatusProjectionInvariantTests` asserts: a composed
            // snapshot cannot raise the menu bar's dot and leave this list empty.
            attention: records.compactMap { RunProjection.attention($0, now: now) }
                + BudgetAttention.rows(for: budgets)
                + notices,
            runners: runners,
            vault: vault
        )
    }
}
