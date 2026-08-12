import XCTest
@testable import DossierRunLifecycle

/// The wire half: how the two requests are built, and how each answer is read.
final class PairingTransportTests: XCTestCase {

    private let endpoint = URL(string: "https://app.dossier.fledgeling.app")!

    // MARK: - Request building

    func testIssuePostsToThePairingCodesRoute() throws {
        let request = try XCTUnwrap(
            CloudPairingTransport.request(path: "codes", endpoint: endpoint, body: ["a": "b"])
        )
        XCTAssertEqual(request.url?.absoluteString, "https://app.dossier.fledgeling.app/v1/pairing/codes")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
    }

    func testNeitherRequestCarriesAnAuthorizationHeader() throws {
        for path in ["codes", "redeem"] {
            let request = try XCTUnwrap(
                CloudPairingTransport.request(path: path, endpoint: endpoint, body: ["a": "b"])
            )
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"),
                         "both routes are called by a device that has no credential yet — that is the whole feature")
        }
    }

    func testASelfHostedPathPrefixSurvives() throws {
        let hosted = URL(string: "https://dossier.example.com/api")!
        let request = try XCTUnwrap(
            CloudPairingTransport.request(path: "redeem", endpoint: hosted, body: ["a": "b"])
        )
        XCTAssertEqual(request.url?.absoluteString, "https://dossier.example.com/api/v1/pairing/redeem",
                       "resolving relative-to would drop /api and post at the wrong host path")
    }

    func testATrailingSlashDoesNotDoubleUp() throws {
        let trailing = URL(string: "https://dossier.example.com/api/")!
        let request = try XCTUnwrap(
            CloudPairingTransport.request(path: "codes", endpoint: trailing, body: ["a": "b"])
        )
        XCTAssertEqual(request.url?.absoluteString, "https://dossier.example.com/api/v1/pairing/codes")
    }

    func testAQueryAndFragmentOnTheEndpointAreDropped() throws {
        let noisy = URL(string: "https://dossier.example.com/api?debug=1#top")!
        let request = try XCTUnwrap(
            CloudPairingTransport.request(path: "codes", endpoint: noisy, body: ["a": "b"])
        )
        XCTAssertEqual(request.url?.absoluteString, "https://dossier.example.com/api/v1/pairing/codes")
    }

    func testTheRedeemBodyCarriesWhatTheContractAsksForAndNothingElse() throws {
        let body = RedeemRequest(name: "Studio Mac", code: "K7M4QP92X", installationId: "install-1234")
        let request = try XCTUnwrap(
            CloudPairingTransport.request(path: "redeem", endpoint: endpoint, body: body)
        )
        let json = try JSONSerialization.jsonObject(
            with: try XCTUnwrap(request.httpBody)
        ) as? [String: Any]
        XCTAssertEqual(Set(try XCTUnwrap(json).keys), ["kind", "name", "code", "installationId"],
                       "an undeclared field is a 400 — `forbidNonWhitelisted` is the strict() equivalent at that boundary")
        XCTAssertEqual(json?["kind"] as? String, "mac")
    }

    // MARK: - Reading the answer

    func testAPairedAnswerYieldsTheCredential() {
        let body = #"{"ok":true,"fleetId":"flt_1","device":{},"credential":"cred_1"}"#
        XCTAssertEqual(
            CloudPairingTransport.decodeRedeem(Data(body.utf8)),
            .paired(fleetId: "flt_1", credential: "cred_1")
        )
    }

    func testEveryRefusalReasonTheContractDeclaresIsRead() {
        let cases: [(String, RedeemRefusal)] = [
            ("malformed", .malformed),
            ("locked-out", .lockedOut),
            ("unknown", .unknown),
            ("expired", .expired),
            ("spent", .spent),
        ]
        for (wire, expected) in cases {
            let body = #"{"ok":false,"reason":"\#(wire)","message":"nope"}"#
            XCTAssertEqual(
                CloudPairingTransport.decodeRedeem(Data(body.utf8)),
                .refused(expected, message: "nope"),
                "\(wire) must survive the wire — the reason IS the acceptance criterion"
            )
        }
    }

    func testARefusalCannotArriveCarryingACredential() {
        // `credential` is not readable off a refusal by construction: the refusal case
        // has no field for one, so even a server that sent one could not put it into
        // an outcome this Mac stores.
        let body = #"{"ok":false,"reason":"expired","message":"gone","credential":"leaked"}"#
        guard case let .refused(reason, message) = CloudPairingTransport.decodeRedeem(Data(body.utf8)) else {
            return XCTFail("expected a refusal")
        }
        XCTAssertEqual(reason, .expired)
        XCTAssertEqual(message, "gone")
    }

    func testAYesWithNoCredentialIsAFailureRatherThanASilentPairing() {
        let body = #"{"ok":true,"fleetId":"flt_1"}"#
        guard case .failed = CloudPairingTransport.decodeRedeem(Data(body.utf8)) else {
            return XCTFail("a success with nothing to authenticate with is not a pairing")
        }
    }

    func testGarbageIsAFailureRatherThanACrash() {
        guard case .failed = CloudPairingTransport.decodeRedeem(Data("<html>502</html>".utf8)) else {
            return XCTFail("a proxy's error page must not become an outcome")
        }
    }

    func testAnUnreadableReasonIsAFailureRatherThanADefault() {
        let body = #"{"ok":false,"reason":"teapot","message":"?"}"#
        guard case .failed = CloudPairingTransport.decodeRedeem(Data(body.utf8)) else {
            return XCTFail("a reason this build does not know must not be flattened into one it does")
        }
    }

    // MARK: - Reading the response envelope

    func testATransportErrorDoesNotSurfaceItsOwnText() {
        let result = CloudPairingTransport.readBody(
            nil, nil, URLError(.cannotFindHost)
        )
        guard case let .failure(message) = result else { return XCTFail("expected a failure") }
        XCTAssertFalse(message.contains("http"),
                       "URLError stringifies with a host and a path in it, and this sentence is rendered")
    }

    func testALockoutBodyIsStillReadDespiteIts429() {
        let http = HTTPURLResponse(url: endpoint, statusCode: 429, httpVersion: nil, headerFields: nil)!
        let result = CloudPairingTransport.readBody(Data(#"{"ok":false}"#.utf8), http, nil)
        guard case .success = result else {
            return XCTFail("redeem sets its own status for the lockout while still sending a readable reason")
        }
    }

    func testAServerErrorWithNoBodyIsAFailure() {
        let http = HTTPURLResponse(url: endpoint, statusCode: 500, httpVersion: nil, headerFields: nil)!
        guard case .failure = CloudPairingTransport.readBody(nil, http, nil) else {
            return XCTFail("expected a failure")
        }
    }

    // MARK: - The fake

    func testTheStallingFakeNeverCallsBack() {
        let transport = RecordingPairingTransport()
        transport.stalls = true
        var called = false
        transport.issue(to: endpoint) { _ in called = true }
        XCTAssertFalse(called)
        XCTAssertEqual(transport.issueCount, 1, "it still records the attempt — that is what the latch is tested against")
    }
}
