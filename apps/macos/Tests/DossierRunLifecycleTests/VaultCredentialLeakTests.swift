import XCTest
@testable import AppCore
@testable import DossierRunLifecycle

/// A2, A3 and A10: neither secret on this path ever becomes readable, and the
/// credential is attached in exactly one place.
///
/// `PairingCredentialLeakTests` is the shape and this is its stricter sibling.
/// That suite carried **one** sentinel — the device credential. This path has
/// **two**: the credential, and the provider key in the clear, which is the one
/// value in this product whose entire purpose is to be sent somewhere it can be
/// read. A deposit is therefore the single most dangerous call in the app, and
/// the sweep is over both.
///
/// Every assertion here is a "does not contain", and a does-not-contain passes
/// just as cheerfully when the detection is broken as when the code is clean. So
/// each group ends with a **negative control** that drives the same probe over a
/// value which genuinely carries the secret and requires it to be found.
final class VaultCredentialLeakTests: XCTestCase {

    /// Unmistakable, and shaped like nothing this code would produce by accident.
    private static let credentialSentinel = "dev_SENTINEL_c9f31a7b4d2e"
    /// Shaped like a real provider key, because a probe that only catches
    /// obviously-fake values would miss the thing it exists to catch.
    private static let keySentinel = "AIzaSENTINEL_8b4c2f1e9a7d3006"

    private func make(
        outcome: VaultOutcome,
        credential: DeviceCredential? = nil,
        endpoint: String = "https://app.dossier.fledgeling.app"
    ) -> (VaultCoordinator, RecordingVaultTransport, DeviceCredential) {
        let transport = RecordingVaultTransport()
        transport.defaultOutcome = outcome
        let backend = InMemorySecretBackend()
        try? backend.set(Self.keySentinel, account: "gemini")
        let cred = credential ?? .stub(Self.credentialSentinel)
        let coordinator = VaultCoordinator(
            transport: transport,
            credential: cred,
            keys: ProviderKeyStore(backend: backend),
            endpoint: { endpoint }
        )
        return (coordinator, transport, cred)
    }

    /// Everything a person or a diagnostic could see after one attempt.
    ///
    /// The board is included because it is what `status.json` carries and the
    /// Settings row renders; the notices because they reach the attention list;
    /// the outcome because it reaches `RunHost.TickReport`.
    private func observableSurface(
        outcome: IntentRouter.Outcome?,
        coordinator: VaultCoordinator
    ) -> String {
        let board = coordinator.latest
        let encoded = (try? JSONEncoder().encode(board)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        return [
            String(describing: board),
            encoded,
            coordinator.drainNotices().joined(separator: " "),
            outcome.map { String(describing: $0) } ?? "",
        ].joined(separator: " | ")
    }

    // MARK: - A3 · every path, both sentinels

    func testNeitherSecretReachesAnObservableSurfaceOnAnyPath() {
        let paths: [(String, VaultOutcome)] = [
            ("delivered", .ok(.unreported)),
            ("refused", .refused(VaultDisclosure.unconfiguredReason)),
            ("not found", .notFound("The server does not hold a key for that provider.")),
            ("unauthorised", .unauthorised),
            ("transport failure", .failed("The vault could not be reached.")),
        ]

        for (name, outcome) in paths {
            for kind in VaultRequest.allCases {
                let (coordinator, _, _) = make(outcome: outcome)
                let routed: IntentRouter.Outcome
                switch kind == .deposit
                    ? coordinator.deposit(provider: "gemini")
                    : coordinator.revoke(provider: "gemini")
                {
                case .started:
                    routed = .vaultRequested(kind: kind, provider: "gemini")
                case let .refused(sentence):
                    routed = .refusedVault(sentence)
                }

                let surface = observableSurface(outcome: routed, coordinator: coordinator)
                XCTAssertFalse(
                    surface.contains(Self.keySentinel),
                    "\(name)/\(kind): the provider key reached something a person or a diagnostic can read"
                )
                XCTAssertFalse(
                    surface.contains(Self.credentialSentinel),
                    "\(name)/\(kind): the device credential reached something a person or a diagnostic can read"
                )
            }
        }
    }

    /// The path where a leak is likeliest, because this is the one where the key
    /// genuinely does travel.
    func testTheKeyIsNowhereReadableAfterASUCCESSFULDeposit() {
        let (coordinator, transport, _) = make(outcome: .ok(.unreported))

        coordinator.deposit(provider: "gemini")

        XCTAssertEqual(transport.keys, [Self.keySentinel], "it did go to the transport...")
        let surface = observableSurface(
            outcome: .vaultRequested(kind: .deposit, provider: "gemini"),
            coordinator: coordinator
        )
        XCTAssertFalse(surface.contains(Self.keySentinel),
                       "...and nowhere a person can read")
        XCTAssertFalse(surface.contains(Self.credentialSentinel))
    }

    /// The guard paths refuse **before** the Keychain is touched, so the key is
    /// not merely un-leaked here — it was never read.
    func testARefusedDepositNeverReadsTheKeyAtAll() {
        let (coordinator, transport, _) = make(outcome: .ok(.unreported), credential: .stub(nil))

        coordinator.deposit(provider: "gemini")

        XCTAssertTrue(transport.calls.isEmpty)
        let surface = observableSurface(outcome: nil, coordinator: coordinator)
        XCTAssertFalse(surface.contains(Self.keySentinel))
    }

    /// The negative control for the sweep.
    ///
    /// Without it, every assertion above would pass unchanged if
    /// `observableSurface` looked in the wrong place, or if a type quietly
    /// stopped rendering its associated values. This drives the same probe over
    /// values that genuinely carry both sentinels and requires both to be found.
    func testTheProbeItselfFiresWhenTheSECRETSReallyArePresent() {
        let leaky = [
            String(describing: StatusSnapshot.VaultEntry(
                id: "gemini", provider: "Google Gemini", state: .held,
                detail: "deposited \(Self.keySentinel)"
            )),
            String(describing: IntentRouter.Outcome.refusedVault(
                "Bearer \(Self.credentialSentinel) was rejected"
            )),
        ].joined(separator: " | ")

        XCTAssertTrue(leaky.contains(Self.keySentinel),
                      "the sweep must be capable of failing, or it is not a check")
        XCTAssertTrue(leaky.contains(Self.credentialSentinel),
                      "the sweep must be capable of failing, or it is not a check")
    }

    /// `VaultStatus` cannot structurally hold a key — the type has no field one
    /// could occupy, which is what makes the property checkable rather than
    /// remembered. Asserted over the encoded keys rather than by reading the
    /// struct, so a field added later fails this.
    func testTheBoardHasNoFieldAKeyCouldOccupy() throws {
        let board = StatusSnapshot.VaultStatus(
            entries: [.init(id: "gemini", provider: "Google Gemini", state: .held, detail: "Held")],
            acceptingDeposits: true
        )
        let json = try JSONSerialization.jsonObject(
            with: try JSONEncoder().encode(board)
        ) as? [String: Any] ?? [:]

        XCTAssertEqual(Set(json.keys), ["entries", "acceptingDeposits", "pending"])
        let entry = try XCTUnwrap((json["entries"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(entry.keys), ["id", "provider", "state", "detail"])

        let forbidden = ["key", "secret", "token", "credential", "password", "bearer"]
        for name in Set(json.keys).union(entry.keys) {
            for word in forbidden where name.lowercased().contains(word) {
                XCTFail("the board grew a field named for a secret: \(name)")
            }
        }
    }

    // MARK: - A2 · the credential is attached in exactly one place

    private var sources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/DossierRunLifecycleTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/apps/macos
            .appendingPathComponent("Sources")
    }

    /// Matched on the **header being set**, not on the word, so a doc comment
    /// that mentions `Authorization` is not punished for being right.
    private func filesSettingAuthorization() throws -> [String] {
        var found: [String] = []
        let enumerator = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        while let url = enumerator?.nextObject() as? URL {
            guard url.pathExtension == "swift" else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            if text.contains("forHTTPHeaderField: \"Authorization\"") {
                found.append(url.lastPathComponent)
            }
        }
        return found.sorted()
    }

    /// The enforceable form of this feature's "one networking path, not four".
    ///
    /// Not a count of files but a single assertable fact about where a request
    /// acquires its identity. A third file appearing here is either a second
    /// opinion about who is asking, or a feature that should have routed through
    /// one of these two.
    ///
    /// **`PairingTransport` is deliberately not on this list.** Pairing is the
    /// one exchange that happens *before* this Mac has a credential — that is
    /// the whole of what `DOS-mac-pairing-redeem` exists to fix — so it sets no
    /// `Authorization` header at all. Its absence here is the feature, and a
    /// version of this test that expected it would have been asserting that an
    /// unauthenticated call authenticates.
    ///
    /// `CloudVaultTransport` lives in `VaultTransport.swift`, so file names are
    /// what the scan reports.
    func testTheCredentialIsAttachedOnlyInTheTwoTransportsThatCarryOne() throws {
        XCTAssertEqual(
            try filesSettingAuthorization(),
            ["ProgressTransport.swift", "VaultTransport.swift"],
            "a third place that sets Authorization is a second idea about who is asking"
        )
    }

    /// The negative control for the scan: the probe must find the transports
    /// that genuinely do authenticate. Otherwise "the credential is attached in
    /// one place" would also be true of a scan that matched nothing at all.
    func testTheAuthorizationScanFindsTheTransportsThatREALLYAuthenticate() throws {
        let found = try filesSettingAuthorization()
        XCTAssertTrue(found.contains("VaultTransport.swift"), "the vault's own transport must be found")
        XCTAssertTrue(found.contains("ProgressTransport.swift"))
        XCTAssertFalse(found.isEmpty, "a probe that finds nothing proves nothing")
    }

    // MARK: - A10 · the shell still opens no sockets

    private func filesUsingURLSession(in target: String) throws -> [String] {
        let root = sources.appendingPathComponent(target)
        var found: [String] = []
        let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        while let url = enumerator?.nextObject() as? URL {
            guard url.pathExtension == "swift" else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            if text.contains("URLSession.shared") || text.contains("URLSession(")
                || text.contains(".dataTask(") {
                found.append(url.lastPathComponent)
            }
        }
        return found.sorted()
    }

    /// This feature adds a transport and must not add it to the shell. The rule
    /// is what makes a wedged or force-quit window unable to damage work in
    /// flight, and its whole value is that it has no exceptions.
    func testTheShellTargetsStillOpenNoSocketsAfterThisFeature() throws {
        for target in ["AppMain", "DossierUI"] {
            XCTAssertEqual(try filesUsingURLSession(in: target), [],
                           "\(target) records intents and reads status; the host is what makes requests")
        }
    }

    func testTheSocketScanFindsTheVaultTransportItself() throws {
        XCTAssertTrue(try filesUsingURLSession(in: "DossierRunLifecycle").contains("VaultTransport.swift"))
    }

    // MARK: - The routes this feature is built against

    /// Asserted as the paths the transport calls, so a re-route is a failing test
    /// rather than a quiet change. `apps/api` is out of this item's scope at 0
    /// diff lines, and these are the three routes that must keep working.
    func testTheThreeRoutesAreTheOnesTheServerExposes() throws {
        let text = try String(
            contentsOf: sources.appendingPathComponent("DossierRunLifecycle/Host/VaultTransport.swift"),
            encoding: .utf8
        )
        XCTAssertTrue(text.contains("/v1/vault"))
        XCTAssertTrue(text.contains("method: \"PUT\""), "deposit is a PUT, not a POST")
        XCTAssertTrue(text.contains("method: \"DELETE\""))
        XCTAssertTrue(text.contains("method: \"GET\""))
    }
}
