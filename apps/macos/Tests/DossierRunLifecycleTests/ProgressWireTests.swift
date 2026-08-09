import XCTest
import AppCore
import DossierKit
@testable import DossierRunLifecycle

/// What actually leaves this Mac, asserted as bytes.
///
/// The route runs `class-validator` with `forbidNonWhitelisted`, so an extra key
/// is a 400 for the whole panel rather than a field quietly ignored. Nothing
/// type-checks a Swift encoder against a TypeScript DTO — the same gap
/// `LiveActivityWireTests` exists to close on the other side of the wire — so
/// the key set is pinned here against `ProgressMemberDto`'s own whitelist.
final class ProgressWireTests: XCTestCase {

    /// `apps/api/src/runs/dto/runs.dto.ts` — `ProgressMemberDto`, field for field.
    private let whitelist: Set<String> = [
        "id", "state", "label", "failure", "clearFailure", "detail", "attempt",
    ]

    private func decoded(_ report: RunProgressReport) throws -> [String: Any] {
        let object = try JSONSerialization.jsonObject(with: report.encodedBody())
        return try XCTUnwrap(object as? [String: Any])
    }

    private func members(_ report: RunProgressReport) throws -> [[String: Any]] {
        try XCTUnwrap(decoded(report)["members"] as? [[String: Any]])
    }

    // MARK: - A8 — the shape the route accepts

    func testTheBodyIsMembersAndNothingElse() throws {
        // The run id is in the path. The DTO does not whitelist one in the body,
        // and sending it would be a 400.
        let report = RunProgressReport(
            runId: "run-1",
            members: [.init(id: "claudeOpus", label: "claude-cli", state: .running)]
        )
        XCTAssertEqual(Set(try decoded(report).keys), ["members"])
    }

    func testEveryEncodedKeyIsOneTheRouteWhitelists() throws {
        let report = RunProgressReport(runId: "run-1", members: [
            .init(id: "a", label: "claude-cli", state: .retrying,
                  failure: .transient, detail: "18 findings", attempt: 2),
            .init(id: "b", label: "codex", state: .done),
        ])

        for member in try members(report) {
            XCTAssertTrue(
                Set(member.keys).isSubset(of: whitelist),
                "forbidNonWhitelisted rejects the whole panel for one stray key: \(member.keys)"
            )
        }
    }

    func testAFailureIsSentAndItsAbsenceIsSentAsClearFailure() throws {
        // The three things a client can say, and the two it must not confuse:
        // `failure` present means it is this; `clearFailure` means it is gone.
        // An explicit null would be a fourth and is not whitelisted.
        let failed = RunProgressReport(
            runId: "r", members: [.init(id: "a", label: "a", state: .retrying, failure: .capacity)]
        )
        let recovered = RunProgressReport(
            runId: "r", members: [.init(id: "a", label: "a", state: .running)]
        )

        let first = try XCTUnwrap(members(failed).first)
        XCTAssertEqual(first["failure"] as? String, "capacity")
        XCTAssertNil(first["clearFailure"])

        let second = try XCTUnwrap(members(recovered).first)
        XCTAssertNil(second["failure"])
        XCTAssertEqual(second["clearFailure"] as? Bool, true)
    }

    func testEveryMemberStateAndFailureClassEncodesAsItsContractSpelling() throws {
        // `@IsIn([...MEMBER_STATES])`: a spelling this side invented would be a
        // 400 on a route that only ever sees one member state at a time.
        for state in MemberState.allCases {
            let report = RunProgressReport(
                runId: "r", members: [.init(id: "a", label: "a", state: state)]
            )
            XCTAssertEqual(try members(report).first?["state"] as? String, state.rawValue)
        }
        for failure in FailureClass.allCases {
            let report = RunProgressReport(
                runId: "r",
                members: [.init(id: "a", label: "a", state: .failed, failure: failure)]
            )
            XCTAssertEqual(try members(report).first?["failure"] as? String, failure.rawValue)
        }
    }

    func testTheCapsAreTheDtosOwn() {
        XCTAssertEqual(RunProgressReport.Member.detailLimit, 200)
        XCTAssertEqual(RunProgressReport.Member.labelLimit, 60)
    }

    // MARK: - The request

    func testTheRequestIsThePostTheRouteDeclares() throws {
        let endpoint = try XCTUnwrap(ProgressEndpoint.resolve("https://app.dossier.fledgeling.app"))
        let request = try CloudProgressTransport.request(
            for: RunProgressReport(
                runId: "run-1", members: [.init(id: "a", label: "a", state: .running)]
            ),
            to: endpoint,
            credential: "secret"
        )

        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(
            request.url?.absoluteString,
            "https://app.dossier.fledgeling.app/v1/runs/run-1/progress"
        )
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer secret")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(request.timeoutInterval, CloudProgressTransport.timeout)
    }

    func testAnEndpointServedUnderAPathKeepsIt() throws {
        // Bring-your-own endpoint is a first-class free path (APPS-00), and a
        // deployment behind `/api` must not have its prefix dropped.
        let endpoint = try XCTUnwrap(ProgressEndpoint.resolve("https://intranet.example/api/"))
        let request = try CloudProgressTransport.request(
            for: RunProgressReport(
                runId: "run-1", members: [.init(id: "a", label: "a", state: .running)]
            ),
            to: endpoint, credential: "s"
        )
        XCTAssertEqual(
            request.url?.absoluteString, "https://intranet.example/api/v1/runs/run-1/progress"
        )
    }

    func testARunIdCannotRewriteTheRoute() throws {
        // `.urlPathAllowed` permits `/`, so encoding an id with it would leave a
        // `../` free to point this POST at a different endpoint entirely.
        let endpoint = try XCTUnwrap(ProgressEndpoint.resolve("https://example.test"))
        let request = try CloudProgressTransport.request(
            for: RunProgressReport(
                runId: "../../v1/devices/me", members: [.init(id: "a", label: "a", state: .running)]
            ),
            to: endpoint, credential: "s"
        )

        let path = try XCTUnwrap(request.url?.absoluteString)
        XCTAssertFalse(path.contains("devices/me"))
        XCTAssertTrue(path.hasPrefix("https://example.test/v1/runs/"))
        XCTAssertTrue(path.hasSuffix("/progress"))
    }

    /// Half of the pin. The phone asserts the same table over its own final URL
    /// in `AppTests/NetworkingTests`, so the two surfaces cannot drift the way
    /// they had until `DOS-ios-url-encoding`: this Mac narrowed the character
    /// set and `apps/ios` kept `.urlPathAllowed` for months with nothing
    /// comparing them.
    ///
    /// Asserted over the URL rather than over `RoutePath.segment`, because a
    /// caller that encoded correctly and then assembled with
    /// `appendingPathComponent` would satisfy the helper and still send
    /// `%252F`.
    func testTheRouteIsBuiltFromTheSharedSegmentRuleForEveryFixture() throws {
        let endpoint = try XCTUnwrap(ProgressEndpoint.resolve("https://example.test"))
        for fixture in RoutePath.encodingFixtures {
            let request = try CloudProgressTransport.request(
                for: RunProgressReport(
                    runId: fixture.raw, members: [.init(id: "a", label: "a", state: .running)]
                ),
                to: endpoint, credential: "s"
            )
            XCTAssertEqual(
                request.url?.absoluteString,
                "https://example.test/v1/runs/\(fixture.encoded)/progress",
                "\(fixture.raw): \(fixture.note)"
            )
            XCTAssertFalse(
                request.url?.absoluteString.contains("%252F") ?? true,
                "\(fixture.raw): doubly escaped — a different wrong route, not a fixed one"
            )
        }
    }

    func testOnlyTheStatusCodesThatChangeBehaviourAreDistinguished() {
        XCTAssertEqual(CloudProgressTransport.outcome(for: 200), .delivered)
        XCTAssertEqual(CloudProgressTransport.outcome(for: 204), .delivered)
        XCTAssertEqual(CloudProgressTransport.outcome(for: 401), .unauthorised)
        XCTAssertEqual(CloudProgressTransport.outcome(for: 403), .unauthorised)
        XCTAssertEqual(CloudProgressTransport.outcome(for: 404), .notFound)
        XCTAssertEqual(CloudProgressTransport.outcome(for: 429), .failed("HTTP 429"))
        XCTAssertEqual(CloudProgressTransport.outcome(for: 500), .failed("HTTP 500"))
    }

    // MARK: - The endpoint

    func testAnEndpointThatIsNotHttpYieldsNoRequestAtAll() {
        // The field is one a person types into. `URL(string:)` alone builds
        // `file:` and `javascript:` URLs quite happily — the defect DOS-app-mcp
        // found in `z.string().url()`, one layer up.
        for bad in [
            "", "   ", "not a url", "file:///etc/passwd", "javascript:alert(1)",
            "ftp://example.test", "/v1/runs", "https://",
        ] {
            XCTAssertNil(ProgressEndpoint.resolve(bad), "\(bad) must not resolve")
        }
    }

    func testAWellFormedEndpointResolvesWithItsWhitespaceTrimmed() {
        XCTAssertEqual(
            ProgressEndpoint.resolve("  https://app.dossier.fledgeling.app  ")?.absoluteString,
            "https://app.dossier.fledgeling.app"
        )
        XCTAssertNotNil(ProgressEndpoint.resolve("http://localhost:3000"))
    }
}
