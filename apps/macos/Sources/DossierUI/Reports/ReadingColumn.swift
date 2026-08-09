import AppKit
import AppCore
import DossierTypefaces
import SwiftUI

/// The reading column's measure, measured.
///
/// DESIGN.md §3 sets the reading register at 17/1.6 on a **68ch** measure, and
/// the mock writes it as `max-width:68ch`. A `ch` is the advance of the face's
/// own `0`, so the width is a property of the face that is actually painted —
/// not a ratio anyone can guess. `DOS-typefaces` bundles Newsreader, so there is
/// a real face to measure rather than a substituted one.
///
/// Measured through `NSAttributedString` because that is what AppKit will
/// actually lay the text out with, so the column agrees with the glyphs inside
/// it rather than with an approximation of them.
public enum ReadingColumn {
    /// 68, from `Typography`.
    public static var measure: Int { Typography.readingMeasure }

    /// Only reached when no font resolves at all, which means the system
    /// substituted something this process cannot name. Stated rather than
    /// silently producing a column of zero width.
    public static let fallbackRatio: Double = 0.5

    /// The width of `measure` zeros in `family` at `size`.
    public static func width(family: String, size: Double = Typography.readingBody) -> Double {
        width(characters: measure, family: family, size: size)
    }

    /// Exposed at an arbitrary count so a test can assert that the column really
    /// is 68 of them, rather than asserting the definition back at itself.
    ///
    /// Memoised, because the public entry point is read from a SwiftUI `body` and
    /// laying out a 68-character string on every pass is a text measurement per
    /// frame for an answer that only changes when the resolved face does. The
    /// cache is keyed on both inputs and guarded, since AppKit will happily call
    /// a body off the main thread during sizing.
    static func width(characters: Int, family: String, size: Double) -> Double {
        guard characters > 0 else { return 0 }
        let key = "\(family)|\(size)|\(characters)"
        cacheLock.lock()
        let hit = cache[key]
        cacheLock.unlock()
        if let hit { return hit }

        let measured = measure(characters: characters, family: family, size: size)
        cacheLock.lock()
        cache[key] = measured
        cacheLock.unlock()
        return measured
    }

    private static var cache: [String: Double] = [:]
    private static let cacheLock = NSLock()

    private static func measure(characters: Int, family: String, size: Double) -> Double {
        guard let font = resolve(family: family, size: size) else {
            return Double(characters) * size * fallbackRatio
        }
        let sample = String(repeating: "0", count: characters)
        let width = NSAttributedString(string: sample, attributes: [.font: font]).size().width
        return width > 0 ? Double(width) : Double(characters) * size * fallbackRatio
    }

    /// The same routing `Theme.font` uses: the bundled face through CoreText
    /// where a variation has to be set, then AppKit by name, then nothing.
    static func resolve(family: String, size: Double) -> NSFont? {
        if let ctFont = BundledTypefaces.ctFont(family: family, size: size) {
            return ctFont as NSFont
        }
        return NSFont(name: family, size: size)
    }
}

public extension Theme {
    /// The reading column's width for the face this theme actually resolved.
    var readingColumnWidth: Double {
        ReadingColumn.width(family: fonts.family(for: .reading))
    }

    /// Report prose. Serif, 17pt — DESIGN.md §3's "no grotesk in the reading
    /// column", which is what keeps the two registers legible as registers.
    var reading: Font { font(.reading, size: Typography.readingBody) }

    /// The report's own title, in the reading register at 25pt medium — the
    /// mock's `.read h3`.
    var readingTitle: Font { font(.reading, size: 25, weight: .medium) }

    /// The extra leading that turns a 17pt line into a 1.6 line-height.
    var readingLineSpacing: Double {
        Typography.readingBody * (Typography.readingLineHeight - 1)
    }
}
