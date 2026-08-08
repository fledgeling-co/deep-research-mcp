import SwiftUI
import WidgetKit
import DossierWidgets

/// The extension's entry point, and deliberately nothing else.
///
/// Everything this process shows is decided in `DossierKit` and drawn by
/// `DossierWidgets`. A widget extension that grew logic of its own would be the
/// second implementation the acceptance criterion forbids, so the rule for this
/// file is that it stays a list of widgets.
@main
struct DossierWidgetBundle: WidgetBundle {
    var body: some Widget {
        DossierStatusWidget()
    }
}
