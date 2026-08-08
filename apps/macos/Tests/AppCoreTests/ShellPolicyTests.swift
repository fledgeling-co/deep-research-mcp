import XCTest
@testable import AppCore

/// AC4, AC5, AC6 — the accessibility and lifecycle decisions, as truth tables.
final class ShellPolicyTests: XCTestCase {

    // MARK: - Menu bar, three states (AC5)

    func testAnIdleMachineIsIdle() {
        XCTAssertEqual(MenuBarState.resolve(.empty), .idle)
    }

    func testALiveRunBreathes() {
        var snapshot = StatusSnapshot.empty
        snapshot.runs = [run(state: .running)]
        XCTAssertEqual(MenuBarState.resolve(snapshot), .running)
        XCTAssertTrue(MenuBarState.running.breathes)
        XCTAssertFalse(MenuBarState.running.showsAttentionDot)
    }

    func testARetryingRunIsStillLive() {
        var snapshot = StatusSnapshot.empty
        snapshot.runs = [run(state: .retrying)]
        XCTAssertEqual(MenuBarState.resolve(snapshot), .running)
    }

    func testAttentionBeatsRunning() {
        var snapshot = StatusSnapshot.empty
        snapshot.runs = [run(state: .running)]
        snapshot.attention = [.init(id: "a", kind: .question, message: "Which vendors?")]
        XCTAssertEqual(MenuBarState.resolve(snapshot), .attention,
                       "the breathing tells you work is happening, which you assumed; the dot tells you something needs you")
        XCTAssertTrue(MenuBarState.attention.showsAttentionDot)
        XCTAssertFalse(MenuBarState.attention.breathes)
    }

    func testABreachedBudgetRaisesAttentionWithoutAnExplicitItem() {
        var snapshot = StatusSnapshot.empty
        snapshot.budgets = [.init(id: "openai", provider: "OpenAI", spent: 25, limit: 25, period: "Aug")]
        XCTAssertEqual(MenuBarState.resolve(snapshot), .attention)
    }

    func testAFailedRunRaisesAttention() {
        var snapshot = StatusSnapshot.empty
        snapshot.runs = [run(state: .failed)]
        XCTAssertEqual(MenuBarState.resolve(snapshot), .attention)
    }

    func testTheAttentionSignalIsADotRatherThanAColour() {
        // A template image has no colour to give. The state carries a boolean for a
        // shape, and there is no colour on `MenuBarState` at all.
        let names = MenuBarState.allCases.map(\.rawValue)
        XCTAssertEqual(names, ["idle", "running", "attention"])
        let mirror = Mirror(reflecting: MenuBarState.attention)
        XCTAssertNil(mirror.children.first { ($0.label ?? "").lowercased().contains("color") })
    }

    // MARK: - Reduce Transparency / Increase Contrast (AC6, R6)

    func testEitherAccessibilitySwitchAloneDropsVibrancy() {
        let table: [(Bool, Bool, SurfaceMaterial, RuleWeight)] = [
            (false, false, .vibrant, .hairline),
            (true, false, .flat, .strong),
            (false, true, .flat, .strong),
            (true, true, .flat, .strong),
        ]
        for (transparency, contrast, material, weight) in table {
            let resolved = VibrancyPolicy.resolve(
                reduceTransparency: transparency, increaseContrast: contrast
            )
            XCTAssertEqual(resolved.material, material,
                           "reduceTransparency=\(transparency) increaseContrast=\(contrast)")
            XCTAssertEqual(resolved.ruleWeight, weight,
                           "reduceTransparency=\(transparency) increaseContrast=\(contrast)")
        }
    }

    // MARK: - Reduce Motion (AC6)

    func testReduceMotionStopsTheBreathAndLeavesAStaticFilledDot() {
        let reduced = MotionPolicy.resolve(reduceMotion: true)
        XCTAssertEqual(reduced.pulse, .staticFilled)
        XCTAssertEqual(reduced.transitionDuration, Motion.reducedFade)

        let normal = MotionPolicy.resolve(reduceMotion: false)
        XCTAssertEqual(normal.pulse, .breathing)
        XCTAssertEqual(normal.transitionDuration, Motion.slow)
    }

    func testTheReducedTransitionIsShorterThanTheNormalOne() {
        XCTAssertLessThan(Motion.reducedFade, Motion.slow)
    }

    // MARK: - Keep running when the window is closed (AC4, R4)

    func testKeepRunningOnMeansTheAppSurvivesItsLastWindow() {
        XCTAssertFalse(TerminationPolicy.shouldTerminate(afterLastWindowClosed: true))
    }

    func testKeepRunningOffMeansTheAppQuitsWithItsLastWindow() {
        XCTAssertTrue(TerminationPolicy.shouldTerminate(afterLastWindowClosed: false))
    }

    func testTheActivationPolicyIsRegularWhicheverWayTheSettingIsLeft() {
        // R2 stays true either way: an accessory app has no menus, so there is no
        // setting that can remove them. The reason ships beside the constant.
        XCTAssertTrue(ActivationPolicyRule.alwaysRegular)
        XCTAssertFalse(ActivationPolicyRule.reason.isEmpty)
        XCTAssertTrue(ActivationPolicyRule.reason.contains("menus"))
    }

    // MARK: - Elapsed, in the mock's two registers

    func testTheClockRegisterMatchesTheMock() {
        XCTAssertEqual(ElapsedFormatter.clock(724), "12:04")     // the mock's 12:04
        XCTAssertEqual(ElapsedFormatter.clock(0), "0:00")
        XCTAssertEqual(ElapsedFormatter.clock(59), "0:59")
        XCTAssertEqual(ElapsedFormatter.clock(3753), "1:02:33")
    }

    func testTheCompactRegisterMatchesTheMock() {
        XCTAssertEqual(ElapsedFormatter.compact(221), "3m 41s")  // the mock's 3m 41s
        XCTAssertEqual(ElapsedFormatter.compact(724), "12m 4s")
        XCTAssertEqual(ElapsedFormatter.compact(41), "41s")
        XCTAssertEqual(ElapsedFormatter.compact(4320), "1h 12m")
    }

    func testANegativeIntervalIsClampedRatherThanRenderedAsNonsense() {
        XCTAssertEqual(ElapsedFormatter.clock(-30), "0:00")
        XCTAssertEqual(ElapsedFormatter.compact(-30), "0s")
    }

    // MARK: - Helpers

    private func run(state: StatusSnapshot.RunState) -> StatusSnapshot.Run {
        StatusSnapshot.Run(id: "r1", title: "t", runner: "gemini · max", startedAt: 0, state: state)
    }
}
