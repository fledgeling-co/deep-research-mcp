import Foundation
import AppCore
import DossierKit

/// What a vault call came back as.
///
/// Five cases rather than a `Result`, because the four failures are four
/// different facts about the product and a caller that had to inspect an error
/// to tell them apart would be reconstructing something the transport already
/// knew. `refused` is a deployment that holds no encryption key; `notFound` is a
/// provider this server does not know or a key that was never there;
/// `unauthorised` is the one that changes future behaviour.
///
/// **No case carries key material, and none can.** `ok` carries
/// `StatusSnapshot.VaultStatus`, whose own documentation states the property
/// this relies on: *"There is no field here a plaintext could occupy"*. The four
/// failures carry a sentence written here, never a response body — a body echoed
/// into a refusal is how a server's error message puts the request back on a
/// screen.
public enum VaultOutcome: Equatable, Sendable {
    case ok(StatusSnapshot.VaultStatus)
    /// The deployment cannot hold keys at all. `VAULT_UNCONFIGURED_REASON`.
    case refused(String)
    case notFound(String)
    /// 401 or 403. Handled by the one latch `RunProgressReporter` already owns.
    case unauthorised
    case failed(String)
}

/// Which of the two write calls a routed intent asked for.
///
/// Carried on `IntentRouter.Outcome` so a diagnostic can say *what* was
/// requested without the outcome growing a payload. A provider id and this are
/// the whole of what leaves the router.
public enum VaultRequest: String, Equatable, Sendable, CaseIterable {
    case deposit
    case revoke
}

/// One vault call, on its way out.
///
/// Non-throwing and `Void`-returning **by signature**, exactly as
/// `ProgressTransport` is and for the same reason: it makes "a vault call never
/// blocks or fails a tick" a property of the type rather than a promise in a
/// comment. There is no error to propagate into `RunHost.tick` and nothing for
/// it to await.
///
/// Three methods rather than one generic `send`, because the three routes take
/// different inputs and exactly one of them takes a secret. A single method
/// would need a parameter that is sometimes a key, which is the shape that lets
/// a key reach a call that had no business carrying one.
public protocol VaultTransport: Sendable {
    func status(
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    )

    func deposit(
        provider: String,
        key: String,
        disclosureVersion: Int,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    )

    func revoke(
        provider: String,
        reason: String?,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    )
}

/// What the suite drives.
///
/// It records the **key** as well as the provider, which is what makes "the key
/// that went is the one from this Mac's Keychain, and nothing else ever left"
/// assertable rather than arguable. `RecordingProgressTransport` records
/// credentials for the same reason.
public final class RecordingVaultTransport: VaultTransport, @unchecked Sendable {
    /// One call, as it was made.
    public struct Call: Equatable, Sendable {
        public var kind: Kind
        public var provider: String
        public var endpoint: URL
        public var credential: String
        /// Present only on a deposit. The suite asserts on it; nothing else does.
        public var key: String?
        public var disclosureVersion: Int?
        public var reason: String?

        public enum Kind: String, Equatable, Sendable {
            case status
            case deposit
            case revoke
        }
    }

    private let lock = NSLock()
    private var _calls: [Call] = []

    /// What each call answers with, by provider, falling back to `defaultOutcome`.
    public var outcomes: [String: VaultOutcome] = [:]
    public var defaultOutcome: VaultOutcome = .ok(.unreported)
    /// When true the completion is never called — a request that hangs. The tick
    /// must still return, which is the whole point of the seam being async.
    public var stalls = false

    public init() {}

    public var calls: [Call] { lock.withLock { _calls } }
    public var deposits: [Call] { calls.filter { $0.kind == .deposit } }
    public var revocations: [Call] { calls.filter { $0.kind == .revoke } }
    public var statusReads: [Call] { calls.filter { $0.kind == .status } }
    /// Every credential this transport was ever handed.
    public var credentials: [String] { calls.map(\.credential) }
    /// Every key it was ever handed. Only a deposit supplies one.
    public var keys: [String] { calls.compactMap(\.key) }

    public func status(
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        record(
            Call(kind: .status, provider: "", endpoint: endpoint, credential: credential),
            answering: "",
            to: completion
        )
    }

    public func deposit(
        provider: String,
        key: String,
        disclosureVersion: Int,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        record(
            Call(
                kind: .deposit,
                provider: provider,
                endpoint: endpoint,
                credential: credential,
                key: key,
                disclosureVersion: disclosureVersion
            ),
            answering: provider,
            to: completion
        )
    }

    public func revoke(
        provider: String,
        reason: String?,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        record(
            Call(
                kind: .revoke,
                provider: provider,
                endpoint: endpoint,
                credential: credential,
                reason: reason
            ),
            answering: provider,
            to: completion
        )
    }

    private func record(
        _ call: Call,
        answering provider: String,
        to completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        lock.withLock { _calls.append(call) }
        guard !stalls else { return }
        completion(outcomes[provider] ?? defaultOutcome)
    }
}

/// The real one: `GET /v1/vault`, `PUT /v1/vault/{provider}`,
/// `DELETE /v1/vault/{provider}`.
///
/// It resumes a task and returns. There is no `await`, no semaphore and no
/// completion handler that runs on the caller's thread, so a wedged upstream
/// costs a socket and never a tick — `CloudProgressTransport`'s arrangement,
/// held to for the same reason.
///
/// ## This and `CloudProgressTransport` are the only two places `apps/macos`
/// sets an `Authorization` header
///
/// That is the enforceable form of this feature's "one networking path, not
/// four": not a count of files, but a single assertable fact about where the
/// credential is attached, checked by `VaultSourceScanTests`. A request built
/// without it is not an unauthorised request, it is a request against somebody
/// else's idea of who is asking.
///
/// **The 200 body is decoded; no error body ever is.** The board a person reads
/// comes from the server, so it must be; a failure's sentence is written here,
/// because a server's error text echoed onto a screen is how a request ends up
/// rendered back at the person who made it.
public final class CloudVaultTransport: VaultTransport, @unchecked Sendable {
    /// `CloudProgressTransport.timeout`. A hung upstream must not hold a socket
    /// open across a whole run.
    public static let timeout: TimeInterval = 20

    private let session: URLSession
    private let now: @Sendable () -> Date

    public init(session: URLSession = .shared, now: @escaping @Sendable () -> Date = Date.init) {
        self.session = session
        self.now = now
    }

    public func status(
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        send(
            method: "GET",
            path: nil,
            body: nil,
            endpoint: endpoint,
            credential: credential,
            completion: completion
        )
    }

    public func deposit(
        provider: String,
        key: String,
        disclosureVersion: Int,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        // `DepositKeyDto` — the one DTO in `apps/api` with a field key material
        // may arrive in, and this is the one request in `apps/macos` that fills
        // it. Encoded here and nowhere else.
        let body: Data
        do {
            body = try JSONEncoder().encode(
                DepositBody(key: key, acknowledgedDisclosure: disclosureVersion)
            )
        } catch {
            // Deliberately does not interpolate `error` — a JSON encoding
            // failure's description can quote the value that failed to encode,
            // and the value here is a provider key.
            completion(.failed("The deposit request could not be built."))
            return
        }
        send(
            method: "PUT",
            path: provider,
            body: body,
            endpoint: endpoint,
            credential: credential,
            completion: completion
        )
    }

    public func revoke(
        provider: String,
        reason: String?,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        let body = (try? JSONEncoder().encode(RevokeBody(reason: reason))) ?? Data("{}".utf8)
        send(
            method: "DELETE",
            path: provider,
            body: body,
            endpoint: endpoint,
            credential: credential,
            completion: completion
        )
    }

    // MARK: - The one request builder

    private func send(
        method: String,
        path provider: String?,
        body: Data?,
        endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (VaultOutcome) -> Void
    ) {
        guard let request = Self.request(
            method: method,
            provider: provider,
            body: body,
            endpoint: endpoint,
            credential: credential
        ) else {
            completion(.failed("That server address could not be turned into a request."))
            return
        }

        let readAt = Int(now().timeIntervalSince1970 * 1000)
        session.dataTask(with: request) { data, response, error in
            if let error {
                completion(.failed(Self.sentence(for: error)))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completion(.failed("The server's answer was not an HTTP response."))
                return
            }
            completion(Self.outcome(status: http.statusCode, body: data, now: readAt))
        }.resume()
    }

    static func request(
        method: String,
        provider: String?,
        body: Data?,
        endpoint: URL,
        credential: String
    ) -> URLRequest? {
        guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)
        else { return nil }

        // Appended to whatever path the endpoint already has rather than
        // resolved as a relative URL, so a self-hosted deployment served under
        // `/api` keeps its prefix. `percentEncodedPath` rather than
        // `appendingPathComponent`, which would re-encode an escape already
        // present. Both rules are `CloudProgressTransport`'s, and `RoutePath`
        // records why.
        let base = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        let suffix = provider.map { "/\(RoutePath.segment($0))" } ?? ""
        components.percentEncodedPath = "\(base)/v1/vault\(suffix)"
        components.query = nil
        components.fragment = nil

        guard let url = components.url else { return nil }

        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.httpMethod = method
        // Applied in exactly one place in this type, and this type plus
        // `CloudProgressTransport` are the only two in `apps/macos` that apply
        // it at all. `VaultSourceScanTests` is what keeps that true.
        request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        return request
    }

    /// The status codes that mean something different from each other.
    ///
    /// 409 is singled out because `VaultController` chose it deliberately over a
    /// 200 carrying a refusal: *"a client that treated it as a normal response
    /// would show a key as deposited"*. It is a refusal to perform the request
    /// at all, and it is rendered as one.
    static func outcome(status: Int, body: Data?, now: Int) -> VaultOutcome {
        switch status {
        case 200...299:
            guard let body, let board = try? VaultBoard.decode(body, now: now) else {
                return .failed("The server's answer could not be read.")
            }
            return .ok(board)
        case 401, 403:
            return .unauthorised
        case 404:
            return .notFound("The server does not hold a key for that provider.")
        case 409:
            return .refused(VaultDisclosure.unconfiguredReason)
        case 429:
            return .failed("Too many vault requests just now. Nothing was changed; try again shortly.")
        default:
            return .failed("The server answered HTTP \(status). Nothing was changed.")
        }
    }

    /// A transport error, as a sentence. The `URLError` code is named rather than
    /// the whole error interpolated — `String(describing:)` on a `URLError`
    /// includes its `failingURL`, and this feature's URLs are not secret but the
    /// habit of interpolating whole errors into user-facing strings is how one
    /// eventually is.
    static func sentence(for error: Error) -> String {
        guard let url = error as? URLError else {
            return "The vault could not be reached."
        }
        switch url.code {
        case .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost:
            return "The vault could not be reached — this Mac appears to be offline. Nothing was changed, and local runs are unaffected."
        case .timedOut:
            return "The vault did not answer in time. Nothing was changed."
        default:
            return "The vault could not be reached. Nothing was changed."
        }
    }

    // MARK: - Bodies

    private struct DepositBody: Encodable {
        let key: String
        let acknowledgedDisclosure: Int
    }

    private struct RevokeBody: Encodable {
        let reason: String?
    }
}

/// The wire's board, turned into the shell's.
///
/// Separate from the transport so it is testable without a socket, and separate
/// from `StatusSnapshot.VaultStatus`'s own `Codable` — which reads `status.json`
/// and must keep doing so unchanged. The two shapes differ deliberately: the
/// wire carries `maskedKey`, `releaseCount` and timestamps; the shell carries a
/// composed `detail` sentence and nothing a plaintext could occupy.
public enum VaultBoard {

    /// The wire shape, mirroring `vaultStatusResponseSchema`.
    private struct Wire: Decodable {
        struct Entry: Decodable {
            let provider: String
            let state: String
            let maskedKey: String?
            let depositedAt: Int?
            let revokedAt: Int?
            let revokedReason: String?
            let lastReleasedAt: Int?
            let releaseCount: Int?
        }
        let entries: [Entry]
        let acceptingDeposits: Bool
        let unavailableReason: String?
    }

    public static func decode(_ data: Data, now: Int) throws -> StatusSnapshot.VaultStatus {
        let wire = try JSONDecoder().decode(Wire.self, from: data)
        return StatusSnapshot.VaultStatus(
            entries: wire.entries.map { entry(from: $0, now: now) },
            acceptingDeposits: wire.acceptingDeposits,
            unavailableReason: wire.unavailableReason
        )
    }

    private static func entry(from wire: Wire.Entry, now: Int) -> StatusSnapshot.VaultEntry {
        let state = StatusSnapshot.VaultEntryState(rawValue: wire.state) ?? .unrecognised
        return StatusSnapshot.VaultEntry(
            id: wire.provider,
            provider: label(for: wire.provider),
            state: state,
            detail: detail(state: state, wire: wire, now: now)
        )
    }

    /// The display name, from the descriptors the Keys screen already uses. An
    /// id this build does not know renders as itself rather than as nothing —
    /// a provider added by a newer sibling is legible, not blank.
    static func label(for id: String) -> String {
        ProviderDescriptorLite.all.first { $0.id == id }?.label ?? id
    }

    /// The mono line under the provider's name, in the mock's own words.
    ///
    /// Private, and exercised through `decode` rather than directly: the input
    /// it composes from is the wire's shape, and a test that built one by hand
    /// would be asserting against a type no server produces.
    private static func detail(
        state: StatusSnapshot.VaultEntryState,
        wire: Wire.Entry,
        now: Int
    ) -> String {
        switch state {
        case .held:
            guard let released = wire.lastReleasedAt else {
                return "Held for cloud runs · not used yet"
            }
            return "Held for cloud runs · last used \(ago(from: released, now: now))"
        case .absent:
            return "On this Mac only · cloud runs will ask for credits"
        case .revoked:
            guard let revoked = wire.revokedAt else {
                return "Revoked · our copy was destroyed"
            }
            return "Revoked \(ago(from: revoked, now: now)) · our copy was destroyed"
        case .unrecognised:
            // Stated, never guessed at. A state this build does not know is a
            // fact about the build, and saying so is better than picking one of
            // the three it does know and being wrong about a provider key.
            return "This Mac does not recognise what the server said about this key"
        }
    }

    private static func ago(from millis: Int, now: Int) -> String {
        let interval = TimeInterval(max(0, now - millis)) / 1000
        return "\(ElapsedFormatter.prose(interval)) ago"
    }
}
