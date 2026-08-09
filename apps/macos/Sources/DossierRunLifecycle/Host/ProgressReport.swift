import Foundation
import DossierKit

/// What this Mac tells the cloud about a run in flight.
///
/// The shape is `apps/api`'s `ProgressDto` and nothing else. That route is
/// deliberately narrow — its own comment refuses to become "a general run-patch
/// endpoint" because that "would give two features one write path" — so this
/// carries members and holds no opinion about titles, reports or money.
///
/// ## Why there is no `failure: null`
///
/// `mergeMembers` on the server distinguishes three things a client can say
/// about a failure: *it is this* (`failure` present), *it is cleared*
/// (`clearFailure: true`), and *I am not telling you* (both absent). An explicit
/// null would be a fourth, and `forbidNonWhitelisted` is on.
///
/// So `clearFailure` is **computed at encode time from the current member** —
/// `failure == nil` — rather than stored. That keeps it a pure function of the
/// member rather than of report history, which is what lets `Member` compare by
/// synthesised equality: a member whose failure cleared two ticks ago encodes
/// identically on every tick after, so the ledger sees no change and sends
/// nothing. A stored `clearFailure` derived from the *previous* report would
/// flip back to false on the following tick and manufacture a report describing
/// nothing.
public struct RunProgressReport: Equatable, Sendable {
    public let runId: String
    public let members: [Member]

    public init(runId: String, members: [Member]) {
        self.runId = runId
        self.members = members
    }

    /// One member, in the route's vocabulary.
    ///
    /// Equality is synthesised over every stored property on purpose: it is what
    /// `ProgressLedger` compares, so a field added here is automatically a field
    /// that can trigger a report. A hand-written signature would have to be
    /// remembered, and the thing it would be forgotten for is under-reporting —
    /// a run that advanced and never said so.
    public struct Member: Equatable, Sendable, Encodable {
        /// The DTO's own caps. Truncating here rather than trusting the server to
        /// reject means a runner printing megabytes cannot become a megabyte POST
        /// — and a 400 for one over-long detail would discard the whole panel's
        /// report, not just that field.
        public static let detailLimit = 200
        public static let labelLimit = 60

        public let id: String
        public let label: String
        public let state: MemberState
        public let failure: FailureClass?
        public let detail: String
        public let attempt: Int

        public init(
            id: String,
            label: String,
            state: MemberState,
            failure: FailureClass? = nil,
            detail: String = "",
            attempt: Int = 0
        ) {
            self.id = id
            self.label = label
            self.state = state
            self.failure = failure
            self.detail = String(detail.prefix(Self.detailLimit))
            self.attempt = attempt
        }

        /// From the engine's own record, which is the only source. The label
        /// falls back to the id because the DTO requires 1–60 characters and an
        /// empty string would fail validation for the whole panel.
        public init(_ member: RunRecord.Member) {
            let label = member.label.isEmpty ? member.id : member.label
            self.init(
                id: member.id,
                label: String(label.prefix(Self.labelLimit)),
                state: member.state,
                failure: member.failure,
                detail: member.detail,
                attempt: member.attempt
            )
        }

        private enum CodingKeys: String, CodingKey {
            case id, state, label, failure, clearFailure, detail, attempt
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(id, forKey: .id)
            try c.encode(state.rawValue, forKey: .state)
            try c.encode(label, forKey: .label)
            if let failure {
                try c.encode(failure.rawValue, forKey: .failure)
            } else {
                try c.encode(true, forKey: .clearFailure)
            }
            try c.encode(detail, forKey: .detail)
            try c.encode(attempt, forKey: .attempt)
        }
    }

    /// The body the route reads: `{ "members": [...] }`. The run id is in the
    /// path, never the body — the DTO does not whitelist one.
    struct Body: Encodable {
        let members: [Member]
    }

    public func encodedBody() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(Body(members: members))
    }
}

/// What became of one report.
///
/// Four cases and no `Error` passthrough, because the caller branches on exactly
/// these and an opaque error would make `.notFound` — the one outcome that
/// changes future behaviour — indistinguishable from a flaky network.
public enum ProgressOutcome: Equatable, Sendable {
    case delivered
    /// 404. The cloud has no such run, and never will for this id.
    case notFound
    /// 401/403. The credential is not one this fleet knows.
    case unauthorised
    /// Anything else: a 5xx, a timeout, no route to the host.
    case failed(String)
}
