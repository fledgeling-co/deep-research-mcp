import XCTest
@testable import DossierRunners

/// Fakes for the two things planning touches on a machine.
private struct StubLocator: BinaryLocating {
    var found: [String: URL] = [:]
    func locate(_ executableName: String) -> URL? { found[executableName] }
}

private struct StubExistence: PathExistenceChecking {
    var present: Set<String> = []
    func exists(_ url: URL) -> Bool { present.contains(url.path) }
}

private let node = URL(fileURLWithPath: "/opt/homebrew/bin/node")
private let npx = URL(fileURLWithPath: "/opt/homebrew/bin/npx")
private let entry = URL(fileURLWithPath: "/Users/x/dossier/packages/app-mcp/dist/index.js")

private let CREDENTIAL = "cred_ba9d0e1f2a3b4c5d6e7f8091a2b3c4d5"
private let TOKEN = "tok_1f2e3d4c5b6a79887766554433221100"

private func settings(
    entryPoint: URL? = nil,
    port: Int = AppMCPHostPlan.defaultPort,
    credential: String = CREDENTIAL,
    token: String = TOKEN
) -> AppMCPHostSettings {
    AppMCPHostSettings(
        cloudURL: "https://app.dossier.example",
        apiURL: "https://api.dossier.example",
        deviceCredential: credential,
        accessToken: token,
        port: port,
        entryPoint: entryPoint
    )
}

private let ambient: [String: String] = [
    "PATH": "/usr/bin:/bin",
    "HOME": "/Users/x",
    "TMPDIR": "/tmp",
    // The two this app's environment genuinely holds and a child must never see.
    "ANTHROPIC_API_KEY": "sk-ant-should-not-travel",
    "GEMINI_API_KEY": "AIza-should-not-travel",
]

final class AppMCPHostPlanTests: XCTestCase {
    private func plan(
        _ input: AppMCPHostSettings,
        locator: StubLocator = StubLocator(found: ["node": node, "npx": npx]),
        exists: StubExistence = StubExistence(present: [entry.path])
    ) -> Result<AppMCPHostPlan, AppMCPHostRefusal> {
        AppMCPHostPlan.plan(settings: input, locator: locator, exists: exists, ambient: ambient)
    }

    // MARK: - What gets run

    func testUsesTheBuiltEntryPointWhenOneIsGiven() throws {
        let planned = try plan(settings(entryPoint: entry)).get()
        XCTAssertEqual(planned.source, .entryPoint(entry))
        XCTAssertEqual(planned.invocation.executableURL, node)
        XCTAssertEqual(planned.invocation.arguments.first, entry.path)
    }

    func testFallsBackToThePublishedPackageThroughNpx() throws {
        let planned = try plan(settings()).get()
        XCTAssertEqual(planned.source, .publishedPackage(version: AppMCPHostPlan.defaultPackageVersion))
        XCTAssertEqual(planned.invocation.executableURL, npx)
        // A pinned version, so an app update is what changes which server runs —
        // never a background fetch — and `--yes` so a first run does not stop at
        // a prompt nobody is watching.
        XCTAssertEqual(
            Array(planned.invocation.arguments.prefix(2)),
            ["--yes", "dossier-app-mcp@\(AppMCPHostPlan.defaultPackageVersion)"]
        )
    }

    func testAlwaysBindsLoopbackAndTheChosenPort() throws {
        let planned = try plan(settings(port: 9123)).get()
        let arguments = planned.invocation.arguments
        XCTAssertEqual(arguments.last(where: { $0 == "127.0.0.1" }), "127.0.0.1")
        XCTAssertTrue(arguments.contains("--host"))
        XCTAssertEqual(arguments[arguments.firstIndex(of: "--port")! + 1], "9123")
        XCTAssertEqual(arguments[arguments.firstIndex(of: "--host")! + 1], "127.0.0.1")
        XCTAssertEqual(planned.endpoint, "http://127.0.0.1:9123/mcp")
    }

    // MARK: - The credential

    func testTheCredentialAndTokenAreInTheEnvironmentAndNeverInArgv() throws {
        // argv on macOS is readable by any process the user owns, through `ps`.
        // A credential on a command line is a credential handed to everything
        // else running as that user.
        for planned in [try plan(settings()).get(), try plan(settings(entryPoint: entry)).get()] {
            let argv = planned.invocation.arguments.joined(separator: " ")
            XCTAssertFalse(argv.contains(CREDENTIAL))
            XCTAssertFalse(argv.contains(TOKEN))
            XCTAssertEqual(planned.invocation.environment["DOSSIER_DEVICE_CREDENTIAL"], CREDENTIAL)
            XCTAssertEqual(planned.invocation.environment["DOSSIER_APP_MCP_HTTP_TOKENS"], TOKEN)
        }
    }

    func testTheChildInheritsNoProviderKey() throws {
        // The base is `RunnerEnvironment.allowedKeys`, so this cannot drift from
        // what the app already decided a child may inherit. This server has no
        // business holding a provider key: it drives the deployment, and the
        // deployment holds the keys.
        let planned = try plan(settings()).get()
        XCTAssertNil(planned.invocation.environment["ANTHROPIC_API_KEY"])
        XCTAssertNil(planned.invocation.environment["GEMINI_API_KEY"])
        XCTAssertEqual(planned.invocation.environment["PATH"], "/usr/bin:/bin")
        XCTAssertEqual(planned.invocation.environment["HOME"], "/Users/x")
    }

    func testPassesBothOriginsThrough() throws {
        let planned = try plan(settings()).get()
        XCTAssertEqual(planned.invocation.environment["DOSSIER_CLOUD_URL"], "https://app.dossier.example")
        XCTAssertEqual(planned.invocation.environment["DOSSIER_API_URL"], "https://api.dossier.example")
    }

    func testOmitsTheApiOriginWhenItIsTheSameAsTheApp() throws {
        let one = AppMCPHostSettings(
            cloudURL: "https://dossier.example",
            apiURL: nil,
            deviceCredential: CREDENTIAL,
            accessToken: TOKEN
        )
        let planned = try plan(one).get()
        // Absent, not empty. `packages/app-mcp` defaults the api origin to the
        // cloud one, and an empty variable is present-but-empty — the exact
        // shape CP §6.8 records as slipping past a `??`.
        XCTAssertNil(planned.invocation.environment["DOSSIER_API_URL"])
    }

    // MARK: - Refusals, each with a sentence

    func testRefusesWithAStatedReasonRatherThanFailingQuietly() {
        let cases: [(AppMCPHostSettings, StubLocator, StubExistence, AppMCPHostRefusal)] = [
            (settings(port: 80), StubLocator(found: ["npx": npx]), StubExistence(), .portOutOfRange(80)),
            (settings(port: 70000), StubLocator(found: ["npx": npx]), StubExistence(), .portOutOfRange(70000)),
            (settings(credential: ""), StubLocator(found: ["npx": npx]), StubExistence(), .credentialMissing),
            (settings(token: ""), StubLocator(found: ["npx": npx]), StubExistence(), .tokenMissing),
            (settings(), StubLocator(found: [:]), StubExistence(), .npxMissing),
            (settings(entryPoint: entry), StubLocator(found: [:]), StubExistence(present: [entry.path]), .nodeMissing),
            (settings(entryPoint: entry), StubLocator(found: ["node": node]), StubExistence(), .entryPointMissing(entry)),
        ]

        for (input, locator, exists, expected) in cases {
            switch plan(input, locator: locator, exists: exists) {
            case .success:
                XCTFail("expected \(expected)")
            case .failure(let refusal):
                XCTAssertEqual(refusal, expected)
                // DESIGN.md §7: the reason is the actionable part, so every one
                // of these is a sentence a person can do something about.
                XCTAssertFalse(refusal.message.isEmpty)
                XCTAssertTrue(refusal.message.count > 40, "too terse to act on: \(refusal.message)")
            }
        }
    }

    // MARK: - What the user copies

    func testTheConfigSnippetCarriesTheTokenAndNeverTheCredential() throws {
        let planned = try plan(settings()).get()
        let snippet = planned.clientConfigJSON(token: TOKEN)

        XCTAssertTrue(snippet.contains("http://127.0.0.1:8788/mcp"))
        XCTAssertTrue(snippet.contains("Bearer \(TOKEN)"))
        // AC9. The device credential is the deployment secret and an agent has
        // no use for one.
        XCTAssertFalse(snippet.contains(CREDENTIAL))
    }

    func testTheConfigSnippetIsRealJSONEvenWithAHostileToken() throws {
        let planned = try plan(settings(token: "tok\"with\\quotes")).get()
        let snippet = planned.clientConfigJSON(token: "tok\"with\\quotes")
        let parsed = try JSONSerialization.jsonObject(with: Data(snippet.utf8)) as? [String: Any]
        let servers = try XCTUnwrap(parsed?["mcpServers"] as? [String: Any])
        let entry = try XCTUnwrap(servers["dossier-app"] as? [String: Any])
        let headers = try XCTUnwrap(entry["headers"] as? [String: String])
        XCTAssertEqual(headers["Authorization"], "Bearer tok\"with\\quotes")
    }

    /// `ShellStore` copies the snippet from the endpoint the server published,
    /// not from a plan it kept. The two builders must produce the same thing —
    /// the interpolated snippet this replaced had no `Authorization` header at
    /// all, so pasting it produced a client the server refuses.
    func testTheStaticBuilderMatchesThePlansAndStillCarriesTheHeader() throws {
        let planned = try plan(settings()).get()

        let fromPlan = planned.clientConfigJSON(token: TOKEN)
        let fromEndpoint = AppMCPHostPlan.clientConfigJSON(
            endpoint: planned.endpoint, token: TOKEN
        )

        XCTAssertEqual(fromEndpoint, fromPlan)
        XCTAssertTrue(fromEndpoint.contains("Bearer \(TOKEN)"))
        XCTAssertFalse(fromEndpoint.contains(CREDENTIAL))
    }

    func testTheSourceLabelSaysWhatIsActuallyRunning() throws {        XCTAssertEqual(
            try plan(settings(entryPoint: entry)).get().source.label,
            entry.path
        )
        XCTAssertEqual(
            try plan(settings()).get().source.label,
            "dossier-app-mcp@\(AppMCPHostPlan.defaultPackageVersion)"
        )
    }
}
