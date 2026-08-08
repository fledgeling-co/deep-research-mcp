import CryptoKit
import Foundation

#if canImport(CommonCrypto)
import CommonCrypto
#endif

/// Opening — and producing — the sealed provider keys `DOS-cloud-sync` syncs.
///
/// The TypeScript side is `packages/contract/src/sync-crypto.ts`, and both read
/// `packages/contract/src/sync.fixtures.json` so the two are pinned to each
/// other rather than each to itself (CP §6.10). That is not ceremony: two AEAD
/// implementations that disagree by one byte of additional data produce a
/// second Mac that cannot open what the first one sealed, and each suite would
/// pass on its own the whole time.
///
/// **Nothing here ever writes a plaintext anywhere but the caller's hands.**
/// `SealedSecret` has no plaintext field, `open` returns a value rather than
/// storing one, and there is no logging in this file at all — a secret in a log
/// line is a secret that has leaked, whatever the log level.
public enum SyncSeal {

    // MARK: - Parameters

    /// Mirrors `SEALED_SECRET_VERSION`.
    public static let version = 1
    /// Mirrors `SEALED_KDF`.
    public static let kdf = "pbkdf2-sha256"
    /// Mirrors `SEALED_KDF_ITERATIONS`. The OWASP floor for PBKDF2-SHA256.
    public static let iterations = 600_000
    public static let saltBytes = 32
    public static let nonceBytes = 12
    private static let keyBytes = 32
    private static let tagBytes = 16

    // MARK: - Errors

    public enum SealError: Error, Equatable {
        case emptyPassphrase
        case badKeyLength
        case badNonceLength
        case kdfFailed
    }

    /// A wrong passphrase and a tampered box are indistinguishable — GCM cannot
    /// tell you which — so they are one case, and it is a case rather than a
    /// `nil`. A `nil` invites a caller to read "could not open" as "no key set",
    /// which silently drops a device back into a first-run state.
    public enum OpenResult: Equatable {
        case opened(String)
        case badKeyOrTampered
    }

    // MARK: - Key derivation

    /// Passphrase + salt -> the 32-byte AES key.
    ///
    /// NFKC-normalised, matching the TypeScript side. Without it a passphrase
    /// containing `é` typed on a Mac and typed on a phone derives two different
    /// keys, and the second device reports every box as tampered.
    ///
    /// Derive ONCE and seal several keys with the result: 600,000 iterations is
    /// real CPU time, and doing it per provider makes turning sync on feel
    /// broken.
    public static func deriveKey(
        passphrase: String,
        saltB64u: String,
        iterations: Int = SyncSeal.iterations
    ) throws -> SymmetricKey {
        guard !passphrase.isEmpty else { throw SealError.emptyPassphrase }
        guard let salt = Data(base64urlEncoded: saltB64u), !salt.isEmpty else {
            throw SealError.kdfFailed
        }
        let normalised = Array(passphrase.precomposedStringWithCompatibilityMapping.utf8)

        var derived = [UInt8](repeating: 0, count: keyBytes)
        let status = salt.withUnsafeBytes { saltBuffer -> Int32 in
            guard let saltBase = saltBuffer.bindMemory(to: UInt8.self).baseAddress else {
                return Int32(kCCParamError)
            }
            return normalised.withUnsafeBufferPointer { passwordBuffer -> Int32 in
                guard let passwordBase = passwordBuffer.baseAddress else { return Int32(kCCParamError) }
                return passwordBase.withMemoryRebound(to: CChar.self, capacity: normalised.count) { chars in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        chars, normalised.count,
                        saltBase, salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                        UInt32(iterations),
                        &derived, derived.count
                    )
                }
            }
        }
        guard status == kCCSuccess else { throw SealError.kdfFailed }
        return SymmetricKey(data: Data(derived))
    }

    public static func newSalt() -> String {
        var bytes = [UInt8](repeating: 0, count: saltBytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64urlEncodedString()
    }

    // MARK: - Additional authenticated data

    /// `v|kdf|iterations|salt`, UTF-8.
    ///
    /// Byte-identical to `sealAad` in `sync-crypto.ts`, and pinned by the
    /// fixture. These parameters travel in the clear because a second Mac needs
    /// them to derive the same key — which also means an attacker who controls
    /// the server can rewrite them. Binding them into the tag is what turns a
    /// downgrade to `iterations: 1` from invisible into a failed open.
    public static func aad(version: Int, kdf: String, iterations: Int, salt: String) -> Data {
        Data("\(version)|\(kdf)|\(iterations)|\(salt)".utf8)
    }

    // MARK: - Seal / open

    public static func seal(
        _ plaintext: String,
        key: SymmetricKey,
        saltB64u: String,
        nonce: Data? = nil,
        iterations: Int = SyncSeal.iterations
    ) throws -> SealedSecret {
        guard key.bitCount == keyBytes * 8 else { throw SealError.badKeyLength }

        let nonceData: Data
        if let nonce {
            guard nonce.count == nonceBytes else { throw SealError.badNonceLength }
            nonceData = nonce
        } else {
            var bytes = [UInt8](repeating: 0, count: nonceBytes)
            _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
            nonceData = Data(bytes)
        }

        let header = aad(version: version, kdf: kdf, iterations: iterations, salt: saltB64u)
        let box = try AES.GCM.seal(
            Data(plaintext.utf8),
            using: key,
            nonce: try AES.GCM.Nonce(data: nonceData),
            authenticating: header
        )

        // Ciphertext followed by the tag — the same layout `sync-crypto.ts`
        // writes and the same one `AES.GCM.SealedBox(combined:)` reads, minus
        // the nonce, which travels in its own field.
        return SealedSecret(
            v: version,
            kdf: kdf,
            iterations: iterations,
            salt: saltB64u,
            nonce: nonceData.base64urlEncodedString(),
            box: (box.ciphertext + box.tag).base64urlEncodedString()
        )
    }

    public static func open(_ secret: SealedSecret, key: SymmetricKey) -> OpenResult {
        guard key.bitCount == keyBytes * 8,
              secret.v == version,
              secret.kdf == kdf,
              let combined = Data(base64urlEncoded: secret.box),
              // `>=`, not `>`. A box of exactly the tag length is a valid EMPTY
              // ciphertext; the TypeScript side had this as `<=` and reported a
              // legitimately-empty secret as tampered, blaming the user's
              // passphrase for a bug in a length guard.
              combined.count >= tagBytes,
              let nonceData = Data(base64urlEncoded: secret.nonce),
              nonceData.count == nonceBytes
        else { return .badKeyOrTampered }

        let ciphertext = combined.prefix(combined.count - tagBytes)
        let tag = combined.suffix(tagBytes)
        let header = aad(
            version: secret.v,
            kdf: secret.kdf,
            iterations: secret.iterations,
            salt: secret.salt
        )

        do {
            let box = try AES.GCM.SealedBox(
                nonce: try AES.GCM.Nonce(data: nonceData),
                ciphertext: ciphertext,
                tag: tag
            )
            // The tag is verified inside `open`, so nothing partial can escape:
            // there is no plaintext to return until this line has succeeded.
            let plain = try AES.GCM.open(box, using: key, authenticating: header)
            guard let text = String(data: plain, encoding: .utf8) else { return .badKeyOrTampered }
            return .opened(text)
        } catch {
            return .badKeyOrTampered
        }
    }
}

// MARK: - Wire shapes

/// The Swift mirror of `sealedSecretSchema`.
///
/// **There is no plaintext property and no initialiser that takes one.** The
/// TypeScript schema is `.strict()` for the same reason: the guarantee that a
/// key never travels in the clear should be a property of the type, not of
/// whoever reviews the next change. `apps/macos` already builds its design
/// rules this way — `MeterStyle` has no red case — and this is the same move
/// applied to the most sensitive payload in the product.
public struct SealedSecret: Codable, Equatable, Sendable {
    public let v: Int
    public let kdf: String
    public let iterations: Int
    public let salt: String
    public let nonce: String
    public let box: String

    public init(v: Int, kdf: String, iterations: Int, salt: String, nonce: String, box: String) {
        self.v = v
        self.kdf = kdf
        self.iterations = iterations
        self.salt = salt
        self.nonce = nonce
        self.box = box
    }
}

/// One synced value, with what the merge needs.
///
/// `deviceId` is the tiebreak rather than provenance decoration — see
/// `SyncEnvelope.merged(with:)`.
public struct VersionedValue: Codable, Equatable, Sendable {
    public let value: String
    public let updatedAt: Int
    public let deviceId: String

    public init(value: String, updatedAt: Int, deviceId: String) {
        self.value = value
        self.updatedAt = updatedAt
        self.deviceId = deviceId
    }
}

public struct SealedEntry: Codable, Equatable, Sendable {
    public let secret: SealedSecret
    public let updatedAt: Int
    public let deviceId: String

    public init(secret: SealedSecret, updatedAt: Int, deviceId: String) {
        self.secret = secret
        self.updatedAt = updatedAt
        self.deviceId = deviceId
    }
}

/// The Swift mirror of `syncEnvelopeSchema`, and of `mergeSyncState`.
///
/// The merge lives on both sides because the Mac reconciles what it fetched
/// with what it has before it writes, and a Mac that used a different rule from
/// the server would converge on different values on different machines — which
/// is exactly what acceptance A4 exists to rule out.
public struct SyncEnvelope: Codable, Equatable, Sendable {
    public let v: Int
    public var fields: [String: VersionedValue]
    public var keys: [String: SealedEntry]

    public init(v: Int = 1, fields: [String: VersionedValue] = [:], keys: [String: SealedEntry] = [:]) {
        self.v = v
        self.fields = fields
        self.keys = keys
    }

    /// Later `updatedAt` wins; on a tie the smaller `deviceId` wins.
    ///
    /// The tiebreak makes the merge a pure function of its inputs. Without it,
    /// two writes carrying the same millisecond converge on whichever arrived
    /// first, which differs per replica and per retry — so the same two edits
    /// produce different answers on two Macs.
    private static func winner<T>(
        _ a: T, _ b: T, at: (T) -> Int, by: (T) -> String
    ) -> T {
        if at(a) != at(b) { return at(a) > at(b) ? a : b }
        if by(a) == by(b) { return a }
        return by(a) < by(b) ? a : b
    }

    public func merged(with other: SyncEnvelope) -> SyncEnvelope {
        var fields = self.fields
        for (id, incoming) in other.fields {
            fields[id] = fields[id].map {
                Self.winner($0, incoming, at: \.updatedAt, by: \.deviceId)
            } ?? incoming
        }

        var keys = self.keys
        for (id, incoming) in other.keys {
            keys[id] = keys[id].map {
                Self.winner($0, incoming, at: \.updatedAt, by: \.deviceId)
            } ?? incoming
        }

        return SyncEnvelope(v: 1, fields: fields, keys: keys)
    }
}

// MARK: - base64url

/// `Data` <-> base64url, unpadded — what `Buffer.toString('base64url')` emits.
///
/// Hand-rolled because Foundation has no base64url, and standard base64 differs
/// in exactly the two characters that appear in roughly one string in sixteen:
/// a decoder that got this wrong would work on most fixtures and fail on some
/// users' keys, which is the worst possible failure distribution.
extension Data {
    init?(base64urlEncoded text: String) {
        var padded = text.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = padded.count % 4
        if remainder > 0 { padded += String(repeating: "=", count: 4 - remainder) }
        guard let data = Data(base64Encoded: padded) else { return nil }
        self = data
    }

    func base64urlEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
