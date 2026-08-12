import Foundation

/// What the Research section draws, decided once and away from any view body.
///
/// `DOS-run-host` §9.8 named the blocker exactly: the section switched on
/// **runner availability** and nothing else, so two built screens —
/// `RunInFlightView` and `RunStoppedView` — had no way of being reached. This is
/// that switch, and it answers three questions rather than one, because the
/// section draws three things and they are independent of each other.
///
/// It is a model rather than a condition in `SectionDetail.content` for the
/// reason `ComposerModel` and `PopoverModel` are: the rules below have exclusions
/// that need stating and asserting, and a `&&` in a view body can carry neither a
/// comment nor a test.
public struct ResearchBoard: Equatable, Sendable {
    /// The runs to draw a watch surface for, most recently started first.
    ///
    /// Every one of them gets its **own** card, so every Stop carries its own run
    /// id. Drawing one card for several live runs would move the menu item's
    /// ambiguity into the UI, where it would be invisible rather than merely
    /// refused.
    public let inFlight: [StatusSnapshot.Run]

    /// The one run that stopped without producing a report, if the person has not
    /// already dismissed it. See `resolve` for the three exclusions.
    public let stopped: StatusSnapshot.Run?

    /// Whether any engine on this Mac can actually run.
    ///
    /// The condition that used to live in `SectionDetail`, moved rather than
    /// restated: `spec-DOS-run-host` §3.10 settled that the composer replaces the
    /// first-run block once **any** runner is selectable, because that block's own
    /// chips are runner availability.
    public let showsComposer: Bool

    public init(
        inFlight: [StatusSnapshot.Run],
        stopped: StatusSnapshot.Run?,
        showsComposer: Bool
    ) {
        self.inFlight = inFlight
        self.stopped = stopped
        self.showsComposer = showsComposer
    }

    /// The states that mean "this run is over and produced no report".
    ///
    /// `done` is absent because it produced one, and the Reports section is where
    /// a report is. `paused` and `awaitingAnswer` are absent because neither has
    /// stopped — `RunsPausedView` and `ClarifyingQuestionView` are their surfaces
    /// and both are deferred children with named owners.
    ///
    /// `unrecognised` **is** here. It means "written by a newer sibling than this
    /// build knows", and `RunState`'s own rule is that the surfaces state it
    /// rather than pick a state that looks close — which is precisely what
    /// `RunStoppedView.label` does, answering "State not recognised". Leaving it
    /// unrouted would make the run vanish from the app, and a card that admits it
    /// cannot name the state is more honest than no card at all.
    static let settledWithoutReport: Set<StatusSnapshot.RunState> = [
        .stalled, .failed, .cancelled, .unrecognised
    ]

    /// - Parameter acknowledgedStoppedRunId: the run whose stopped card this
    ///   person has already dismissed with "Start again". Session-scoped and
    ///   deliberately not persisted: writing a preference about a run would give
    ///   the shell a private write path, and the shell reads `status.json` and
    ///   writes intents and does nothing else.
    public static func resolve(
        snapshot: StatusSnapshot,
        acknowledgedStoppedRunId: String? = nil
    ) -> ResearchBoard {
        // `snapshot.liveRuns`, not a second filter written here. That property
        // carries a long note on why it is narrower than `DossierKit.RunState
        // .isLive`, and a view layer forming its own opinion about liveness is
        // how the two answers drift apart.
        let live = snapshot.liveRuns.sorted { $0.startedAt > $1.startedAt }

        let stopped = snapshot.runs
            .filter { run in
                guard settledWithoutReport.contains(run.state) else { return false }
                // A refused run is drawn by `RefusalCard`, from
                // `snapshot.lastRunRefusal`, inside the composer directly below
                // this card. Routing it here as well would draw one event twice
                // on one screen — and `RefusalCard` is the specific one: it names
                // the provider whose ceiling to raise and the date the period
                // resets, neither of which `RunStoppedView` can say.
                guard run.refusal == nil else { return false }
                return run.id != acknowledgedStoppedRunId
            }
            // The most recent only. Every older failure is still in the run's own
            // history; listing them here would turn the composer into a log, which
            // is the same rule `lastRunRefusal` already applies one card up.
            .max { $0.startedAt < $1.startedAt }

        return ResearchBoard(
            inFlight: live,
            stopped: stopped,
            showsComposer: snapshot.runners.contains(where: \.selectable)
        )
    }

    /// Whether anything is drawn above the composer — which is what decides
    /// whether the section rules a line between the two halves.
    public var hasRunSurface: Bool { !inFlight.isEmpty || stopped != nil }

    /// What a run card's Stop records.
    ///
    /// Here rather than inline in the view so the guarantee is assertable, since
    /// the difference between the two stop paths lives entirely in this
    /// dictionary:
    ///
    /// - **This payload** names a run, so `IntentRouter.stop` cancels *that* run.
    ///   It cannot be ambiguous however many runs are live, because the button
    ///   was rendered from the run it stops.
    /// - **The menu's `⌘.`** records `stopRun` with an EMPTY payload and keeps
    ///   its own guarantee: it cancels the one unfinished run when there is
    ///   exactly one, and cancels **nothing** when there are several. That is
    ///   deliberate and is not softened by this feature — an intent with no run
    ///   in hand has no unambiguous answer, and guessing is how somebody loses
    ///   the wrong hour of work.
    ///
    /// Two paths, two different guarantees, both stated.
    public static func stopPayload(for run: StatusSnapshot.Run) -> [String: String] {
        [IntentPayload.runId: run.id]
    }

    /// The filled reds this section's composition spends.
    ///
    /// Declared here, in the codebase's own convention (`ComposerModel`,
    /// `ReportsModel` and `BudgetEditorModel` each carry one), because DESIGN.md
    /// §7's rule is *per viewport* and this section is the only place in the app
    /// that stacks several mock frames into one. The rule is easiest to break at
    /// a composition, and this is the composition.
    ///
    /// It is always **exactly one**, and the run surface contributes none of it:
    ///
    /// - `RunInFlightView`'s Stop is `.ghost` — the primary action on a running
    ///   screen is to stop work, and stopping work is not the moment for the
    ///   accent.
    /// - `RunStoppedView`'s Start again is `.ghost`, and its state chip is
    ///   `.warning` rather than a filled red bar, because `--error` beside
    ///   `--proof` reads as a second red moment.
    /// - The one filled red is whichever half of the start surface draws, and
    ///   the two are mutually exclusive by construction: `showsComposer` picks
    ///   the composer's `Start research` **or** the first-run block's action,
    ///   never both.
    public var accentBudget: AccentBudget {
        var budget = AccentBudget()
        budget.declareFilledRed("Start research")
        return budget
    }
}
