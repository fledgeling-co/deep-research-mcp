import XCTest
@testable import DossierKit

private let t0 = Date(timeIntervalSince1970: 1_786_000_000)

private func device(
    _ id: String,
    _ name: String,
    kind: DeviceKind = .mac,
    lastSeen: TimeInterval? = -3,
    running: Int = 0,
    keys: Int = 4,
    runners: Int = 3,
    pairedDaysAgo: Double = 1
) -> Device {
    Device(
        id: id, kind: kind, name: name,
        lastSeenAtMillis: lastSeen.map { Int(t0.addingTimeInterval($0).timeIntervalSince1970 * 1000) },
        pairedAtMillis: Int(t0.addingTimeInterval(-86_400 * pairedDaysAgo).timeIntervalSince1970 * 1000),
        keyCount: keys, signedInRunners: runners, runningCount: running, isSelf: false
    )
}

private let subscribed = CloudEntry(available: true, unavailableReason: nil,
                                    costBand: CostBand(lowUsd: 1, highUsd: 3))
private let unsubscribed = CloudEntry(
    available: false,
    unavailableReason: "Cloud runs need a subscription. Your own Macs stay free.",
    costBand: CostBand(lowUsd: 1, highUsd: 3)
)

final class FleetRowTests: XCTestCase {
    func testRendersTheDetailLinesTheMockPrints() {
        let studio = device("d-studio", "Studio Mac", lastSeen: -4, running: 2, runners: 4)
        XCTAssertEqual(studio.detail(at: t0, density: .full),
                       "4 keys · 4 CLIs signed in · 2 running · answered 4s ago")
        XCTAssertEqual(studio.detail(at: t0, density: .window),
                       "4 keys · 4 CLIs signed in · 2 running")
        XCTAssertEqual(studio.detail(at: t0, density: .compact), "4 keys · 2 running")
    }

    func testAnUnreachableRowStatesItsEvidence() {
        let mini = device("d-mini", "Mac mini (office)", lastSeen: -3 * 86_400)
        XCTAssertEqual(mini.detail(at: t0, density: .full), "unreachable · last seen 3 days ago")
        // At 393pt the dimming and the `Asleep` chip already carry the word.
        XCTAssertEqual(mini.detail(at: t0, density: .compact), "last seen 3 days ago")
    }

    func testAPhoneIsListedByWhatItCanDo() {
        let phone = device("d-phone", "iPhone (Luke)", kind: .ios, lastSeen: -1,
                           keys: 0, runners: 0, pairedDaysAgo: 6)
        XCTAssertEqual(phone.detail(at: t0, density: .full),
                       "paired \(formatPairedDate(phone.pairedAt)) · dispatches only · no keys held")
    }

    func testTheDotIsPulsingOnlyWhileSomethingIsRunning() {
        XCTAssertEqual(device("a", "A", running: 2).dotState(at: t0), .live)
        XCTAssertEqual(device("b", "B", running: 0).dotState(at: t0), .ok)
        XCTAssertEqual(device("c", "C", lastSeen: -3 * 86_400).dotState(at: t0), .off)
    }

    func testTheHeaderCountMatchesTheMock() {
        let fleet = Fleet(
            fleetId: "flt_x",
            devices: [
                device("d-studio", "Studio Mac", lastSeen: -4, running: 2),
                device("d-loft", "Loft MacBook Pro"),
                device("d-mini", "Mac mini (office)", lastSeen: -3 * 86_400),
                device("d-phone", "iPhone (Luke)", kind: .ios, lastSeen: -1),
            ],
            cloud: subscribed,
            nowMillis: Int(t0.timeIntervalSince1970 * 1000)
        )
        XCTAssertEqual(fleet.summary, "4 paired · 2 can take work")
    }

    func testACostIsABandNeverAQuote() {
        XCTAssertEqual(CostBand(lowUsd: 1, highUsd: 3).formatted, "~$1–3")
    }

    func testDecodesTheWireShapeApiReturns() throws {
        let json = """
        {"fleetId":"flt_x","devices":[{"id":"d1","kind":"mac","name":"Studio Mac",
        "lastSeenAt":1786000000000,"pairedAt":1785900000000,"keyCount":4,
        "signedInRunners":3,"runningCount":0,"isSelf":true}],
        "cloud":{"available":false,"unavailableReason":"Cloud runs need a subscription. Your own Macs stay free.",
        "costBand":{"lowUsd":1,"highUsd":3}},"now":1786000000000}
        """.data(using: .utf8)!

        let fleet = try JSONDecoder().decode(Fleet.self, from: json)
        XCTAssertEqual(fleet.devices.first?.name, "Studio Mac")
        XCTAssertEqual(fleet.devices.first?.kind, .mac)
        XCTAssertFalse(fleet.cloud.available)
        XCTAssertEqual(fleet.cloud.costBand.formatted, "~$1–3")
    }

    func testADeviceThatNeverBeatDecodesRatherThanFailing() throws {
        let json = """
        {"id":"d1","kind":"ios","name":"iPhone","lastSeenAt":null,"pairedAt":1785900000000,
        "keyCount":0,"signedInRunners":0,"runningCount":0,"isSelf":false}
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(Device.self, from: json)
        XCTAssertNil(decoded.lastSeenAt)
    }
}

final class DispatchGuardTests: XCTestCase {
    /// Reachable when listed; quiet by dispatch time.
    private let sleeping = [
        device("d-studio", "Studio Mac", lastSeen: -60),
        device("d-loft", "Loft MacBook Pro", lastSeen: -3),
        device("d-mini", "Mac mini (office)", lastSeen: -3 * 86_400),
        device("d-phone", "iPhone (Luke)", kind: .ios, lastSeen: -1),
    ]

    func testRefusesAnUnreachableTargetWithTheEvidence() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }

        XCTAssertEqual(refusal.reason, .targetUnreachable)
        XCTAssertEqual(refusal.targetName, "Studio Mac")
        XCTAssertEqual(refusal.attemptedAt, t0)
        XCTAssertFalse(refusal.charged)
        XCTAssertTrue(refusal.message.contains("nothing has been charged"))
    }

    func testOffersTheMachinesThatCanTakeTheJob() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }

        let available = refusal.alternatives.filter(\.available)
        XCTAssertEqual(available.map(\.name), ["Loft MacBook Pro"])
        XCTAssertEqual(available.first?.detail,
                       "4 keys · 3 CLIs signed in · idle · answered 3s ago")
    }

    func testListsTheUnreachableMachineToo() {
        // Dropping it "would leave a user wondering whether the Mac mini had
        // been forgotten or was simply not offered".
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }

        let mini = refusal.alternatives.first { $0.name == "Mac mini (office)" }
        XCTAssertNotNil(mini)
        XCTAssertEqual(mini?.available, false)
        XCTAssertTrue(mini?.detail.contains("last seen 3 days ago") ?? false)
    }

    func testNeverOffersAPhoneAsSomewhereToRunAJob() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }
        XCTAssertFalse(refusal.alternatives.contains { $0.name == "iPhone (Luke)" })
    }

    func testTheCloudAlternativeCarriesABand() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: subscribed, now: t0
        ) else { return XCTFail("expected a refusal") }

        let cloud = refusal.alternatives.first { $0.id == DispatchGuard.cloudTargetId }
        XCTAssertEqual(cloud?.available, true)
        XCTAssertEqual(cloud?.detail, "subscription · always on · ~$1–3 for this run")
    }

    func testStatesWhyCloudIsNotAnOption() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-studio", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }

        let cloud = refusal.alternatives.first { $0.id == DispatchGuard.cloudTargetId }
        XCTAssertEqual(cloud?.available, false)
        XCTAssertTrue(cloud?.detail.contains("subscription") ?? false)
    }

    func testReChecksAtDispatchTimeRatherThanTrustingTheListing() {
        let one = [device("d1", "Studio Mac", lastSeen: 0)]
        guard case .accepted = decideDispatch(targetId: "d1", devices: one,
                                              cloud: unsubscribed, now: t0) else {
            return XCTFail("expected acceptance while reachable")
        }
        guard case .refused = decideDispatch(targetId: "d1", devices: one, cloud: unsubscribed,
                                             now: t0.addingTimeInterval(46)) else {
            return XCTFail("expected refusal one window later")
        }
    }

    func testRefusesAnUnknownTarget() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "gone", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }
        XCTAssertEqual(refusal.reason, .targetUnknown)
        XCTAssertNil(refusal.targetName)
    }

    func testRefusesToRunAJobOnAPhone() {
        guard case .refused(let refusal) = decideDispatch(
            targetId: "d-phone", devices: sleeping, cloud: unsubscribed, now: t0
        ) else { return XCTFail("expected a refusal") }
        XCTAssertEqual(refusal.reason, .targetCannotAcceptWork)
        XCTAssertTrue(refusal.message.contains("does not execute"))
    }

    func testAcceptsAReachableTarget() {
        XCTAssertEqual(
            decideDispatch(targetId: "d-loft", devices: sleeping, cloud: unsubscribed, now: t0),
            .accepted(targetId: "d-loft", targetName: "Loft MacBook Pro")
        )
    }
}

/// A5: pairing works with no account and no round trip to our servers.
final class LanPairingHostTests: XCTestCase {
    private let host = LanPairingHost()

    private func state(
        issued: String? = "K7M4QP92X",
        consumedAt: Date? = nil,
        attemptsUsed: Int = 1,
        lockedUntil: Date? = nil
    ) -> LanPairingHost.State {
        LanPairingHost.State(
            fleetId: "flt_lan",
            issuedCode: issued,
            code: issued == nil ? nil : PairingCodeRecord(
                issuedAt: t0,
                expiresAt: t0.addingTimeInterval(PairingPolicy.codeTTL),
                consumedAt: consumedAt
            ),
            attempts: RedeemAttemptState(attemptsUsed: attemptsUsed, lockedUntil: lockedUntil)
        )
    }

    func testPairsOnTheLanWithNoServerInvolved() {
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios, name: "iPhone (Luke)"),
            state: state(), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(response, .paired(fleetId: "flt_lan", deviceName: "iPhone (Luke)", kind: .ios))
    }

    func testAcceptsTheCodeAsItIsDISPLAYED() {
        // The user copied `K7M · 4QP · 92X` off the Mac's screen. They have not
        // got it wrong, and must not burn one of five attempts on our own
        // formatting — which is the whole reason normalisation is shared.
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "k7m · 4qp · 92x", kind: .ios, name: "iPhone"),
            state: state(), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(response, .paired(fleetId: "flt_lan", deviceName: "iPhone", kind: .ios))
    }

    func testRefusesAnExpiredCodeWithTheSameReasonTheApiGives() {
        let now = t0.addingTimeInterval(PairingPolicy.codeTTL + 1)
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios, name: "iPhone"),
            state: state(), now: now
        )
        XCTAssertEqual(response, .refused(.expired(
            issuedAt: t0,
            expiresAt: t0.addingTimeInterval(PairingPolicy.codeTTL),
            attemptsRemaining: 4
        )))
    }

    func testRefusesACodeThisHostNeverIssued() {
        // And refuses it as `unknown`, not as `expired`: handing the record over
        // for a code that does not match would turn the expiry message into a
        // hint that any nine characters named a real code.
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "R4T8HN67B", kind: .ios, name: "iPhone"),
            state: state(), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(response, .refused(.unknown(attemptsRemaining: 4)))
    }

    func testRefusesASpentCode() {
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios, name: "iPhone"),
            state: state(consumedAt: t0.addingTimeInterval(5)), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(response, .refused(.spent(consumedAt: t0.addingTimeInterval(5),
                                                 attemptsRemaining: 4)))
    }

    func testRefusesWhileTheDeviceIsPaused() {
        let until = t0.addingTimeInterval(PairingPolicy.redeemLockout)
        let response = host.handle(
            LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios, name: "iPhone"),
            state: state(lockedUntil: until), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(response, .refused(.lockedOut(until: until)))
    }

    func testRefusesANameThatIsBlankOrTooLong() {
        XCTAssertEqual(
            host.handle(LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios, name: "   "),
                        state: state(), now: t0),
            .invalidName
        )
        XCTAssertEqual(
            host.handle(LanPairingHost.Request(submittedCode: "K7M4QP92X", kind: .ios,
                                               name: String(repeating: "a", count: 61)),
                        state: state(), now: t0),
            .invalidName
        )
    }
}

final class PairingUriTests: XCTestCase {
    func testAcceptsPrivateAndLoopbackHostsOnly() {
        for allowed in ["192.168.1.24:7788", "10.0.0.5", "172.16.3.9", "127.0.0.1",
                        "169.254.1.1", "localhost", "studio.local",
                        // A bare IPv6 loopback has no port; a naive `:\\d+$` strip
                        // turns it into `:` and the check silently fails.
                        "::1", "[::1]:7788", "fe80::1c2d:3e4f", "[fd12:3456::1]:7788"] {
            XCTAssertTrue(isPrivateLanHost(allowed), "\(allowed) should be allowed")
        }
        for blocked in ["evil.example.com", "8.8.8.8", "172.32.0.1", "1.1.1.1",
                        "203.0.113.5", "999.1.1.1", "2606:4700:4700::1111"] {
            XCTAssertFalse(isPrivateLanHost(blocked), "\(blocked) should be blocked")
        }
    }

    func testWillNotBuildALanUriForAPublicHost() {
        // A printed QR aimed at a public host makes the scanning phone send the
        // pairing code to a stranger's server.
        let payload = PairingPayload(code: "K7M4QP92X", transport: .lan,
                                     lanHost: "evil.example.com")
        XCTAssertNil(payload.uri)
    }

    func testRoundTripsALanPayload() throws {
        let payload = PairingPayload(code: "K7M4QP92X", transport: .lan,
                                     lanHost: "192.168.1.24:7788")
        let uri = try XCTUnwrap(payload.uri)
        XCTAssertEqual(PairingPayload.parse(uri), payload)
    }

    func testRoundTripsACloudPayload() throws {
        let payload = PairingPayload(code: "K7M4QP92X", transport: .cloud, lanHost: nil)
        let uri = try XCTUnwrap(payload.uri)
        XCTAssertEqual(PairingPayload.parse(uri), payload)
    }

    func testParsesWhatTheTypeScriptSideEmits() {
        // Literal from `toPairingUri` in packages/contract/src/api.ts.
        let parsed = PairingPayload.parse("dossier://pair?code=K7M4QP92X&transport=cloud")
        XCTAssertEqual(parsed, PairingPayload(code: "K7M4QP92X", transport: .cloud, lanHost: nil))
    }

    func testReturnsNilForRubbishRatherThanThrowing() {
        // A scanned QR is untrusted input, not a bug.
        XCTAssertNil(PairingPayload.parse("https://example.com/pair?code=K7M4QP92X"))
        XCTAssertNil(PairingPayload.parse("dossier://pair?transport=cloud"))
        XCTAssertNil(PairingPayload.parse("dossier://pair?code=SHORT&transport=cloud"))
        XCTAssertNil(PairingPayload.parse("dossier://pair?code=K7M4QP92X&transport=lan"))
        XCTAssertNil(PairingPayload.parse("not a url at all"))
    }
}
