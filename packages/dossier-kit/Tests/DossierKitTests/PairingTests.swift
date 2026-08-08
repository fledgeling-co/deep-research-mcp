import XCTest
@testable import DossierKit

/// The rules the Mac enforces must be the rules `apps/api` enforces.
///
/// The product has one protocol and two transports, and the free path is the
/// one that runs entirely on a user's own machine with no server involved. If
/// these two implementations drift, the free path silently enforces a different
/// rule from the paid one — which is a security hole, not an inconsistency.
///
/// These tests pin the Swift side to literals taken from
/// `packages/contract/src/`. They fail loudly if either side is edited alone.
final class PairingParityTests: XCTestCase {
    func testAlphabetMatchesTheContract() {
        XCTAssertEqual(PairingCode.alphabet, "23456789ABCDEFGHJKMNPQRTVWXY")
        XCTAssertEqual(PairingCode.alphabet.count, 28)

        // The exclusions are the whole point: a code read aloud across a room
        // must survive both mishearing and misreading. Note which side of each
        // pair survives — the DIGIT is kept and the confusable LETTER dropped,
        // so `5` is in the alphabet and `S` is not.
        for excluded in "01ILOSUZ" {
            XCTAssertFalse(PairingCode.alphabet.contains(excluded),
                           "\(excluded) is confusable and must not be in the alphabet")
        }
        for kept in "5234679" {
            XCTAssertTrue(PairingCode.alphabet.contains(kept),
                          "\(kept) is a digit and is kept")
        }
    }

    func testPolicyConstantsMatchTheContract() {
        XCTAssertEqual(PairingPolicy.codeTTL, 300)
        XCTAssertEqual(PairingPolicy.maxRedeemAttempts, 5)
        XCTAssertEqual(PairingPolicy.redeemLockout, 900)
        XCTAssertEqual(PairingPolicy.maxRedeemAttemptsPerAddress, 25)
        XCTAssertEqual(PairingPolicy.heartbeatInterval, 15)
        XCTAssertEqual(PairingPolicy.reachableWindow, 45)
        XCTAssertEqual(PairingPolicy.maxLiveCodesPerIssuer, 3)
        XCTAssertEqual(PairingPolicy.maxDeviceNameLength, 60)
        XCTAssertEqual(PairingCode.length, 9)
    }

    func testEntropyIsTheNumberTheSpecClaims() {
        // The spec rounds this to "≈ 43.3 bits"; the exact value is 43.266.
        XCTAssertEqual(PairingCode.entropyBits, 43.266, accuracy: 0.001)
    }

    func testTheMocksOwnCodesAreValid() {
        // `K7M · 4QP · 92X` and `R4T · 8HN · 67B` are what the mocks print.
        XCTAssertTrue(PairingCode.isWellFormed("K7M4QP92X"))
        XCTAssertTrue(PairingCode.isWellFormed("R4T8HN67B"))
    }
}

final class PairingCodeTests: XCTestCase {
    func testGeneratesNineInAlphabetCharacters() {
        for _ in 0..<200 {
            let code = PairingCode.generate()
            XCTAssertEqual(code.count, 9)
            XCTAssertTrue(PairingCode.isWellFormed(code), "\(code) is not well formed")
        }
    }

    func testNormalisesWhatAUserActuallyTypes() {
        XCTAssertEqual(PairingCode.normalise("k7m 4qp-92x"), "K7M4QP92X")
        XCTAssertEqual(PairingCode.normalise("K7M · 4QP · 92X"), "K7M4QP92X")
        XCTAssertEqual(PairingCode.normalise("K7M4QP92X"), "K7M4QP92X")
    }

    func testFormatsAsTheMockPrintsIt() {
        XCTAssertEqual(PairingCode.format("K7M4QP92X"), "K7M · 4QP · 92X")
    }

    func testRejectsAnythingThatIsNotNineInAlphabetCharacters() {
        XCTAssertFalse(PairingCode.isWellFormed("K7M4QP92"))    // short
        XCTAssertFalse(PairingCode.isWellFormed("K7M4QP92XY"))  // long
        XCTAssertFalse(PairingCode.isWellFormed("k7m4qp92x"))   // not normalised
        XCTAssertFalse(PairingCode.isWellFormed("K7M4QP92O"))   // excluded glyph
    }

    func testUsesEverySymbolOverEnoughDraws() {
        // A generator with an off-by-one in its range would quietly never emit
        // the first or last symbol, and every individual code would still look
        // fine.
        var seen = Set<Character>()
        for _ in 0..<4000 { seen.formUnion(PairingCode.generate()) }
        XCTAssertEqual(seen.count, PairingCode.alphabet.count)
    }
}

final class RedemptionTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_786_000_000)

    private func liveCode() -> PairingCodeRecord {
        PairingCodeRecord(issuedAt: t0, expiresAt: t0.addingTimeInterval(PairingPolicy.codeTTL))
    }

    func testAcceptsALiveCode() {
        let decision = decideRedemption(
            submittedCode: "K7M4QP92X", record: liveCode(),
            attempts: RedeemAttemptState(attemptsUsed: 1), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(decision, .accepted)
    }

    func testRefusesAnExpiredCodeWithItsTimes() {
        let record = liveCode()
        let decision = decideRedemption(
            submittedCode: "K7M4QP92X", record: record,
            attempts: RedeemAttemptState(attemptsUsed: 1),
            now: t0.addingTimeInterval(PairingPolicy.codeTTL + 1)
        )
        // The reason IS the acceptance criterion, so the refusal carries the
        // evidence a surface needs to write "Issued 14:21, expired 14:26".
        XCTAssertEqual(decision, .refused(.expired(issuedAt: record.issuedAt,
                                                   expiresAt: record.expiresAt,
                                                   attemptsRemaining: 4)))
    }

    func testRefusesASpentCode() {
        let record = PairingCodeRecord(issuedAt: t0,
                                       expiresAt: t0.addingTimeInterval(PairingPolicy.codeTTL),
                                       consumedAt: t0.addingTimeInterval(5))
        let decision = decideRedemption(
            submittedCode: "K7M4QP92X", record: record,
            attempts: RedeemAttemptState(attemptsUsed: 1), now: t0.addingTimeInterval(10)
        )
        XCTAssertEqual(decision, .refused(.spent(consumedAt: t0.addingTimeInterval(5),
                                                 attemptsRemaining: 4)))
    }

    func testSpentBeatsExpired() {
        // A code that paired something and then aged out is not a code that
        // timed out, and the two say different things to a user.
        let record = PairingCodeRecord(issuedAt: t0,
                                       expiresAt: t0.addingTimeInterval(PairingPolicy.codeTTL),
                                       consumedAt: t0.addingTimeInterval(5))
        XCTAssertEqual(record.state(at: t0.addingTimeInterval(10_000)), .spent)
    }

    func testRefusesWhileLockedOut() {
        let until = t0.addingTimeInterval(PairingPolicy.redeemLockout)
        let decision = decideRedemption(
            submittedCode: "K7M4QP92X", record: liveCode(),
            attempts: RedeemAttemptState(attemptsUsed: 1, lockedUntil: until), now: t0
        )
        // A CORRECT code is refused during the pause; that is what the pause is.
        XCTAssertEqual(decision, .refused(.lockedOut(until: until)))
    }

    func testTheLockoutLifts() {
        let until = t0.addingTimeInterval(PairingPolicy.redeemLockout)
        let decision = decideRedemption(
            submittedCode: "K7M4QP92X",
            record: PairingCodeRecord(issuedAt: until, expiresAt: until.addingTimeInterval(300)),
            attempts: RedeemAttemptState(attemptsUsed: 1, lockedUntil: until),
            now: until.addingTimeInterval(1)
        )
        XCTAssertEqual(decision, .accepted)
    }

    func testNamesAMalformedCodeRatherThanSpendingTheGuessSilently() {
        let decision = decideRedemption(
            submittedCode: "nope", record: liveCode(),
            attempts: RedeemAttemptState(attemptsUsed: 1), now: t0
        )
        XCTAssertEqual(decision, .refused(.malformed))
    }

    func testCountdownFormatsAsTheMockPrintsIt() {
        XCTAssertEqual(formatCountdown(291), "4:51")
        XCTAssertEqual(formatCountdown(0), "0:00")
        XCTAssertEqual(formatCountdown(9), "0:09")
    }
}

final class ReachabilityTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_786_000_000)

    func testReachableForThreeMissedBeatsAndNotOneSecondLonger() {
        XCTAssertTrue(isReachable(lastSeenAt: t0, now: t0.addingTimeInterval(45)))
        XCTAssertFalse(isReachable(lastSeenAt: t0, now: t0.addingTimeInterval(46)))
    }

    func testADeviceThatNeverBeatIsNotReachable() {
        XCTAssertFalse(isReachable(lastSeenAt: nil, now: t0))
    }
}
