import Foundation
import AppCore

/// The Mac's forward-progress reporter — the caller `POST /v1/runs/:id/progress`
/// shipped without.
///
/// It composes three decisions that are each testable on their own — what is
/// owed (`ProgressLedger`), whether there is room to send it
/// (`ProgressRateLimiter`), and how it goes (`ProgressTransport`) — and adds the
/// only thing that needs all three: what to do with the answer.
///
/// ## It is dormant, and that is the honest state rather than a stub
///
/// This Mac has no cloud device credential. `grep -rn 'URLSession'
/// apps/macos/Sources` returns four comments and no calls; `ReportLibrary` says
/// it outright, and `DOS-fleet-account-link` deferred its Settings row because
/// "the row needs a networking path `DOS-macos-shell` owns".
///
/// So the credential is a supplied closure whose truthful answer today is `nil`,
/// exactly as `RunHost` takes its budget ceilings — *"with no limits supplied,
/// nothing can be refused"*. With no credential nothing is sent, nothing is
/// queued and nothing is an error; the suppression is counted and named. The
/// reporter is truthful before the credential exists rather than the credential
/// being invented so the reporter has something to send.
public final class RunProgressReporter: @unchecked Sendable {

    /// What one reporting pass did. Counts and reasons rather than a Bool: a
    /// reporter that is quiet because the ceiling is full and one that is quiet
    /// because nothing moved are different facts about the product.
    public struct Summary: Equatable, Sendable {
        public var sent: Int = 0
        /// Why reports were withheld, one sentence per distinct reason.
        public var suppressed: [String] = []
        /// Outcomes that came back badly, drained from completions.
        public var errors: [String] = []

        public init(sent: Int = 0, suppressed: [String] = [], errors: [String] = []) {
            self.sent = sent
            self.suppressed = suppressed
            self.errors = errors
        }
    }

    private let ledger: ProgressLedger
    private let limiter: ProgressRateLimiter
    private let transport: any ProgressTransport
    private let endpoint: @Sendable () -> URL?
    private let credential: @Sendable () -> String?

    private let lock = NSRecursiveLock()
    /// Set once a credential has been rejected. A rejected credential does not
    /// become valid by being retried, and retrying one every five seconds is a
    /// client attacking its own server.
    private var credentialRejected = false
    private var pendingErrors: [String] = []

    public init(
        endpoint: @escaping @Sendable () -> URL?,
        credential: @escaping @Sendable () -> String?,
        transport: any ProgressTransport = CloudProgressTransport(),
        ledger: ProgressLedger = ProgressLedger(),
        limiter: ProgressRateLimiter = ProgressRateLimiter()
    ) {
        self.endpoint = endpoint
        self.credential = credential
        self.transport = transport
        self.ledger = ledger
        self.limiter = limiter
    }

    /// The one the host builds when nobody supplies another.
    ///
    /// The closures read at call time, so constructing this touches nothing —
    /// `RunHost` is built in an initialiser and must not acquire a settings store
    /// or a network session there. `UserDefaults` rather than `ShellSettings`
    /// because the latter is not `Sendable`; the key and the default are still
    /// `ShellSettings`', so a change to the endpoint field reaches here.
    public static func cloud(
        transport: any ProgressTransport = CloudProgressTransport()
    ) -> RunProgressReporter {
        RunProgressReporter(
            endpoint: {
                ProgressEndpoint.resolve(
                    UserDefaults.standard.string(forKey: ShellSettings.Key.endpoint)
                        ?? ShellSettings.endpointDefault
                )
            },
            // Nothing on this Mac produces one yet. Deferred child §12.1.
            credential: { nil },
            transport: transport
        )
    }

    /// Report whatever these records now owe.
    ///
    /// Returns rather than logs, for the reason `RunHost.TickReport` gives about
    /// refusals: a suppression that exists only in a log is a suppression nobody
    /// can assert on.
    @discardableResult
    public func report(records: [RunRecord], now: Date) -> Summary {
        var summary = Summary()

        guard !isCredentialRejected else {
            return finish(summary, withReason: "The fleet rejected this Mac's credential.")
        }
        guard let endpoint = endpoint() else {
            return finish(summary, withReason: "No usable endpoint is configured.")
        }
        guard let credential = credential() else {
            return finish(summary, withReason: "This Mac is not paired with a fleet.")
        }

        // The ledger is reached from two threads — this one, and whichever queue
        // the transport answers on — so every touch of it is under the lock. It
        // is recursive because a transport may answer synchronously from inside
        // `send`, and a fake that does so must not deadlock the suite.
        let owed = lock.withLock {
            ledger.reports(for: records, now: Int(now.timeIntervalSince1970 * 1000))
        }
        var refusedByCeiling = 0

        for report in owed {
            guard limiter.permit(now: now) else {
                refusedByCeiling += 1
                // Deliberately NOT recorded as sent. The ledger remembers what
                // left this Mac, so a run held back here is still owed and goes
                // out on the next tick with room — which is what stops a run
                // that settled on a full minute from never reporting the
                // terminal members that end its Live Activity.
                continue
            }
            summary.sent += 1
            lock.withLock { ledger.recordSent(report) }
            transport.send(report, to: endpoint, credential: credential) { [weak self] outcome in
                self?.received(outcome, for: report.runId)
            }
        }

        if refusedByCeiling > 0 {
            summary.suppressed.append(
                "\(refusedByCeiling) held back at the route's ceiling of "
                    + "\(ProgressRateLimiter.routeCeilingPerMinute) a minute."
            )
        }
        summary.errors = drainErrors()
        return summary
    }

    /// What the cloud said. Runs on the transport's queue, never the tick's.
    private func received(_ outcome: ProgressOutcome, for runId: String) {
        switch outcome {
        case .delivered:
            return
        case .notFound:
            // The cloud has no such run and never will for this id — this Mac's
            // runs are local until cloud→Mac dispatch lands (spec §6). Posting a
            // 404 every five seconds for an hour is the failure this prevents.
            lock.withLock { ledger.disown(runId) }
        case .unauthorised:
            lock.withLock {
                credentialRejected = true
                pendingErrors.append("The fleet rejected this Mac's credential.")
            }
        case let .failed(reason):
            lock.withLock { pendingErrors.append("Run \(runId): \(reason)") }
        }
    }

    private var isCredentialRejected: Bool { lock.withLock { credentialRejected } }

    private func drainErrors() -> [String] {
        lock.withLock {
            let out = pendingErrors
            pendingErrors = []
            return out
        }
    }

    private func finish(_ summary: Summary, withReason reason: String) -> Summary {
        var out = summary
        out.suppressed.append(reason)
        out.errors = drainErrors()
        return out
    }
}
