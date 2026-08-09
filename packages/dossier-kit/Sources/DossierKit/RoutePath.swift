import Foundation

/// How an identifier becomes one segment of a URL path.
///
/// This lives in the kit rather than on either client because the Mac and the
/// phone build URLs for the **same routes from the same identifiers**, and until
/// this file existed nothing asserted they agreed: `DOS-macos-progress` narrowed
/// the set on its own side and `apps/ios` kept the original, which is the drift
/// a copied rule invites and a shared one cannot have.
public enum RoutePath {

    /// One path SEGMENT, which is stricter than one path.
    ///
    /// `.urlPathAllowed` permits `/`, so encoding a run id with it leaves a
    /// `../` free to rewrite the route — `v1/runs/../devices/me/progress` is a
    /// different endpoint from the one the caller means. A run id is one segment
    /// and is encoded as one.
    ///
    /// **Assign the result into `URLComponents.percentEncodedPath`, never into
    /// `URL.appendingPathComponent`.** That method re-encodes the `%` of an
    /// escape that is already there, so `a/b` arrives as `a%252Fb` — which a
    /// server reads as the literal five characters `a%2Fb`, a different wrong
    /// route rather than a right one. Narrowing the character set without
    /// changing the assembly fixes nothing, and it fails no test of this
    /// function, which is why the caution is recorded beside the rule it
    /// belongs to.
    public static func segment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    /// `.urlPathAllowed` less the separator. Computed once: `CharacterSet`
    /// subtraction is not free and this runs per request.
    private static let allowed: CharacterSet = {
        var set = CharacterSet.urlPathAllowed
        set.remove(charactersIn: "/")
        return set
    }()

    /// The table both platforms are held to.
    ///
    /// The same device this repo already uses to pin Swift to TypeScript
    /// (`packages/contract/src/*.fixtures.json`), applied to a pin that crosses
    /// two Swift platforms instead of two languages: `DossierKitTests` asserts
    /// the rule, and the Mac's and the phone's suites each assert their own
    /// **final URL** over these rows. A surface that stops calling `segment`, or
    /// that reintroduces `appendingPathComponent`, fails its own suite.
    public struct EncodingFixture: Sendable, Equatable {
        public let raw: String
        public let encoded: String
        /// Why this row is in the table — read out in assertion failures.
        public let note: String

        public init(raw: String, encoded: String, note: String) {
            self.raw = raw
            self.encoded = encoded
            self.note = note
        }
    }

    public static let encodingFixtures: [EncodingFixture] = [
        .init(
            raw: "../../v1/devices/me",
            encoded: "..%2F..%2Fv1%2Fdevices%2Fme",
            note: "the traversal that rewrites the route"
        ),
        .init(raw: "a/b", encoded: "a%2Fb", note: "a plain separator"),
        .init(
            raw: "run 1",
            encoded: "run%201",
            note: "escaped exactly once, with no separator anywhere in it"
        ),
        .init(raw: "a?b", encoded: "a%3Fb", note: "a query cannot be started from a segment"),
        .init(raw: "a#b", encoded: "a%23b", note: "nor a fragment"),
        .init(raw: "run-1", encoded: "run-1", note: "the negative control: an ordinary id is untouched"),
    ]
}
