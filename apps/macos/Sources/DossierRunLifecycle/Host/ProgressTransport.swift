import Foundation

/// One report, on its way out. Non-throwing and `Void`-returning **by
/// signature**, which is what makes "reporting never blocks or fails a run" a
/// property of the type rather than a promise in a comment: there is no error to
/// propagate into `RunHost.tick` and nothing for it to await.
public protocol ProgressTransport: Sendable {
    func send(
        _ report: RunProgressReport,
        to endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (ProgressOutcome) -> Void
    )
}

/// What the suite drives. Records every report it was handed, which is what
/// makes "with no credential, nothing left this Mac" assertable rather than
/// arguable — the same reason `RecordingSyncTransport` exists for cloud sync.
public final class RecordingProgressTransport: ProgressTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _reports: [RunProgressReport] = []
    private var _endpoints: [URL] = []
    private var _credentials: [String] = []

    /// What every send answers with, by run id, falling back to `defaultOutcome`.
    public var outcomes: [String: ProgressOutcome] = [:]
    public var defaultOutcome: ProgressOutcome = .delivered
    /// When true the completion is never called — a request that hangs. The tick
    /// must still return, which is the whole point of the seam being async.
    public var stalls = false

    public init() {}

    public var reports: [RunProgressReport] { lock.withLock { _reports } }
    public var endpoints: [URL] { lock.withLock { _endpoints } }
    public var credentials: [String] { lock.withLock { _credentials } }
    public var reportedRunIds: [String] { reports.map(\.runId) }

    public func send(
        _ report: RunProgressReport,
        to endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (ProgressOutcome) -> Void
    ) {
        lock.withLock {
            _reports.append(report)
            _endpoints.append(endpoint)
            _credentials.append(credential)
        }
        guard !stalls else { return }
        completion(outcomes[report.runId] ?? defaultOutcome)
    }
}

/// The real one: `POST {endpoint}/v1/runs/{id}/progress`.
///
/// It resumes a task and returns. There is no `await`, no semaphore and no
/// completion handler that runs on the caller's thread, so a wedged upstream
/// costs a socket and never a tick.
///
/// **No response body is parsed.** The route answers with a whole `Run`, and a
/// client that decoded one would be a second run model on this Mac — the
/// duplicate-table failure this repo's orchestrator arbitrated once already.
/// Only the status code is read, because only the status code changes what
/// happens next.
public final class CloudProgressTransport: ProgressTransport, @unchecked Sendable {
    /// `DossierAPI.timeout` on the phone. A hung upstream must not hold a socket
    /// open across a whole run.
    public static let timeout: TimeInterval = 20

    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func send(
        _ report: RunProgressReport,
        to endpoint: URL,
        credential: String,
        completion: @escaping @Sendable (ProgressOutcome) -> Void
    ) {
        let request: URLRequest
        do {
            request = try Self.request(for: report, to: endpoint, credential: credential)
        } catch {
            completion(.failed("Could not build the request: \(error)"))
            return
        }

        session.dataTask(with: request) { _, response, error in
            if let error {
                completion(.failed(String(describing: error)))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completion(.failed("not an HTTP response"))
                return
            }
            completion(Self.outcome(for: http.statusCode))
        }.resume()
    }

    /// The status codes that mean something different from each other.
    ///
    /// 404 and 401 are singled out because they change future behaviour: one
    /// disowns a run for ever, the other silences the reporter. Everything else
    /// is a bad minute, and a bad minute is just a report that did not land.
    static func outcome(for status: Int) -> ProgressOutcome {
        switch status {
        case 200...299: return .delivered
        case 401, 403: return .unauthorised
        case 404: return .notFound
        default: return .failed("HTTP \(status)")
        }
    }

    static func request(
        for report: RunProgressReport,
        to endpoint: URL,
        credential: String
    ) throws -> URLRequest {
        guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)
        else { throw ProgressRequestError.unbuildableURL }

        // Appended to whatever path the endpoint already has, rather than
        // resolved as a relative URL. `URL(string:relativeTo:)` would replace
        // the last segment, which silently deletes the prefix of a self-hosted
        // deployment served under `/api` — and `APPS-00` makes bring-your-own
        // endpoint a first-class path, not a debug affordance.
        let base = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        components.percentEncodedPath = "\(base)/v1/runs/\(pathSegment(report.runId))/progress"
        components.query = nil
        components.fragment = nil

        guard let url = components.url else { throw ProgressRequestError.unbuildableURL }

        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.httpMethod = "POST"
        // Applied in exactly one place, for the reason `DossierAPI` gives: a
        // request built without it is not an unauthorised request, it is a
        // request against somebody else's idea of who is asking.
        request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try report.encodedBody()
        return request
    }

    /// One path SEGMENT, which is stricter than one path.
    ///
    /// `.urlPathAllowed` permits `/`, so encoding a run id with it leaves a
    /// `../` free to rewrite the route — `v1/runs/../devices/me/progress` is a
    /// different endpoint from the one this file is about. A run id is one
    /// segment and is encoded as one.
    static func pathSegment(_ value: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }
}

public enum ProgressRequestError: Error, Equatable {
    case unbuildableURL
}

/// Where the cloud is, validated before anything is built against it.
///
/// `URL(string:)` alone will happily produce `file:` and `javascript:` URLs from
/// a settings field a person can type into — the defect `DOS-app-mcp` found in
/// `z.string().url()` and the reason `ShellSettings.endpointIsWellFormed`
/// exists. This is the same check, applied where the request is made rather than
/// where the field is drawn, so a bad endpoint yields no request at all.
public enum ProgressEndpoint {
    public static func resolve(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty
        else { return nil }
        return url
    }
}
