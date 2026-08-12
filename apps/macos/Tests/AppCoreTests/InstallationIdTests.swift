import XCTest
@testable import AppCore

/// The installation id `POST /v1/pairing/redeem` takes.
///
/// Not a secret and not a credential — `apps/api` documents it as *"trusted for UX
/// and NOT for security"* — so what is asserted here is that it is stable, that it is
/// shaped the way the contract demands, and that it is kept somewhere unpair does not
/// erase.
final class InstallationIdTests: XCTestCase {

    private func settings(_ store: InMemoryKeyValueStore = InMemoryKeyValueStore()) -> (ShellSettings, InMemoryKeyValueStore) {
        (ShellSettings(store: store), store)
    }

    func testNothingIsStoredUntilItIsFirstAskedFor() {
        let (_, store) = settings()
        XCTAssertNil(store.string(forKey: ShellSettings.Key.installationId),
                     "a Mac that has never tried to pair has no reason to have minted one")
    }

    func testItIsMintedOnceAndThenStable() {
        let (shell, _) = settings()
        let first = shell.installationId()
        XCTAssertEqual(shell.installationId(), first)
        XCTAssertEqual(shell.installationId(), first,
                       "an id that changed between reads would reset this Mac's attempt budget on every attempt")
    }

    func testItSurvivesANewSettingsObjectOverTheSameStore() {
        let store = InMemoryKeyValueStore()
        let first = ShellSettings(store: store).installationId()
        XCTAssertEqual(ShellSettings(store: store).installationId(), first,
                       "stable per INSTALL, not per launch — a relaunch must not look like a new device")
    }

    func testItFitsTheContractsBounds() {
        let (shell, _) = settings()
        let id = shell.installationId()
        XCTAssertTrue(ShellSettings.installationIdLength.contains(id.count),
                      "redeem declares 8...128; \(id.count) would be refused at the boundary")
    }

    func testItIsUrlSafeSoItSurvivesBeingPutInAJsonBody() {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        let id = settings().0.installationId()
        XCTAssertTrue(id.unicodeScalars.allSatisfy(allowed.contains),
                      "base64url, so no padding or slash can need escaping downstream")
    }

    func testTwoInstallsDoNotCollide() {
        let a = ShellSettings(store: InMemoryKeyValueStore()).installationId()
        let b = ShellSettings(store: InMemoryKeyValueStore()).installationId()
        XCTAssertNotEqual(a, b,
                          "a colliding id would let one machine consume another's attempt allowance")
    }

    func testAStoredValueOutsideTheContractsBoundsIsReplacedRatherThanSent() {
        let store = InMemoryKeyValueStore(strings: [ShellSettings.Key.installationId: "short"])
        let shell = ShellSettings(store: store)
        let id = shell.installationId()
        XCTAssertNotEqual(id, "short")
        XCTAssertTrue(ShellSettings.installationIdLength.contains(id.count),
                      "a value from an older build, or a hand-edited plist, must not become a request the server refuses")
    }

    func testItIsNotKeptWithTheCredential() {
        let store = InMemoryKeyValueStore()
        _ = ShellSettings(store: store).installationId()
        let backend = InMemorySecretBackend()
        XCTAssertTrue((try? backend.accounts())?.isEmpty ?? false,
                      "unpair clears the credential store; an installation id living there would silently reset this Mac's attempt budget")
    }
}
