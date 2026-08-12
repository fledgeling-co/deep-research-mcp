import Foundation
import DossierKit

/// What can go wrong on the way to `apps/api`, in the words a surface renders.
///
/// Every case is a state the mocks draw. There is deliberately no `.unknown` and
/// no generic `.failed(Error)`: a screen that cannot name what went wrong shows
/// a spinner or an apology, and DESIGN.md §9 asks for "what happened and what to
/// do" instead.
enum APIError: Error, Equatable {
    /// No credential in the Keychain. The app is not paired, which is a normal
    /// first-launch state and not a failure — it routes to the pairing screen
    /// rather than to an error.
    case notPaired
    /// The credential exists and the server does not recognise it. Distinct from
    /// `.notPaired` because the answer is different: this device was unpaired
    /// from elsewhere and has to pair again.
    case credentialRejected
    /// No route to the host. The offline frame, not the error frame: the run
    /// resumes on its own and nothing is re-charged.
    case offline
    /// A 4xx or 5xx that is not an auth failure, with the status kept so a
    /// report can say which.
    case http(Int)
    /// The run was refused before anything spent, carrying the sentence the
    /// surface renders. **Not an error status and not a decode failure**: the
    /// mocks draw refusals as first-class screens with a reason and a route out,
    /// and folding one into `.malformed` would tell a person their app is broken
    /// when what happened is that a budget said no.
    case refused(String)
    /// The body did not decode. Kept separate from `.http` because it means the
    /// wire changed, which is a different investigation from a server error.
    case malformed(String)

    var message: String {
        switch self {
        case .notPaired:
            return "This phone is not paired with a Mac yet."
        case .credentialRejected:
            return "This phone is no longer paired. Pair it again to carry on."
        case .offline:
            return "No connection. Saved reports and spend history are still readable."
        case let .http(status):
            return "The server answered \(status). Nothing was charged."
        case let .refused(reason):
            return reason
        case let .malformed(what):
            return "The server sent something this version cannot read (\(what))."
        }
    }
}

/// One HTTP round trip, injected so every route can be driven without a network.
protocol Transport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

struct URLSessionTransport: Transport {
    let session: URLSession

    init(session: URLSession = .shared) { self.session = session }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.malformed("not an HTTP response")
        }
        return (data, http)
    }
}

/// The phone's client for `apps/api`.
///
/// **The bearer header is applied in exactly one place.** Authorisation on every
/// route is "does this row belong to the caller's fleet", and the fleet id comes
/// from the credential — so a request built without the header is not an
/// unauthorised request, it is a request against somebody else's idea of who is
/// asking. One construction site is what makes that checkable.
struct DossierAPI: Sendable {
    /// Where the cloud is. Configurable because `APPS-00` makes "bring your own
    /// hosted Dossier endpoint" a first-class free path, not a debug affordance.
    let baseURL: URL
    let transport: any Transport
    let credentials: any CredentialStore

    /// Every request carries one. A hung upstream must not become a screen that
    /// spins for ever.
    static let timeout: TimeInterval = 20

    init(baseURL: URL, transport: any Transport, credentials: any CredentialStore) {
        self.baseURL = baseURL
        self.transport = transport
        self.credentials = credentials
    }

    var isPaired: Bool { credentials.read() != nil }

    // MARK: - Reads

    func fleet() async throws -> Fleet {
        try await get("v1/fleet")
    }

    func runs() async throws -> WireRunList {
        try await get("v1/runs")
    }

    func run(id: String) async throws -> WireRun {
        try await get("v1/runs/\(RoutePath.segment(id))")
    }

    func budgets() async throws -> WireBudgets {
        try await get("v1/budgets")
    }

    func ledger(cursor: String? = nil) async throws -> LedgerPage {
        try await get("v1/ledger", query: cursor.map { [URLQueryItem(name: "cursor", value: $0)] })
    }

    func credits() async throws -> CreditsResponse {
        try await get("v1/credits")
    }

    func entitlement() async throws -> WireEntitlementView {
        try await get("v1/billing/entitlement")
    }

    /// Hand Apple's signed transaction to the server, which decides.
    ///
    /// **One field in the body, and that is the design.** Everything an
    /// entitlement depends on — the plan, the expiry, the account, the
    /// environment — is read out of the signed document itself. A `planId` here
    /// would be this phone naming its own tier, and an `accountId` here would be
    /// an IDOR carrying a valid Apple signature.
    ///
    /// The reply is the server's reconciled view, which the paywall renders in
    /// place of anything it believed about its own purchase.
    func redeemAppleTransaction(jws: String) async throws -> WireRedemption {
        try await post("v1/billing/apple/transaction", body: ["signedTransaction": jws])
    }

    func syncedSettings() async throws -> WireSync {
        try await get("v1/sync")
    }

    // MARK: - Writes

    func startRun(question: String, targetId: String, tier: RunTier,
                  skipInterview: Bool) async throws -> WireStartRun {
        try await post("v1/runs", body: [
            "question": question,
            "targetId": targetId,
            "tier": tier.rawValue,
            "skipInterview": skipInterview,
        ])
    }

    func stopRun(id: String) async throws -> WireRun {
        try await post("v1/runs/\(RoutePath.segment(id))/stop", body: [:])
    }

    func answerQuestion(questionId: String, answer: String) async throws {
        _ = try await post("v1/runs/questions/answer", body: [
            "questionId": questionId,
            "answer": answer,
        ]) as EmptyResponse
    }

    func issuePairingCode() async throws -> WireIssuedCode {
        try await post("v1/pairing/codes", body: ["transport": "cloud"])
    }

    /**
     Register one push token against THIS device.

     There is no device id in the body and there must not be: the route is
     self-only from the credential (`devices/me/...`), because a phone
     registering a token against a Mac's id would redirect that Mac's notices.
     `apps/api` would reject an `id` field outright — `forbidNonWhitelisted` —
     which is the boundary doing its job rather than a client being careful.
     */
    func registerPushToken(
        kind: PushTokenKind,
        token: String,
        runId: String? = nil,
        environment: ApnsEnvironment
    ) async throws -> WirePushRegistration {
        var body: [String: Any] = [
            "kind": kind.rawValue,
            "token": token,
            "environment": environment.rawValue,
        ]
        // Sent only when there is one. An explicit null is legal on the server
        // and an omitted key is what the DTO's `@IsOptional` is written for.
        if let runId { body["runId"] = runId }
        return try await post("v1/devices/me/push-token", body: body)
    }

    /// Give one of this device's tokens back. 200 whether or not it was there.
    func revokePushToken(token: String) async throws {
        _ = try await send(
            "v1/devices/me/push-token", method: "DELETE", body: ["token": token]
        ) as WirePushRevocation
    }

    /// The one call made **without** a credential — it is what creates one.
    func redeem(code: String, name: String, kind: DeviceKind) async throws -> WireRedeem {
        let request = try build(
            path: "v1/pairing/redeem",
            method: "POST",
            body: ["code": code, "kind": kind.rawValue, "name": name],
            authenticated: false
        )
        return try await perform(request)
    }

    // MARK: - Plumbing

    private func get<T: Decodable>(_ path: String, query: [URLQueryItem]? = nil) async throws -> T {
        try await perform(try build(path: path, method: "GET", query: query))
    }

    private func post<T: Decodable>(_ path: String, body: [String: Any]) async throws -> T {
        try await perform(try build(path: path, method: "POST", body: body))
    }

    /// Any method with a body. `DELETE` carries one here because the thing being
    /// deleted is a value the client holds, not a row it can name in a path —
    /// and a push token in a URL path is a secret in a server access log.
    private func send<T: Decodable>(
        _ path: String, method: String, body: [String: Any]
    ) async throws -> T {
        try await perform(try build(path: path, method: method, body: body))
    }

    private func build(
        path: String,
        method: String,
        query: [URLQueryItem]? = nil,
        body: [String: Any]? = nil,
        authenticated: Bool = true
    ) throws -> URLRequest {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        // Two things, and the first is only correct because of the second.
        //
        // The run id is one path SEGMENT, encoded by `RoutePath.segment` —
        // `.urlPathAllowed` permits `/`, and an id carrying one used to become a
        // separator and send the request somewhere else.
        //
        // And the path is assigned to `percentEncodedPath` rather than appended
        // with `URL.appendingPathComponent`, because that method re-encodes the
        // `%` of an escape already present: an id encoded to `a%2Fb` left here
        // as `a%252Fb`, which a server reads as the literal five characters.
        // Narrowing the character set without changing the assembly would have
        // swapped one wrong route for another. The Mac's
        // `CloudProgressTransport.request` builds the same way for the same
        // reason.
        //
        // Appended to whatever path the endpoint already carries rather than
        // replacing it — bring-your-own endpoint is a first-class free path
        // (`APPS-00`), and a deployment served under `/api` must keep its prefix.
        if let existing = components?.percentEncodedPath {
            let base = existing.hasSuffix("/") ? String(existing.dropLast()) : existing
            components?.percentEncodedPath = "\(base)/\(path)"
        }
        components?.queryItems = query
        guard let url = components?.url else { throw APIError.malformed("bad url for \(path)") }

        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        if authenticated {
            // The single application site. Absent credential is `.notPaired`
            // rather than an unauthenticated request the server will reject —
            // the app should not spend a round trip to learn what it can read
            // from its own Keychain.
            guard let credential = credentials.read() else { throw APIError.notPaired }
            request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        }

        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    private func perform<T: Decodable>(_ request: URLRequest) async throws -> T {
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport.send(request)
        } catch let error as APIError {
            throw error
        } catch let error as URLError {
            throw Self.classify(error)
        }

        // The status is read BEFORE the body is parsed. A failing serverless
        // endpoint answers with an HTML error page, and parsing first throws an
        // opaque decode error that has discarded the real status.
        switch response.statusCode {
        case 200...299:
            break
        case 401, 403:
            throw APIError.credentialRejected
        case let status:
            throw APIError.http(status)
        }

        if T.self == EmptyResponse.self, let empty = EmptyResponse() as? T { return empty }

        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.malformed(String(describing: T.self))
        }
    }

    /// Offline is a state the app draws, not an error it reports. Everything
    /// else keeps its identity rather than being flattened into one.
    static func classify(_ error: URLError) -> APIError {
        switch error.code {
        case .notConnectedToInternet, .networkConnectionLost, .cannotFindHost,
             .cannotConnectToHost, .dnsLookupFailed, .timedOut, .internationalRoamingOff,
             .dataNotAllowed:
            return .offline
        default:
            return .http(error.errorCode)
        }
    }
}

/// For routes whose body the phone does not read.
struct EmptyResponse: Decodable {
    init() {}
    init(from decoder: Decoder) throws {}
}
