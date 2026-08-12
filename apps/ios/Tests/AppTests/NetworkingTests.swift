import XCTest
import DossierKit
@testable import Dossier

/// A transport that answers from a script and records what it was asked.
final class RecordingTransport: Transport, @unchecked Sendable {
    private(set) var requests: [URLRequest] = []
    var status = 200
    var body = Data("{}".utf8)
    var thrown: (any Error)?

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        if let thrown { throw thrown }
        let response = HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil
        )!
        return (body, response)
    }
}

/// The client, driven without a network.
///
/// Authorisation on every route is "does this row belong to the caller's fleet",
/// and the fleet id comes from the credential — so a request built without the
/// header is not an unauthorised request, it is a request against somebody
/// else's idea of who is asking. These tests are what make "applied at exactly
/// one site" a fact rather than an intention.
final class NetworkingTests: XCTestCase {

    private let base = URL(string: "https://api.example.test")!

    private func api(credential: String? = "cred-abc",
                     transport: RecordingTransport) -> DossierAPI {
        DossierAPI(baseURL: base, transport: transport,
                   credentials: InMemoryCredentialStore(seed: credential))
    }

    func testEveryAuthenticatedRouteCarriesTheBearerCredential() async throws {
        let transport = RecordingTransport()
        let client = api(transport: transport)

        transport.body = Data(#"{"fleetId":"f","devices":[],"cloud":{"available":true,"unavailableReason":null,"costBand":{"lowUsd":1,"highUsd":3}},"now":0}"#.utf8)
        _ = try await client.fleet()

        transport.body = Data(#"{"runs":[],"now":0}"#.utf8)
        _ = try await client.runs()

        transport.body = Data(#"{"rows":[],"now":0}"#.utf8)
        _ = try await client.budgets()

        XCTAssertEqual(transport.requests.count, 3)
        for request in transport.requests {
            XCTAssertEqual(
                request.value(forHTTPHeaderField: "Authorization"), "Bearer cred-abc",
                "\(request.url?.path ?? "?") went out unauthenticated"
            )
        }
    }

    /// Redemption is the one call made without a credential — it is what creates
    /// one — and it must not carry a stale header from a previous pairing.
    func testRedeemingIsTheOnlyUnauthenticatedCall() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"ok":false,"reason":"unknown","message":"no"}"#.utf8)
        _ = try await api(transport: transport).redeem(code: "K7M4QP92X", name: "Phone", kind: .ios)
        XCTAssertNil(transport.requests.first?.value(forHTTPHeaderField: "Authorization"))
    }

    func testAnUnpairedPhoneDoesNotSpendARoundTripToLearnItIsUnpaired() async {
        let transport = RecordingTransport()
        let client = api(credential: nil, transport: transport)
        do {
            _ = try await client.fleet()
            XCTFail("an unpaired client made a request")
        } catch let error as APIError {
            XCTAssertEqual(error, .notPaired)
        } catch {
            XCTFail("\(error)")
        }
        XCTAssertTrue(transport.requests.isEmpty)
        XCTAssertFalse(client.isPaired)
    }

    func testARejectedCredentialIsDistinctFromNeverHavingOne() async {
        let transport = RecordingTransport()
        transport.status = 401
        await assertThrows(.credentialRejected) { _ = try await self.api(transport: transport).fleet() }

        transport.status = 403
        await assertThrows(.credentialRejected) { _ = try await self.api(transport: transport).fleet() }
    }

    /// The status is read BEFORE the body. A failing serverless endpoint answers
    /// with an HTML error page, and parsing first throws a decode error that has
    /// already discarded the real status.
    func testANonSuccessStatusIsNeverParsedAsSuccess() async {
        let transport = RecordingTransport()
        transport.status = 500
        transport.body = Data("<html><body>Internal Server Error</body></html>".utf8)
        await assertThrows(.http(500)) { _ = try await self.api(transport: transport).runs() }
    }

    func testAMalformedBodyIsADecodeErrorRatherThanACrash() async {
        let transport = RecordingTransport()
        transport.body = Data(#"{"runs":"not an array"}"#.utf8)
        do {
            _ = try await api(transport: transport).runs()
            XCTFail("a malformed body decoded")
        } catch let error as APIError {
            guard case .malformed = error else { return XCTFail("\(error)") }
        } catch {
            XCTFail("\(error)")
        }
    }

    /// Offline is a state the app draws, not an error it reports — the mock's
    /// own frame says "paused, not failed".
    func testTheOfflineFamilyOfURLErrorsBecomesOffline() {
        let offline: [URLError.Code] = [
            .notConnectedToInternet, .networkConnectionLost, .cannotFindHost,
            .cannotConnectToHost, .dnsLookupFailed, .timedOut, .dataNotAllowed,
        ]
        for code in offline {
            XCTAssertEqual(DossierAPI.classify(URLError(code)), .offline, "\(code)")
        }
        // The negative control: not everything is offline, or the state would
        // mean nothing.
        XCTAssertNotEqual(DossierAPI.classify(URLError(.badServerResponse)), .offline)
    }

    /// A hung upstream must not become a screen that spins for ever.
    func testEveryRequestCarriesATimeout() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"runs":[],"now":0}"#.utf8)
        _ = try await api(transport: transport).runs()
        XCTAssertEqual(transport.requests.first?.timeoutInterval, DossierAPI.timeout)
        XCTAssertLessThanOrEqual(DossierAPI.timeout, 30)
    }

    /// A refusal is a 200 carrying `ok: false`, because the mocks draw refusals
    /// as first-class screens with a reason and a way out.
    func testARefusedRunIsASuccessfulResponseWithAReason() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"ok":false,"reason":"budget","message":"The OpenAI budget is spent."}"#.utf8)
        let result = try await api(transport: transport)
            .startRun(question: "q", targetId: "cloud", tier: .fast, skipInterview: false)
        guard case let .refused(_, message) = result else {
            return XCTFail("a refusal decoded as a start")
        }
        XCTAssertEqual(message, "The OpenAI budget is spent.")
    }

    /// And the refusal keeps its identity all the way to the screen.
    ///
    /// Folding it into `.malformed` would have told a person their app cannot
    /// read the server when what happened is that a budget said no — a decode
    /// failure and a refusal need different words and different next steps.
    func testARefusalReachesTheScreenAsARefusalRatherThanADecodeFailure() async {
        let transport = RecordingTransport()
        transport.body = Data(#"{"ok":false,"reason":"budget","message":"The OpenAI budget is spent."}"#.utf8)
        let store = await AppStore(api: api(transport: transport))
        let result = await store.startRun(question: "q", targetId: "cloud",
                                          tier: .fast, skipInterview: false)
        guard case let .failure(error) = result else { return XCTFail("a refusal started a run") }
        XCTAssertEqual(error, .refused("The OpenAI budget is spent."))
        XCTAssertEqual(error.message, "The OpenAI budget is spent.")
    }

    /// The wire carries `synced`, and the phone must be able to read a budgets
    /// response containing one. It could not until `DOS-ios-shell`: a missing
    /// case in a `Decodable` enum fails the whole response, so one synced key
    /// emptied the entire spend screen.
    func testABudgetsResponseWithASyncedKeyDecodes() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"""
        {"rows":[{"provider":"gemini","providerLabel":"Gemini","consoleUrl":"https://x",
        "optionalNote":null,"keyState":"synced","maskedKey":"AI••••3f9a",
        "budget":{"limitCents":6000,"period":"calendar-month","warnThreshold":0.8},
        "settledCents":4120,"committedCents":0,"periodStart":0,"periodEnd":0,
        "periodLabel":"Aug","periodResetLabel":"resets 1 Sep","notice":{"periodStart":0,
        "warnedAt":null,"breachedAt":null}}],"now":0}
        """#.utf8)
        let rows = try await api(transport: transport).budgets().rows
        XCTAssertEqual(rows.first?.keyState, .synced)
        XCTAssertEqual(rows.first?.pair, "$41.20 / $60")
        XCTAssertEqual(rows.first?.position.meter, .inkFill)
    }

    /// The same hazard as the test above, on the field next to it.
    ///
    /// `WireBudget.period` is declared `String` rather than `DossierKit`'s
    /// `BudgetPeriod`, and that is load-bearing rather than lazy: `BudgetPeriod`
    /// is a `String`-raw `Codable` enum, so a period this build does not know
    /// would throw and fail the WHOLE `GET /v1/budgets` response — every other
    /// provider's budget with it — which is precisely what a missing
    /// `KeyStorageState` case did in `DOS-ios-shell`.
    ///
    /// The contract carries three periods today and may carry a fourth before
    /// this build is replaced; a phone on the App Store cannot be updated in
    /// step with the server. So this pins the leniency
    /// (`spec-DOS-budget-period-picker` §6): an unseen period must leave the row
    /// fully renderable, because the labels it draws — `periodLabel` and
    /// `periodResetLabel` — arrive on the wire already computed.
    func testABudgetsResponseWithAnUnknownPeriodStillDecodes() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"""
        {"rows":[{"provider":"gemini","providerLabel":"Gemini","consoleUrl":"https://x",
        "optionalNote":null,"keyState":"held-locally","maskedKey":"AI••••3f9a",
        "budget":{"limitCents":6000,"period":"lunar-fortnight","warnThreshold":0.8},
        "settledCents":4120,"committedCents":0,"periodStart":0,"periodEnd":0,
        "periodLabel":"Aug","periodResetLabel":"resets 11 Sep","notice":{"periodStart":0,
        "warnedAt":null,"breachedAt":null}}],"now":0}
        """#.utf8)

        let rows = try await api(transport: transport).budgets().rows
        XCTAssertEqual(rows.first?.budget?.period, "lunar-fortnight", "it decodes verbatim")
        // The row is not merely decodable — it is fully drawable, off wire text.
        XCTAssertEqual(rows.first?.pair, "$41.20 / $60")
        XCTAssertEqual(rows.first?.position.meter, .inkFill)
        XCTAssertEqual(rows.first?.periodResetLabel, "resets 11 Sep")
    }

    // MARK: - How an identifier becomes a URL

    /// The other half of the pin. `DossierRunLifecycleTests/ProgressWireTests`
    /// asserts the same table over the **Mac's** final URL, so the two surfaces
    /// cannot drift the way they had: the Mac narrowed its character set in
    /// `DOS-macos-progress` and this file kept `.urlPathAllowed`, with nothing
    /// comparing them.
    ///
    /// Asserted over the URL rather than over `RoutePath.segment`, because that
    /// is where this platform's second defect lived: encoding correctly and then
    /// assembling with `URL.appendingPathComponent` re-encodes the `%` and sends
    /// `a%252Fb`. A test of the helper alone would have passed over it.
    func testEveryFixtureReachesTheRouteItNames() async throws {
        for fixture in RoutePath.encodingFixtures {
            let transport = RecordingTransport()
            _ = try? await api(transport: transport).run(id: fixture.raw)
            XCTAssertEqual(
                transport.requests.first?.url?.absoluteString,
                "https://api.example.test/v1/runs/\(fixture.encoded)",
                "\(fixture.raw): \(fixture.note)"
            )

            let stopping = RecordingTransport()
            _ = try? await api(transport: stopping).stopRun(id: fixture.raw)
            XCTAssertEqual(
                stopping.requests.first?.url?.absoluteString,
                "https://api.example.test/v1/runs/\(fixture.encoded)/stop",
                "\(fixture.raw): the suffix has to survive the segment"
            )
        }
    }

    /// The defect the brief names: `.urlPathAllowed` permits `/`, so an id
    /// carrying one was not escaped and the request went to a route nobody
    /// asked for.
    func testAnIdentifierCannotBecomeAPathSeparator() async throws {
        let transport = RecordingTransport()
        _ = try? await api(transport: transport).run(id: "../../v1/devices/me")

        let url = try XCTUnwrap(transport.requests.first?.url?.absoluteString)
        XCTAssertFalse(url.contains("devices/me"), "the id rewrote the route")
        XCTAssertTrue(url.hasPrefix("https://api.example.test/v1/runs/"))
        // Every separator inside the id is now an escape, so the route has
        // exactly the three segments it is declared with.
        XCTAssertEqual(url, "https://api.example.test/v1/runs/..%2F..%2Fv1%2Fdevices%2Fme")
    }

    /// Escaped once, not twice — the assertion a one-line character-set swap
    /// fails. `%252F` is the literal five characters `%2F`, which is a different
    /// wrong route rather than a right one.
    func testAnEscapedIdentifierIsNotEscapedASecondTimeByTheAssembly() async throws {
        for id in ["a/b", "run 1", "a?b"] {
            let transport = RecordingTransport()
            _ = try? await api(transport: transport).run(id: id)
            let url = try XCTUnwrap(transport.requests.first?.url?.absoluteString)
            XCTAssertFalse(url.contains("%25"), "\(id) was escaped twice: \(url)")
        }
    }

    /// Bring-your-own endpoint is a first-class free path (`APPS-00`), so a
    /// deployment served under `/api` keeps its prefix — with or without the
    /// trailing slash a person types.
    func testAnEndpointServedUnderAPathKeepsItsPrefix() async throws {
        for base in ["https://intranet.example/api", "https://intranet.example/api/"] {
            let transport = RecordingTransport()
            transport.body = Data(#"{"runs":[],"now":0}"#.utf8)
            let client = DossierAPI(baseURL: try XCTUnwrap(URL(string: base)),
                                    transport: transport,
                                    credentials: InMemoryCredentialStore(seed: "cred-abc"))
            _ = try await client.runs()
            XCTAssertEqual(
                transport.requests.first?.url?.absoluteString,
                "https://intranet.example/api/v1/runs", base
            )
        }
    }

    /// The other direction the brief asks about.
    ///
    /// There is no `.urlQueryAllowed` builder anywhere in this tree — both query
    /// builders go through `URLComponents.queryItems`, which escapes `&` and
    /// `=`. That is Foundation's behaviour rather than this file's, so it is
    /// pinned here rather than trusted.
    func testAQueryValueCannotBreakOutOfItsParameter() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"entries":[],"nextCursor":null,"now":0}"#.utf8)
        _ = try? await api(transport: transport).ledger(cursor: "b&c=d")

        let url = try XCTUnwrap(transport.requests.first?.url)
        XCTAssertEqual(url.query, "cursor=b%26c%3Dd")
        // One parameter, not three.
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        XCTAssertEqual(items?.count, 1)
        XCTAssertEqual(items?.first?.value, "b&c=d")
    }

    private func assertThrows(_ expected: APIError,
                              _ block: () async throws -> Void,
                              file: StaticString = #filePath, line: UInt = #line) async {
        do {
            try await block()
            XCTFail("expected \(expected)", file: file, line: line)
        } catch let error as APIError {
            XCTAssertEqual(error, expected, file: file, line: line)
        } catch {
            XCTFail("\(error)", file: file, line: line)
        }
    }
}

/// The credential is the whole of this device's authority over a fleet, so
/// where it lives and how it is protected are both assertions.
final class CredentialStoreTests: XCTestCase {

    /// The security property, asserted over the dictionary the store actually
    /// hands to `SecItemAdd`.
    ///
    /// **A live round trip cannot run in this gate**, and that is a fact about
    /// the gate rather than about the code: `apps/ios/scripts/gate.sh` builds
    /// and tests unsigned, an unsigned simulator app holds no keychain-access
    /// group, and `SecItemAdd` answers `-34018` (`errSecMissingEntitlement`)
    /// whatever the query contains. The choice was between asserting the query
    /// and writing a test that is always skipped; an always-skipped test reads
    /// as coverage and is worse than an honest one. The live path is named in
    /// the feature's report as unverified.
    func testTheStoredItemIsThisDeviceOnlyAndReadableWhileLocked() throws {
        let store = KeychainCredentialStore(service: "app.dossier.ios.tests",
                                            account: "credential")
        let query = store.addQuery(for: Data("cred-abc".utf8))

        XCTAssertEqual(query[kSecClass as String] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(query[kSecAttrService as String] as? String, "app.dossier.ios.tests")
        XCTAssertEqual(query[kSecAttrAccount as String] as? String, "credential")
        XCTAssertEqual(query[kSecValueData as String] as? Data, Data("cred-abc".utf8))

        // *After first unlock* because a widget reload runs with the device
        // locked; *this device only* because a credential that rides an iCloud
        // backup to a second phone is a credential on a device that never
        // paired.
        XCTAssertEqual(
            query[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
        )
        // The negative control: the two classes this must NOT be. `WhenUnlocked`
        // would break the widget; the non-`ThisDeviceOnly` variants sync.
        XCTAssertNotEqual(
            query[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleWhenUnlocked as String
        )
        XCTAssertNotEqual(
            query[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlock as String
        )
    }

    /// The default scoping: a future sibling target must not be able to read
    /// this one's credential.
    func testTheItemIsScopedToThisBundle() {
        let store = KeychainCredentialStore()
        let service = store.addQuery(for: Data())[kSecAttrService as String] as? String
        XCTAssertEqual(service, Bundle.main.bundleIdentifier)
    }

    func testTheInMemoryDoubleBehavesLikeTheRealOne() throws {
        let store = InMemoryCredentialStore()
        XCTAssertNil(store.read())
        try store.write("a")
        XCTAssertEqual(store.read(), "a")
        store.clear()
        store.clear()
        XCTAssertNil(store.read())
        XCTAssertEqual(store.writeCount, 1)
    }
}

/// The seam `DOS-push-transport` closed.
///
/// Everything here is driven without an entitlement, which is the constraint
/// this whole branch works under (spec §8): the App Group is unprovisioned, the
/// project builds unsigned, and `aps-environment` needs a Team ID. So what is
/// asserted is everything up to and including the request that leaves the phone
/// — the permission branch, the hex encoding, the route, the body, the bearer —
/// and not that a real device receives a real push, which nothing here can claim.
final class PushRegistrationTests: XCTestCase {

    private let base = URL(string: "https://api.example.test")!

    private func api(transport: RecordingTransport, credential: String? = "cred-abc") -> DossierAPI {
        DossierAPI(baseURL: base, transport: transport,
                   credentials: InMemoryCredentialStore(seed: credential))
    }

    // MARK: - The encoding the server's regex is written against

    /// `%02x` per byte, and the pad is the whole point.
    ///
    /// A byte below 16 formatted without it drops a nibble, and what comes out
    /// is a plausible hex string of the wrong length pointing at no device. APNs
    /// answers `BadDeviceToken`, which reads like a phone that was wiped.
    func testATokenIsLowercaseHexWithEveryBytePadded() {
        XCTAssertEqual(PushToken.hex(Data([0x00, 0x0f, 0xa0, 0xff])), "000fa0ff")

        let full = PushToken.hex(Data(repeating: 0xab, count: 32))
        XCTAssertEqual(full.count, 64)
        XCTAssertEqual(full, full.lowercased())
        // The server's own alphabet, asserted here rather than trusted: this
        // value is interpolated into an APNs request path.
        XCTAssertNil(full.rangeOfCharacter(from: CharacterSet(charactersIn: "0123456789abcdef").inverted))
    }

    // MARK: - Registration

    func testRegisteringPostsTheTokenToTheSelfOnlyRouteWithTheBearer() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"tokens":1}"#.utf8)

        let registrar = ApnsPushRegistrar(
            api: api(transport: transport),
            permissions: GrantingPermissions(),
            tokens: FixedDeviceToken(.success(Data(repeating: 0x01, count: 32))),
            environment: .sandbox
        )
        let registration = await registrar.register()

        XCTAssertEqual(registration, .registered(token: String(repeating: "01", count: 32)))

        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/devices/me/push-token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer cred-abc")

        let body = try XCTUnwrap(
            JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any]
        )
        XCTAssertEqual(body["kind"] as? String, "alert")
        XCTAssertEqual(body["environment"] as? String, "sandbox")
        XCTAssertEqual(body["token"] as? String, String(repeating: "01", count: 32))
        // No device id, and there must not be one: the route is self-only from
        // the credential. A phone registering against a Mac's id would redirect
        // that Mac's notices, and `forbidNonWhitelisted` would 400 it anyway.
        XCTAssertNil(body["deviceId"])
        XCTAssertNil(body["id"])
        // Absent rather than null for an alert token — the DTO's `@IsOptional`
        // is written for the omission.
        XCTAssertNil(body["runId"])
    }

    /// A person who said no is a stated state, not a silent one. The reason has
    /// to name the way out, because "notifications are off" with no route to
    /// turning them on is a dead end in a settings screen.
    func testADeclinedPromptIsStatedAndNeverReachesTheNetwork() async {
        let transport = RecordingTransport()
        let registrar = ApnsPushRegistrar(
            api: api(transport: transport),
            permissions: DenyingPermissions(),
            tokens: FixedDeviceToken(.success(Data(repeating: 0x01, count: 32))),
            environment: .sandbox
        )

        guard case let .unavailable(reason) = await registrar.register() else {
            return XCTFail("a declined prompt reported itself as registered")
        }
        XCTAssertTrue(reason.contains("Settings"))
        XCTAssertTrue(reason.contains("opened"))
        XCTAssertTrue(transport.requests.isEmpty, "a denied registration still hit the network")
    }

    /// The build this branch actually produces. The system's own message is
    /// carried through rather than replaced, because on an unentitled build it
    /// says exactly what is wrong.
    func testAnUnentitledBuildReportsWhatTheSystemSaidRatherThanAGuess() async {
        let transport = RecordingTransport()
        let registrar = ApnsPushRegistrar(
            api: api(transport: transport),
            permissions: GrantingPermissions(),
            tokens: FixedDeviceToken(.failure(.system("no valid aps-environment entitlement"))),
            environment: .sandbox
        )

        guard case let .unavailable(reason) = await registrar.register() else {
            return XCTFail("an unentitled build reported itself as registered")
        }
        XCTAssertTrue(reason.contains("aps-environment"))
        XCTAssertTrue(transport.requests.isEmpty)
    }

    /// Not folded into a denial. Telling a person they declined a permission
    /// they granted is worse than saying nothing arrived.
    func testATimeoutIsNotReportedAsARefusal() async {
        let registrar = ApnsPushRegistrar(
            api: api(transport: RecordingTransport()),
            permissions: GrantingPermissions(),
            tokens: FixedDeviceToken(.failure(.timedOut)),
            environment: .sandbox
        )
        guard case let .unavailable(reason) = await registrar.register() else {
            return XCTFail("a timeout reported itself as registered")
        }
        XCTAssertFalse(reason.contains("turned off"))
        XCTAssertTrue(reason.contains("retried"))
    }

    /// An unpaired phone has no credential, and that is not a push problem —
    /// the API's own sentence says so, and replacing it with "something went
    /// wrong" would send a person to the wrong screen.
    func testTheApisOwnSentenceSurvivesARegistrationFailure() async {
        let registrar = ApnsPushRegistrar(
            api: DossierAPI(baseURL: base, transport: RecordingTransport(),
                            credentials: InMemoryCredentialStore(seed: nil)),
            permissions: GrantingPermissions(),
            tokens: FixedDeviceToken(.success(Data(repeating: 0x02, count: 32))),
            environment: .production
        )
        guard case let .unavailable(reason) = await registrar.register() else {
            return XCTFail("an unpaired phone reported itself as registered")
        }
        XCTAssertEqual(reason, APIError.notPaired.message)
    }

    // MARK: - Activity tokens

    func testAnActivityTokenRegistersAgainstItsRunAndIsGivenBackWhenItEnds() async throws {
        let transport = RecordingTransport()
        transport.body = Data(#"{"tokens":2}"#.utf8)
        let sink = ApiActivityTokenSink(api: api(transport: transport), environment: .sandbox)

        let token = String(repeating: "ab", count: 32)
        await sink.register(activityToken: token, kind: .liveActivityUpdate, runId: "run_1")

        let posted = try XCTUnwrap(
            JSONSerialization.jsonObject(with: XCTUnwrap(transport.requests.first?.httpBody))
                as? [String: Any]
        )
        XCTAssertEqual(posted["kind"] as? String, "liveActivityUpdate")
        // Without the run id the server would know a token exists and not which
        // Activity it updates.
        XCTAssertEqual(posted["runId"] as? String, "run_1")

        transport.body = Data(#"{"revoked":true}"#.utf8)
        await sink.revokeActivityTokens(runId: "run_1")

        let revocation = try XCTUnwrap(transport.requests.last)
        XCTAssertEqual(revocation.httpMethod, "DELETE")
        XCTAssertEqual(revocation.url?.path, "/v1/devices/me/push-token")
        let revoked = try XCTUnwrap(
            JSONSerialization.jsonObject(with: XCTUnwrap(revocation.httpBody)) as? [String: Any]
        )
        XCTAssertEqual(revoked["token"] as? String, token)
    }

    /// The push-to-start token belongs to the APP, not to any run. Revoking it
    /// when one run ended would stop the next one ever starting — which is the
    /// case a phone dispatching to a Mac and then locking is entirely made of.
    func testEndingARunNeverGivesBackThePushToStartToken() async {
        let transport = RecordingTransport()
        transport.body = Data(#"{"tokens":2}"#.utf8)
        let sink = ApiActivityTokenSink(api: api(transport: transport), environment: .sandbox)

        await sink.register(activityToken: String(repeating: "cd", count: 32),
                            kind: .liveActivityStart, runId: nil)
        let afterRegistration = transport.requests.count

        await sink.revokeActivityTokens(runId: "run_1")
        XCTAssertEqual(transport.requests.count, afterRegistration)
    }

    // MARK: - What a push is allowed to make the app believe

    /// A push payload is untrusted input in the same way a URL handed to the app
    /// by the system is: anything that can reach APNs with this topic can send
    /// one. So it is parsed, and everything unrecognised is ignored rather than
    /// guessed at — the same rule `DeepLink.parse` follows.
    func testTheExactPayloadsTheApiSendsAreRecognised() {
        XCTAssertEqual(
            RemoteNotification.parse(["runId": "run_1", "kind": "question"]),
            .question(runId: "run_1")
        )
        XCTAssertEqual(
            RemoteNotification.parse(["runId": "run_1", "kind": "landed"]),
            .runSettled(runId: "run_1", kind: "landed")
        )
        XCTAssertEqual(
            RemoteNotification.parse(["kind": "budget:warn", "provider": "gemini"]),
            .budget(provider: "gemini", kind: "warn")
        )
    }

    func testAnythingElseIsIgnoredRatherThanGuessedAt() {
        XCTAssertNil(RemoteNotification.parse([:]))
        XCTAssertNil(RemoteNotification.parse(["kind": "question"]))
        XCTAssertNil(RemoteNotification.parse(["runId": "", "kind": "question"]))
        XCTAssertNil(RemoteNotification.parse(["runId": "run_1", "kind": "somethingNew"]))
        XCTAssertNil(RemoteNotification.parse(["kind": "budget:warn"]))
        // The `aps` block itself carries no routing: custom keys sit BESIDE it,
        // never inside, and a payload that put them inside reaches nothing here.
        XCTAssertNil(RemoteNotification.parse(["aps": ["alert": ["title": "x"]]]))
    }

    /// The kind strings are `@dossier/contract`'s `PUSH_TOKEN_KINDS` verbatim and
    /// the server validates against that same list, so a drift is a stated 400
    /// rather than a token registering into nothing.
    func testTheTokenKindsAreTheOnesTheServerAccepts() {
        XCTAssertEqual(
            PushTokenKind.allCases.map(\.rawValue),
            ["alert", "liveActivityStart", "liveActivityUpdate"]
        )
    }
}

// MARK: - Doubles

private struct GrantingPermissions: PushPermissions {
    func requestAuthorization() async -> Bool { true }
}

private struct DenyingPermissions: PushPermissions {
    func requestAuthorization() async -> Bool { false }
}

private struct FixedDeviceToken: DeviceTokenSource {
    let result: Result<Data, PushFailure>
    init(_ result: Result<Data, PushFailure>) { self.result = result }
    func deviceToken() async -> Result<Data, PushFailure> { result }
}
