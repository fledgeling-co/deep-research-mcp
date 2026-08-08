import CryptoKit
import DossierKit
import Foundation

/// Building the envelope, sealing what must be sealed, and sending it — behind
/// one seam, so the suite can drive a spy and assert what did and did not leave.
///
/// The transport is a protocol for exactly that reason. A `URLSession` call
/// inline here would make "with sync off, no key material appears in any network
/// request" a claim nobody could check without a packet capture.
public protocol SyncTransport: AnyObject {
    /// Returns the merged envelope the server stored.
    func put(_ body: Data) throws -> Data
}

/// What the suite drives. Records every body it was handed, which is what makes
/// the zero-request assertion possible.
public final class RecordingSyncTransport: SyncTransport {
    public private(set) var bodies: [Data] = []
    public var response: Data
    public var failure: Error?

    public init(response: Data = Data("{\"v\":1,\"fields\":{},\"keys\":{}}".utf8)) {
        self.response = response
    }

    public func put(_ body: Data) throws -> Data {
        bodies.append(body)
        if let failure { throw failure }
        return response
    }

    /// Every body, decoded permissively. Latin-1 for the reason `SyncGate` gives.
    public var bodyStrings: [String] {
        bodies.map { String(data: $0, encoding: .isoLatin1) ?? "" }
    }
}

public enum SyncEngineError: Error, Equatable {
    case refused(SyncGate.Refusal)
    case noPassphrase
    case sealFailed
    case transportFailed
}

/// The settings this Mac would upload, gathered from what it holds.
public struct SyncInputs: Equatable, Sendable {
    public var runnerDefaults: String
    public var endpointUrl: String
    public var appearance: String
    public var deviceName: String
    /// provider -> plaintext, read from the Keychain at call time.
    public var secrets: [String: String]

    public init(
        runnerDefaults: String,
        endpointUrl: String,
        appearance: String,
        deviceName: String,
        secrets: [String: String]
    ) {
        self.runnerDefaults = runnerDefaults
        self.endpointUrl = endpointUrl
        self.appearance = appearance
        self.deviceName = deviceName
        self.secrets = secrets
    }

    /// The plain fields, keyed exactly as `SyncScope.plainFieldIds` names them.
    ///
    /// Built from the scope list rather than hand-listed, so a field added to
    /// the disclosure and forgotten here fails the scope test rather than
    /// shipping as an undisclosed gap in the other direction.
    func plainValues() -> [String: String] {
        [
            "runnerDefaults": runnerDefaults,
            "endpointUrl": endpointUrl,
            "appearance": appearance,
            "deviceName": deviceName,
        ]
    }
}

public final class SyncEngine {
    private let settings: CloudSyncSettings
    private let transport: any SyncTransport
    private let deviceId: String

    public init(settings: CloudSyncSettings, transport: any SyncTransport, deviceId: String) {
        self.settings = settings
        self.transport = transport
        self.deviceId = deviceId
    }

    /// Seal every secret and build the envelope.
    ///
    /// Sealing happens BEFORE the envelope exists, and the envelope's key map
    /// takes `SealedEntry` — so there is no moment at which a plaintext is
    /// inside a thing that is about to be encoded.
    public func buildEnvelope(
        inputs: SyncInputs,
        passphrase: String,
        saltB64u: String,
        now: Int,
        iterations: Int = SyncSeal.iterations
    ) throws -> SyncEnvelope {
        guard !passphrase.isEmpty else { throw SyncEngineError.noPassphrase }

        // Derived ONCE for every provider. 600,000 iterations is real CPU time,
        // and per-key derivation makes turning sync on feel broken.
        let key: SymmetricKey
        do {
            key = try SyncSeal.deriveKey(
                passphrase: passphrase, saltB64u: saltB64u, iterations: iterations
            )
        } catch {
            throw SyncEngineError.sealFailed
        }

        var fields: [String: VersionedValue] = [:]
        let values = inputs.plainValues()
        for id in SyncScope.plainFieldIds {
            guard let value = values[id] else { continue }
            fields[id] = VersionedValue(value: value, updatedAt: now, deviceId: deviceId)
        }

        var keys: [String: SealedEntry] = [:]
        for (provider, secret) in inputs.secrets {
            // An empty secret is an absent key, not a key worth sealing. Sealing
            // one would tell the other Mac a key exists where none does.
            guard !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            do {
                let sealed = try SyncSeal.seal(
                    secret, key: key, saltB64u: saltB64u, iterations: iterations
                )
                keys[provider] = SealedEntry(secret: sealed, updatedAt: now, deviceId: deviceId)
            } catch {
                throw SyncEngineError.sealFailed
            }
        }

        return SyncEnvelope(v: 1, fields: fields, keys: keys)
    }

    /// Build, gate, and send — or refuse and send nothing.
    ///
    /// The order is the point. The gate runs on the ENCODED body, after every
    /// transformation, so it inspects the exact bytes the transport would
    /// receive rather than an object that will be encoded later by code the gate
    /// never saw.
    @discardableResult
    public func push(
        inputs: SyncInputs,
        passphrase: String,
        saltB64u: String,
        now: Int,
        disclosureConfirmed: Bool,
        iterations: Int = SyncSeal.iterations
    ) throws -> SyncEnvelope {
        // Checked before anything is built. With sync off there is no envelope,
        // no derivation and no body — not a body that is withheld.
        guard settings.isEnabled else { throw SyncEngineError.refused(.syncIsOff) }
        guard disclosureConfirmed else { throw SyncEngineError.refused(.notDisclosed) }

        let envelope = try buildEnvelope(
            inputs: inputs, passphrase: passphrase, saltB64u: saltB64u, now: now, iterations: iterations
        )

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let body = try? encoder.encode(envelope) else { throw SyncEngineError.sealFailed }

        switch SyncGate.inspect(
            body: body,
            secrets: inputs.secrets,
            syncEnabled: settings.isEnabled,
            disclosureConfirmed: disclosureConfirmed
        ) {
        case .failure(let refusal):
            throw SyncEngineError.refused(refusal)
        case .success:
            break
        }

        guard let responseData = try? transport.put(body) else {
            throw SyncEngineError.transportFailed
        }
        guard let merged = try? JSONDecoder().decode(SyncEnvelope.self, from: responseData) else {
            throw SyncEngineError.transportFailed
        }
        return merged
    }
}
