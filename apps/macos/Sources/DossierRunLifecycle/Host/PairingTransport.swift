import Foundation

/// The two pairing requests, and the seam that keeps them out of the suite.
///
/// Shaped after `ProgressTransport` in this directory, deliberately and closely.
/// Both methods are **non-throwing and `Void`-returning by signature**, which is what
/// makes "pairing never blocks or fails a tick" a property of the type rather than a
/// promise in a comment: there is no error to propagate into `RunHost.tick` and nothing
/// for it to await.
///
/// ## Neither request carries a credential, and that is the whole point
///
/// `POST /v1/pairing/codes` accepts a caller with none — that call is what **creates
/// the fleet** — and `POST /v1/pairing/redeem` is the only route that mints one, to
/// whoever redeems. A Mac that only issues has made a fleet it cannot authenticate to,
/// which is the hole this feature closes. So there is no `Authorization` header on
/// either method, and no parameter here one could occupy.
public protocol PairingTransport: Sendable {
    /// `POST {endpoint}/v1/pairing/codes` — creates the fleet when the caller has no
    /// credential, which for this feature is always.
    func issue(
        to endpoint: URL,
        completion: @escaping @Sendable (IssueOutcome) -> Void
    )

    /// `POST {endpoint}/v1/pairing/redeem` — the only route that mints a credential.
    func redeem(
        _ request: RedeemRequest,
        to endpoint: URL,
        completion: @escaping @Sendable (RedeemOutcome) -> Void
    )
}

// MARK: - Wire shapes

/// What `codes` answers with. `code` is the nine characters; nobody reads them in this
/// flow, because the Mac issues and redeems inside one action.
public struct IssuedPairingCode: Equatable, Sendable, Decodable {
    public let fleetId: String
    public let codeId: String
    public let code: String
    public let issuedAt: Int
    public let expiresAt: Int

    public init(fleetId: String, codeId: String, code: String, issuedAt: Int, expiresAt: Int) {
        self.fleetId = fleetId
        self.codeId = codeId
        self.code = code
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
    }
}

/// What this Mac tells `redeem` about itself.
///
/// There is no field here for a credential and no field a credential could occupy —
/// the same absence-is-the-enforcement rule `IntentPayload` states for provider keys.
public struct RedeemRequest: Equatable, Sendable, Encodable {
    /// Always `mac` from this surface. The contract's four kinds are fixed.
    public let kind: String
    /// The machine's display name, already truncated to the contract's 60.
    public let name: String
    public let code: String
    public let installationId: String

    public init(kind: String = "mac", name: String, code: String, installationId: String) {
        self.kind = kind
        self.name = name
        self.code = code
        self.installationId = installationId
    }
}

public enum IssueOutcome: Equatable, Sendable {
    case issued(IssuedPairingCode)
    /// Nothing was created. The sentence is rendered; it names what happened.
    case failed(String)
}

/// Why a redemption was refused, mirroring the contract's own five reasons.
///
/// Exhaustive on purpose: the mapping to a sentence switches over this without a
/// `default`, so a reason added upstream stops this compiling rather than silently
/// becoming "pairing failed" — and *the reason is the acceptance criterion*
/// (`spec-DOS-pairing` A1), not the refusal.
public enum RedeemRefusal: String, Equatable, Sendable, Decodable {
    case malformed
    case lockedOut = "locked-out"
    case unknown
    case expired
    case spent
}

public enum RedeemOutcome: Equatable, Sendable {
    /// The credential is carried here and nowhere else on the way to the Keychain.
    case paired(fleetId: String, credential: String)
    case refused(RedeemRefusal, message: String)
    /// The request never got an answer it could read. Distinct from a refusal: the
    /// fleet did not say no, it said nothing.
    case failed(String)
}

// MARK: - The fake the suite drives

/// Records every request and answers from a script.
///
/// `stalls` is copied from `RecordingProgressTransport` and it is what makes the
/// concurrency criterion testable: hold the first `issue` open, start a second
/// pairing, and assert only one `codes` call was ever made.
public final class RecordingPairingTransport: PairingTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _issueCount = 0
    private var _redeemed: [RedeemRequest] = []
    private var _endpoints: [URL] = []

    public var issueOutcome: IssueOutcome = .issued(
        IssuedPairingCode(
            fleetId: "flt_test", codeId: "cod_test", code: "K7M4QP92X",
            issuedAt: 0, expiresAt: 300_000
        )
    )
    public var redeemOutcome: RedeemOutcome = .paired(fleetId: "flt_test", credential: "cred_test")
    /// When true the completion is never called — a request that hangs. Pairing must
    /// still be single-flight while one is outstanding, which is the point.
    public var stalls = false

    public init() {}

    public var issueCount: Int { lock.withLock { _issueCount } }
    public var redeemedRequests: [RedeemRequest] { lock.withLock { _redeemed } }
    public var endpoints: [URL] { lock.withLock { _endpoints } }

    public func issue(to endpoint: URL, completion: @escaping @Sendable (IssueOutcome) -> Void) {
        let outcome: IssueOutcome = lock.withLock {
            _issueCount += 1
            _endpoints.append(endpoint)
            return issueOutcome
        }
        guard !stalls else { return }
        completion(outcome)
    }

    public func redeem(
        _ request: RedeemRequest,
        to endpoint: URL,
        completion: @escaping @Sendable (RedeemOutcome) -> Void
    ) {
        let outcome: RedeemOutcome = lock.withLock {
            _redeemed.append(request)
            _endpoints.append(endpoint)
            return redeemOutcome
        }
        guard !stalls else { return }
        completion(outcome)
    }
}

// MARK: - The real one

/// `POST {endpoint}/v1/pairing/{codes,redeem}`.
///
/// Resumes a task and returns. No `await`, no semaphore, no completion handler on the
/// caller's thread — a wedged upstream costs a socket and never a tick.
public final class CloudPairingTransport: PairingTransport, @unchecked Sendable {
    /// `CloudProgressTransport.timeout`, for the same reason: a hung upstream must not
    /// hold a socket open indefinitely. Pairing is a person waiting at a window, so it
    /// is if anything more urgent.
    public static let timeout: TimeInterval = 20

    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func issue(to endpoint: URL, completion: @escaping @Sendable (IssueOutcome) -> Void) {
        guard let request = Self.request(path: "codes", endpoint: endpoint, body: EmptyBody()) else {
            completion(.failed("That endpoint could not be turned into a request."))
            return
        }
        session.dataTask(with: request) { data, response, error in
            switch Self.readBody(data, response, error) {
            case let .failure(message):
                completion(.failed(message))
            case let .success(payload):
                guard let issued = try? JSONDecoder().decode(IssuedPairingCode.self, from: payload) else {
                    completion(.failed("The fleet answered in a shape this Mac could not read."))
                    return
                }
                completion(.issued(issued))
            }
        }.resume()
    }

    public func redeem(
        _ request: RedeemRequest,
        to endpoint: URL,
        completion: @escaping @Sendable (RedeemOutcome) -> Void
    ) {
        guard let urlRequest = Self.request(path: "redeem", endpoint: endpoint, body: request) else {
            completion(.failed("That endpoint could not be turned into a request."))
            return
        }
        session.dataTask(with: urlRequest) { data, response, error in
            switch Self.readBody(data, response, error) {
            case let .failure(message):
                completion(.failed(message))
            case let .success(payload):
                completion(Self.decodeRedeem(payload))
            }
        }.resume()
    }

    /// **The `ok` discriminator is read, not the status code.** `redeem` answers HTTP
    /// 200 for every domain refusal on purpose — collapsing "expired" into a bare 400
    /// would destroy the criterion that a refusal carries its reason.
    static func decodeRedeem(_ payload: Data) -> RedeemOutcome {
        guard let envelope = try? JSONDecoder().decode(RedeemEnvelope.self, from: payload) else {
            return .failed("The fleet answered in a shape this Mac could not read.")
        }
        if envelope.ok {
            guard let fleetId = envelope.fleetId, let credential = envelope.credential else {
                return .failed("The fleet said yes but sent nothing to authenticate with.")
            }
            return .paired(fleetId: fleetId, credential: credential)
        }
        guard let reason = envelope.reason else {
            return .failed("The fleet refused without saying why.")
        }
        return .refused(reason, message: envelope.message ?? "")
    }

    /// Decoded rather than mirrored as two types: the wire is one object whose shape
    /// depends on `ok`, and `credential` is optional here so a refusal cannot be
    /// constructed carrying one.
    struct RedeemEnvelope: Decodable {
        let ok: Bool
        let fleetId: String?
        let credential: String?
        let reason: RedeemRefusal?
        let message: String?
    }

    private struct EmptyBody: Encodable {}

    /// Non-2xx, a transport error, or an empty body — all the ways there is no
    /// domain answer to read.
    ///
    /// Its own two-case enum rather than `Result<Data, String>`: a `Result`'s failure
    /// type must be an `Error`, and the failure here is a **sentence that gets
    /// rendered**, not something thrown.
    enum BodyRead: Equatable {
        case success(Data)
        case failure(String)
    }

    static func readBody(
        _ data: Data?, _ response: URLResponse?, _ error: Error?
    ) -> BodyRead {
        if error != nil {
            // The error's own text is not surfaced: `URLError` stringifies to
            // something with a host and a path in it, and this sentence is rendered.
            return .failure("This Mac could not reach the fleet.")
        }
        guard let http = response as? HTTPURLResponse else {
            return .failure("This Mac could not reach the fleet.")
        }
        guard let data, !data.isEmpty else {
            return .failure("The fleet answered with nothing (HTTP \(http.statusCode)).")
        }
        // 429 is the lockout, which `redeem` sets its own status for while still
        // sending a readable body — so a non-2xx with a body is still worth decoding.
        guard (200...299).contains(http.statusCode) || http.statusCode == 429 else {
            return .failure("The fleet refused this Mac (HTTP \(http.statusCode)).")
        }
        return .success(data)
    }

    /// Appended to whatever path the endpoint already has, rather than resolved as a
    /// relative URL. `URL(string:relativeTo:)` would replace the last segment, which
    /// silently deletes the prefix of a self-hosted deployment served under `/api` —
    /// and bring-your-own endpoint is a first-class path here, not a debug affordance.
    /// The reasoning is `CloudProgressTransport.request`'s and is not re-derived.
    static func request(path: String, endpoint: URL, body: some Encodable) -> URLRequest? {
        guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)
        else { return nil }

        let base = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        components.percentEncodedPath = "\(base)/v1/pairing/\(path)"
        components.query = nil
        components.fragment = nil

        guard let url = components.url, let encoded = try? JSONEncoder().encode(body) else {
            return nil
        }

        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = encoded
        return request
    }
}
