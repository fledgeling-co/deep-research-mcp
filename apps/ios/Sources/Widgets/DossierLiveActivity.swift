import ActivityKit
import SwiftUI
import WidgetKit
import DossierKit

/// A run in flight, on the Lock Screen, in the Dynamic Island, and in StandBy.
///
/// **StandBy is not a separate widget.** A Live Activity on a charging phone
/// laid on its side *is* StandBy, so it is the Lock Screen view under a size
/// branch — which is also why the engine models it as a presentation rather than
/// a family.
struct DossierLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DossierActivityAttributes.self) { context in
            LockScreenActivityView(state: context.state)
                .activityBackgroundTint(Color(WidgetPalette(scheme: .dark).paper).opacity(0.92))
                .activitySystemActionForegroundColor(Color(WidgetPalette(scheme: .dark).ink))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.state.isLive ? "Running · \(context.state.machine)" : "Stopped")
                        .font(.system(size: 9, design: .monospaced))
                        .textCase(.uppercase)
                        .foregroundStyle(.secondary)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ActivityDot(state: context.state.dot)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 7) {
                        Text(context.state.title)
                            .font(.system(size: 13, weight: .medium))
                            .lineLimit(2)
                        HStack {
                            // The expanded island drops the cost band: it is
                            // taller than compact but still glanceable, and the
                            // band is one line too many.
                            Text(context.state.progress.shortMemberLine)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Text(context.state.progress.clock)
                                .font(.system(size: 18, design: .monospaced))
                                .monospacedDigit()
                        }
                        if let note = context.state.terminalNote {
                            Text(note)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                // Compact DROPS the title rather than truncating it. At
                // 216×37pt a truncated title is a few characters and an
                // ellipsis, which reads as worse than nothing.
                HStack(spacing: 5) {
                    ActivityDot(state: context.state.dot)
                    Text("dossier").font(.system(size: 11, design: .monospaced))
                }
            } compactTrailing: {
                Text(context.state.progress.clock)
                    .font(.system(size: 11, design: .monospaced))
                    .monospacedDigit()
            } minimal: {
                ActivityDot(state: context.state.dot)
            }
            .widgetURL(DeepLink.run(id: context.state.runId).url)
        }
    }
}

/// The status dot, which is the only thing carrying run state. Proof-red while
/// live; never blue, because `--info` is provenance and never run status.
struct ActivityDot: View {
    let state: DotState

    var body: some View {
        Circle()
            .fill(Color(colour))
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
    }

    private var colour: WidgetColor {
        let palette = WidgetPalette(scheme: .dark)
        switch state {
        case .live: return palette.proof
        case .ok: return palette.ok
        case .warn: return palette.warn
        case .none: return palette.rule
        }
    }
}

/// The Lock Screen presentation, which is also what StandBy shows.
///
/// **There is no API that tells a Live Activity it is in StandBy.** iOS presents
/// the Lock Screen presentation full-screen on a charging phone laid on its
/// side, scaling it itself; `\.activityFamily` distinguishes a watch from a
/// phone, not StandBy from the Lock Screen, and it is iOS 18-only besides. So
/// this is one layout, built to scale: relative sizes, no fixed frame, and
/// elapsed already the largest thing on the row so it becomes the hero when the
/// system enlarges it.
///
/// The mock draws StandBy with its own proportions. Whether the system's scaling
/// lands close enough to them is a question only a charging phone can answer,
/// and it is part of the on-device validation this feature defers rather than
/// claims.
struct LockScreenActivityView: View {
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced

    let state: DossierActivityState

    private var palette: WidgetPalette { WidgetPalette(scheme: .dark) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                ActivityDot(state: state.dot)
                Text(state.eyebrow.uppercased())
                    .font(.system(size: 9, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(Color(palette.inkMuted))
                Spacer(minLength: 0)
            }
            Text(state.title)
                .font(.system(size: 13, weight: .medium))
                .lineLimit(2)
                .foregroundStyle(Color(palette.ink))
            HStack(alignment: .firstTextBaseline) {
                Text(state.progress.memberLine)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(Color(palette.inkMuted))
                Spacer(minLength: 8)
                // Elapsed, in mono. No percentage: a 4-60 minute job cannot
                // honestly compute one, and there is no field to hold it.
                Text(state.progress.clock)
                    .font(.system(size: 17, design: .monospaced))
                    .monospacedDigit()
                    .foregroundStyle(Color(palette.ink))
            }
            if let cost = state.costLine, !isLuminanceReduced {
                Text(cost)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(Color(palette.inkMuted))
            }
            if let note = state.terminalNote {
                Text(note)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(Color(state.dot == .ok ? palette.inkMuted : palette.warnInk))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityLabel)
    }

    private var accessibilityLabel: String {
        var parts = [state.eyebrow, state.title,
                     "elapsed \(state.progress.clock)", state.progress.memberLine]
        if let cost = state.costLine { parts.append(cost) }
        if let note = state.terminalNote { parts.append(note) }
        return parts.joined(separator: ". ")
    }
}
