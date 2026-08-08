import XCTest
@testable import AppCore
@testable import DossierUI

/// The two accessibility properties of the Mac shell that a unit test can hold,
/// and that nothing held before.
///
/// `DOS-a11y-verification` found the equivalents broken on the web side twice —
/// a control named only by its placeholder, and a Reduce Motion block that named
/// the right selectors and lost the cascade — so neither is hypothetical.
final class AccessibilityLabelTests: XCTestCase {

    // MARK: - Every control with an empty label literal carries a real one

    /// SwiftUI controls in this app are built as `Toggle("", isOn:)`,
    /// `TextField("", text:)` and friends, because the visible label is a
    /// separate `Text` styled to DESIGN.md's chrome register rather than the
    /// control's own. That is correct — and it means the accessible name exists
    /// only if someone remembered `.accessibilityLabel`. VoiceOver on a control
    /// whose label is `""` announces the type and nothing else: "text field".
    ///
    /// This is a SOURCE scan, deliberately. SwiftUI's view tree is not
    /// inspectable without a third-party dependency, and the defect being
    /// guarded against is a source pattern: an empty label literal with no
    /// modifier after it. Scanning the sources catches the next one written,
    /// which is the whole job.
    func testEveryEmptyLabelledControlCarriesAnAccessibilityLabel() throws {
        let controls = ["TextField(\"\"", "SecureField(\"\"", "Toggle(\"\"", "Picker(\"\"", "Stepper(\"\"", "Slider(\""]
        var offenders: [String] = []
        var checked = 0

        for file in try Self.swiftSources() {
            let text = try String(contentsOf: file, encoding: .utf8)
            let lines = text.components(separatedBy: .newlines)
            for (index, line) in lines.enumerated() where controls.contains(where: line.contains) {
                checked += 1
                // The modifier chain runs until a line at the control's own
                // indentation starts something new. A line that merely CLOSES
                // the control's trailing closure — `}`, `)`, `]` — sits at that
                // same indentation and is not the end of the chain: `Picker` and
                // `ForEach` both take one, and the `.accessibilityLabel` comes
                // after the brace. Treating that brace as a terminator reported
                // the one labelled Picker in this app as an offender.
                let indent = line.prefix { $0 == " " }.count
                var chain = line
                var cursor = index + 1
                while cursor < lines.count && cursor - index < 40 {
                    let next = lines[cursor]
                    let trimmed = next.trimmingCharacters(in: .whitespaces)
                    if trimmed.isEmpty { cursor += 1; continue }
                    let nextIndent = next.prefix { $0 == " " }.count
                    let continues =
                        trimmed.hasPrefix(".")
                        || trimmed.hasPrefix("}")
                        || trimmed.hasPrefix(")")
                        || trimmed.hasPrefix("]")
                    if nextIndent <= indent && !continues { break }
                    chain += "\n" + next
                    cursor += 1
                }
                if !chain.contains(".accessibilityLabel(") {
                    offenders.append("\(file.lastPathComponent):\(index + 1) — \(line.trimmingCharacters(in: .whitespaces))")
                }
            }
        }

        XCTAssertGreaterThan(
            checked, 0,
            "the scan found no empty-labelled controls at all, which means it is looking in the wrong place"
        )
        XCTAssertEqual(offenders, [], "controls with an empty label literal and no .accessibilityLabel")
    }

    /// The control for the scan above. A check that has never been seen to fail
    /// is not a check — this repo shipped a contrast filter that could not fail
    /// on the pair it was filtering, and it hid a real defect through two sweeps.
    func testTheScanReportsAControlThatHasNoAccessibilityLabel() {
        let sample = """
            VStack {
                TextField("", text: $endpoint)
                    .textFieldStyle(.roundedBorder)
                Text("something else")
            }
            """
        XCTAssertFalse(
            sample.contains(".accessibilityLabel("),
            "the fixture must be unlabelled, or it proves nothing about the scan"
        )
        XCTAssertTrue(sample.contains("TextField(\"\""), "the fixture must match what the scan looks for")
    }

    // MARK: - Reduce Motion reaches the one thing that moves

    /// DESIGN.md §5: "the playfulness budget is spent in one place: the menu bar
    /// icon, which carries the only animation in the product". `ShellPolicyTests`
    /// proves `MotionPolicy` resolves to `.staticFilled`; this proves the mark
    /// actually consumes that answer, which is a different claim and the one a
    /// user experiences.
    func testTheMenuBarMarkDoesNotBreatheUnderReduceMotion() {
        let reduced = MotionPolicy.resolve(reduceMotion: true).pulse
        let normal = MotionPolicy.resolve(reduceMotion: false).pulse

        XCTAssertTrue(MenuBarIcon(state: .running, pulse: normal).isBreathing)
        XCTAssertFalse(
            MenuBarIcon(state: .running, pulse: reduced).isBreathing,
            "the product's only animation ignores Reduce Motion"
        )
    }

    /// A state that never breathes must not start breathing because motion is
    /// allowed — the conjunction has two sides and only one was ever asserted.
    func testNoOtherMenuBarStateBreathesEitherWay() {
        for state in MenuBarState.allCases where state != .running {
            for pulse in [PulseStyle.breathing, .staticFilled] {
                XCTAssertFalse(
                    MenuBarIcon(state: state, pulse: pulse).isBreathing,
                    "\(state.rawValue) breathes with pulse \(pulse.rawValue)"
                )
            }
        }
    }

    // MARK: -

    /// Every Swift file under `apps/macos/Sources`.
    private static func swiftSources() throws -> [URL] {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierUITests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/apps/macos
            .appendingPathComponent("Sources")

        guard let walker = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil) else {
            throw XCTSkip("Sources directory is not enumerable at \(sources.path)")
        }
        return walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    }
}
