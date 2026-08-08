import XCTest
@testable import DossierRunners

/// These run against a real temporary directory rather than a fake filesystem.
/// The symlink handling and the atomic swap are the parts worth testing for real —
/// a fake `FileManager` would only prove the fake agrees with itself.
final class SkillInstallTests: XCTestCase {
    private var sandbox: URL!
    private var home: URL!
    private var sourceRoot: URL!
    private var installer: SkillInstaller!

    override func setUpWithError() throws {
        sandbox = FileManager.default.temporaryDirectory
            .appendingPathComponent("dossier-skill-tests-\(UUID().uuidString)", isDirectory: true)
        home = sandbox.appendingPathComponent("home", isDirectory: true)
        sourceRoot = sandbox.appendingPathComponent("source/dossier-report", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        try write("SKILL.md", "---\nname: dossier-report\n---\n# Publishing a research page\n")
        try write("references/evidence.md", "225 sources across five backends\n")
        try write("scripts/audit_page.py", "print('audit')\n")

        installer = SkillInstaller(
            source: SkillSource(root: sourceRoot),
            home: home,
            fileManager: .default
        )
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: sandbox)
    }

    private func write(_ relative: String, _ contents: String) throws {
        let url = sourceRoot.appendingPathComponent(relative)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true
        )
        try contents.write(to: url, atomically: true, encoding: .utf8)
    }

    // MARK: - the three targets, measured on disk

    func testTheThreeTargetsAreTheThreeCLIConfigDirectories() {
        XCTAssertEqual(SkillTargetID.claude.skillsDirectory, ".claude/skills")
        XCTAssertEqual(SkillTargetID.codex.skillsDirectory, ".codex/skills")
        XCTAssertEqual(SkillTargetID.cursor.skillsDirectory, ".cursor/skills")
    }

    /// `~/.cursor/skills-cursor/` is Cursor's own bundled set. Writing there would
    /// put a Dossier skill inside the vendor's directory.
    func testCursorsOwnBundledSetIsNeverATarget() {
        for target in SkillTargetID.allCases {
            XCTAssertFalse(target.skillsDirectory.contains("skills-cursor"))
        }
    }

    // MARK: - install, and then not installing again

    func testAFreshInstallLandsEveryFile() throws {
        XCTAssertEqual(installer.state(of: .claude), .absent)
        XCTAssertEqual(try installer.install(into: .claude), .current)

        let installed = installer.directory(for: .claude)
        for relative in ["SKILL.md", "references/evidence.md", "scripts/audit_page.py"] {
            XCTAssertTrue(
                FileManager.default.fileExists(atPath: installed.appendingPathComponent(relative).path),
                "\(relative) did not land"
            )
        }
        XCTAssertEqual(installer.state(of: .claude), .current)
    }

    /// Idempotent means it writes nothing the second time, not that it writes the
    /// same thing twice. Asserted by modification date, because "the bytes are the
    /// same either way" would pass for a re-copy.
    func testReinstallingACurrentSkillWritesNothing() throws {
        try installer.install(into: .claude)
        let skill = installer.directory(for: .claude).appendingPathComponent("SKILL.md")
        let before = try FileManager.default.attributesOfItem(atPath: skill.path)[.modificationDate] as? Date

        XCTAssertEqual(try installer.install(into: .claude), .current)

        let after = try FileManager.default.attributesOfItem(atPath: skill.path)[.modificationDate] as? Date
        XCTAssertEqual(before, after)
    }

    func testInstallAllCoversEveryTarget() throws {
        let results = installer.installAll()
        XCTAssertEqual(results.count, SkillTargetID.allCases.count)
        for target in SkillTargetID.allCases {
            XCTAssertEqual(try results[target]?.get(), .current, "\(target) did not install")
        }
        XCTAssertTrue(installer.statusOfAll().allSatisfy { $0.state == .current })
    }

    // MARK: - out of date

    func testOneChangedByteInTheSourceFlipsCurrentToOutdated() throws {
        try installer.install(into: .cursor)
        XCTAssertEqual(installer.state(of: .cursor), .current)

        try write("SKILL.md", "---\nname: dossier-report\n---\n# Publishing a research page.\n")

        XCTAssertEqual(installer.state(of: .cursor), .outdated)
        XCTAssertEqual(installer.state(of: .cursor).chipTitle(for: .cursor), "Cursor — out of date")
        XCTAssertTrue(installer.state(of: .cursor).needsInstall)

        XCTAssertEqual(try installer.install(into: .cursor), .current)
    }

    /// A rename is a change. Hashing contents alone would call this "current".
    func testRenamingAFileFlipsTheDigest() throws {
        try installer.install(into: .codex)
        let source = sourceRoot.appendingPathComponent("references/evidence.md")
        try FileManager.default.moveItem(
            at: source, to: sourceRoot.appendingPathComponent("references/research.md")
        )
        XCTAssertEqual(installer.state(of: .codex), .outdated)
    }

    /// An edit to the INSTALLED copy also reads as out of date, because the
    /// installed tree is re-digested rather than trusting the recorded number.
    func testEditingTheInstalledCopyReadsAsOutdated() throws {
        try installer.install(into: .codex)
        let installed = installer.directory(for: .codex).appendingPathComponent("SKILL.md")
        try "tampered".write(to: installed, atomically: true, encoding: .utf8)
        XCTAssertEqual(installer.state(of: .codex), .outdated)
    }

    /// Finder rewrites `.DS_Store` whenever someone opens the folder. Counting it
    /// would make a perfectly current install report itself out of date.
    func testDSStoreDoesNotAffectTheDigest() throws {
        try installer.install(into: .claude)
        try "finder junk".write(
            to: sourceRoot.appendingPathComponent(".DS_Store"), atomically: true, encoding: .utf8
        )
        XCTAssertEqual(installer.state(of: .claude), .current)
    }

    // MARK: - the two states that refuse

    /// Measured on this machine: entries under `~/.claude/skills/` are commonly
    /// symlinks into a shared tree. Replacing one would silently detach every other
    /// tool pointing at the same source.
    func testASymlinkIsReportedLinkedAndNeverReplaced() throws {
        let shared = sandbox.appendingPathComponent("shared/dossier-report", isDirectory: true)
        try FileManager.default.createDirectory(at: shared, withIntermediateDirectories: true)
        try "shared".write(
            to: shared.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8
        )

        let destination = installer.directory(for: .claude)
        try FileManager.default.createDirectory(
            at: destination.deletingLastPathComponent(), withIntermediateDirectories: true
        )
        try FileManager.default.createSymbolicLink(at: destination, withDestinationURL: shared)

        guard case let .linked(resolved) = installer.state(of: .claude) else {
            return XCTFail("a symlinked target should report .linked, got \(installer.state(of: .claude))")
        }
        XCTAssertEqual(resolved.path, shared.standardizedFileURL.path)
        XCTAssertTrue(installer.state(of: .claude).isInstalledAndCurrent)
        XCTAssertFalse(installer.state(of: .claude).needsInstall)

        XCTAssertThrowsError(try installer.install(into: .claude)) { error in
            XCTAssertEqual(error as? SkillInstallError, .refusedToReplaceSymlink(.claude))
        }
        // The link, and what it points at, survive untouched.
        let stillALink = try FileManager.default
            .attributesOfItem(atPath: destination.path)[.type] as? FileAttributeType
        XCTAssertEqual(stillALink, .typeSymbolicLink)
        XCTAssertEqual(try String(contentsOf: shared.appendingPathComponent("SKILL.md")), "shared")
    }

    /// The first-run screen promises "Nothing is installed, signed into, or changed
    /// without asking first."
    func testAHandInstalledCopyIsNeverClobberedWithoutBeingAsked() throws {
        let destination = installer.directory(for: .codex)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        try "mine, not yours".write(
            to: destination.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8
        )

        XCTAssertEqual(installer.state(of: .codex), .foreign)
        XCTAssertFalse(installer.state(of: .codex).needsInstall)
        XCTAssertThrowsError(try installer.install(into: .codex)) { error in
            XCTAssertEqual(error as? SkillInstallError, .refusedToOverwriteForeignInstall(.codex))
        }
        XCTAssertEqual(
            try String(contentsOf: destination.appendingPathComponent("SKILL.md")),
            "mine, not yours"
        )

        XCTAssertEqual(try installer.install(into: .codex, overwriteForeign: true), .current)
    }

    /// An empty directory is a directory, not a hand-made install. Calling it
    /// foreign would leave a user with a puzzle and no way out.
    func testAnEmptyDirectoryIsAbsentNotForeign() throws {
        try FileManager.default.createDirectory(
            at: installer.directory(for: .cursor), withIntermediateDirectories: true
        )
        XCTAssertEqual(installer.state(of: .cursor), .absent)
        XCTAssertEqual(try installer.install(into: .cursor), .current)
    }

    // MARK: - a missing source makes no claim about the target

    func testAMissingSourceIsReportedRatherThanTreatedAsAnUninstall() throws {
        try installer.install(into: .claude)
        try FileManager.default.removeItem(at: sourceRoot)

        guard case .sourceUnreadable = installer.state(of: .claude) else {
            return XCTFail("expected .sourceUnreadable, got \(installer.state(of: .claude))")
        }
        XCTAssertEqual(
            installer.state(of: .claude).chipTitle(for: .claude), "Claude — source missing"
        )
        XCTAssertThrowsError(try installer.install(into: .claude))
        // The installed copy is left exactly where it was.
        XCTAssertTrue(FileManager.default.fileExists(
            atPath: installer.directory(for: .claude).appendingPathComponent("SKILL.md").path
        ))
    }

    // MARK: - the mock's chips

    func testChipTitlesMatchTheMocksSettingsRow() {
        XCTAssertEqual(SkillInstallState.current.chipTitle(for: .claude), "Claude ✓")
        XCTAssertEqual(SkillInstallState.current.chipTitle(for: .codex), "Codex ✓")
        XCTAssertEqual(SkillInstallState.outdated.chipTitle(for: .cursor), "Cursor — out of date")
    }

    /// Failing to install into one CLI does not stop the other two.
    func testOneRefusalDoesNotStopTheOtherTargets() throws {
        let destination = installer.directory(for: .codex)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        try "hand made".write(
            to: destination.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8
        )

        let results = installer.installAll()
        XCTAssertEqual(try results[.claude]?.get(), .current)
        XCTAssertEqual(try results[.cursor]?.get(), .current)
        guard case .failure(.refusedToOverwriteForeignInstall) = results[.codex] else {
            return XCTFail("codex should have refused, got \(String(describing: results[.codex]))")
        }
    }

    /// An interrupted install must not leave staging directories behind that a
    /// later run would read as content.
    func testNoStagingDirectorySurvivesASuccessfulInstall() throws {
        try installer.install(into: .claude)
        let parent = installer.directory(for: .claude).deletingLastPathComponent()
        let leftovers = try FileManager.default
            .contentsOfDirectory(atPath: parent.path)
            .filter { $0.contains("staging") }
        XCTAssertEqual(leftovers, [])
    }
}
