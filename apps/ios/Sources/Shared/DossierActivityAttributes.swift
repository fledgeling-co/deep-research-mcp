import ActivityKit
import DossierKit

/// The Live Activity's attributes.
///
/// **In both targets, deliberately.** The app starts and ends the Activity; the
/// widget extension renders it. They must agree on the type or ActivityKit
/// cannot match one to the other, and the way to guarantee that is one file
/// compiled into both rather than two declarations that happen to match today.
///
/// The content lives in `DossierKit.DossierActivityState` so it is compiled and
/// tested by `swift test` on a Mac. ActivityKit exists only on the phone, so
/// this conformance is the part that cannot be shared — and it is four lines.
struct DossierActivityAttributes: ActivityAttributes {
    typealias ContentState = DossierActivityState

    /// Fixed for the life of the Activity.
    let fleetName: String
}
