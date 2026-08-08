import SwiftUI
import WidgetKit

/// The extension's entry point, and deliberately nothing else.
///
/// Everything these surfaces show is decided in `DossierKit` — the same code the
/// Mac's widget extension calls. A widget extension that grew logic of its own
/// would be the second implementation the acceptance criterion forbids.
@main
struct DossierWidgetBundle: WidgetBundle {
    var body: some Widget {
        DossierHomeWidget()
        DossierAccessoryWidget()
        DossierLiveActivity()
        if #available(iOS 18.0, *) {
            StartResearchControl()
        }
    }
}
