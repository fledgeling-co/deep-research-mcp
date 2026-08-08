import Foundation

/// The pairing code: the one string a user reads aloud across a room.
///
/// This is the Swift half of `packages/contract`'s `pairing-code.ts`. The two
/// exist because the product has one protocol and two transports: a phone can
/// redeem against `apps/api`, or directly against the Mac that will run the
/// job, with no account and no server in between. A divergence between those
/// two implementations is not a cosmetic inconsistency — it is a security
/// hole, because the free path would be enforcing a different rule from the
/// paid one. `PairingParityTests` pins both to the same literals.
public enum PairingCode {
    /// 28 symbols. Excludes every pair a person mishears or misreads when the
    /// code is spoken across a room or squinted at on another screen:
    /// `0`/`O`, `1`/`I`/`L`, `5`/`S`, `U` (sounds like `V`), `Z` (looks like `2`).
    public static let alphabet = "23456789ABCDEFGHJKMNPQRTVWXY"

    public static let length = 9
    public static let groupSize = 3

    /// The separator the mocks display between groups: `K7M · 4QP · 92X`.
    public static let separator = " · "

    /// log2(28) * 9 ≈ 43.3 bits — about 1.1e13 possibilities.
    ///
    /// Entropy is deliberately NOT the control. The controls are the
    /// five-minute TTL and the five-attempt lockout in `PairingPolicy`. This
    /// number is here so a reviewer can check the arithmetic rather than take
    /// the claim on trust.
    public static var entropyBits: Double {
        Double(length) * log2(Double(alphabet.count))
    }

    /// Generate a code from an injected source of uniform integers.
    ///
    /// The default is `SystemRandomNumberGenerator`, which is cryptographically
    /// secure on Apple platforms. Swift's `Int.random(in:using:)` is uniform
    /// over the range, so there is no modulo bias to introduce over the
    /// 28-symbol alphabet — the trap the TypeScript side avoids by using
    /// `crypto.randomInt` rather than a byte modulo.
    public static func generate<G: RandomNumberGenerator>(using generator: inout G) -> String {
        let symbols = Array(alphabet)
        var out = ""
        out.reserveCapacity(length)
        for _ in 0..<length {
            out.append(symbols[Int.random(in: 0..<symbols.count, using: &generator)])
        }
        return out
    }

    public static func generate() -> String {
        var generator = SystemRandomNumberGenerator()
        return generate(using: &generator)
    }

    /// What a user typed becomes what was issued.
    ///
    /// Upper-cases and drops everything outside the alphabet, so `k7m 4qp-92x`,
    /// `K7M · 4QP · 92X` and `K7M4QP92X` are the same code. Without this a user
    /// who copied the displayed form off the screen would be told they got it
    /// wrong and would burn one of five attempts on our own formatting.
    public static func normalise(_ input: String) -> String {
        let allowed = Set(alphabet)
        return String(input.uppercased().filter { allowed.contains($0) })
    }

    /// `K7M4QP92X` -> `K7M · 4QP · 92X`. Display only; never compared.
    public static func format(_ code: String) -> String {
        stride(from: 0, to: code.count, by: groupSize)
            .map { start -> String in
                let from = code.index(code.startIndex, offsetBy: start)
                let to = code.index(from, offsetBy: min(groupSize, code.count - start))
                return String(code[from..<to])
            }
            .joined(separator: separator)
    }

    /// True when the normalised form is exactly nine in-alphabet characters.
    public static func isWellFormed(_ code: String) -> Bool {
        code.count == length && normalise(code) == code
    }
}
