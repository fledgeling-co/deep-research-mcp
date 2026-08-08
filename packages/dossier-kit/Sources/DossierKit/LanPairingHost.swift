import Foundation

/// The LAN transport's redemption handler — the free path, made testable.
///
/// This is the answer to acceptance criterion A5: "pairing works with no
/// account and no network round trip to our servers when both devices are on
/// the same LAN". The Mac that will *accept* the work issues the code and
/// redeems it itself; the phone finds the Mac by Bonjour and redeems directly
/// against it. Nothing leaves the LAN and no account exists.
///
/// It is a pure request-to-response function over injected state, deliberately.
/// The `NWListener`/`NWBrowser` adapter that carries the bytes has no
/// unit-testable surface and is a deferred child; what matters — that the free
/// path decides *identically* to `apps/api`, because a divergence would mean
/// the unpaid path enforced a weaker rule — is all here, and is tested.
public struct LanPairingHost: Sendable {
    /// What the host knows about itself when a redemption arrives.
    public struct State: Sendable {
        public let fleetId: String
        public let code: PairingCodeRecord?
        /// The code the host issued, normalised. Nil when it has issued none.
        public let issuedCode: String?
        public let attempts: RedeemAttemptState

        public init(
            fleetId: String,
            issuedCode: String?,
            code: PairingCodeRecord?,
            attempts: RedeemAttemptState
        ) {
            self.fleetId = fleetId
            self.issuedCode = issuedCode
            self.code = code
            self.attempts = attempts
        }
    }

    public struct Request: Sendable {
        public let submittedCode: String
        public let kind: DeviceKind
        public let name: String

        public init(submittedCode: String, kind: DeviceKind, name: String) {
            self.submittedCode = submittedCode
            self.kind = kind
            self.name = name
        }
    }

    public enum Response: Sendable, Equatable {
        case paired(fleetId: String, deviceName: String, kind: DeviceKind)
        case refused(RedeemRefusal)
        /// A name outside 1...60 characters, or blank after trimming.
        case invalidName
    }

    public init() {}

    /// Decide a redemption arriving over the LAN.
    ///
    /// The code the host issued is compared against the *normalised* submission,
    /// so a phone that typed the displayed form — separators, lower case — is
    /// not punished for the Mac's own formatting.
    public func handle(_ request: Request, state: State, now: Date) -> Response {
        let name = request.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= PairingPolicy.maxDeviceNameLength else {
            return .invalidName
        }

        let submitted = PairingCode.normalise(request.submittedCode)

        // The record is only offered to the decision when the submitted code is
        // the one this host issued. Handing over a record for a code that does
        // not match would turn "expired" into a hint that ANY nine characters
        // named a real code.
        let record = (state.issuedCode == submitted) ? state.code : nil

        switch decideRedemption(
            submittedCode: request.submittedCode,
            record: record,
            attempts: state.attempts,
            now: now
        ) {
        case .accepted:
            return .paired(fleetId: state.fleetId, deviceName: name, kind: request.kind)
        case .refused(let refusal):
            return .refused(refusal)
        }
    }
}

/// A LAN host must be on a private, loopback or link-local range.
///
/// The QR is attacker-supplied input: a printed code pointing at a public host
/// would make the scanning phone send the pairing code to a stranger's server.
/// This is SSRF with the allowlist inverted — the only acceptable destinations
/// are the ones normally blocked, because a LAN pair by definition never leaves
/// the LAN. Mirrors `isPrivateLanHost` in `packages/contract/src/api.ts`.
public func isPrivateLanHost(_ hostPort: String) -> Bool {
    let host = hostOf(hostPort)

    if host == "localhost" || host == "::1" { return true }
    if host.hasSuffix(".local") { return true } // Bonjour

    let lower = host.lowercased()
    if lower.hasPrefix("fe80:") { return true } // link-local
    if lower.contains(":"),
       lower.hasPrefix("fc") || lower.hasPrefix("fd") {
        return true // unique local address, fc00::/7
    }

    let octets = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    guard octets.count == 4 else { return false }
    let numbers = octets.compactMap { Int($0) }
    guard numbers.count == 4, numbers.allSatisfy({ (0...255).contains($0) }) else { return false }

    switch (numbers[0], numbers[1]) {
    case (10, _), (127, _): return true
    case (192, 168): return true
    case (172, 16...31): return true
    case (169, 254): return true // link-local
    default: return false
    }
}

/// Split `host:port` without mangling an IPv6 address.
///
/// A naive `:[0-9]+$` strip turns `::1` into `:` and the loopback check then
/// fails — which made a LAN pair to the local machine read as an attempt to
/// reach a public host. IPv6 with a port is always bracketed (`[::1]:7788`), so
/// the port may only be stripped from a bracketed form or from a string with
/// exactly one colon. Mirrors `hostOf` in `packages/contract/src/api.ts`.
private func hostOf(_ hostPort: String) -> String {
    if hostPort.hasPrefix("[") {
        let body = hostPort.dropFirst()
        guard let close = body.firstIndex(of: "]") else { return String(body) }
        return String(body[body.startIndex..<close])
    }
    let colons = hostPort.filter { $0 == ":" }.count
    guard colons == 1 else { return hostPort }
    if let range = hostPort.range(of: ":[0-9]+$", options: .regularExpression) {
        var trimmed = hostPort
        trimmed.removeSubrange(range)
        return trimmed
    }
    return hostPort
}

/// The QR payload, and its parser.
public struct PairingPayload: Sendable, Equatable {
    public enum Transport: String, Sendable, Equatable { case lan, cloud }

    public let code: String
    public let transport: Transport
    /// `host:port` for the LAN transport; nil for cloud.
    public let lanHost: String?

    public init(code: String, transport: Transport, lanHost: String?) {
        self.code = code
        self.transport = transport
        self.lanHost = lanHost
    }

    public static let scheme = "dossier"

    public var uri: String? {
        var components = URLComponents()
        components.scheme = Self.scheme
        components.host = "pair"
        var items = [URLQueryItem(name: "code", value: code),
                     URLQueryItem(name: "transport", value: transport.rawValue)]
        if transport == .lan {
            guard let lanHost, isPrivateLanHost(lanHost) else { return nil }
            items.append(URLQueryItem(name: "host", value: lanHost))
        }
        components.queryItems = items
        return components.string
    }

    /// Returns nil rather than throwing: a scanned QR is untrusted, not a bug.
    public static func parse(_ uri: String) -> PairingPayload? {
        guard let components = URLComponents(string: uri), components.scheme == scheme else {
            return nil
        }
        let items = components.queryItems ?? []
        let code = PairingCode.normalise(items.first { $0.name == "code" }?.value ?? "")
        guard PairingCode.isWellFormed(code) else { return nil }
        guard let transport = Transport(rawValue: items.first { $0.name == "transport" }?.value ?? "") else {
            return nil
        }
        let host = items.first { $0.name == "host" }?.value
        if transport == .lan {
            guard let host, isPrivateLanHost(host) else { return nil }
            return PairingPayload(code: code, transport: .lan, lanHost: host)
        }
        return PairingPayload(code: code, transport: .cloud, lanHost: nil)
    }
}
