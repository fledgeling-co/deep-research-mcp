import AppKit
import SwiftUI
import AppCore

/// The menu bar mark — the Mac's Live Activity.
///
/// Three states, from the widgets mock: idle, breathing while a run is live, and
/// attention, which **adds a dot rather than a colour** because a template image has
/// no colour to give (R5). Under Reduce Motion the breath stops and the mark simply
/// stays lit (R6).
///
/// **This view is deliberately plain, and the reason is measured.** `MenuBarExtra`
/// renders its label into an `NSStatusItem`, which is a far more constrained host
/// than a window, and its failure mode is silent: the item renders at **zero width**
/// — no icon in the menu bar, no error, no log line, nothing to debug. The first
/// build of this feature shipped exactly that.
///
/// Three variants were each observed to produce the invisible item on a real render:
/// wrapping the label in a container that reads the environment and holds `@State`;
/// applying SwiftUI's `.accessibilityLabel` to the label's `Image`; and handing it an
/// `NSImage` obtained via `copy()`. They were not isolated cleanly enough to name one
/// as *the* cause — the honest reading is that this host is fragile and the rule is
/// to keep the label as close to a bare `Image(nsImage:)` as possible.
///
/// So: inputs are parameters, not environment; the image is the one `ShellAssets`
/// vends, returned directly; the accessible name rides on the `NSImage` through
/// `accessibilityDescription`, which is the AppKit-native mechanism for a status item
/// anyway; and the breath runs through `TimelineView`, which the status item drives
/// itself.
///
/// `MenuBarImageTests` guards the properties the invisible version lacked. It cannot
/// guard the rendering itself — only a human looking at a menu bar can, which is why
/// on-device validation is a deferred item on this feature rather than a nicety.
public struct MenuBarIcon: View {
    private let state: MenuBarState
    private let pulse: PulseStyle

    public init(state: MenuBarState, pulse: PulseStyle = .breathing) {
        self.state = state
        self.pulse = pulse
    }

    /// Whether the mark is currently breathing.
    ///
    /// Exposed rather than left inline in `body` because `body` is a `some View`
    /// and no test can look inside one. The breath is the product's only
    /// animation, so "Reduce Motion stops it" was a claim resting on
    /// `MotionPolicy` returning `.staticFilled` — true, and one wiring mistake
    /// away from a menu bar that keeps breathing anyway, catchable only by a
    /// person watching a menu bar.
    var isBreathing: Bool { state.breathes && pulse == .breathing }

    public var body: some View {
        if isBreathing {
            TimelineView(.animation) { context in
                Image(nsImage: Self.image(for: state))
                    .opacity(Self.breathOpacity(at: context.date))
            }
        } else {
            Image(nsImage: Self.image(for: state))
        }
    }

    /// A slow sine over `Motion.breathPeriod`, floored well above invisible: the mark
    /// must stay readable at the bottom of the breath, not blink out.
    static func breathOpacity(at date: Date) -> Double {
        let phase = date.timeIntervalSinceReferenceDate
            .truncatingRemainder(dividingBy: Motion.breathPeriod) / Motion.breathPeriod
        return 0.45 + 0.55 * (0.5 + 0.5 * cos(2 * .pi * phase))
    }

    /// The state has to reach a screen reader: the breath is the only thing carrying
    /// "running", and motion reaches nobody using VoiceOver.
    static func accessibilityDescription(for state: MenuBarState) -> String {
        switch state {
        case .idle: return "Dossier — nothing running"
        case .running: return "Dossier — research running"
        case .attention: return "Dossier — needs attention"
        }
    }

    // MARK: - Image composition

    /// One template image per state. Composed into a single `NSImage` so the status
    /// item receives exactly one template and macOS keeps inverting it against a
    /// light bar, a dark bar, or a tinted wallpaper.
    public static func image(for state: MenuBarState) -> NSImage {
        let base = ShellAssets.menuBarMark()
            // A menu bar app with no icon is unreachable, which is worse than an
            // off-brand glyph — but it must still be a template, or it stops
            // inverting.
            ?? NSImage(systemSymbolName: "diamond", accessibilityDescription: nil)
            ?? NSImage(size: NSSize(width: 18, height: 18))

        let composed: NSImage
        if state.showsAttentionDot {
            composed = NSImage(size: NSSize(width: 23, height: 18), flipped: false) { _ in
                base.draw(
                    in: NSRect(x: 0, y: 0, width: 18, height: 18),
                    from: .zero, operation: .sourceOver, fraction: 1
                )
                // A shape, never a tint. Drawn into the same template image, so the
                // dot inverts with the mark instead of introducing a colour the
                // menu bar cannot recolour.
                NSColor.black.setFill()
                NSBezierPath(ovalIn: NSRect(x: 18, y: 11, width: 5, height: 5)).fill()
                return true
            }
        } else {
            // Returned directly rather than through `copy()`. `ShellAssets` already
            // vends a fresh `NSImage` per call, and a copied one renders at zero
            // width in a status item — measured, not assumed.
            composed = base
            composed.size = NSSize(width: 18, height: 18)
        }

        composed.isTemplate = true
        composed.accessibilityDescription = accessibilityDescription(for: state)
        return composed
    }
}
