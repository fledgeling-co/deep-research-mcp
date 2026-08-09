import Foundation
import DossierKit
import DossierRunners

/// Turns a pre-spawn refusal into the failure vocabulary that already exists.
///
/// ## Why a bridge rather than a classification
///
/// `FailureClassifier` reads the wreckage of a dead process — an exit code, a
/// signal, a line of stderr. A guard refusal has no wreckage, because nothing
/// ran. Handing it a sentence written by this product and asking what kind of
/// failure it is would be asking one of our own strings to classify itself.
///
/// So this maps the vocabulary `DOS-runners` owns onto the vocabulary
/// `DossierKit` owns. It introduces **no new class and makes no new decision**:
/// `RecoveryGuard` still decides what to do with the class, so the money rule, the
/// attempt budget and the backoff schedule all still apply unchanged.
///
/// ## The table, and the row that is the point of it
///
/// | Refusal | Class | Why |
/// |---|---|---|
/// | `absent` | permanent | The binary is not on this Mac. The mock's answer to that screen is a person pressing **Run setup**, not a retry loop. |
/// | `presentUnauthed` | permanent | *"run `claude` once and sign in"* — a person acts or nothing changes. The classifier's own permanent list already carries `not signed in`. |
/// | `ambiguous(versionDoesNotIdentify)` | permanent | *"a binary that resolves but cannot prove what it is … is never run"*. A different vendor's `grok` will not become xAI's in two seconds. |
/// | `ambiguous(versionProbeFailed)` | permanent | The binary answered wrongly. Identity is unconfirmed for a reason a retry does not address. |
/// | `ambiguous(versionProbeTimedOut)` | **transient** | `RunnerStatus.detail` says it in words: *"usually a busy machine rather than a broken install — check again when the load drops."* |
///
/// That last row is why this is a table rather than a constant. "Permanence
/// proven, never assumed" cuts both ways: a re-probe that found no binary **is**
/// proof, and a probe that timed out under load proves nothing — classifying it
/// permanently would contradict the sentence the product shows the user.
public enum RefusalBridge {
    /// Total over `RunnerState`, and over `AmbiguityCause` inside it, so a new
    /// cause stops this compiling rather than silently taking a default.
    public static func classify(_ state: RunnerState) -> FailureClass {
        switch state {
        case .absent:
            return .permanent

        case .presentUnauthed:
            return .permanent

        case let .ambiguous(cause):
            switch cause {
            case .versionProbeTimedOut:
                return .transient
            case .versionProbeFailed, .versionDoesNotIdentify:
                return .permanent
            }

        case .ready:
            // A refusal on a `ready` runner means `noResolvedBinary` — ready with
            // no path, which `RunnerProbe` cannot produce and which nothing here
            // understands. The transient default is this file's own answer to not
            // understanding something, and it is the answer lifeline's numbers
            // say is right 1,815 times out of 1,816.
            return .transient
        }
    }
}
