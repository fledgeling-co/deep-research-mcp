import AppKit
import Foundation

/// Bundled image assets for the shell.
///
/// The menu bar mark is a **template image** (DESIGN.md §10 and the widgets mock):
/// monochrome, alpha only, so macOS inverts it on a dark menu bar and tints it
/// correctly over a coloured wallpaper. `isTemplate` is what makes that happen —
/// a coloured icon in the menu bar is the classic non-native tell.
public enum ShellAssets {
    /// Point sizes the menu bar actually asks for. 18 is the standard menu bar
    /// height on a Retina display's 1x measure; 16 covers a compact bar.
    public enum MenuBarSize: Int, CaseIterable, Sendable {
        case small = 16
        case standard = 18
        case retinaSmall = 32
        case retinaStandard = 36
    }

    /// The corroboration mark as a template image, or nil when the resource is
    /// missing. Callers fall back to a system symbol rather than crashing — a menu
    /// bar app with no icon is unreachable, which is worse than an off-brand glyph.
    public static func menuBarMark(_ size: MenuBarSize = .standard) -> NSImage? {
        guard let url = Bundle.module.url(
            forResource: "icon-template-\(size.rawValue)",
            withExtension: "png"
        ), let image = NSImage(contentsOf: url) else {
            return nil
        }
        image.isTemplate = true
        image.size = NSSize(width: 18, height: 18)
        image.accessibilityDescription = "Dossier"
        return image
    }

    /// True when every menu bar size resolved. Asserted by the UI test suite so a
    /// dropped resource fails the gate rather than degrading silently at launch.
    public static var allMenuBarSizesResolve: Bool {
        MenuBarSize.allCases.allSatisfy { menuBarMark($0) != nil }
    }
}
