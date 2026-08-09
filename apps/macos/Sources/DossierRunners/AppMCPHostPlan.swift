import Foundation
import AppCore

/// Hosting `dossier-app-mcp` from the Mac app: what to run, and where an agent
/// finds it.
///
/// `DOS-app-mcp` DC-3 asked for the server to be hosted in-process "so an agent
/// on a machine with the app installed reaches it without a separate install".
/// The Mac cannot literally do that — the server is Node — so what "in process"
/// means here is that **the app owns the process**: it starts one on loopback,
/// stops it when the app quits, and an agent on that machine points at
/// `http://127.0.0.1:<port>/mcp` with nothing to install of its own.
///
/// ### Why this is a value and spawns nothing
///
/// The same reason `RunnerExecution` is. Every decision worth checking — which
/// entry point was chosen, what is on the command line, what is in the
/// environment, whether the credential could leak through `ps` — is assertable
/// here in `swift test` with no subprocess at all. `AppMCPHostSupervisor` in
/// `DossierRunLifecycle` is the only thing that runs one, through the spawn seam
/// that already exists.
///
/// ### Why the server is resolved and never bundled
///
/// Committing built JavaScript into a Swift package as a resource puts a build
/// artifact in git and guarantees it drifts from `packages/app-mcp`. So the
/// entry point is *found*: an explicit path if the user or a development build
/// gives one, otherwise the published package through `npx`. That is the reason
/// publishing came first in this item — the Mac's host is only a real product
/// path once `dossier-app-mcp` exists on the registry.
public enum AppMCPHostSource: Equatable, Sendable {
    /// A built `dist/index.js` on this machine. Development, or a future bundle.
    case entryPoint(URL)
    /// The published package, fetched and cached by `npx`.
    case publishedPackage(version: String)

    /// What the Settings row says it is running. Never a path the user did not
    /// choose and cannot act on.
    public var label: String {
        switch self {
        case .entryPoint(let url): return url.path
        case .publishedPackage(let version): return "dossier-app-mcp@\(version)"
        }
    }
}

/// Everything the host needs that is not on the machine.
public struct AppMCPHostSettings: Equatable, Sendable {
    /// The Dossier deployment this machine's server drives.
    public let cloudURL: String
    /// Where `/v1` is served. Nil means the same origin as `cloudURL`.
    public let apiURL: String?
    /// The paired device credential. **Never rendered and never in argv.**
    public let deviceCredential: String
    /// The bearer token an agent presents. Rendered — that is its whole job.
    public let accessToken: String
    public let port: Int
    /// A path to a built server, when one is known. Nil takes the `npx` route.
    public let entryPoint: URL?
    /// Which published version `npx` is asked for.
    public let packageVersion: String

    public init(
        cloudURL: String,
        apiURL: String? = nil,
        deviceCredential: String,
        accessToken: String,
        port: Int = AppMCPHostPlan.defaultPort,
        entryPoint: URL? = nil,
        packageVersion: String = AppMCPHostPlan.defaultPackageVersion
    ) {
        self.cloudURL = cloudURL
        self.apiURL = apiURL
        self.deviceCredential = deviceCredential
        self.accessToken = accessToken
        self.port = port
        self.entryPoint = entryPoint
        self.packageVersion = packageVersion
    }
}

/// Why a host could not be planned. Every case is a stated sentence, because the
/// Settings row shows it and "could not start" is not something a person can act
/// on (DESIGN.md §7: the reason is the actionable part).
public enum AppMCPHostRefusal: Error, Equatable, Sendable {
    case nodeMissing
    case npxMissing
    case entryPointMissing(URL)
    case portOutOfRange(Int)
    case credentialMissing
    case credentialRejected
    case tokenMissing

    public var message: String {
        switch self {
        case .nodeMissing:
            return "Node is not on this machine's PATH. The Dossier app MCP server is a Node program; install Node 20 or later and this can start."
        case .npxMissing:
            return "npx is not on this machine's PATH. It ships with Node, so installing Node 20 or later gets both."
        case .entryPointMissing(let url):
            return "No server at \(url.path). Point this at a built dist/index.js, or clear it to use the published package."
        case .portOutOfRange(let port):
            return "Port \(port) is outside the range this can use (1024-65535). Ports below 1024 need privileges this app does not have and should not want."
        case .credentialMissing:
            return "This Mac has no device credential yet. Pair it first; the server speaks to the deployment as this device."
        // Distinct from `credentialMissing` on purpose: "there isn't one" and
        // "the fleet turned this one down" are different facts, and only one of
        // them is fixed by pairing a Mac that thinks it is already paired.
        case .credentialRejected:
            return "The fleet rejected this Mac's credential. Pair it again; the server cannot speak to the deployment until it is accepted."
        case .tokenMissing:
            return "No access token. An agent has to present one, and a server with no token would let anything on this machine spend money."
        }
    }
}

/// What to run, and what to tell the user.
public struct AppMCPHostPlan: Equatable, Sendable {
    public static let defaultPort = 8788
    /// The version `npx` is asked for when no entry point is known.
    public static let defaultPackageVersion = "0.1.0"
    /// Loopback, by IP literal rather than by name.
    ///
    /// `localhost` resolves to `::1` first on macOS, and a listener bound to the
    /// v6 loopback is not reachable at `127.0.0.1` — the same resolution
    /// difference `packages/app-mcp` already hit when it printed an address that
    /// refused the connection. Binding the literal and advertising the literal
    /// means the address in the snippet is the address that is listening.
    public static let loopbackHost = "127.0.0.1"

    public let source: AppMCPHostSource
    public let invocation: RunnerInvocation
    /// What an agent's MCP client connects to.
    public let endpoint: String

    // MARK: - Planning

    public static func plan(
        settings: AppMCPHostSettings,
        locator: BinaryLocating,
        exists: PathExistenceChecking,
        ambient: [String: String] = ProcessInfo.processInfo.environment
    ) -> Result<AppMCPHostPlan, AppMCPHostRefusal> {
        guard (1024...65535).contains(settings.port) else {
            return .failure(.portOutOfRange(settings.port))
        }
        guard !settings.deviceCredential.isEmpty else { return .failure(.credentialMissing) }
        guard !settings.accessToken.isEmpty else { return .failure(.tokenMissing) }

        let source: AppMCPHostSource
        let executable: URL
        var arguments: [String]

        if let entry = settings.entryPoint {
            guard exists.exists(entry) else { return .failure(.entryPointMissing(entry)) }
            guard let node = locator.locate("node") else { return .failure(.nodeMissing) }
            source = .entryPoint(entry)
            executable = node
            arguments = [entry.path]
        } else {
            guard let npx = locator.locate("npx") else { return .failure(.npxMissing) }
            source = .publishedPackage(version: settings.packageVersion)
            executable = npx
            // `--yes` so a first run does not stop at an interactive prompt no
            // one is watching, and a pinned version so an app update is what
            // changes which server runs — never a background fetch.
            arguments = ["--yes", "dossier-app-mcp@\(settings.packageVersion)"]
        }

        arguments += [
            "--transport", "http",
            "--port", String(settings.port),
            // Loopback explicitly. Without this the transport binds every
            // interface, which would put a tool that spends money on whatever
            // network this laptop is joined to — a coffee shop included.
            "--host", loopbackHost,
        ]

        return .success(
            AppMCPHostPlan(
                source: source,
                invocation: RunnerInvocation(
                    executableURL: executable,
                    arguments: arguments,
                    environment: environment(for: settings, ambient: ambient)
                ),
                endpoint: "http://\(loopbackHost):\(settings.port)/mcp"
            )
        )
    }

    /// The child's complete environment, composed by allowlist.
    ///
    /// **The credential and the token go here and only here.** argv on macOS is
    /// readable by any process the user owns through `ps`, so a credential on a
    /// command line is a credential handed to everything else running as that
    /// user. The environment of another process is not (`ps -E` needs root or
    /// the same effective uid *and* is not what a casual `ps aux` shows).
    ///
    /// `RunnerEnvironment.allowedKeys` is the base rather than a second list, so
    /// this cannot drift from what the app already decided a child may inherit —
    /// and provider API keys are excluded from it, which matters here too: this
    /// server has no business holding one.
    static func environment(
        for settings: AppMCPHostSettings,
        ambient: [String: String]
    ) -> [String: String] {
        var environment = ambient.filter { RunnerEnvironment.allowedKeys.contains($0.key) }
        environment["DOSSIER_CLOUD_URL"] = settings.cloudURL
        if let api = settings.apiURL, !api.isEmpty {
            environment["DOSSIER_API_URL"] = api
        }
        environment["DOSSIER_DEVICE_CREDENTIAL"] = settings.deviceCredential
        environment["DOSSIER_APP_MCP_HTTP_TOKENS"] = settings.accessToken
        environment["DOSSIER_APP_MCP_HTTP_PORT"] = String(settings.port)
        environment["DOSSIER_APP_MCP_HTTP_HOST"] = loopbackHost
        return environment
    }

    // MARK: - What the user copies

    /// The MCP client entry for this machine's server.
    ///
    /// Carries the access token, which is the point of it, and **never the
    /// device credential** — that is the deployment secret and an agent has no
    /// use for one. Built by `JSONSerialization` rather than by interpolation so
    /// a token containing a quote cannot produce a snippet that is not JSON.
    ///
    /// `.withoutEscapingSlashes` because Foundation escapes every `/` by
    /// default: `http:\/\/127.0.0.1:8788\/mcp` is valid JSON and every parser
    /// takes it, and it also looks broken to the person pasting it into a config
    /// file, which is the only audience this string has.
    public func clientConfigJSON(token: String, serverName: String = "dossier-app") -> String {
        Self.clientConfigJSON(endpoint: endpoint, token: token, serverName: serverName)
    }

    /// The same snippet, for a caller that has the endpoint the server published
    /// rather than the plan that produced it — `ShellStore` copies it from
    /// `AppMCPHostController.Presentation.listening`, which is the only state
    /// where an endpoint is worth handing anybody.
    ///
    /// Static rather than duplicated: a second builder is a second chance to
    /// forget the `Authorization` header, which is what the interpolated snippet
    /// this replaces actually did.
    public static func clientConfigJSON(
        endpoint: String,
        token: String,
        serverName: String = "dossier-app"
    ) -> String {
        let entry: [String: Any] = [
            "type": "http",
            "url": endpoint,
            "headers": ["Authorization": "Bearer \(token)"],
        ]
        let document: [String: Any] = ["mcpServers": [serverName: entry]]
        guard
            let data = try? JSONSerialization.data(
                withJSONObject: document,
                options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            ),
            let text = String(data: data, encoding: .utf8)
        else {
            return "{}"
        }
        return text
    }
}
