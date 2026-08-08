import Foundation

/// The one place bytes leave this Mac.
///
/// `apps/macos` had **no networking at all** before this feature — `grep -rn
/// 'URLSession\|URLRequest' apps/macos` returned nothing — so cloud sync is not
/// adding a request to an existing stream. It is opening the first one, and the
/// gate is what makes acceptance A1 provable rather than asserted:
///
///   With sync off there is not a redacted request. There is no request.
///
/// ## Why there is a scanner as well as a type
///
/// `SealedSecret` has no plaintext field, and the envelope's key map can hold
/// nothing else, so a plaintext key cannot be *represented* in an outbound body.
/// That guarantee stops at the module boundary. It does not stop a future change
/// serialising some other object down this path, and it does not stop a
/// debugging convenience becoming permanent.
///
/// So every body is scanned against every secret currently in the Keychain
/// before it goes out, and a match refuses the send. This is the belt; the type
/// is the braces.
///
/// ## The scanner is negatively controlled
///
/// A scanner nobody has watched fail is not a check. `SyncGateTests` hands the
/// gate a body that DOES contain a key and asserts the refusal, before any test
/// trusts a clean pass. This fleet learned the lesson from a contrast filter
/// that excluded by name the one pair it should have failed on, and hid a real
/// 3.95:1 defect through two sweeps.
public enum SyncGate {

    public enum Refusal: Error, Equatable {
        /// Sync is off. The body was never built into a request.
        case syncIsOff
        /// The disclosure sheet has not been confirmed for this device yet.
        case notDisclosed
        /// A plaintext secret was found in an outbound body. Names the provider,
        /// never the key.
        case plaintextSecretFound(provider: String)
    }

    /// A record of one attempted egress, for the suite and for the row's state.
    public struct Attempt: Equatable, Sendable {
        public let allowed: Bool
        public let byteCount: Int

        public init(allowed: Bool, byteCount: Int) {
            self.allowed = allowed
            self.byteCount = byteCount
        }
    }

    /// Decide whether a body may leave.
    ///
    /// `secrets` is a provider -> plaintext map read from the Keychain at call
    /// time rather than cached: a key added a second ago must be scanned for,
    /// and a cache is how the newest key becomes the one that leaks.
    ///
    /// The comparison is a plain substring search on the serialised body. It is
    /// deliberately cheap and deliberately over-eager — a false positive refuses
    /// a sync, which is recoverable and visible; a false negative uploads a key,
    /// which is neither.
    public static func inspect(
        body: Data,
        secrets: [String: String],
        syncEnabled: Bool,
        disclosureConfirmed: Bool
    ) -> Result<Attempt, Refusal> {
        guard syncEnabled else { return .failure(.syncIsOff) }
        guard disclosureConfirmed else { return .failure(.notDisclosed) }

        // Latin-1 rather than UTF-8: `String(data:encoding:.utf8)` returns nil
        // on any byte sequence that is not valid UTF-8, and a nil there would
        // silently skip the scan for exactly the malformed body most worth
        // scanning. ISO-8859-1 decodes every possible byte, so the scan always
        // runs.
        let haystack = String(data: body, encoding: .isoLatin1) ?? ""

        for (provider, secret) in secrets.sorted(by: { $0.key < $1.key }) {
            let trimmed = secret.trimmingCharacters(in: .whitespacesAndNewlines)
            // A very short "secret" would match half the alphabet and refuse
            // every sync. Four characters is the shortest thing worth treating
            // as key material, and it is also the length the masked display
            // already reveals.
            guard trimmed.count >= 4 else { continue }
            if haystack.contains(trimmed) {
                return .failure(.plaintextSecretFound(provider: provider))
            }
            // Also catch a key that was base64'd on its way into the body — a
            // JSON encoder handed raw Data does exactly this, and the substring
            // search above would not see it.
            let encoded = Data(trimmed.utf8).base64EncodedString()
            if haystack.contains(encoded) {
                return .failure(.plaintextSecretFound(provider: provider))
            }
        }

        return .success(Attempt(allowed: true, byteCount: body.count))
    }

    /// The sentence the row shows when a send was refused.
    ///
    /// Never contains the key, the provider's key material, or the body. It
    /// names which provider so the user can act, and stops there.
    public static func refusalMessage(_ refusal: Refusal) -> String {
        switch refusal {
        case .syncIsOff:
            return "Cloud sync is off, so nothing was sent."
        case .notDisclosed:
            return "Nothing is uploaded until you have read what would be uploaded and turned sync on."
        case .plaintextSecretFound(let provider):
            return "Refused to send: the \(provider) key was about to leave this Mac unsealed. Nothing was sent."
        }
    }
}
