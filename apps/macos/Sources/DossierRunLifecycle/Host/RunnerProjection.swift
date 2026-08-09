import Foundation
import AppCore
import DossierRunners

/// `RunnerStatus` → `StatusSnapshot.RunnerOption`, and nothing else.
///
/// The composer's picker has to know whether `claude` is installed and signed in.
/// Finding out means running `claude --version`, and the shell may not: its rule
/// is that it reads the status file and writes intents and can do nothing else. A
/// UI that spawns probes is a UI that can hang on a wedged binary, and a hung
/// menu bar looks exactly like a broken product.
///
/// So the host probes and publishes, and this is the mapping. **It restates no
/// string.** `chipTitle`, `detail` and `isSelectable` are read off the status,
/// which computes them from `RunnerState` — so "not signed in" is written once,
/// in `DossierRunners`, and a change there reaches the picker without anything
/// here being edited.
public enum RunnerProjection {
    public static func option(for status: RunnerStatus) -> StatusSnapshot.RunnerOption {
        StatusSnapshot.RunnerOption(
            id: status.id.rawValue,
            label: status.descriptor.label,
            modelLine: status.descriptor.modelLine,
            selectable: status.isSelectable,
            chipTitle: status.chipTitle,
            // A disabled row without a reason is the failure DESIGN.md §7's
            // "the reason is the actionable part" exists to prevent. The status's
            // own `detail` always says something, and this asserts the shape
            // rather than trusting it: an empty detail on an unusable row would
            // draw a dimmed row that explains nothing.
            detail: status.isSelectable ? "" : fallbackDetail(status),
            tone: tone(for: status.state)
        )
    }

    public static func options(for statuses: [RunnerStatus]) -> [StatusSnapshot.RunnerOption] {
        statuses.map(option(for:))
    }

    private static func fallbackDetail(_ status: RunnerStatus) -> String {
        let stated = status.detail.trimmingCharacters(in: .whitespacesAndNewlines)
        guard stated.isEmpty else { return stated }
        // Unreachable while `RunnerStatus.detail` is total over its states, and
        // written anyway: the alternative to a stated reason is a blank row, and
        // "this runner cannot be used and this Mac cannot say why" is at least
        // true.
        return "\(status.descriptor.label) cannot be started on this Mac, and this Mac cannot say why."
    }

    /// The same three tones `RunnerRowPresentation.chipTone` already resolves, in
    /// the vocabulary that survives a file.
    ///
    /// An ambiguous binary is a **warning** rather than a neutral absence:
    /// something IS there, and that is precisely why it is refused. There is no
    /// error tone, because `--error` beside `--proof` reads as a second red
    /// moment on the one screen whose red is spent on `Start research`.
    private static func tone(for state: RunnerState) -> StatusSnapshot.RunnerOption.Tone {
        switch state {
        case .ready: return .ok
        case .ambiguous: return .warning
        case .presentUnauthed, .absent: return .neutral
        }
    }
}
