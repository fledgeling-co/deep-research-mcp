import Foundation

// The shell's decisions, as pure functions. They live here rather than in the views
// so that `swift test` can assert them — a SwiftUI body is not an oracle, and the
// rules these encode are the ones the design review gates on.

// MARK: - The menu bar icon's three states

/// The widgets mock draws exactly three: idle, breathing while a run is live, and
/// "needs attention — budget or a question", which "adds a dot rather than a
/// colour, because a template image has no colour to give".
public enum MenuBarState: String, Equatable, Sendable, CaseIterable {
    case idle
    case running
    case attention

    /// Attention wins. A live run with a breached budget is an attention state:
    /// the breathing tells you work is happening, which you already assumed, while
    /// the dot tells you something needs you.
    public static func resolve(_ snapshot: StatusSnapshot) -> MenuBarState {
        if snapshot.needsAttention { return .attention }
        return snapshot.hasLiveRun ? .running : .idle
    }

    /// The attention dot is a shape, never a colour — see above.
    public var showsAttentionDot: Bool { self == .attention }
    public var breathes: Bool { self == .running }
}

// MARK: - Reduce Transparency and Increase Contrast

/// DESIGN.md §10 macOS: "Vibrancy is used on the window's sidebar only. Content is
/// paper, always." and "Respect Increase Contrast and Reduce Transparency: both
/// drop vibrancy to a flat `--paper-shade` and promote `--rule` to `--rule-strong`."
public enum SurfaceMaterial: String, Equatable, Sendable {
    case vibrant
    case flat
}

public enum RuleWeight: String, Equatable, Sendable {
    case hairline
    case strong
}

public struct AccessibilityAppearance: Equatable, Sendable {
    public let material: SurfaceMaterial
    public let ruleWeight: RuleWeight

    public init(material: SurfaceMaterial, ruleWeight: RuleWeight) {
        self.material = material
        self.ruleWeight = ruleWeight
    }
}

public enum VibrancyPolicy {
    /// Either switch alone is enough. DESIGN.md says "both drop vibrancy", meaning
    /// each of them does — not that both must be on.
    public static func resolve(
        reduceTransparency: Bool,
        increaseContrast: Bool
    ) -> AccessibilityAppearance {
        let degraded = reduceTransparency || increaseContrast
        return AccessibilityAppearance(
            material: degraded ? .flat : .vibrant,
            ruleWeight: degraded ? .strong : .hairline
        )
    }
}

// MARK: - Reduce Motion

/// DESIGN.md §5: the pulse becomes a static filled dot and transitions become
/// 150ms fades. The menu bar's breath is the only animation in the product, so
/// this is the whole of the motion surface.
public enum PulseStyle: String, Equatable, Sendable {
    case breathing
    case staticFilled
}

public struct MotionSettings: Equatable, Sendable {
    public let pulse: PulseStyle
    public let transitionDuration: Double

    public init(pulse: PulseStyle, transitionDuration: Double) {
        self.pulse = pulse
        self.transitionDuration = transitionDuration
    }
}

public enum MotionPolicy {
    public static func resolve(reduceMotion: Bool) -> MotionSettings {
        reduceMotion
            ? MotionSettings(pulse: .staticFilled, transitionDuration: Motion.reducedFade)
            : MotionSettings(pulse: .breathing, transitionDuration: Motion.slow)
    }
}

// MARK: - Keep running when the window is closed

public enum TerminationPolicy {
    /// The brief: "Closing the window does not stop an in-flight run or unpair the
    /// device." With the setting on, the app stays alive in the menu bar; with it
    /// off it quits with its last window, which is the conventional Mac behaviour
    /// for people who want it.
    public static func shouldTerminate(afterLastWindowClosed keepRunning: Bool) -> Bool {
        !keepRunning
    }
}

/// DESIGN.md §10 and the brief's own open question, settled at triage.
///
/// The app is **always** `.regular`. `.accessory` would hide the Dock icon, and an
/// accessory app has no menu bar menus — which would delete the standard menus the
/// owner asked for as a co-equal surface. There is no setting that changes this,
/// and the constant is here so a future contributor meets the reason before the
/// idea.
public enum ActivationPolicyRule {
    public static let alwaysRegular = true
    public static let reason = """
        A Dock-icon-hiding option would make the app an accessory, and an accessory \
        has no menus at the top of the screen. The owner asked for standard menus as \
        a co-equal surface, so the option is not shipped. "Keep running when the \
        window is closed" delivers the agent behaviour without the cost.
        """
}

// MARK: - Elapsed time

/// The mock uses two registers: a large `12:04` beside a live run, and a compact
/// `3m 41s` in the popover's run rows. Both are mono; neither is a percentage.
public enum ElapsedFormatter {
    /// `12:04`, `1:02:33`. For the large counter.
    public static func clock(_ interval: TimeInterval) -> String {
        let total = Int(max(0, interval).rounded(.down))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, seconds)
        }
        return String(format: "%d:%02d", minutes, seconds)
    }

    /// `41s`, `3m 41s`, `12m 04s`, `1h 12m`. For the compact detail line.
    ///
    /// Seconds are zero-padded once minutes are present, which is what the mock
    /// writes (`12m 04s`, `3m 41s`) and what stops the line jittering in width as a
    /// run ticks past each ten-second mark.
    public static func compact(_ interval: TimeInterval) -> String {
        let total = Int(max(0, interval).rounded(.down))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if hours > 0 { return "\(hours)h \(minutes)m" }
        if minutes > 0 { return String(format: "%dm %02ds", minutes, seconds) }
        return "\(seconds)s"
    }

    /// `41 minutes`, `1 hour`, `3 days`. The reading register, for prose lines like
    /// the idle panel's "Last finished 41 minutes ago" — the mock writes that one in
    /// words, not in the mono elapsed register, because it is a sentence rather than
    /// a counter.
    public static func prose(_ interval: TimeInterval) -> String {
        let total = Int(max(0, interval).rounded(.down))
        func unit(_ value: Int, _ name: String) -> String {
            "\(value) \(name)\(value == 1 ? "" : "s")"
        }
        if total < 60 { return unit(max(total, 1), "second") }
        if total < 3600 { return unit(total / 60, "minute") }
        if total < 86_400 { return unit(total / 3600, "hour") }
        return unit(total / 86_400, "day")
    }
}
