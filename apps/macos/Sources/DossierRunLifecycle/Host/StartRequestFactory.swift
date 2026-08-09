import Foundation
import AppCore
import DossierKit
import DossierRunners

/// A `startResearch` payload becomes a `StartRequest`, or a stated refusal.
///
/// The composer wrote four choices into a JSON file; this is what turns them into
/// the request the engine takes. Everything the request needs and the payload does
/// **not** carry is derived here rather than read: the estimate, the title, the
/// member, the origin.
///
/// ## The estimate is computed, never read
///
/// `ResearchEstimate` is called with the tier and the chosen runner's billing —
/// the same function the composer called to draw the card, so the band a person
/// agreed to and the band that reaches the journal cannot differ. Reading
/// `estimateHighCents` out of the payload instead would be committing a number to
/// the ledger on the say-so of a file anyone can write.
///
/// ## A payload cannot name something this Mac will not run
///
/// `runner` is parsed through `RunnerID(rawValue:)` and an unknown value is
/// refused, so it can never become a path or a command. `targetId` must be this
/// machine: `RunDispatcher` executes locally by design, and a hand-written intent
/// naming another Mac is refused with the reason stated rather than run here and
/// silently attributed there.
public enum StartRequestFactory {

    public enum Refusal: Error, Equatable, Sendable {
        case noQuestion
        case unknownRunner(String)
        case runnerCannotBeSpawned(RunnerID)
        case remoteTarget(String)

        /// A sentence, not a code. Every refusal says what happened and what it
        /// means for money, because "nothing has started" is the part a person
        /// most needs and least assumes.
        public var message: String {
            switch self {
            case .noQuestion:
                return "That request carried no question, so nothing was started and nothing was charged."
            case let .unknownRunner(raw):
                return "`\(raw)` names no runner this Mac knows how to start. "
                    + "Nothing was started and nothing was charged."
            case let .runnerCannotBeSpawned(id):
                return "\(RunnerCatalogue.descriptor(for: id).label) has no command line, "
                    + "so this Mac cannot start it as a process. "
                    + "Nothing was started and nothing was charged."
            case let .remoteTarget(target):
                return "This Mac starts runs on itself, and that request named `\(target)`. "
                    + "Nothing was started and nothing was charged."
            }
        }
    }

    public static func make(
        from payload: [String: String],
        intentId: String,
        machine: StatusSnapshot.Machine
    ) -> Result<RunEngine.StartRequest, Refusal> {
        let question = String(
            (payload[IntentPayload.question] ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(IntentPayload.maximumQuestionLength)
        )
        guard !question.isEmpty else { return .failure(.noQuestion) }

        let rawRunner = payload[IntentPayload.runner] ?? ""
        guard let runnerId = RunnerID(rawValue: rawRunner) else {
            return .failure(.unknownRunner(rawRunner))
        }
        let descriptor = RunnerCatalogue.descriptor(for: runnerId)

        // Stated rather than failed opaquely at spawn time. `RunDispatcher` would
        // refuse a `hostedSDK` execution anyway — the Vercel AI SDK is a library
        // call against a key this Mac's host is not allowed to read — and
        // refusing here means the run is never created, so a person is not shown
        // a failed run for something that was never startable.
        guard descriptor.kind == .subprocess else {
            return .failure(.runnerCannotBeSpawned(runnerId))
        }

        let target = payload[IntentPayload.targetId] ?? IntentPayload.thisMachine
        guard target == IntentPayload.thisMachine || target == machine.id else {
            return .failure(.remoteTarget(target))
        }

        // Absent means fast, matching `runTierSchema.default('fast')` in
        // `packages/contract`. An unrecognised value takes the same default
        // rather than the expensive one: a typo must not buy the bigger run.
        let tier = RunTier(rawValue: payload[IntentPayload.tier] ?? "") ?? .fast
        let cents = ResearchEstimate.cents(tier: tier, billing: descriptor.billing)

        return .success(RunEngine.StartRequest(
            intentId: intentId,
            title: ProvisionalTitle.from(question),
            question: question,
            // The mono line under a run's title: `claude-cli · fast`.
            runnerLine: "\(descriptor.terminalLabel) · \(tier.rawValue)",
            targetName: machine.name,
            originDeviceId: machine.id,
            estimateLowCents: cents.low,
            estimateHighCents: cents.high,
            // Carried rather than left to be re-derived: `RunDispatcher`
            // recomputes this member's band from the same `ResearchEstimate`
            // call at dispatch time, and the alternative is parsing the tier
            // back out of `runnerLine`.
            tier: tier,
            // One member. The engine's multi-backend panel is the engine's own
            // composition and this Mac starts one CLI; inventing four more
            // members here would put a panel in the ledger that never ran.
            members: [(id: runnerId.rawValue, label: descriptor.terminalLabel)]
        ))
    }
}

/// The label a run carries until a runner has produced a real one.
///
/// APPS-00 requires a run to *"carry a human label from the moment it costs
/// anything"*, and the AI-generated title does not exist yet at the moment a run
/// is created. So this quotes the person rather than inventing anything: the
/// first sentence or first line of their own question, cut at a word boundary.
///
/// It cannot be wrong about the run — only terse. A generated-sounding title that
/// turned out to describe the wrong thing would be worse than a short one, and
/// `RunEvent.RunMeta.title` is overwritten by the same replay path when the real
/// one lands.
///
/// The terminal `?` or `.` is dropped with the rest of the sentence break. A
/// label is not a sentence, and the mock's own run titles — *"Vector DB memory
/// claims, vendor by vendor"* — carry no terminal punctuation.
public enum ProvisionalTitle {
    /// Long enough to be a label, short enough for the ledger row and the menu
    /// bar. The mock's own titles sit around this length.
    public static let maximumLength = 60

    public static func from(_ question: String) -> String {
        let collapsed = question
            .replacingOccurrences(of: "\n", with: " ")
            .split(separator: " ", omittingEmptySubsequences: true)
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !collapsed.isEmpty else { return "Untitled run" }

        // The first sentence, when there is one and it is not the whole thing.
        let firstSentence = collapsed.prefix { $0 != "." && $0 != "?" && $0 != "!" }
        let candidate = firstSentence.count < collapsed.count && !firstSentence.isEmpty
            ? String(firstSentence)
            : collapsed

        guard candidate.count > maximumLength else { return candidate }

        // Cut at a word boundary rather than mid-word: `What do vector datab…`
        // reads as a rendering fault, where a whole-word cut reads as a summary.
        let clipped = candidate.prefix(maximumLength)
        guard let lastSpace = clipped.lastIndex(of: " ") else {
            return String(clipped) + "…"
        }
        return String(clipped[clipped.startIndex..<lastSpace]) + "…"
    }
}
