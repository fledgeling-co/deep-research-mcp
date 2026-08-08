import CryptoKit
import XCTest

@testable import DossierTypefaces

/// AC1 and AC2: the files are here, they are the files that were licensed, and the
/// licence check that was recorded is re-run rather than trusted.
///
/// `PROVENANCE.md` is the source of truth for this suite, not a description of it.
/// A font swapped, re-compressed or refreshed from upstream without updating that
/// record fails here — which is the point, because the whole brief exists because
/// a design document said "bundle three fonts" and nobody could check whether it
/// had happened.
final class ProvenanceTests: XCTestCase {
    /// The package root, found from this file rather than from a working directory
    /// so it does not depend on where `swift test` was invoked.
    private static var packageRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // DossierTypefacesTests
            .deletingLastPathComponent()  // Tests
            .deletingLastPathComponent()  // packages/typefaces
    }

    private static var provenanceURL: URL { packageRoot.appendingPathComponent("PROVENANCE.md") }
    private static var vendorRoot: URL {
        packageRoot.appendingPathComponent("Sources/DossierTypefaces")
    }
    private static var resourcesRoot: URL { vendorRoot.appendingPathComponent("Resources") }

    /// One row of `PROVENANCE.md`'s file table.
    private struct Record {
        let relativePath: String
        let bytes: Int
        let sha256: String
    }

    private func records() throws -> [Record] {
        let text = try String(contentsOf: Self.provenanceURL, encoding: .utf8)
        var out: [Record] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let cells = line.split(separator: "|", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }
            guard cells.count >= 5 else { continue }
            let path = cells[1].trimmingCharacters(in: CharacterSet(charactersIn: "`"))
            let digest = cells[3].trimmingCharacters(in: CharacterSet(charactersIn: "`"))
            guard path.contains("/"), digest.count == 64,
                  digest.allSatisfy({ $0.isHexDigit }),
                  let bytes = Int(cells[2].replacingOccurrences(of: ",", with: ""))
            else { continue }
            out.append(Record(relativePath: path, bytes: bytes, sha256: digest))
        }
        return out
    }

    private func sha256(of url: URL) throws -> String {
        let data = try Data(contentsOf: url)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func testProvenanceRecordsEveryVendoredFile() throws {
        let recorded = Set(try records().map(\.relativePath))
        var found: Set<String> = []
        for subdirectory in ["Resources/Fonts", "Resources/Licences", "Resources/Upstream", "WebOnly"] {
            let directory = Self.vendorRoot.appendingPathComponent(subdirectory)
            let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
            for name in names where !name.hasPrefix(".") {
                found.insert("\(subdirectory)/\(name)")
            }
        }
        XCTAssertEqual(
            found, recorded,
            "PROVENANCE.md and the vendored files disagree. Unrecorded: \(found.subtracting(recorded)). Missing: \(recorded.subtracting(found))"
        )
    }

    func testEveryVendoredFileMatchesItsRecordedDigest() throws {
        let all = try records()
        XCTAssertGreaterThanOrEqual(all.count, 14, "PROVENANCE.md's table did not parse")
        for record in all {
            let url = Self.vendorRoot.appendingPathComponent(record.relativePath)
            let data = try Data(contentsOf: url)
            XCTAssertEqual(data.count, record.bytes, "size differs for \(record.relativePath)")
            XCTAssertEqual(try sha256(of: url), record.sha256, "SHA-256 differs for \(record.relativePath)")
        }
    }

    /// The file inside the resource bundle — the one that actually ships — is the
    /// file that was hashed. A build step that rewrote a resource on its way into
    /// the bundle would make every check above true of something nobody installs.
    func testBundledCopiesMatchTheVendoredSources() throws {
        for url in BundledTypefaces.registeredFontURLs() + BundledTypefaces.licenceURLs() {
            let subdirectory = url.deletingLastPathComponent().lastPathComponent
            let source = Self.resourcesRoot
                .appendingPathComponent(subdirectory)
                .appendingPathComponent(url.lastPathComponent)
            XCTAssertEqual(
                try sha256(of: url), try sha256(of: source),
                "the bundled \(url.lastPathComponent) is not the vendored one"
            )
        }
    }

    /// AC2. SIL OFL 1.1 defines a Reserved Font Name as a name specified as such
    /// *after the copyright statement*. None of these three declares one, and that
    /// is what lets the web's subset builds keep the family names (OFL §3 restricts
    /// RFNs in a Modified Version, and a subset is a Modified Version).
    ///
    /// So the check is: the phrase appears exactly once — in the definitions — and
    /// never in the copyright line. If a licence refresh ever introduces one, this
    /// fails instead of the naming quietly becoming wrong.
    func testNoFamilyDeclaresAReservedFontName() throws {
        let urls = BundledTypefaces.licenceURLs()
        XCTAssertEqual(urls.count, 3)
        for url in urls {
            let text = try String(contentsOf: url, encoding: .utf8)
            let occurrences = text.components(separatedBy: "Reserved Font Name").count - 1
            XCTAssertEqual(
                occurrences, 1,
                "\(url.lastPathComponent) mentions Reserved Font Name \(occurrences) times; 1 is the definition, more means one is declared"
            )
            let firstLine = text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
            XCTAssertFalse(
                firstLine.contains("Reserved Font Name"),
                "\(url.lastPathComponent)'s copyright line declares a Reserved Font Name"
            )
            XCTAssertTrue(
                firstLine.hasPrefix("Copyright "),
                "\(url.lastPathComponent) does not open with a copyright statement"
            )
            XCTAssertTrue(
                text.contains("SIL OPEN FONT LICENSE Version 1.1"),
                "\(url.lastPathComponent) is not OFL 1.1"
            )
        }
    }

    /// The licences ship inside the app, not only in the repository — OFL §2.
    func testLicencesAreInTheResourceBundle() {
        for url in BundledTypefaces.licenceURLs() {
            XCTAssertTrue(
                FileManager.default.fileExists(atPath: url.path),
                "\(url.lastPathComponent) is not in the resource bundle"
            )
        }
    }
}
